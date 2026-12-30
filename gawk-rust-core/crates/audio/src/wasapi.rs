//! WASAPI capture, both modes (docs/38 D8):
//!
//! - **Mode 1** — process loopback via `ActivateAudioInterfaceAsync` with
//!   `PROCESS_LOOPBACK` activation params, include-target-process-tree.
//!   The capture format is OURS to specify (48 kHz / stereo / f32), but the
//!   engine still converts from the device rate to it, so mode 1 asks for
//!   `AUTOCONVERTPCM | SRC_DEFAULT_QUALITY` exactly like mode 2: without
//!   them a 44.1 kHz device put a click on every 10 ms packet boundary
//!   (`streamflags`, docs/gotchas.md). Capture follows the *process*, so a
//!   headphone/speaker switch is a non-event (V-3b verifies on hardware).
//! - **Exclude mode** (R97, docs/100 D25) — the same activation with
//!   `PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE`: everything but one
//!   process tree, a call share's "Everything except the browser". The tree
//!   is the root of the browser holding an audio session on the render
//!   endpoint ([`browser_exclusion`]); whether that catches Chromium's audio
//!   service process is AJ14's measurement.
//! - **Mode 2** — endpoint loopback on the default render device with
//!   `AUTOCONVERTPCM | SRC_DEFAULT_QUALITY` requesting the same format.
//!   Default-device changes are followed via `IMMNotificationClient`:
//!   tear down and re-open on the new default; the re-open gap is dropped
//!   packets, which the wire model already treats as truth.
//!
//! Audio never fails a broadcast: every error here surfaces as a state
//! change the shell reports, video keeps running (R25 Decision 6).

use crate::AudioMode;
use crate::registration::Registration;
use crate::streamflags;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use windows::Win32::Media::Audio::{
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK,
    AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, AUDIOCLIENT_ACTIVATION_PARAMS,
    AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
    AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, EDataFlow, ERole, IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator, IMMNotificationClient,
    IMMNotificationClient_Impl, MMDeviceEnumerator, PROCESS_LOOPBACK_MODE,
    PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
    WAVEFORMATEX, eConsole, eRender,
};
use windows::Win32::Media::Multimedia::WAVE_FORMAT_IEEE_FLOAT;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    BLOB, CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
};
use windows::core::{Interface, PCWSTR, Result, implement};

// `streamflags` restates these so its tests run off Windows; it must not drift.
const _: () = assert!(streamflags::LOOPBACK == AUDCLNT_STREAMFLAGS_LOOPBACK);
const _: () = assert!(streamflags::AUTOCONVERTPCM == AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM);
const _: () = assert!(streamflags::SRC_DEFAULT_QUALITY == AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY);

use gawk_engine::media::{AUDIO_CHANNELS, AUDIO_SAMPLE_RATE};

/// One capture packet as delivered, pre-framing. QPC is `None` when the
/// device flags a timestamp error or reports zero (the V-4 hedge).
pub struct CapturePacket {
    pub interleaved: Vec<f32>,
    pub qpc_100ns: Option<i64>,
    /// Device-buffered frames ahead of (and including) this packet at read
    /// time — the arrival-stamping fallback's subtraction term.
    pub buffered_ahead_samples: usize,
    /// The first packet of a newly opened client: it does not follow the
    /// packet before it (mode 2's device switch).
    pub reopened: bool,
}

/// The requested capture format: 48 kHz stereo f32, R25's contract.
fn capture_format() -> WAVEFORMATEX {
    let block_align = u16::from(AUDIO_CHANNELS) * 4;
    WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_IEEE_FLOAT as u16,
        nChannels: u16::from(AUDIO_CHANNELS),
        nSamplesPerSec: AUDIO_SAMPLE_RATE,
        nAvgBytesPerSec: AUDIO_SAMPLE_RATE * u32::from(block_align),
        nBlockAlign: block_align,
        wBitsPerSample: 32,
        cbSize: 0,
    }
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct ActivateHandler {
    tx: std::sync::Mutex<Option<mpsc::Sender<()>>>,
}

impl IActivateAudioInterfaceCompletionHandler_Impl for ActivateHandler_Impl {
    fn ActivateCompleted(
        &self,
        _op: windows::core::Ref<'_, IActivateAudioInterfaceAsyncOperation>,
    ) -> Result<()> {
        if let Some(tx) = self.tx.lock().unwrap().take() {
            let _ = tx.send(());
        }
        Ok(())
    }
}

