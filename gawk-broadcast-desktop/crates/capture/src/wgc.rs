//! Windows.Graphics.Capture: the in-app picker's enumeration and the frame
//! source (docs/38 D6).
//!
//! The picker is ours by structural necessity, not preference: the system
//! `GraphicsCapturePicker` returns an item with no HWND and no PID, and
//! process-loopback audio (D8) needs the PID. Enumeration gathers raw window
//! properties and defers every eligibility judgment to the portable
//! [`crate::picker::alt_tab_eligible`] filter, which is where the unit tests
//! live.

use crate::d3d::GpuDevice;
use crate::picker::{
    IconRgba, MonitorCandidate, WindowCandidate, WindowProps, alt_tab_eligible, app_label,
    known_app, known_icon,
};
use windows::Foundation::Metadata::ApiInformation;
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{
    Direct3D11CaptureFramePool, GraphicsCaptureAccess, GraphicsCaptureAccessKind,
    GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::{
    DEVMODEW, ENUM_CURRENT_SETTINGS, EnumDisplayMonitors, EnumDisplaySettingsW, GetMonitorInfoW,
    HDC, HMONITOR, MONITORINFO, MONITORINFOEXW,
};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GW_OWNER, GWL_EXSTYLE, GetWindow, GetWindowLongPtrW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};
use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR, Result};

/// What the picker captured about a chosen target; the audio side reads the
/// PID off the window variant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureTarget {
    Window { hwnd: isize, pid: u32 },
    Monitor { hmonitor: isize },
}

/// One frame off the pool: a BGRA texture on the shared device plus its
/// QPC-derived timestamp (100 ns ticks — `SystemRelativeTime`).
pub struct CapturedFrame {
    pub texture: ID3D11Texture2D,
    pub width: u32,
    pub height: u32,
    pub system_relative_100ns: i64,
}

// Handed from the pool thread to the encode pump by channel; defined because
// the shared device is multithread-protected (d3d::GpuDevice::create).
unsafe impl Send for CapturedFrame {}

/// Enumerates the alt-tab-eligible top-level windows (docs/38 D6): raw
/// properties from the Win32 APIs, judgment from the portable filter.
/// Icons already read in `prev` (the last enumeration) are reused, so the
/// picker's 1 s poll costs `EnumWindows` and a few property reads.
/// The name the Sound row gives a process's app (`picker::app_label`):
/// its executable's FileDescription, else the file name. Empty when the
/// process can't be opened (an elevated game from an unelevated gawk).
fn process_app_name(pid: u32) -> String {
    let Ok(h) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else {
        return String::new();
    };
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    let ok = unsafe {
        QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
    }
    .is_ok();
    let _ = unsafe { CloseHandle(h) };
    if !ok {
        return String::new();
    }
    let path = &buf[..len as usize];
    app_label(
        file_description(path).as_deref(),
        &String::from_utf16_lossy(path),
    )
}

/// The executable's version-resource FileDescription ("Rocket League"), in
/// its first listed language, else US English / Unicode.
fn file_description(path: &[u16]) -> Option<String> {
    let mut z = path.to_vec();
    z.push(0);
    let file = PCWSTR(z.as_ptr());
    let size = unsafe { GetFileVersionInfoSizeW(file, None) };
    if size == 0 {
        return None;
    }
    let mut data = vec![0u8; size as usize];
    unsafe { GetFileVersionInfoW(file, None, size, data.as_mut_ptr().cast()) }.ok()?;
    let query = |key: &str| -> Option<(*const u8, u32)> {
        let key: Vec<u16> = key.encode_utf16().chain(std::iter::once(0)).collect();
        let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let found = unsafe {
            VerQueryValueW(
                data.as_ptr().cast(),
                PCWSTR(key.as_ptr()),
                &mut ptr,
                &mut len,
            )
        };
        (found.as_bool() && !ptr.is_null() && len > 0).then_some((ptr as *const u8, len))
    };
    let (lang, cp) = match query("\\VarFileInfo\\Translation") {
        Some((p, n)) if n >= 4 => unsafe {
            let w = p as *const u16;
            (w.read_unaligned(), w.add(1).read_unaligned())
        },
        _ => (0x0409, 0x04b0),
    };
    let (p, n) = query(&format!(
        "\\StringFileInfo\\{lang:04x}{cp:04x}\\FileDescription"
    ))?;
    // `n` counts UTF-16 units, with the terminating NUL.
    let units = unsafe { std::slice::from_raw_parts(p as *const u16, n as usize) };
    let s = String::from_utf16_lossy(units);
    Some(s.trim_end_matches('\0').to_string())
}

