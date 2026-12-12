//! MediaCodec encode decisions with the NDK taken out (R96, docs/99 D10):
//! which encoders may run, the configuration cascade and each step's keys,
//! the app-side IDR timer, and the trial gate's verdict. Pure and portable,
//! so each is a host test, as `vt_policy` is for VideoToolbox; `mediacodec`
//! only applies them.
//!
//! The NDK has no codec list, so the app reads `MediaCodecList` (Kotlin)
//! and hands over plain facts ([`EncoderInfo`]); every decision about them
//! is made here (OD8: no Kotlin implementation of encoder policy).

use crate::h264;

/// `MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface`: input arrives on
/// the encoder's (persistent) input surface (D9).
pub const COLOR_FORMAT_SURFACE: i32 = 0x7F00_0789;
/// `MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_*`.
pub const BITRATE_MODE_VBR: i32 = 1;
pub const BITRATE_MODE_CBR: i32 = 2;
/// `MediaCodecInfo.CodecProfileLevel.AVCProfile*`.
pub const AVC_PROFILE_BASELINE: i32 = 0x01;
pub const AVC_PROFILE_HIGH: i32 = 0x08;
pub const AVC_PROFILE_CONSTRAINED_BASELINE: i32 = 0x1_0000;
pub const AVC_PROFILE_CONSTRAINED_HIGH: i32 = 0x8_0000;

/// What `MediaCodecList` says about one `video/avc` encoder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncoderInfo {
    /// `MediaCodecInfo.getName()`, what `AMediaCodec_createCodecByName` takes.
    pub name: String,
    /// `isHardwareAccelerated()`.
    pub hardware: bool,
    /// `isBitrateModeSupported(BITRATE_MODE_CBR)`.
    pub cbr: bool,
    /// The `AVCProfile*` values its profile levels list.
    pub profiles: Vec<i32>,
}

/// The encoders the cascade may try, best first: hardware ones in the
/// list's order (docs/38 §7: no software rung). On an emulator in a debug
/// build (D10's phase E exception) software encoders are accepted after any
/// hardware one, because the emulator has only `c2.android.avc.encoder`.
/// `Err` carries the refusal the app shows.
pub fn candidates(
    list: &[EncoderInfo],
    allow_software: bool,
    app_url: &str,
) -> Result<Vec<EncoderInfo>, String> {
    let mut out: Vec<EncoderInfo> = list.iter().filter(|e| e.hardware).cloned().collect();
    if allow_software {
        out.extend(list.iter().filter(|e| !e.hardware).cloned());
    }
    if out.is_empty() {
        return Err(refusal_message(app_url));
    }
    Ok(out)
}

/// D10's refusal: the desktop's sentence, said of a phone.
pub fn refusal_message(app_url: &str) -> String {
    format!(
        "No hardware H.264 encoder was found, so this device can't broadcast — gawk \
deliberately has no software encoder. You can still watch here, or broadcast from a \
computer's browser at {app_url}."
    )
}

/// One step of the configuration cascade (D10, *provisional* until AN0's
/// V-2 says which steps the acceptance device takes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Step {
    /// `None` leaves the profile to the encoder.
    pub profile: Option<i32>,
    pub cbr: bool,
    /// `latency`, `priority`, `operating-rate`: keys some vendor encoders
    /// refuse to configure with.
    pub low_latency_keys: bool,
    /// `prepend-sps-pps-to-idr-frames`. An encoder may refuse the key
    /// outright (the emulator's `c2.android.avc.encoder` fails configure
    /// with it), and the backend prepends the stored SPS/PPS itself, so
    /// each step is tried with it and then without.
    pub prepend_headers: bool,
}

