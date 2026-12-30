//! R94 (docs/98 §7 IV3, IV4): the room player's call against a real relay,
//! bridge and fake murmur — `gawk-ios/scripts/call-fixtures.sh`'s stack.
//! Skipped unless `GAWK_IT_CALL_RELAY` names the relay
//! (`https://127.0.0.1:4499`): it needs the whole stack running.
//!
//! - **Voice**: a listen-only join reaches Connected, and the native
//!   Mumble user's tone lights their speaking ring (the frames came through
//!   the bridge, the playout took them).
//! - **Faces**: with faces wanted the room hands over a view ticket, and a
//!   viewer subscribed to the room's camera with it goes live and decodes.
//! - **Peek and calls** (R91 brought to iOS): a peek sees a call room's
//!   people without joining it; a call minted with no broadcast
//!   (`/room/new?call=1`, the relay runs `-room-calls`) is peeked with its
//!   one person, and ending it ends the peek. `GAWK_IT_CALL_PUBLISH_SECRET`
//!   is the relay's `-publish-secret` (CI's is `smoke`).
//! - **Ask to join** (R97 AJ8, docs/100): a call started with Ask to join
//!   peeks as asking with the count only; the app asks, waits, is let in
//!   by the creator, joins with the pass and lands listening; it then lets
//!   a second (web-style) knocker in itself, as anyone in the call may;
//!   only the keeper may switch the setting; a declined knock gets its
//!   cooldown; and Remove takes the app out, after which its pass no
//!   longer joins.

use gawk_core::call::{CameraStatus, VoicePhase, VoiceStatus};
use gawk_core::knock::{KnockEnd, KnockInfo, KnockListener, KnockPhase, RoomKnocker};
use gawk_core::localrelay::LocalRelayOffer;
use gawk_core::peek::{PeekEnd, PeekInfo, PeekListener, RoomPeeker};
use gawk_core::rooms::{
    AskAction, KnockAnswerKind, KnockAnswered, RoomListener, RoomView, RoomWatcher,
};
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
    fn on_knock_answered(&self, _answer: KnockAnswered) {}
    fn on_pass(&self, _pass_hex: String) {}
    fn on_removed(&self) {}
    fn on_ask_refused(&self, _action: AskAction, _gone: bool) {}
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
        false,
        String::new(),
        String::new(),
        String::new(),
        String::new(),
        String::new(),
        false,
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

#[derive(Default)]
struct Looked {
    peeks: Mutex<Vec<PeekInfo>>,
    end: Mutex<Option<PeekEnd>>,
}

impl PeekListener for Looked {
    fn on_peek(&self, peek: PeekInfo) {
        self.peeks.lock().unwrap().push(peek);
    }
    fn on_closed(&self, end: PeekEnd) {
        *self.end.lock().unwrap() = Some(end);
    }
}

/// A call's watcher: its room views and how it ended.
#[derive(Default)]
struct Caller {
    room: Mutex<Option<RoomView>>,
    ended: Mutex<Option<String>>,
}

impl RoomListener for Caller {
    fn on_room(&self, room: RoomView) {
        *self.room.lock().unwrap() = Some(room);
    }
    fn on_reconnecting(&self, _attempt: u32) {}
    fn on_ended(&self, reason: String) {
        *self.ended.lock().unwrap() = Some(reason);
    }
    fn on_local_relay_offer(&self, _offer: LocalRelayOffer) {}
    fn on_voice(&self, _status: VoiceStatus) {}
    fn on_camera_view_ticket(&self, _ticket_hex: String, _fresh: bool) {}
    fn on_camera(&self, _status: CameraStatus) {}
    fn on_knock_answered(&self, _answer: KnockAnswered) {}
    fn on_pass(&self, _pass_hex: String) {}
    fn on_removed(&self) {}
    fn on_ask_refused(&self, _action: AskAction, _gone: bool) {}
}

