//! What both lab senders share: the clock, the log and the trace format,
//! which `analyze.py` reads the same from either.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_ns() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as i64
}

pub type Log = Arc<Mutex<BufWriter<File>>>;

pub fn log_line(log: &Log, line: String) {
    let mut w = log.lock().unwrap();
    let _ = writeln!(w, "{line}");
}

/// `size,flags` per frame, as `ffprobe -show_entries packet=size,flags`
/// prints them; `K` in the flags marks a keyframe.
pub fn load_trace(path: &str) -> Vec<(usize, bool)> {
    let text = std::fs::read_to_string(path).expect("trace");
    text.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let mut it = l.split(',');
            let size: usize = it.next().unwrap().trim().parse().unwrap();
            let flags = it.next().unwrap_or("");
            (size.max(1), flags.contains('K'))
        })
        .collect()
}