pub fn enumerate_windows(prev: &[WindowCandidate]) -> Vec<WindowCandidate> {
    struct EnumState<'a> {
        out: Vec<WindowCandidate>,
        own_pid: u32,
        prev: &'a [WindowCandidate],
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = unsafe { &mut *(lparam.0 as *mut EnumState<'_>) };

        let mut title_buf = [0u16; 512];
        let len = unsafe { GetWindowTextW(hwnd, &mut title_buf) };
        let title = String::from_utf16_lossy(&title_buf[..len.max(0) as usize]);

        let ex_style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
        let mut cloaked = 0u32;
        let _ = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut _,
                std::mem::size_of::<u32>() as u32,
            )
        };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };

        let props = WindowProps {
            title: title.clone(),
            visible: unsafe { IsWindowVisible(hwnd) }.as_bool(),
            cloaked: cloaked != 0,
            tool_window: ex_style & WS_EX_TOOLWINDOW.0 != 0,
            app_window: ex_style & WS_EX_APPWINDOW.0 != 0,
            owned: !unsafe { GetWindow(hwnd, GW_OWNER) }
                .map(|w| w.is_invalid())
                .unwrap_or(true),
            own_process: pid == state.own_pid,
        };
        if alt_tab_eligible(&props) {
            let icon = match known_icon(state.prev, hwnd.0 as isize, pid, &title) {
                Some(icon) => Some(icon.clone()),
                None => window_icon(hwnd),
            };
            let app = match known_app(state.prev, pid) {
                Some(app) => app.to_string(),
                None => process_app_name(pid),
            };
            state.out.push(WindowCandidate {
                hwnd: hwnd.0 as isize,
                pid,
                title,
                app,
                icon,
            });
        }
        true.into()
    }

    let mut state = EnumState {
        out: Vec::new(),
        own_pid: std::process::id(),
        prev,
    };
    unsafe {
        let _ = EnumWindows(
            Some(enum_proc),
            LPARAM(&mut state as *mut EnumState<'_> as isize),
        );
    }
    state.out
}

/// The window's icon, best-effort: WM_GETICON (timeout-guarded — a hung
/// window must not hang the picker), then the class icon, drawn out of the
/// color bitmap as RGBA. `None` is fine; the GUI shows title-only rows.
fn window_icon(hwnd: HWND) -> Option<IconRgba> {
    use windows::Win32::UI::WindowsAndMessaging::{
        GCLP_HICON, GetClassLongPtrW, GetIconInfo, HICON, ICON_SMALL2, ICONINFO, SMTO_ABORTIFHUNG,
        SendMessageTimeoutW, WM_GETICON,
    };

    unsafe {
        let mut got = 0usize;
        let _ = SendMessageTimeoutW(
            hwnd,
            WM_GETICON,
            windows::Win32::Foundation::WPARAM(ICON_SMALL2 as usize),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            50,
            Some(&mut got),
        );
        let mut hicon = HICON(got as *mut _);
        if hicon.is_invalid() {
            hicon = HICON(GetClassLongPtrW(hwnd, GCLP_HICON) as *mut _);
        }
        if hicon.is_invalid() {
            return None;
        }

        let mut info = ICONINFO::default();
        GetIconInfo(hicon, &mut info).ok()?;
        let out = bitmap_rgba(info.hbmColor);
        let _ = windows::Win32::Graphics::Gdi::DeleteObject(info.hbmColor.into());
        let _ = windows::Win32::Graphics::Gdi::DeleteObject(info.hbmMask.into());
        out
    }
}