#[test]
fn a_peek_sees_a_call_and_a_call_is_started_with_no_broadcast() {
    let Ok(relay) = std::env::var("GAWK_IT_CALL_RELAY") else {
        eprintln!("GAWK_IT_CALL_RELAY not set: skipped");
        return;
    };
    let secret = std::env::var("GAWK_IT_CALL_PUBLISH_SECRET").unwrap_or_else(|_| "smoke".into());
    gawk_core::initialize_core();

    // The fixture call: Cam's camera is in it, nobody joined to look.
    let looked = Arc::new(Looked::default());
    let p = RoomPeeker::start(
        relay.clone(),
        "ios-call".into(),
        true,
        looked.clone(),
        Vec::new(),
    );
    until("a peek of the fixture call", 10, || {
        !looked.peeks.lock().unwrap().is_empty()
    });
    let first = looked.peeks.lock().unwrap()[0].clone();
    assert!(first.cameras && first.voice && !first.ended, "{first:?}");
    assert!(first.names.iter().any(|n| n == "Cam"), "{first:?}");
    assert_eq!(first.count as usize, first.names.len());
    p.stop();

    // An unknown code: nothing to be had.
    let nothing = Arc::new(Looked::default());
    let _q = RoomPeeker::start(
        relay.clone(),
        "ZZZZZZ".into(),
        true,
        nothing.clone(),
        Vec::new(),
    );
    until("an unknown code to be unavailable", 10, || {
        nothing.end.lock().unwrap().is_some()
    });
    assert_eq!(*nothing.end.lock().unwrap(), Some(PeekEnd::Unavailable));

    // Start a call: no broadcast, the starter is its creator.
    let caller = Arc::new(Caller::default());
    let w = RoomWatcher::start(
        relay.clone(),
        String::new(),
        "Starter".into(),
        true,
        caller.clone(),
        Vec::new(),
        false,
        true,
        true,
        String::new(),
        secret,
        String::new(),
        String::new(),
        String::new(),
        false,
    );
    until("the minted call", 20, || {
        caller.room.lock().unwrap().is_some() || caller.ended.lock().unwrap().is_some()
    });
    assert_eq!(
        *caller.ended.lock().unwrap(),
        None,
        "the relay refused the call"
    );
    let room = caller.room.lock().unwrap().clone().unwrap();
    assert!(
        room.creator && room.dynamic && room.cameras_capable,
        "{room:?}"
    );
    assert_eq!(
        room.creator_token_hex.len(),
        32,
        "the creator grant rides the view"
    );
    assert!(room.tiles.is_empty(), "no broadcast");

    let call = Arc::new(Looked::default());
    let _c = RoomPeeker::start(
        relay.clone(),
        room.code.clone(),
        true,
        call.clone(),
        Vec::new(),
    );
    until("a peek of the new call", 10, || {
        call.peeks.lock().unwrap().iter().any(|p| p.count == 1)
    });
    let seen = call.peeks.lock().unwrap().last().cloned().unwrap();
    assert_eq!(seen.names, ["Starter"]);
    assert!(seen.cameras);

    w.end_room();
    until("the peek to see the call end", 10, || {
        call.end.lock().unwrap().is_some()
    });
    assert_eq!(*call.end.lock().unwrap(), Some(PeekEnd::Ended));
    assert!(call.peeks.lock().unwrap().last().unwrap().ended);
    w.stop();
}

/// Everything a call member's watcher was told (R97).
#[derive(Default)]
struct Member {
    room: Mutex<Option<RoomView>>,
    voice: Mutex<Vec<VoiceStatus>>,
    ended: Mutex<Option<String>>,
    answered: Mutex<Vec<KnockAnswered>>,
    pass: Mutex<Option<String>>,
    removed: Mutex<bool>,
    refused: Mutex<Vec<(AskAction, bool)>>,
}

impl RoomListener for Member {
    fn on_room(&self, room: RoomView) {
        *self.room.lock().unwrap() = Some(room);
    }
    fn on_reconnecting(&self, _attempt: u32) {}
    fn on_ended(&self, reason: String) {
        *self.ended.lock().unwrap() = Some(reason);
    }
    fn on_local_relay_offer(&self, _offer: LocalRelayOffer) {}
    fn on_voice(&self, status: VoiceStatus) {
        self.voice.lock().unwrap().push(status);
    }
    fn on_camera_view_ticket(&self, _ticket_hex: String, _fresh: bool) {}
    fn on_camera(&self, _status: CameraStatus) {}
    fn on_knock_answered(&self, answer: KnockAnswered) {
        self.answered.lock().unwrap().push(answer);
    }
    fn on_pass(&self, pass_hex: String) {
        *self.pass.lock().unwrap() = Some(pass_hex);
    }
    fn on_removed(&self) {
        *self.removed.lock().unwrap() = true;
    }
    fn on_ask_refused(&self, action: AskAction, gone: bool) {
        self.refused.lock().unwrap().push((action, gone));
    }
}