/// Watches the default render endpoint (mode 2's device-follow); sets its
/// flag when the default changes so the pump re-opens.
#[implement(IMMNotificationClient)]
struct DeviceWatch {
    changed: Arc<AtomicBool>,
}

impl IMMNotificationClient_Impl for DeviceWatch_Impl {
    fn OnDeviceStateChanged(
        &self,
        _id: &PCWSTR,
        _state: windows::Win32::Media::Audio::DEVICE_STATE,
    ) -> Result<()> {
        Ok(())
    }
    fn OnDeviceAdded(&self, _id: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn OnDeviceRemoved(&self, _id: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn OnDefaultDeviceChanged(&self, flow: EDataFlow, role: ERole, _id: &PCWSTR) -> Result<()> {
        if flow == eRender && role == eConsole {
            self.changed.store(true, Ordering::SeqCst);
        }
        Ok(())
    }
    fn OnPropertyValueChanged(
        &self,
        _id: &PCWSTR,
        _key: &windows::Win32::Foundation::PROPERTYKEY,
    ) -> Result<()> {
        Ok(())
    }
}

/// Opens the audio client for `mode`. Blocking (the async activation is
/// waited out); call off the GUI thread.
fn open_client(mode: AudioMode) -> std::result::Result<IAudioClient, String> {
    match mode {
        AudioMode::ProcessLoopback { pid } => {
            open_process_loopback(mode, pid, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE)
        }
        AudioMode::ExcludeProcessTree { pid } => {
            open_process_loopback(mode, pid, PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE)
        }
        AudioMode::SystemLoopback => open_endpoint_loopback(),
        AudioMode::Off => Err("audio is off".into()),
    }
}

/// Initializes a fresh client with each of `mode`'s flag sets in turn
/// (`streamflags::initialize_attempts`) and returns the first that takes.
/// Every attempt activates its own client: a client whose `Initialize`
/// failed is not documented as safe to initialize again.
fn initialize_first(
    mode: AudioMode,
    what: &str,
    mut activate: impl FnMut() -> std::result::Result<IAudioClient, String>,
) -> std::result::Result<IAudioClient, String> {
    let fmt = capture_format();
    let attempts = streamflags::initialize_attempts(mode);
    let mut last = format!("{what}: no initialize attempts");
    for (i, &flags) in attempts.iter().enumerate() {
        let client = activate()?;
        match unsafe {
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                flags,
                2_000_000, // 200 ms device buffer
                0,
                &fmt,
                None,
            )
        } {
            Ok(()) => {
                if i > 0 {
                    log::warn!(
                        "{what}: initialized with fallback stream flags {flags:#x}; \
                         the engine's default conversion may click on non-48 kHz devices"
                    );
                }
                return Ok(client);
            }
            Err(e) => {
                log::warn!("{what} initialize with stream flags {flags:#x} failed: {e}");
                last = format!("{what} initialize: {e}");
            }
        }
    }
    Err(last)
}

fn open_process_loopback(
    mode: AudioMode,
    pid: u32,
    loopback: PROCESS_LOOPBACK_MODE,
) -> std::result::Result<IAudioClient, String> {
    initialize_first(mode, "process-loopback", || {
        activate_process_loopback(pid, loopback)
    })
}

fn activate_process_loopback(
    pid: u32,
    loopback: PROCESS_LOOPBACK_MODE,
) -> std::result::Result<IAudioClient, String> {
    let params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: loopback,
            },
        },
    };
    let blob = BLOB {
        cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
        pBlobData: &params as *const _ as *mut u8,
    };
    // ManuallyDrop is load-bearing (docs/38 F-10): the windows crate gives
    // PROPVARIANT a Drop that runs PropVariantClear, and for VT_BLOB that
    // CoTaskMemFrees pBlobData — which here points at `params` on the
    // STACK. Letting this drop corrupts the heap and kills the process
    // with no unwind and no log line. The blob is borrowed, not owned;
    // nothing needs freeing.
    let prop = std::mem::ManuallyDrop::new(PROPVARIANT {
        Anonymous: windows::Win32::System::Com::StructuredStorage::PROPVARIANT_0 {
            Anonymous: std::mem::ManuallyDrop::new(
                windows::Win32::System::Com::StructuredStorage::PROPVARIANT_0_0 {
                    vt: windows::Win32::System::Variant::VT_BLOB,
                    Anonymous: windows::Win32::System::Com::StructuredStorage::PROPVARIANT_0_0_0 {
                        blob,
                    },
                    ..Default::default()
                },
            ),
        },
    });

    let (tx, rx) = mpsc::channel();
    let handler: IActivateAudioInterfaceCompletionHandler = ActivateHandler {
        tx: std::sync::Mutex::new(Some(tx)),
    }
    .into();

    let op = unsafe {
        windows::Win32::Media::Audio::ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*prop),
            &handler,
        )
    }
    .map_err(|e| format!("process-loopback activation: {e}"))?;

    rx.recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| "process-loopback activation timed out".to_string())?;

    let mut hr = windows::core::HRESULT(0);
    let mut unk: Option<windows::core::IUnknown> = None;
    unsafe {
        op.GetActivateResult(&mut hr, &mut unk)
            .map_err(|e| format!("process-loopback activate result: {e}"))?;
    }
    hr.ok()
        .map_err(|e| format!("process-loopback activation failed: {e}"))?;
    unk.ok_or("activation returned no interface")?
        .cast()
        .map_err(|e| format!("activation interface cast: {e}"))
}

