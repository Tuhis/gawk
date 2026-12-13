//! Clocks, the stopped summary and the diagnostics rows.

use super::*;

/// The live clock: "4:07", "1:02:03".
pub(super) fn format_elapsed(secs: u64) -> String {
    let (h, m, s) = (secs / 3600, (secs / 60) % 60, secs % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

/// "42 seconds", "1 minute", "42 minutes", "1 h 12 min".
pub(super) fn format_duration(secs: u64) -> String {
    match secs {
        0..=59 => format!("{secs} second{}", if secs == 1 { "" } else { "s" }),
        60..=3599 => {
            let m = secs / 60;
            format!("{m} minute{}", if m == 1 { "" } else { "s" })
        }
        _ => format!("{} h {} min", secs / 3600, (secs / 60) % 60),
    }
}

/// The summary card's tiles (docs/64 D10): time live, most watching,
/// average upload, what was sent — each a value over what it means.
pub(super) fn summary_rows(
    peak: u32,
    bytes: u64,
    secs: u64,
    height: u32,
    fps: u32,
) -> Vec<StatRow> {
    let tile = |value: String, label: &str| StatRow {
        label: label.into(),
        value: value.into(),
    };
    let avg = if secs == 0 {
        "n/a".to_string()
    } else {
        format!("{:.1} Mbps", bytes as f64 * 8.0 / secs as f64 / 1e6)
    };
    vec![
        tile(format_duration(secs), "live"),
        tile(peak.to_string(), "most watching"),
        tile(avg, "average upload"),
        tile(format!("{height}p{fps}"), "sent"),
    ]
}

/// Session counters merged with what the shell knows that the sender
/// cannot: the rung, the accepted encoder, real capture fps, audio state.
pub(super) fn merged_stats(sh: &Shell) -> gawk_engine::stats::Stats {
    let mut st = sh.session.as_ref().map(|s| s.stats()).unwrap_or_default();
    if sh.session.is_none() {
        // Not live, but the process still holds memory: diagnostics copied
        // from the Ready page say how much (docs/77 D7).
        st.apply_memory(&gawk_engine::memory::snapshot());
    }
    let (w, h, fps, bps) = sh.cfg.resolve_rung();
    st.width = w;
    st.height = h;
    st.fps = fps;
    st.bitrate_bps = bps;
    {
        if let Some(info) = &sh.media_info {
            st.encoder = info.encoder.clone();
            st.capture_path = info.capture_path.clone();
            // The rung reads as what is ACTUALLY encoded (the aspect-fitted
            // dims), not the configured bounding box.
            st.width = info.width;
            st.height = info.height;
            if st.codec.is_empty() {
                st.codec = info.codec.clone();
            }
        }
        if let Some(p) = sh.media() {
            if let Some(f) = p.capture_fps() {
                st.capture_fps_available = true;
                st.capture_fps = f;
            }
            st.audio_state = p.audio_state();
            st.capture_restarts = p.capture_restarts();
            st.share_mode = p.share_mode().unwrap_or_default().to_owned();
            st.audio_app = p.audio_app().unwrap_or_default();
        }
    }
    if st.audio_state.is_empty() {
        st.audio_state = "off".into();
    }
    st
}

/// The bytes the upload line and the summary's average upload count. The
/// sender adds audio (and keyframe-stream) bytes to `bytes_sent` as well
/// as to their own counters, so they are not added again; parity is the one
/// kind it counts only in `parity_bytes_sent`, so it is added. This is the
/// iOS core's `media_bytes` sum.
pub(super) fn upload_bytes(st: &gawk_engine::stats::Stats) -> u64 {
    st.bytes_sent + st.parity_bytes_sent
}

/// The health line's memory clause (docs/77 D7): footprint, heap and GPU in
/// MiB, then each component that reports.
pub(super) fn memory_summary(st: &gawk_engine::stats::Stats) -> String {
    use gawk_engine::memory::mib;
    if !st.mem_available {
        return "n/a".into();
    }
    let mut out = format!(
        "{:.0} MiB (peak {:.0})",
        mib(st.mem_footprint_bytes),
        mib(st.mem_footprint_peak_bytes)
    );
    if st.mem_heap_available {
        out += &format!(", heap {:.0}", mib(st.mem_heap_bytes));
    }
    if st.mem_gpu_available {
        out += &format!(", gpu {:.0}", mib(st.mem_gpu_bytes));
    }
    for (name, v) in [
        ("capture", st.mem_capture_bytes),
        ("encode", st.mem_encode_bytes),
        ("send", st.mem_send_bytes),
        ("preview", st.mem_preview_bytes),
        ("telemetry", st.mem_telemetry_bytes),
    ] {
        if let Some(v) = v {
            out += &format!(", {name} {:.1}", mib(v));
        }
    }
    out
}

pub(super) fn or_dash(s: &str) -> String {
    if s.is_empty() {
        "—".into()
    } else {
        s.to_owned()
    }
}

pub(super) fn percent(part: u64, whole: u64) -> f64 {
    if whole == 0 {
        0.0
    } else {
        part as f64 * 100.0 / whole as f64
    }
}

pub(super) fn audio_line(state: &str, capture_mode: &str) -> String {
    match state {
        "active" => {
            if capture_mode == "app" {
                "App audio".into()
            } else {
                "System audio".into()
            }
        }
        "unavailable" => "No audio — this machine has no usable audio source".into(),
        "error" => "No audio — the encoder produced a stream we could not publish".into(),
        _ => "No audio (turned off)".into(),
    }
}

pub(super) fn stat_rows(
    st: &gawk_engine::stats::Stats,
    loss: &LossMonitor,
    network: Option<NetworkFacts>,
) -> Vec<StatRow> {
    let row = |label: &str, value: String| StatRow {
        label: label.into(),
        value: value.into(),
    };
    let na = || "n/a".to_string();
    let mut rows = base_stat_rows(st, loss, network, &row, &na);
    // Linux only (docs/58 D6, D16): the portal path reports its share mode,
    // and a rebuilt capture is the one place a viewer's freeze is recorded.
    if !st.share_mode.is_empty() {
        rows.insert(
            3,
            row("Capture rebuilds", format!("{}", st.capture_restarts)),
        );
        if !st.audio_app.is_empty() {
            rows.push(row("App audio", st.audio_app.clone()));
        }
    }
    rows
}

pub(super) fn base_stat_rows(
    st: &gawk_engine::stats::Stats,
    loss: &LossMonitor,
    network: Option<NetworkFacts>,
    row: &dyn Fn(&str, String) -> StatRow,
    na: &dyn Fn() -> String,
) -> Vec<StatRow> {
    vec![
        row(
            "Watching",
            if st.viewer_count_available {
                format!("{}", st.viewer_count)
            } else {
                "n/a (relay predates R18)".into()
            },
        ),
        row(
            "Encoder",
            if st.encoder.is_empty() {
                "—".into()
            } else {
                st.encoder.clone()
            },
        ),
        row(
            "Capture path",
            if st.capture_path.is_empty() {
                "—".into()
            } else {
                st.capture_path.clone()
            },
        ),
        row(
            "Codec",
            if st.codec.is_empty() {
                "—".into()
            } else {
                st.codec.clone()
            },
        ),
        row(
            "Rung",
            format!(
                "{}x{}@{} · {:.1} Mbps",
                st.width,
                st.height,
                st.fps,
                f64::from(st.bitrate_bps) / 1e6
            ),
        ),
        row(
            "Capture fps",
            if st.capture_fps_available {
                format!("{:.1}", st.capture_fps)
            } else {
                na()
            },
        ),
        row("Encode fps", format!("{:.1}", st.encoder_fps)),
        row("Sent fps", format!("{:.1}", st.sent_fps)),
        row(
            "Keyframes",
            format!(
                "{} sent · {} failed · {} superseded",
                st.keyframe_streams_sent,
                st.keyframe_streams_failed,
                st.keyframe_streams_superseded
            ),
        ),
        row(
            "Keyframe interval",
            if st.keyframe_interval_available {
                format!("{:.0} ms (target 500)", st.keyframe_interval_ms)
            } else {
                na()
            },
        ),
        row("Dropped at send", format!("{}", st.frames_dropped_at_send)),
        // R73 (docs/75 §6): the technical truth behind the Delivery setting.
        row(
            "Delivery",
            format!(
                "{} requested · {} in use",
                or_dash(&st.uplink_mode_requested),
                or_dash(&st.uplink_mode)
            ),
        ),
        row("Congestion control", or_dash(&st.uplink_congestion)),
        row(
            "Carriers",
            format!(
                "{} opened · {} expired · {} records shed",
                st.uplink_carriers_opened, st.uplink_carriers_expired, st.uplink_records_shed
            ),
        ),
        row(
            "Packets lost",
            if st.uplink_packets_available {
                let (lost, secs) = loss.window_loss();
                format!(
                    "{lost} in the last {secs} s · {} of {} ({:.2} %)",
                    st.uplink_packets_lost,
                    st.uplink_packets_sent,
                    percent(st.uplink_packets_lost, st.uplink_packets_sent)
                )
            } else {
                na()
            },
        ),
        // docs/75 D8: datagrams quinn accepted and dropped from its own
        // send buffer — the loss no packet counter sees.
        row(
            "Dropped in send buffer",
            if st.uplink_packets_available {
                format!("{} datagrams", st.uplink_datagrams_dropped)
            } else {
                na()
            },
        ),
        row(
            "Network",
            match network {
                Some(n) => format!(
                    "{}{}{}",
                    if n.wifi { "Wi-Fi" } else { "not Wi-Fi" },
                    if n.vpn { " (via VPN)" } else { "" },
                    if n.wifi {
                        if n.awdl_up {
                            " · AWDL up"
                        } else {
                            " · AWDL down"
                        }
                    } else {
                        ""
                    }
                ),
                None => na(),
            },
        ),
        row(
            "Datagrams",
            format!(
                "{} · {:.1} MB",
                st.datagrams_sent,
                st.bytes_sent as f64 / 1e6
            ),
        ),
        row(
            "RTT (time-sync)",
            if st.time_sync_available {
                format!("{:.1} ms", st.time_sync_rtt_ms)
            } else {
                na()
            },
        ),
        row("Audio", st.audio_state.clone()),
        row(
            "Audio format",
            if st.audio_codec.is_empty() {
                "—".into()
            } else {
                format!(
                    "{} · {} Hz · {} ch · {:.0} kbps",
                    st.audio_codec,
                    st.audio_sample_rate,
                    st.audio_channels,
                    f64::from(st.audio_bitrate_bps) / 1000.0
                )
            },
        ),
        row(
            "Audio packets",
            format!(
                "{} sent · {} configs · {} dropped · {:.2} MB",
                st.audio_packets_sent,
                st.audio_configs_sent,
                st.audio_packets_dropped,
                st.audio_bytes_sent as f64 / 1e6
            ),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    // RU5 (docs/75 §6): Diagnostics carries the technical truth — the mode
    // asked for and in use, the controller, the carrier counters.
    #[test]
    fn diagnostics_rows_show_the_uplink_delivery() {
        let st = gawk_engine::stats::Stats {
            uplink_mode_requested: "reliable".into(),
            uplink_mode: "datagram".into(),
            uplink_congestion: "cubic".into(),
            uplink_carriers_opened: 4,
            uplink_carriers_expired: 1,
            uplink_records_shed: 9,
            uplink_packets_available: true,
            uplink_datagrams_dropped: 3,
            ..Default::default()
        };
        let rows = stat_rows(&st, &LossMonitor::new(), None);
        let get = |label: &str| {
            rows.iter()
                .find(|r| r.label == label)
                .map(|r| r.value.to_string())
                .unwrap_or_else(|| panic!("no {label} row"))
        };
        assert_eq!(get("Delivery"), "reliable requested · datagram in use");
        assert_eq!(get("Congestion control"), "cubic");
        assert_eq!(get("Carriers"), "4 opened · 1 expired · 9 records shed");
        assert!(rows.iter().any(|r| r.label == "Packets lost"));
        assert_eq!(get("Dropped in send buffer"), "3 datagrams");
    }

    // docs/64 D9–D10: the clock and the summary count time live, not time
    // paused.
    #[test]
    fn time_live_leaves_the_pauses_out() {
        use std::time::Duration;
        let s = |n| Duration::from_secs(n);
        assert_eq!(live_secs(s(600), s(0), None), 600);
        assert_eq!(live_secs(s(600), s(120), None), 480);
        assert_eq!(live_secs(s(600), s(120), Some(s(60))), 420);
        assert_eq!(live_secs(s(10), s(120), None), 0, "never negative");
    }

    #[test]
    fn quality_rows_name_the_size_rate_and_cap() {
        let cfg = Config::default();
        assert_eq!(
            quality_rows(&cfg),
            ("1080p · 60 fps".into(), "up to 12 Mbps".into())
        );
        assert_eq!(
            live_quality_rows(1080, 60, 12_000_000),
            (
                "1080p · 60 fps".into(),
                "H.264 hardware · up to 12 Mbps".into()
            )
        );
    }

    #[test]
    fn clocks_and_the_stopped_summary() {
        assert_eq!(format_elapsed(0), "0:00");
        assert_eq!(format_elapsed(724), "12:04");
        assert_eq!(format_elapsed(3723), "1:02:03");
        assert_eq!(format_duration(1), "1 second");
        assert_eq!(format_duration(42), "42 seconds");
        assert_eq!(format_duration(60), "1 minute");
        assert_eq!(format_duration(42 * 60 + 5), "42 minutes");
        assert_eq!(format_duration(72 * 60), "1 h 12 min");
        // 84 MB over 60 s is 11.2 Mbps.
        let rows = summary_rows(7, 84_000_000, 60, 1080, 60);
        let pairs: Vec<(&str, &str)> = rows
            .iter()
            .map(|r| (r.label.as_str(), r.value.as_str()))
            .collect();
        assert_eq!(
            pairs,
            [
                ("live", "1 minute"),
                ("most watching", "7"),
                ("average upload", "11.2 Mbps"),
                ("sent", "1080p60"),
            ]
        );
        assert_eq!(summary_rows(0, 5, 0, 1, 1)[2].value, "n/a");
    }

    /// `bytes_sent` already holds the audio datagrams (the sender counts
    /// them there and in `audio_bytes_sent`), so the upload line and the
    /// summary's average upload count audio once.
    #[test]
    fn upload_counts_audio_once() {
        // 7.5 MB in all over 60 s: 6.0 MB video (keyframes included) and
        // 0.5 MB audio, both inside `bytes_sent`, plus 1.0 MB of parity,
        // which the sender counts only in `parity_bytes_sent`.
        let st = gawk_engine::stats::Stats {
            bytes_sent: 6_500_000,
            keyframe_bytes_sent: 2_000_000,
            audio_bytes_sent: 500_000,
            parity_bytes_sent: 1_000_000,
            ..Default::default()
        };
        assert_eq!(upload_bytes(&st), 7_500_000);
        // 7.5 MB * 8 / 60 s = 1.0 Mbps: audio once, parity in.
        let rows = summary_rows(1, upload_bytes(&st), 60, 1080, 60);
        assert_eq!(rows[2].value, "1.0 Mbps");
        assert_eq!(fmt_mbps(12_000_000), "12");
    }
}