fn bitmap_rgba(hbm: windows::Win32::Graphics::Gdi::HBITMAP) -> Option<IconRgba> {
    use windows::Win32::Graphics::Gdi::{
        BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, GetDC, GetDIBits, GetObjectW,
        ReleaseDC,
    };

    unsafe {
        let mut bmp = BITMAP::default();
        if GetObjectW(
            hbm.into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bmp as *mut _ as *mut _),
        ) == 0
            || bmp.bmWidth <= 0
            || bmp.bmHeight <= 0
        {
            return None;
        }
        let (w, h) = (bmp.bmWidth as u32, bmp.bmHeight as u32);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w as i32,
                biHeight: -(h as i32), // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bgra = vec![0u8; (w * h * 4) as usize];
        let hdc = GetDC(None);
        let rows = GetDIBits(
            hdc,
            hbm,
            0,
            h,
            Some(bgra.as_mut_ptr() as *mut _),
            &mut info,
            DIB_RGB_COLORS,
        );
        let _ = ReleaseDC(None, hdc);
        if rows == 0 {
            return None;
        }
        // BGRA → RGBA; icons without an alpha channel read back all-zero
        // alpha and would render invisible, so promote those to opaque.
        let pixels = bgra.as_chunks::<4>().0;
        let any_alpha = pixels.iter().any(|p| p[3] != 0);
        let mut rgba = Vec::with_capacity(bgra.len());
        for p in pixels {
            rgba.extend_from_slice(&[p[2], p[1], p[0], if any_alpha { p[3] } else { 0xff }]);
        }
        Some(IconRgba {
            width: w,
            height: h,
            rgba,
        })
    }
}

/// Whether a picked window is currently minimized — feeds the GUI's
/// "window is minimized — restore it to resume" hint (docs/38 D6: WGC
/// delivers no frames for minimized windows; honesty beats the ROADMAP's
/// optimistic claim until V-2 says otherwise).
pub fn is_minimized(hwnd: isize) -> bool {
    unsafe { IsIconic(HWND(hwnd as *mut _)) }.as_bool()
}

/// Enumerates monitors with resolution and primary flag.
pub fn enumerate_monitors() -> Vec<MonitorCandidate> {
    unsafe extern "system" fn enum_proc(
        hmonitor: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        lparam: LPARAM,
    ) -> BOOL {
        let out = unsafe { &mut *(lparam.0 as *mut Vec<MonitorCandidate>) };
        let mut info = MONITORINFOEXW {
            monitorInfo: MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFOEXW>() as u32,
                ..Default::default()
            },
            ..Default::default()
        };
        if unsafe { GetMonitorInfoW(hmonitor, &mut info.monitorInfo) }.as_bool() {
            let device = String::from_utf16_lossy(
                &info.szDevice[..info
                    .szDevice
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(info.szDevice.len())],
            );
            // Native mode from the adapter settings; the monitor rect is in
            // scaled desktop coordinates and would lie under DPI scaling.
            let mut mode = DEVMODEW {
                dmSize: std::mem::size_of::<DEVMODEW>() as u16,
                ..Default::default()
            };
            let (w, h) = if unsafe {
                EnumDisplaySettingsW(
                    windows::core::PCWSTR(info.szDevice.as_ptr()),
                    ENUM_CURRENT_SETTINGS,
                    &mut mode,
                )
            }
            .as_bool()
            {
                (mode.dmPelsWidth, mode.dmPelsHeight)
            } else {
                let r = info.monitorInfo.rcMonitor;
                (
                    (r.right - r.left).max(0) as u32,
                    (r.bottom - r.top).max(0) as u32,
                )
            };
            out.push(MonitorCandidate {
                hmonitor: hmonitor.0 as isize,
                name: device,
                width: w,
                height: h,
                // MONITORINFOF_PRIMARY
                primary: info.monitorInfo.dwFlags & 1 != 0,
            });
        }
        true.into()
    }

    let mut out: Vec<MonitorCandidate> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(enum_proc),
            LPARAM(&mut out as *mut Vec<MonitorCandidate> as isize),
        );
    }
    // Primary first, then stable by name — the picker's order.
    out.sort_by(|a, b| b.primary.cmp(&a.primary).then(a.name.cmp(&b.name)));
    out
}