impl Member {
    fn view(&self) -> Option<RoomView> {
        self.room.lock().unwrap().clone()
    }
}

/// One knock's snapshots and end.
#[derive(Default)]
struct Asker {
    knocks: Mutex<Vec<KnockInfo>>,
    end: Mutex<Option<KnockEnd>>,
}

impl KnockListener for Asker {
    fn on_knock(&self, knock: KnockInfo) {
        self.knocks.lock().unwrap().push(knock);
    }
    fn on_closed(&self, end: KnockEnd) {
        *self.end.lock().unwrap() = Some(end);
    }
}

impl Asker {
    fn last(&self) -> Option<KnockInfo> {
        self.knocks.lock().unwrap().last().cloned()
    }
}

#[allow(clippy::too_many_arguments)]
fn watcher(
    relay: &str,
    code: &str,
    name: &str,
    listener: Arc<Member>,
    mint_call: bool,
    publish_secret: &str,
    pass_hex: &str,
    mint_ask: bool,
) -> Arc<RoomWatcher> {
    RoomWatcher::start(
        relay.into(),
        code.into(),
        name.into(),
        true,
        listener,
        Vec::new(),
        false,
        true,
        mint_call,
        String::new(),
        publish_secret.into(),
        String::new(),
        String::new(),
        pass_hex.into(),
        mint_ask,
    )
}