/// The cascade for one encoder: Constrained High, then Constrained
/// Baseline, then Baseline (each only where the encoder lists it), with
/// CBR where the encoder supports it and the low-latency keys; last, the
/// encoder's defaults at VBR without them. Each is tried with the
/// prepend-headers key and then without it.
pub fn steps(info: &EncoderInfo) -> Vec<Step> {
    let mut base = Vec::new();
    for profile in [
        AVC_PROFILE_CONSTRAINED_HIGH,
        AVC_PROFILE_CONSTRAINED_BASELINE,
        AVC_PROFILE_BASELINE,
    ] {
        if info.profiles.contains(&profile) {
            base.push((Some(profile), info.cbr, true));
        }
    }
    base.push((None, false, false));
    base.into_iter()
        .flat_map(|(profile, cbr, low_latency_keys)| {
            [true, false].map(|prepend_headers| Step {
                profile,
                cbr,
                low_latency_keys,
                prepend_headers,
            })
        })
        .collect()
}

/// The size, rate and bitrate one encoder runs at (docs/67 D8, docs/99
/// D11's rung).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncodeParams {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub peak_bitrate_bps: u32,
}

/// D11's mean: 75 % of the peak, as VideoToolbox's `AverageBitRate`.
pub fn mean_bitrate(peak_bps: u32) -> u32 {
    (peak_bps / 4) * 3
}

/// One `AMediaFormat` entry.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Value {
    I32(i32),
    I64(i64),
    F32(f32),
    Str(&'static str),
}

/// The 500 ms GOP (docs/54 D7), as `i-frame-interval` reads it (a float
/// since API 25).
pub const GOP_SECONDS: f32 = 0.5;

/// A static screen makes no frames; repeating the last one this often keeps
/// a forced IDR from waiting for the next change (D9).
pub const REPEAT_PREVIOUS_FRAME_US: i64 = 100_000;

/// The `AMediaFormat` keys for one step (D10's table).
pub fn format(step: &Step, p: &EncodeParams) -> Vec<(&'static str, Value)> {
    let mean = mean_bitrate(p.peak_bitrate_bps) as i32;
    let mut f = vec![
        ("mime", Value::Str("video/avc")),
        ("width", Value::I32(p.width as i32)),
        ("height", Value::I32(p.height as i32)),
        ("color-format", Value::I32(COLOR_FORMAT_SURFACE)),
        ("frame-rate", Value::I32(p.fps as i32)),
        ("i-frame-interval", Value::F32(GOP_SECONDS)),
        // `capture`'s FpsGate, on a path with no per-frame hook (D9).
        ("max-fps-to-encoder", Value::F32(p.fps as f32)),
        (
            "repeat-previous-frame-after",
            Value::I64(REPEAT_PREVIOUS_FRAME_US),
        ),
        ("max-bframes", Value::I32(0)),
        ("bitrate", Value::I32(mean)),
    ];
    if step.prepend_headers {
        // SPS/PPS before every IDR (docs/38 D10); `mediacodec` prepends the
        // stored ones itself when an encoder ignores or refuses this.
        f.push(("prepend-sps-pps-to-idr-frames", Value::I32(1)));
    }
    if step.cbr {
        f.push(("bitrate-mode", Value::I32(BITRATE_MODE_CBR)));
    } else {
        f.push(("bitrate-mode", Value::I32(BITRATE_MODE_VBR)));
        f.push(("max-bitrate", Value::I32(p.peak_bitrate_bps as i32)));
    }
    if let Some(profile) = step.profile {
        f.push(("profile", Value::I32(profile)));
    }
    if step.low_latency_keys {
        f.push(("latency", Value::I32(1)));
        // Realtime.
        f.push(("priority", Value::I32(0)));
        f.push(("operating-rate", Value::I32(p.fps as i32)));
    }
    f
}

/// D10's app-side IDR timer: vendor encoders treat `i-frame-interval` as a
/// hint, so an IDR is requested whenever 500 ms pass without one. One
/// request per GOP: a request waits for its IDR, or for another 500 ms.
#[derive(Debug, Default)]
pub struct IdrTimer {
    last_idr_us: Option<u64>,
    requested_us: Option<u64>,
}