/// Builds the `GraphicsCaptureItem` for a picked target via the interop
/// factory (the system picker is structurally unusable — no HWND/PID).
pub fn create_item(target: CaptureTarget) -> Result<GraphicsCaptureItem> {
    let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
    unsafe {
        match target {
            CaptureTarget::Window { hwnd, .. } => interop.CreateForWindow(HWND(hwnd as *mut _)),
            CaptureTarget::Monitor { hmonitor } => {
                interop.CreateForMonitor(HMONITOR(hmonitor as *mut _))
            }
        }
    }
}

/// A live WGC capture: a free-threaded frame pool feeding `on_frame` from
/// the pool's own thread. Dropping stops the capture.
pub struct Capture {
    session: GraphicsCaptureSession,
    pool: Direct3D11CaptureFramePool,
    /// The `FrameArrived` registration, revoked on drop: the handler owns
    /// the frame callback (the converter, the encoder), and nothing else
    /// guarantees the pool lets it go when we do.
    frame_arrived: i64,
    _item: GraphicsCaptureItem,
}

impl Capture {
    /// Starts capturing `item` on `gpu`'s device. `on_frame` runs on the
    /// frame-pool thread; it must hand the texture off (the engine's gate)
    /// rather than block. The pool is recreated on content-size changes so
    /// window resizes keep delivering full frames.
    pub fn start(
        gpu: &GpuDevice,
        item: GraphicsCaptureItem,
        on_frame: impl FnMut(CapturedFrame) + Send + 'static,
    ) -> Result<Self> {
        let size = item.Size()?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &gpu.winrt,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )?;

        // The handler must be Send but raw COM interfaces are not; WinRT
        // graphics types are agile, and AgileReference is the sanctioned
        // way to say so to the type system.
        let winrt_device = windows::core::AgileReference::new(&gpu.winrt)?;
        // TypedEventHandler wants Fn; the pool thread is single, so the
        // mutex is uncontended bookkeeping, not a lock in anger.
        let state = std::sync::Mutex::new((on_frame, size));
        let frame_arrived = pool.FrameArrived(&TypedEventHandler::new(
            move |pool: windows::core::Ref<'_, Direct3D11CaptureFramePool>, _| {
                let Some(pool) = pool.as_ref() else {
                    return Ok(());
                };
                let Ok(frame) = pool.TryGetNextFrame() else {
                    return Ok(());
                };
                let (on_frame, last_size) = &mut *state.lock().unwrap();
                let content = frame.ContentSize()?;
                if content != *last_size && content.Width > 0 && content.Height > 0 {
                    // Window resized: recreate at the new size; this frame
                    // is delivered at the old pool size and skipped.
                    *last_size = content;
                    pool.Recreate(
                        &winrt_device.resolve()?,
                        DirectXPixelFormat::B8G8R8A8UIntNormalized,
                        2,
                        content,
                    )?;
                    return Ok(());
                }
                let surface = frame.Surface()?;
                let access: IDirect3DDxgiInterfaceAccess = surface.cast()?;
                let texture: ID3D11Texture2D = unsafe { access.GetInterface()? };
                let ts = frame.SystemRelativeTime()?;
                on_frame(CapturedFrame {
                    texture,
                    width: content.Width.max(0) as u32,
                    height: content.Height.max(0) as u32,
                    system_relative_100ns: ts.duration,
                });
                Ok(())
            },
        ))?;

        let session = match pool.CreateCaptureSession(&item) {
            Ok(session) => session,
            Err(e) => {
                let _ = pool.RemoveFrameArrived(frame_arrived);
                let _ = pool.Close();
                return Err(e);
            }
        };
        // From here every exit, success or `?`, tears down through Drop.
        let capture = Self {
            session,
            pool,
            frame_arrived,
            _item: item,
        };
        let session = &capture.session;
        // Cursor embedded (R14 invariant); border removed where the API
        // exists (build 20348+) — on plain Windows 10 the yellow border
        // stays, documented not fought (docs/38 D6).
        let _ = session.SetIsCursorCaptureEnabled(true);
        if api_present(
            "Windows.Graphics.Capture.GraphicsCaptureSession",
            "IsBorderRequired",
        ) {
            // The borderless grant must come FIRST: without it,
            // SetIsBorderRequired(false) is refused (F-11 — the earlier
            // silent `let _ =` is why the border survived). Unpackaged
            // desktop apps are granted without a prompt.
            if ApiInformation::IsTypePresent(&HSTRING::from(
                "Windows.Graphics.Capture.GraphicsCaptureAccess",
            ))
            .unwrap_or(false)
            {
                match GraphicsCaptureAccess::RequestAccessAsync(
                    GraphicsCaptureAccessKind::Borderless,
                )
                .and_then(|op| await_operation(|| op.Status().map(|s| s.0), || op.GetResults()))
                {
                    Ok(status) => log::debug!("borderless capture access: {status:?}"),
                    Err(e) => log::debug!("borderless capture access request failed: {e}"),
                }
            }
            match session.SetIsBorderRequired(false) {
                Ok(()) => log::debug!("capture border disabled"),
                Err(e) => log::warn!("could not disable the capture border: {e}"),
            }
        } else {
            log::debug!("IsBorderRequired not on this Windows build; the yellow border stays");
        }
        session.StartCapture()?;
        Ok(capture)
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        // First, so the handler (and what it captured) is released here and
        // now; a callback already running finishes on the pool thread.
        let _ = self.pool.RemoveFrameArrived(self.frame_arrived);
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

