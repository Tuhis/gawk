//! The live card's room roster.

use super::*;

/// A stable avatar colour index for a name.
pub(super) fn tint_for(name: &str) -> i32 {
    (name.bytes().map(u32::from).sum::<u32>() % 6) as i32
}

pub(super) fn initial_of(name: &str) -> String {
    name.chars()
        .next()
        .map(|c| c.to_uppercase().collect())
        .unwrap_or_else(|| "?".into())
}

/// The in-app roster (docs/60 D9).
pub(super) struct RosterView {
    pub(super) rows: Vec<RoomRow>,
    pub(super) watchers: String,
    pub(super) watcher_initials: Vec<SharedString>,
    pub(super) streaming: i32,
    pub(super) watching: i32,
}

/// Builds the roster: streams first (ours, then live, then away), then a
/// line naming who is only watching. `our_id` is this broadcast's code;
/// `creator` lets the rows offer Remove; `we_paused` names our own away row
/// for what it is (docs/64 D9: a pause keeps the room). `relay` is the
/// room's server, which the watch links name off the default fleet.
pub(super) fn roster_view(
    s: &RoomSummary,
    our_id: &str,
    app_url: &str,
    relay: &str,
    creator: bool,
    we_paused: bool,
) -> RosterView {
    let rank = |a: &gawk_engine::room::RoomAttachmentInfo| {
        if a.broadcast_id == our_id {
            0
        } else if a.live {
            1
        } else {
            2
        }
    };
    let mut streams: Vec<_> = s.attachments.iter().collect();
    streams.sort_by_key(|a| rank(a));
    let rows = streams
        .into_iter()
        .map(|a| {
            let ours = a.broadcast_id == our_id;
            let name = if a.label.trim().is_empty() {
                "Unnamed stream".to_string()
            } else {
                a.label.trim().to_string()
            };
            let detail = if !a.live && ours && we_paused {
                "Paused".to_string()
            } else if !a.live && ours {
                "Away".to_string()
            } else if !a.live {
                "Away · their stream is paused".to_string()
            } else {
                match a.viewer_count {
                    0 => "Streaming".to_string(),
                    1 => "Streaming · 1 watching".to_string(),
                    n => format!("Streaming · {n} watching"),
                }
            };
            let speaking = s
                .people
                .iter()
                .any(|p| p.speaking && p.streaming && p.nickname == a.label);
            RoomRow {
                initial: initial_of(&name).into(),
                tint: tint_for(&name),
                name: name.into(),
                detail: detail.into(),
                you: ours,
                away: !a.live,
                speaking,
                broadcast_id: a.broadcast_id.clone().into(),
                watch_link: if ours {
                    SharedString::new()
                } else {
                    gawk_engine::join_link(app_url, &a.broadcast_id, relay).into()
                },
                removable: creator && !ours,
            }
        })
        .collect();

    let names: Vec<String> = s
        .people
        .iter()
        .filter(|p| !p.streaming && p.id != s.your_id)
        .map(|p| {
            if p.nickname.trim().is_empty() {
                "Someone".to_string()
            } else {
                p.nickname.trim().to_string()
            }
        })
        .collect();
    let watchers = match names.as_slice() {
        [] => String::new(),
        [a] => format!("{a} is watching"),
        [a, b] => format!("{a} and {b} are watching"),
        [a, b, c] => format!("{a}, {b} and {c} are watching"),
        [a, b, c, rest @ ..] => format!("{a}, {b}, {c} and {} more are watching", rest.len()),
    };
    let mut watcher_initials: Vec<SharedString> =
        names.iter().take(3).map(|n| initial_of(n).into()).collect();
    if names.len() > 3 {
        watcher_initials.push(format!("+{}", names.len() - 3).into());
    }
    RosterView {
        rows,
        watchers,
        watcher_initials,
        streaming: s.attachments.len() as i32,
        watching: names.len() as i32,
    }
}

/// Your own line on the room card (docs/73 D3, D4): your stream's row when
/// you stream, else a watching line, titled with the relay's form of your
/// name — and a note when that isn't the name you saved.
pub(super) fn own_line(s: &RoomSummary, rows: &[RoomRow], saved: &str) -> (RoomRow, String) {
    let mut row = rows
        .iter()
        .find(|r| r.you)
        .cloned()
        .unwrap_or_else(|| RoomRow {
            detail: "Watching".into(),
            you: true,
            ..Default::default()
        });
    let relay = s
        .people
        .iter()
        .find(|p| p.id == s.your_id)
        .map(|p| p.nickname.trim().to_string())
        .filter(|n| !n.is_empty());
    let name = relay
        .or_else(|| (!row.broadcast_id.is_empty()).then(|| row.name.to_string()))
        .or_else(|| (!saved.is_empty()).then(|| saved.to_string()))
        .unwrap_or_else(|| "You".into());
    row.initial = initial_of(&name).into();
    row.tint = tint_for(&name);
    let note = name_note(saved, &name);
    row.name = name.into();
    (row, note)
}