/// 500 ms, in µs.
pub const GOP_US: u64 = 500_000;

impl IdrTimer {
    pub fn new() -> Self {
        Self::default()
    }

    /// One access unit came out at `pts_us`. Returns whether to request an
    /// IDR now.
    pub fn on_output(&mut self, keyframe: bool, pts_us: u64) -> bool {
        if keyframe {
            self.last_idr_us = Some(pts_us);
            self.requested_us = None;
            return false;
        }
        let Some(last) = self.last_idr_us else {
            // Nothing but deltas so far: the first IDR is late.
            return self.request(pts_us);
        };
        if pts_us.saturating_sub(last) < GOP_US {
            return false;
        }
        self.request(pts_us)
    }

    fn request(&mut self, now: u64) -> bool {
        if self
            .requested_us
            .is_some_and(|at| now.saturating_sub(at) < GOP_US)
        {
            return false;
        }
        self.requested_us = Some(now);
        true
    }
}

/// How long a step may run without any output before it is refused (D10).
pub const TRIAL_TIMEOUT_US: u64 = 1_000_000;

/// The trial gate's verdict on a step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Pending,
    /// The step works; the codec string comes from its first SPS (docs/38
    /// D10).
    Accept {
        codec_string: String,
    },
    Reject(String),
}

/// The trial gate (D10): a step is judged on what it outputs before the
/// code is shown. It is refused if nothing comes out within a second, if
/// its first output isn't an IDR with SPS/PPS (after the stored headers
/// are prepended), or if any output carries a B slice.
#[derive(Debug)]
pub struct Trial {
    started_us: u64,
    outputs: usize,
}

impl Trial {
    pub fn new(started_us: u64) -> Self {
        Self {
            started_us,
            outputs: 0,
        }
    }

    /// One access unit, as it will be sent (headers prepended).
    pub fn on_output(&mut self, au: &[u8]) -> Verdict {
        self.outputs += 1;
        if h264::has_b_slices(au) {
            return Verdict::Reject("B slice in the bitstream (max-bframes not honoured)".into());
        }
        if self.outputs == 1 {
            if !h264::has_idr(au) {
                return Verdict::Reject("first output is not an IDR".into());
            }
            if !h264::has_sps_pps(au) {
                return Verdict::Reject("the first IDR has no SPS/PPS".into());
            }
            return match h264::parse_codec_string(au) {
                Some(codec_string) => Verdict::Accept { codec_string },
                None => Verdict::Reject("no SPS in the first IDR".into()),
            };
        }
        Verdict::Pending
    }

    /// Checked on a timer while nothing came out.
    pub fn on_tick(&self, now_us: u64) -> Verdict {
        if self.outputs == 0 && now_us.saturating_sub(self.started_us) >= TRIAL_TIMEOUT_US {
            return Verdict::Reject("no output within 1 s".into());
        }
        Verdict::Pending
    }
}