fn open_endpoint_loopback() -> std::result::Result<IAudioClient, String> {
    initialize_first(AudioMode::SystemLoopback, "endpoint loopback", || unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("device enumerator: {e}"))?;
        let device: IMMDevice = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("no default render device: {e}"))?;
        device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("audio client activate: {e}"))
    })
}

/// A running capture: one pump thread polling the capture client, packets
/// out through the callback. Mode 2 re-opens on default-device change.
pub struct LoopbackCapture {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl LoopbackCapture {
    /// `on_packet` runs on the pump thread; `on_error` fires once if the
    /// capture dies (audio subordination: the shell drops audio, video
    /// runs on).
    pub fn start(
        mode: AudioMode,
        on_packet: Box<dyn FnMut(CapturePacket) + Send>,
        on_error: Box<dyn FnOnce(String) + Send>,
    ) -> std::result::Result<Self, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let thread = std::thread::Builder::new()
            .name("wasapi-pump".into())
            .spawn(move || {
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                if let Err(e) = pump(mode, &stop2, on_packet) {
                    on_error(e);
                }
            })
            .map_err(|e| format!("spawn wasapi pump: {e}"))?;
        Ok(Self {
            stop,
            thread: Some(thread),
        })
    }

    pub fn stop(mut self) {
        self.halt();
    }