/// Why the room's name for you isn't the one you saved: none saved (the
/// relay's `guest-<id>`), or taken (the relay's " (n)" suffix, the name cut
/// to fit it). Blank when they agree, or while a rename is on its way.
pub(super) fn name_note(saved: &str, shown: &str) -> String {
    if saved.is_empty() {
        return "That's what everyone here sees. Set a name:".into();
    }
    let base = shown
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once(" ("))
        .filter(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        .map(|(base, _)| base);
    match base {
        Some(base) if !base.is_empty() && shown != saved && saved.starts_with(base) => {
            format!("Someone here is already {saved}")
        }
        _ => String::new(),
    }
}

/// A gated static room admitted us as a watcher: the app asks for its key
/// in place (docs/60 D8).
pub(super) fn room_needs_key(s: &RoomSummary, attached: bool) -> bool {
    !s.attach_ok && !s.dynamic && !attached
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::shell::test_support::*;

    // D3, D4: your own line carries the relay's form of the name and says
    // why it isn't the one you saved.
    #[test]
    fn your_own_line_explains_a_guest_name_and_a_taken_one() {
        let mut s = room_with_people();
        let rows = roster_view(&s, "K7XQ2M", "x", "", false, false).rows;
        let (you, note) = own_line(&s, &rows, "tuhis");
        assert_eq!(
            (you.name.as_str(), you.detail.as_str(), note.as_str()),
            ("tuhis", "Streaming · 5 watching", "")
        );
        assert_eq!(you.broadcast_id, "K7XQ2M");

        s.people[0].nickname = "tuhis (2)".into();
        let (you, note) = own_line(&s, &rows, "tuhis");
        assert_eq!(you.name, "tuhis (2)");
        assert_eq!(note, "Someone here is already tuhis");

        s.people[0].nickname = "guest-1".into();
        let (you, note) = own_line(&s, &rows, "");
        assert_eq!((you.name.as_str(), you.initial.as_str()), ("guest-1", "G"));
        assert_eq!(note, "That's what everyone here sees. Set a name:");

        // Watching only (a gated room before its key): a line all the same.
        let (you, _) = own_line(&s, &[], "");
        assert_eq!(
            (you.detail.as_str(), you.broadcast_id.as_str()),
            ("Watching", "")
        );
    }

    #[test]
    fn a_name_note_reads_only_the_relays_suffix() {
        assert_eq!(name_note("Juho", "Juho"), "");
        assert_eq!(
            name_note("Juho", "Juho (12)"),
            "Someone here is already Juho"
        );
        assert_eq!(name_note("Juho", "Old name"), "", "a rename on its way");
        assert_eq!(name_note("Juho (x)", "Juho (x)"), "");
        // The relay cuts a long name to fit the suffix.
        let long = "a".repeat(32);
        let shown = format!("{} (2)", "a".repeat(28));
        assert_eq!(
            name_note(&long, &shown),
            format!("Someone here is already {long}")
        );
    }

    // D3, D4: on Live, a guest's own line is the open field; a name shows
    // closed with Rename.
    #[test]
    fn the_live_card_renames_from_your_own_line() {
        let ui = window();
        ui.window().set_size(slint::LogicalSize::new(480.0, 900.0));
        ui.set_live(true);
        ui.set_busy(true);
        ui.set_room_active(true);
        ui.set_room_you(RoomRow {
            name: "guest-4".into(),
            initial: "G".into(),
            detail: "Streaming".into(),
            you: true,
            broadcast_id: "ABC123".into(),
            ..Default::default()
        });
        ui.set_room_you_note("That's what everyone here sees. Set a name:".into());
        ui.show().unwrap();
        settle_ui();
        assert!(shows(&ui, NAME_FIELD), "a guest's line is open");
        assert!(shows(&ui, "guest-4 (you)"));

        ui.set_room_nickname("Juho".into());
        ui.set_room_you_note("".into());
        settle_ui();
        assert!(!shows(&ui, NAME_FIELD));
        assert!(shows(&ui, "Rename your name"));
    }

    fn room_with_people() -> RoomSummary {
        use gawk_engine::room::{RoomAttachmentInfo, RoomPerson};
        let person = |id, nick: &str, streaming, speaking| RoomPerson {
            id,
            nickname: nick.into(),
            kind: 0,
            streaming,
            speaking,
        };
        let stream = |id: &str, label: &str, live, viewers| RoomAttachmentInfo {
            broadcast_id: id.into(),
            label: label.into(),
            live,
            viewer_count: viewers,
        };
        RoomSummary {
            code: "TuhisRoom".into(),
            your_id: 1,
            attach_ok: true,
            attachments: vec![
                stream("AWAY01", "sanna", false, 0),
                stream("MIKA01", "mika", true, 3),
                stream("K7XQ2M", "tuhis", true, 5),
            ],
            people: vec![
                person(1, "tuhis", true, false),
                person(2, "mika", true, true),
                person(3, "sanna", true, false),
                person(4, "jussi", false, false),
                person(5, "ella", false, false),
                person(6, "kai", false, false),
                person(7, "", false, false),
            ],
            participants: 7,
            ..RoomSummary::default()
        }
    }

    #[test]
    fn the_roster_lists_ours_then_live_then_away_and_names_the_watchers() {
        let s = room_with_people();
        let v = roster_view(&s, "K7XQ2M", "https://gawk.ioio.fi", "", false, false);
        let names: Vec<&str> = v.rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, ["tuhis", "mika", "sanna"]);
        assert!(v.rows[0].you && v.rows[0].watch_link.is_empty());
        assert_eq!(v.rows[0].detail, "Streaming · 5 watching");
        assert_eq!(v.rows[1].watch_link, "https://gawk.ioio.fi/#/view/MIKA01");
        assert!(v.rows[1].speaking, "mika's speaking flag reaches the row");
        assert!(v.rows[2].away);
        assert_eq!(v.rows[2].detail, "Away · their stream is paused");
        assert!(v.rows.iter().all(|r| !r.removable), "not the creator");
        assert_eq!((v.streaming, v.watching), (3, 4));
        assert_eq!(v.watchers, "jussi, ella, kai and 1 more are watching");
        let initials: Vec<&str> = v.watcher_initials.iter().map(|i| i.as_str()).collect();
        assert_eq!(initials, ["J", "E", "K", "+1"]);
    }

    // A room on a server other than the default fleet: the watch links
    // name it, or a friend's browser would look the code up on gawk.ioio.fi.
    #[test]
    fn watch_links_name_a_server_other_than_the_default() {
        let s = room_with_people();
        let v = roster_view(
            &s,
            "K7XQ2M",
            "https://gawk.ioio.fi",
            "https://relay.example.com:4433",
            false,
            false,
        );
        assert_eq!(
            v.rows[1].watch_link,
            "https://gawk.ioio.fi/#/view/MIKA01?relay=https%3A%2F%2Frelay.example.com%3A4433"
        );
    }

    #[test]
    fn the_creator_may_remove_every_stream_but_its_own() {
        let s = room_with_people();
        let v = roster_view(&s, "K7XQ2M", "https://gawk.ioio.fi", "", true, false);
        let removable: Vec<bool> = v.rows.iter().map(|r| r.removable).collect();
        assert_eq!(removable, [false, true, true]);
    }

    // docs/64 D9: a pause keeps the room, and our own away row says what
    // it is — not "their stream is paused".
    #[test]
    fn our_row_says_paused_while_we_are() {
        let mut s = room_with_people();
        let ours = s
            .attachments
            .iter_mut()
            .find(|a| a.broadcast_id == "K7XQ2M")
            .unwrap();
        ours.live = false;
        let v = roster_view(&s, "K7XQ2M", "x", "", false, true);
        let row = v.rows.iter().find(|r| r.you).unwrap();
        assert_eq!(row.detail, "Paused");
        let v = roster_view(&s, "K7XQ2M", "x", "", false, false);
        let row = v.rows.iter().find(|r| r.you).unwrap();
        assert_eq!(row.detail, "Away", "a network loss is not a pause");
    }

    #[test]
    fn watcher_lines_read_naturally() {
        let mut s = room_with_people();
        s.people.retain(|p| p.streaming || p.nickname == "jussi");
        assert_eq!(
            roster_view(&s, "K7XQ2M", "x", "", false, false).watchers,
            "jussi is watching"
        );
        s.people.retain(|p| p.streaming);
        let v = roster_view(&s, "K7XQ2M", "x", "", false, false);
        assert_eq!((v.watchers.as_str(), v.watching), ("", 0));
    }

    #[test]
    fn a_gated_static_room_asks_for_its_key() {
        let mut s = room_with_people();
        s.attach_ok = false;
        assert!(room_needs_key(&s, false));
        assert!(!room_needs_key(&s, true), "attached: nothing to ask");
        s.dynamic = true;
        assert!(!room_needs_key(&s, false), "dynamic rooms have no key");
    }
}