/// Whether this build may accept a software encoder: an emulator in a
/// debug build only (D10's phase E exception). `qemu` is the
/// `ro.kernel.qemu` property (or `ro.boot.qemu`), read by the app.
pub fn allow_software(debug_build: bool, qemu: bool) -> bool {
    debug_build && qemu
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enc(name: &str, hardware: bool, cbr: bool, profiles: &[i32]) -> EncoderInfo {
        EncoderInfo {
            name: name.into(),
            hardware,
            cbr,
            profiles: profiles.to_vec(),
        }
    }

    #[test]
    fn hardware_encoders_only_and_software_on_a_debug_emulator() {
        let list = [
            enc("c2.android.avc.encoder", false, true, &[1]),
            enc("c2.qti.avc.encoder", true, true, &[1, 8]),
        ];
        let c = candidates(&list, false, "https://gawk.ioio.fi").unwrap();
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].name, "c2.qti.avc.encoder");
        let c = candidates(&list, true, "https://gawk.ioio.fi").unwrap();
        assert_eq!(
            c.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            ["c2.qti.avc.encoder", "c2.android.avc.encoder"],
            "hardware first"
        );
        let soft = [enc("c2.android.avc.encoder", false, true, &[1])];
        let e = candidates(&soft, false, "https://gawk.ioio.fi").unwrap_err();
        assert!(e.contains("No hardware H.264 encoder"), "{e}");
        assert!(e.contains("https://gawk.ioio.fi"), "{e}");
        assert!(allow_software(true, true));
        assert!(!allow_software(false, true), "never in a release build");
        assert!(!allow_software(true, false), "never on a device");
    }

    #[test]
    fn the_cascade_walks_the_listed_profiles_then_the_defaults() {
        let all = enc(
            "x",
            true,
            true,
            &[
                AVC_PROFILE_BASELINE,
                AVC_PROFILE_HIGH,
                AVC_PROFILE_CONSTRAINED_BASELINE,
                AVC_PROFILE_CONSTRAINED_HIGH,
            ],
        );
        let s = steps(&all);
        assert_eq!(
            s.iter()
                .map(|s| (s.profile, s.prepend_headers))
                .collect::<Vec<_>>(),
            [
                (Some(AVC_PROFILE_CONSTRAINED_HIGH), true),
                (Some(AVC_PROFILE_CONSTRAINED_HIGH), false),
                (Some(AVC_PROFILE_CONSTRAINED_BASELINE), true),
                (Some(AVC_PROFILE_CONSTRAINED_BASELINE), false),
                (Some(AVC_PROFILE_BASELINE), true),
                (Some(AVC_PROFILE_BASELINE), false),
                (None, true),
                (None, false),
            ]
        );
        assert!(s[..6].iter().all(|s| s.cbr && s.low_latency_keys));
        assert_eq!(
            s[7],
            Step {
                profile: None,
                cbr: false,
                low_latency_keys: false,
                prepend_headers: false,
            },
            "the last resort"
        );
        // An encoder without CBR or the constrained profiles.
        let s = steps(&enc("y", true, false, &[AVC_PROFILE_BASELINE]));
        assert_eq!(s.len(), 4);
        assert!(!s[0].cbr);
    }

    fn get<'a>(f: &'a [(&'static str, Value)], key: &str) -> Option<&'a Value> {
        f.iter().find(|(k, _)| *k == key).map(|(_, v)| v)
    }

    #[test]
    fn a_step_s_format_carries_the_d10_invariants() {
        let p = EncodeParams {
            width: 884,
            height: 1920,
            fps: 60,
            peak_bitrate_bps: 8_000_000,
        };
        let cbr = Step {
            profile: Some(AVC_PROFILE_CONSTRAINED_HIGH),
            cbr: true,
            low_latency_keys: true,
            prepend_headers: true,
        };
        let f = format(&cbr, &p);
        assert_eq!(get(&f, "mime"), Some(&Value::Str("video/avc")));
        assert_eq!(get(&f, "width"), Some(&Value::I32(884)));
        assert_eq!(get(&f, "height"), Some(&Value::I32(1920)));
        assert_eq!(
            get(&f, "color-format"),
            Some(&Value::I32(COLOR_FORMAT_SURFACE))
        );
        assert_eq!(get(&f, "i-frame-interval"), Some(&Value::F32(0.5)));
        assert_eq!(get(&f, "max-bframes"), Some(&Value::I32(0)));
        assert_eq!(get(&f, "max-fps-to-encoder"), Some(&Value::F32(60.0)));
        assert_eq!(
            get(&f, "repeat-previous-frame-after"),
            Some(&Value::I64(100_000))
        );
        assert_eq!(
            get(&f, "prepend-sps-pps-to-idr-frames"),
            Some(&Value::I32(1))
        );
        assert_eq!(
            get(&f, "bitrate"),
            Some(&Value::I32(6_000_000)),
            "75 % mean"
        );
        assert_eq!(get(&f, "bitrate-mode"), Some(&Value::I32(BITRATE_MODE_CBR)));
        assert_eq!(get(&f, "max-bitrate"), None);
        assert_eq!(get(&f, "latency"), Some(&Value::I32(1)));
        assert_eq!(get(&f, "priority"), Some(&Value::I32(0)));
        assert_eq!(get(&f, "operating-rate"), Some(&Value::I32(60)));
        assert_eq!(
            get(&f, "profile"),
            Some(&Value::I32(AVC_PROFILE_CONSTRAINED_HIGH))
        );
        // VBR names the peak; the last resort has no latency keys.
        let f = format(
            &Step {
                profile: None,
                cbr: false,
                low_latency_keys: false,
                prepend_headers: false,
            },
            &p,
        );
        assert_eq!(get(&f, "bitrate-mode"), Some(&Value::I32(BITRATE_MODE_VBR)));
        assert_eq!(get(&f, "max-bitrate"), Some(&Value::I32(8_000_000)));
        assert_eq!(get(&f, "latency"), None);
        assert_eq!(get(&f, "profile"), None);
        assert_eq!(get(&f, "prepend-sps-pps-to-idr-frames"), None);
    }

    #[test]
    fn the_idr_timer_asks_once_per_overdue_gop() {
        let mut t = IdrTimer::new();
        assert!(!t.on_output(true, 0));
        assert!(!t.on_output(false, 499_999));
        assert!(t.on_output(false, 500_000), "500 ms without an IDR");
        assert!(!t.on_output(false, 516_000), "asked already");
        assert!(t.on_output(false, 1_000_000), "still none 500 ms later");
        assert!(!t.on_output(true, 1_016_000));
        assert!(!t.on_output(false, 1_100_000));
        // An encoder honouring the GOP is never asked.
        let mut t = IdrTimer::new();
        for i in 0..100u64 {
            assert!(!t.on_output(i % 30 == 0, i * 16_667));
        }
        // Deltas before any IDR: ask at once.
        let mut t = IdrTimer::new();
        assert!(t.on_output(false, 0));
    }

    fn nal(ty: u8, payload: &[u8]) -> Vec<u8> {
        let mut v = vec![0, 0, 0, 1, ty];
        v.extend_from_slice(payload);
        v
    }

    fn idr_with_headers() -> Vec<u8> {
        let mut v = nal(0x67, &[0x42, 0xE0, 0x2A, 0x8D]);
        v.extend(nal(0x68, &[0xCE, 0x38, 0x80]));
        v.extend(nal(0x65, &[0x88, 0x80]));
        v
    }

    #[test]
    fn the_trial_accepts_an_idr_with_headers_and_reads_its_codec() {
        let mut t = Trial::new(0);
        assert_eq!(t.on_tick(999_999), Verdict::Pending);
        assert_eq!(
            t.on_output(&idr_with_headers()),
            Verdict::Accept {
                codec_string: "avc1.42E02A".into()
            }
        );
        assert_eq!(t.on_tick(5_000_000), Verdict::Pending, "it had output");
    }

    #[test]
    fn the_trial_refuses_silence_a_delta_first_bare_idrs_and_b_slices() {
        assert!(matches!(
            Trial::new(0).on_tick(1_000_000),
            Verdict::Reject(_)
        ));
        let p_slice = nal(0x41, &[0xC0, 0x80]);
        assert!(matches!(
            Trial::new(0).on_output(&p_slice),
            Verdict::Reject(_)
        ));
        let bare_idr = nal(0x65, &[0x88, 0x80]);
        assert!(matches!(
            Trial::new(0).on_output(&bare_idr),
            Verdict::Reject(_)
        ));
        let mut t = Trial::new(0);
        t.on_output(&idr_with_headers());
        let b_slice = nal(0x41, &[0xA0, 0x80]);
        assert!(matches!(t.on_output(&b_slice), Verdict::Reject(_)));
    }
}