#[test]
fn the_app_asks_is_let_in_listening_and_lets_a_knocker_in() {
    let Ok(relay) = std::env::var("GAWK_IT_CALL_RELAY") else {
        eprintln!("GAWK_IT_CALL_RELAY not set: skipped");
        return;
    };
    let secret = std::env::var("GAWK_IT_CALL_PUBLISH_SECRET").unwrap_or_else(|_| "smoke".into());
    gawk_core::initialize_core();

    // The creator starts a call that asks; the relay confirms it (D15).
    let host = Arc::new(Member::default());
    let a = watcher(&relay, "", "Aino", host.clone(), true, &secret, "", true);
    until("the call that asks", 20, || {
        host.view()
            .is_some_and(|r| r.ask_capable && r.ask_to_join && r.keeper)
            || host.ended.lock().unwrap().is_some()
    });
    assert_eq!(
        *host.ended.lock().unwrap(),
        None,
        "the relay refused the call"
    );
    let code = host.view().unwrap().code;

    // The lobby's look: it asks, with the count and no names (OD5).
    let looked = Arc::new(Looked::default());
    let p = RoomPeeker::start(
        relay.clone(),
        code.clone(),
        true,
        looked.clone(),
        Vec::new(),
    );
    until("a peek of the call", 10, || {
        !looked.peeks.lock().unwrap().is_empty()
    });
    let seen = looked.peeks.lock().unwrap()[0].clone();
    assert!(seen.asks && seen.cameras && seen.count == 1, "{seen:?}");
    assert!(seen.names.is_empty(), "no names for a stranger: {seen:?}");
    p.stop();

    // The app asks as Mikko and waits; the creator sees them.
    let asker = Arc::new(Asker::default());
    let k = RoomKnocker::start(
        relay.clone(),
        code.clone(),
        "Mikko".into(),
        true,
        asker.clone(),
        Vec::new(),
    );
    until("the knock to wait", 10, || {
        asker
            .last()
            .is_some_and(|k| k.phase == KnockPhase::Waiting && k.answerable)
    });
    until("the creator to see Mikko", 5, || {
        host.view()
            .is_some_and(|r| r.knocks.iter().any(|k| k.nickname == "Mikko"))
    });
    let knock_id = host.view().unwrap().knocks[0].knock_id;
    a.knock_admit(knock_id);
    until("Mikko to be let in", 10, || {
        asker.end.lock().unwrap().is_some()
    });
    assert_eq!(*asker.end.lock().unwrap(), Some(KnockEnd::Answered));
    let admitted = asker.last().unwrap();
    assert_eq!(admitted.phase, KnockPhase::Admitted);
    assert_eq!(admitted.pass_hex.len(), 32, "a 16-byte pass");
    drop(k);
    until("the creator's answer line", 5, || {
        !host.answered.lock().unwrap().is_empty()
    });
    let line = host.answered.lock().unwrap()[0].clone();
    assert_eq!(
        (line.outcome, line.name.as_str(), line.by_you),
        (KnockAnswerKind::LetIn, "Mikko", true)
    );

    // Mikko joins with the pass and lands in the call listening (D17).
    let guest = Arc::new(Member::default());
    let b = watcher(
        &relay,
        &code,
        "Mikko",
        guest.clone(),
        false,
        "",
        &admitted.pass_hex,
        false,
    );
    until("Mikko in the call", 20, || {
        guest.view().is_some() || guest.ended.lock().unwrap().is_some()
    });
    assert_eq!(*guest.ended.lock().unwrap(), None, "the pass was refused");
    let inside = guest.view().unwrap();
    assert!(inside.ask_capable && !inside.creator, "{inside:?}");
    until("Mikko's AskToJoin", 5, || {
        guest.view().is_some_and(|r| r.ask_to_join)
    });
    assert!(!guest.view().unwrap().keeper, "a guest is no keeper (D26)");
    until("Mikko's pass for reloads", 5, || {
        guest.pass.lock().unwrap().is_some()
    });
    if inside.voice_capable {
        b.voice_join(true);
        until("Mikko listening", 30, || {
            guest
                .voice
                .lock()
                .unwrap()
                .last()
                .is_some_and(|s| s.phase == VoicePhase::Connected && s.listen_only)
        });
    }

    // Only a keeper switches the setting (D12).
    b.set_ask_to_join(false);
    until("the switch refused for Mikko", 5, || {
        guest
            .refused
            .lock()
            .unwrap()
            .contains(&(AskAction::SetAskToJoin, false))
    });
    assert!(host.view().unwrap().ask_to_join, "still asking");

    // A web-style knocker asks; Mikko, a guest, lets them in (OD2).
    let web = Arc::new(Asker::default());
    let _w = RoomKnocker::start(
        relay.clone(),
        code.clone(),
        "Sanna".into(),
        true,
        web.clone(),
        Vec::new(),
    );
    until("Mikko to see Sanna", 10, || {
        guest
            .view()
            .is_some_and(|r| r.knocks.iter().any(|k| k.nickname == "Sanna"))
    });
    let sanna = guest.view().unwrap().knocks[0].knock_id;
    b.knock_admit(sanna);
    until("Sanna let in", 10, || web.end.lock().unwrap().is_some());
    assert_eq!(web.last().unwrap().phase, KnockPhase::Admitted);
    // The creator's Let in after Mikko's is Gone: the first answer won.
    a.knock_admit(sanna);
    until("the late answer to be Gone", 5, || {
        host.refused
            .lock()
            .unwrap()
            .contains(&(AskAction::LetIn, true))
    });

    // A third is declined, with the cooldown.
    let third = Arc::new(Asker::default());
    let _t = RoomKnocker::start(
        relay.clone(),
        code.clone(),
        "Pekka".into(),
        true,
        third.clone(),
        Vec::new(),
    );
    until("the creator to see Pekka", 10, || {
        host.view()
            .is_some_and(|r| r.knocks.iter().any(|k| k.nickname == "Pekka"))
    });
    let pekka = host
        .view()
        .unwrap()
        .knocks
        .iter()
        .find(|k| k.nickname == "Pekka")
        .unwrap()
        .knock_id;
    a.knock_decline(pekka);
    until("Pekka declined", 10, || third.end.lock().unwrap().is_some());
    let declined = third.last().unwrap();
    assert_eq!(declined.phase, KnockPhase::Declined);
    assert!(declined.retry_after_secs > 0 && declined.pass_hex.is_empty());

    // The keeper removes Mikko, whose pass then joins no more (D13).
    let mikko_id = inside.your_id;
    a.remove_participant(mikko_id);
    until("Mikko removed", 10, || {
        guest.ended.lock().unwrap().is_some()
    });
    assert!(*guest.removed.lock().unwrap(), "Removed came first");
    let pass = guest.pass.lock().unwrap().clone().unwrap();
    b.stop();
    let again = Arc::new(Member::default());
    let c = watcher(
        &relay,
        &code,
        "Mikko",
        again.clone(),
        false,
        "",
        &pass,
        false,
    );
    until("the revoked pass refused", 20, || {
        again.ended.lock().unwrap().is_some() || again.view().is_some()
    });
    assert!(again.view().is_none(), "a removed person's pass joined");
    c.stop();

    a.end_room();
    a.stop();
}