    fn halt(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for LoopbackCapture {
    fn drop(&mut self) {
        self.halt();
    }
}

fn pump(
    mode: AudioMode,
    stop: &AtomicBool,
    mut on_packet: Box<dyn FnMut(CapturePacket) + Send>,
) -> std::result::Result<(), String> {
    // Device-follow only applies to mode 2 (mode 1 follows the process).
    let device_changed = Arc::new(AtomicBool::new(false));
    // Held until the pump returns, on every path: dropping it unregisters
    // before the callback is released (the enumerator keeps only a raw
    // pointer — see `registration`).
    let mut _watch: Option<Registration<IMMNotificationClient>> = None;
    if mode == AudioMode::SystemLoopback {
        let enumerator: IMMDeviceEnumerator =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
                .map_err(|e| format!("device enumerator: {e}"))?;
        let watch: IMMNotificationClient = DeviceWatch {
            changed: device_changed.clone(),
        }
        .into();
        unsafe {
            enumerator
                .RegisterEndpointNotificationCallback(&watch)
                .map_err(|e| format!("device-change registration: {e}"))?;
        }
        _watch = Some(Registration::new(watch, move |watch| unsafe {
            let _ = enumerator.UnregisterEndpointNotificationCallback(watch);
        }));
    }

    'reopen: loop {
        let client = open_client(mode)?;
        let capture: IAudioCaptureClient =
            unsafe { client.GetService() }.map_err(|e| format!("capture client: {e}"))?;
        unsafe {
            client.Start().map_err(|e| format!("capture start: {e}"))?;
        }
        let mut reopened = true;

        loop {
            if stop.load(Ordering::SeqCst) {
                unsafe {
                    let _ = client.Stop();
                }
                return Ok(());
            }
            if device_changed.swap(false, Ordering::SeqCst) {
                // Mode 2: the default sink moved — capture the new one.
                // The gap is dropped packets, deliberately.
                unsafe {
                    let _ = client.Stop();
                }
                continue 'reopen;
            }

            let buffered = unsafe { client.GetCurrentPadding() }.unwrap_or(0) as usize;
            loop {
                let next = unsafe { capture.GetNextPacketSize() }
                    .map_err(|e| format!("capture next-packet: {e}"))?;
                if next == 0 {
                    break;
                }
                let mut data: *mut u8 = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                let mut qpc = 0u64;
                unsafe {
                    capture
                        .GetBuffer(&mut data, &mut frames, &mut flags, None, Some(&mut qpc))
                        .map_err(|e| format!("capture get-buffer: {e}"))?;
                }
                let n = frames as usize * usize::from(AUDIO_CHANNELS);
                let interleaved = if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                    vec![0f32; n]
                } else {
                    unsafe { std::slice::from_raw_parts(data as *const f32, n) }.to_vec()
                };
                let qpc_ok = flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0 && qpc != 0;
                on_packet(CapturePacket {
                    interleaved,
                    qpc_100ns: qpc_ok.then_some(qpc as i64),
                    buffered_ahead_samples: buffered,
                    reopened: std::mem::take(&mut reopened),
                });
                unsafe {
                    capture
                        .ReleaseBuffer(frames)
                        .map_err(|e| format!("capture release-buffer: {e}"))?;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
}

/// The R25 Decision 6 probe: a short self-contained open+encode trial — no
/// picker, no GPU — before the broadcast goes live. Deliberately does NOT
/// require packets: loopback delivers nothing while the source is silent,
/// and silence is not a failure.
pub fn probe(mode: AudioMode) -> std::result::Result<(), String> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let client = open_client(mode)?;
    unsafe {
        client.Start().map_err(|e| format!("probe start: {e}"))?;
        std::thread::sleep(std::time::Duration::from_millis(50));
        let _ = client.Stop();
    }
    // And the encoder half of the trial.
    let mut enc = crate::opusenc::OpusEncoder::new()?;
    enc.encode(&vec![0f32; crate::opusenc::FRAME_INTERLEAVED_LEN])?;
    Ok(())
}

/// The PIDs that own an audio session on the default render endpoint and
/// have not expired: who is, or has been, playing sound (R97, docs/100
/// D25). One PID per session, so a browser with three tabs playing counts
/// three times.
pub fn playing_pids() -> std::result::Result<Vec<u32>, String> {
    use windows::Win32::Media::Audio::{
        AudioSessionStateExpired, IAudioSessionControl2, IAudioSessionManager2,
    };
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("device enumerator: {e}"))?;
        let device: IMMDevice = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("no default render device: {e}"))?;
        let manager: IAudioSessionManager2 = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("audio session manager: {e}"))?;
        let sessions = manager
            .GetSessionEnumerator()
            .map_err(|e| format!("audio session enumerator: {e}"))?;
        let count = sessions
            .GetCount()
            .map_err(|e| format!("audio session count: {e}"))?;
        let mut pids = Vec::new();
        for i in 0..count {
            let Ok(control) = sessions.GetSession(i) else {
                continue;
            };
            if control
                .GetState()
                .is_ok_and(|s| s == AudioSessionStateExpired)
            {
                continue;
            }
            let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
                continue;
            };
            // The system-sounds session reports PID 0.
            if let Ok(pid) = control2.GetProcessId()
                && pid != 0
            {
                pids.push(pid);
            }
        }
        Ok(pids)
    }
}

/// Every running process: PID, parent PID and executable name, from one
/// Toolhelp snapshot — the table [`crate::browsers::root_of`] walks.
pub fn process_table() -> std::result::Result<crate::browsers::ProcessTable, String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
            .map_err(|e| format!("process snapshot: {e}"))?;
        let mut rows = Vec::new();
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snap, &mut entry).is_ok();
        while more {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            rows.push(crate::browsers::Process {
                pid: entry.th32ProcessID,
                parent: entry.th32ParentProcessID,
                exe: String::from_utf16_lossy(&entry.szExeFile[..len]),
            });
            more = Process32NextW(snap, &mut entry).is_ok();
        }
        let _ = CloseHandle(snap);
        Ok(crate::browsers::table(rows))
    }
}

/// The browser tree a call share's "Everything except the browser" leaves
/// out now (R97, docs/100 D25): the root of the browser holding the most
/// audio sessions, else any running browser's, else `None` (nothing to
/// leave out: system loopback is the same thing then).
pub fn browser_exclusion() -> Option<crate::browsers::Exclusion> {
    let procs = match process_table() {
        Ok(t) => t,
        Err(e) => {
            log::warn!("could not list processes to find the browser: {e}");
            return None;
        }
    };
    let playing = playing_pids().unwrap_or_else(|e| {
        log::warn!("could not list audio sessions to find the browser: {e}");
        Vec::new()
    });
    crate::browsers::choose_exclusion(&playing, &procs)
        .or_else(|| crate::browsers::any_running_browser(&procs))
}