/// `AsyncStatus::Started`, the one status [`await_operation`] waits on. The
/// type lives in windows-future, which `windows` uses but does not
/// re-export; depending on it directly pins a second copy that must match
/// `windows` exactly (PR #649), so the ABI value is spelled here instead.
const ASYNC_STATUS_STARTED: i32 = 0;

/// A bounded blocking wait on a WinRT async op — windows-future keeps its
/// `Async::join` trait private (and `join` has no deadline), so this is that
/// wait, with a deadline: a stuck access grant must not hang capture start
/// (the border matters less than broadcasting). It takes the op's `Status`
/// (as its raw value) and `GetResults` as closures so this crate never names
/// the windows-future types.
fn await_operation<T>(
    status: impl Fn() -> Result<i32>,
    results: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while status()? == ASYNC_STATUS_STARTED {
        if std::time::Instant::now() >= deadline {
            return Err(windows::core::Error::new(
                // E_PENDING; the named constant lives in an unrelated
                // feature module (Urlmon), so spell the HRESULT.
                windows::core::HRESULT(0x8000000Au32 as i32),
                "async operation still pending at deadline",
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    results()
}

fn api_present(type_name: &str, property: &str) -> bool {
    ApiInformation::IsPropertyPresent(&HSTRING::from(type_name), &HSTRING::from(property))
        .unwrap_or(false)
}

/// The highest `Windows.Foundation.UniversalApiContract` version present —
/// the debug log's OS fingerprint. Real build numbers need a manifest or
/// kernel APIs this app avoids; the contract level dates the OS well enough
/// to reason about API availability (e.g. border removal, process loopback).
pub fn universal_contract_level() -> u16 {
    let name = HSTRING::from("Windows.Foundation.UniversalApiContract");
    (1..=40u16)
        .take_while(|&v| ApiInformation::IsApiContractPresentByMajor(&name, v).unwrap_or(false))
        .last()
        .unwrap_or(0)
}

/// The pool size a target starts at (also the sanity check that the item is
/// alive). Exposed for the shell's pre-start validation.
pub fn item_size(item: &GraphicsCaptureItem) -> Result<SizeInt32> {
    item.Size()
}
