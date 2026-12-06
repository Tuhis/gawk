//! R91 (docs/95 §7 IV3, IV4): the room player's call against a real relay,
//! bridge and fake murmur — `gawk-ios/scripts/call-fixtures.sh`'s stack.
//! Skipped unless `GAWK_IT_CALL_RELAY` names the relay
//! (`https://127.0.0.1:4499`): it needs the whole stack running.
//!
//! - **Voice**: a listen-only join reaches Connected, and the native
//!   Mumble user's tone lights their speaking ring (the frames came through
//!   the bridge, the playout took them).
//! - **Faces**: with faces wanted the room hands over a view ticket, and a
//!   viewer subscribed to the room's camera with it goes live and decodes.

use gawk_core::call::{CameraStatus, VoicePhase, VoiceStatus};
use gawk_core::localrelay::LocalRelayOffer;
use gawk_core::rooms::{RoomListener, RoomView, RoomWatcher};
use gawk_core::viewer::{
    H264Sample, Nv12Frame, PcmBlock, Preset, Viewer, ViewerListener, ViewerOptions, ViewerStats,
    ViewerStatus,
};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Heard {
    room: Mutex<Option<RoomView>>,
    voice: Mutex<Vec<VoiceStatus>>,
    ticket: Mutex<Option<String>>,
}

impl RoomListener for Heard {
    fn on_room(&self, room: RoomView) {
        *self.room.lock().unwrap() = Some(room);
    }
    fn on_reconnecting(&self, _attempt: u32) {}
    fn on_ended(&self, reason: String) {
        panic!("the room ended: {reason}");
    }
    fn on_local_relay_offer(&self, _offer: LocalRelayOffer) {}
    fn on_voice(&self, status: VoiceStatus) {
        self.voice.lock().unwrap().push(status);
    }
    fn on_camera_view_ticket(&self, ticket_hex: String, _fresh: bool) {
        *self.ticket.lock().unwrap() = Some(ticket_hex);
    }
    fn on_camera(&self, _status: CameraStatus) {}
}

#[derive(Default)]
struct Face {
    live: Mutex<bool>,
    frames: Mutex<u32>,
}

impl ViewerListener for Face {
    fn on_status(&self, status: ViewerStatus) {
        if status == ViewerStatus::Live {
            *self.live.lock().unwrap() = true;
        }
    }
    fn on_h264(&self, _sample: H264Sample) {
        *self.frames.lock().unwrap() += 1;
    }
    fn on_nv12(&self, _frame: Nv12Frame) {
        *self.frames.lock().unwrap() += 1;
    }
    fn on_audio(&self, _pcm: PcmBlock) {}
    fn on_flush(&self) {}
    fn on_unsupported_codec(&self, codec: String) {
        panic!("unsupported codec {codec}");
    }
    fn on_stats(&self, _stats: ViewerStats) {}
}

fn until(what: &str, secs: u64, mut f: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while !f() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn the_room_player_joins_voice_hears_the_room_and_sees_its_camera() {
    let Ok(relay) = std::env::var("GAWK_IT_CALL_RELAY") else {
        eprintln!("GAWK_IT_CALL_RELAY not set: skipped");
        return;
    };
    gawk_core::initialize_core();
    let heard = Arc::new(Heard::default());
    let w = RoomWatcher::start(
        relay.clone(),
        "ios-call".into(),
        "Tester".into(),
        true,
        heard.clone(),
        Vec::new(),
        false,
        true,
    );
    until("the room with voice and cameras", 20, || {
        heard.room.lock().unwrap().as_ref().is_some_and(|r| {
            r.voice_capable && r.cameras_capable && r.voice_available && !r.cameras.is_empty()
        })
    });
    let room = heard.room.lock().unwrap().clone().unwrap();
    let mika = room
        .voice
        .iter()
        .find(|m| m.name == "Mika")
        .expect("Mika in voice");
    assert!(mika.native, "a native Mumble user");

    // Voice, listen only. The render thread pulls the playout as the app's
    // source node does.
    w.voice_join(true);
    let pulling = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let pump = {
        let (w, pulling) = (w.clone(), pulling.clone());
        std::thread::spawn(move || {
            let mut energy = 0f64;
            while pulling.load(std::sync::atomic::Ordering::Relaxed) {
                let s = w.voice_render(480);
                energy += s.iter().map(|x| f64::from(x * x)).sum::<f64>();
                std::thread::sleep(Duration::from_millis(10));
            }
            energy
        })
    };
    until("voice to connect", 30, || {
        heard
            .voice
            .lock()
            .unwrap()
            .last()
            .is_some_and(|s| s.phase == VoicePhase::Connected)
    });
    until("Mika's speaking ring", 20, || {
        w.voice_speaking().contains(&mika.session)
    });
    std::thread::sleep(Duration::from_secs(1));
    pulling.store(false, std::sync::atomic::Ordering::Relaxed);
    let energy = pump.join().unwrap();
    assert!(energy > 1.0, "Mika's tone played (energy {energy})");
    assert!(!w.voice_sending(), "listen only never sends");

    // Faces: a view ticket, and the camera live on a viewer with it.
    w.camera_set_faces_wanted(true);
    until("a view ticket", 20, || {
        heard.ticket.lock().unwrap().is_some()
    });
    let ticket = heard.ticket.lock().unwrap().clone().unwrap();
    let face = Arc::new(Face::default());
    let viewer = Viewer::start(
        ViewerOptions {
            relay_url: relay,
            broadcast_id: room.cameras[0].broadcast_id.clone(),
            preset: Preset::LowestLatency,
            insecure: true,
            cert_hashes: Vec::new(),
            follow_offers: false,
            camera_ticket: ticket,
        },
        face.clone(),
    );
    until("the face to go live", 20, || *face.live.lock().unwrap());
    until("the face's frames", 20, || {
        *face.frames.lock().unwrap() > 10
    });
    viewer.stop();

    w.voice_leave();
    until("voice to end", 10, || {
        heard
            .voice
            .lock()
            .unwrap()
            .last()
            .is_some_and(|s| s.phase == VoicePhase::Idle)
    });

    // Talking (`GAWK_IT_CALL_MIKA_OUT`: Mika's report file): join with the
    // microphone, speak a tone, and the native user hears Tester.
    if let Ok(report) = std::env::var("GAWK_IT_CALL_MIKA_OUT") {
        w.voice_join(false);
        until("voice to connect again", 30, || {
            heard
                .voice
                .lock()
                .unwrap()
                .last()
                .is_some_and(|s| s.phase == VoicePhase::Connected && !s.listen_only)
        });
        let tone: Vec<f32> = (0..480 * 100)
            .map(|i| (i as f32 * 300.0 * std::f32::consts::TAU / 48_000.0).sin() * 0.3)
            .collect();
        for block in tone.chunks(480) {
            w.voice_push_mic(block.to_vec());
            std::thread::sleep(Duration::from_millis(10));
        }
        until("Mika to hear Tester", 10, || {
            std::fs::read_to_string(&report)
                .ok()
                .and_then(|s| s.lines().last().map(str::to_owned))
                // The relay may number a repeated nickname ("Tester (2)").
                .is_some_and(|l| l.contains("\"received\":{\"Tester"))
        });
        w.voice_leave();
    }
    w.stop();
}
