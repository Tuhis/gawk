import Foundation
import Synchronization

/// A person report whose room started again (a new snapshot) after its
/// sheet opened: the participant ID may now be someone else's (#1158).
struct RoomChangedSinceOpened: Error {}

/// The snapshot the room player shows now, readable where a report is sent
/// (off the main actor).
final class CurrentSnapshot: Sendable {
    private let id = Mutex<UInt64>(0)
    func set(_ value: UInt64) { id.withLock { $0 = value } }
    var value: UInt64 { id.withLock { $0 } }
}

/// Report and Block in a room (R100, docs/103 §5.4, §5.6): the sheets'
/// requests for a stream, a person or a native Mumble user, built once for
/// the tiles, the faces and People.
extension RoomPlayerModel {
    func reportRequest(stream tile: RoomTile, safety: Safety) -> ReportRequest {
        ReportRequest(
            subject: .stream, relay: server, send: reportSender(.stream(broadcastId: tile.broadcastId)),
            block: blockRequest(stream: tile, safety: safety))
    }

    func blockRequest(stream tile: RoomTile, safety: Safety) -> BlockRequest {
        let (server, code) = (server, room?.code ?? self.code)
        return BlockRequest(relay: server, nickname: tile.label) {
            safety.blockStream(relay: server, broadcastId: tile.broadcastId, label: tile.label, roomCode: code)
        }
    }

    /// A person (their stream, camera, voice and nickname together, OD5),
    /// or a native Mumble user by roster session.
    func reportRequest(person p: CallPerson, safety: Safety) -> ReportRequest? {
        if p.native, let session = p.session {
            return ReportRequest(
                subject: .voiceUser(name: p.name), relay: server,
                send: reportSender(.voiceUser(session: session, name: p.name)),
                block: blockRequest(person: p, safety: safety))
        }
        guard let id = p.participantId else { return nil }
        return reportRequest(participant: id, name: p.name, safety: safety)
    }

    func reportRequest(participant id: UInt16, name: String, safety: Safety) -> ReportRequest {
        // The relay names whoever has the ID when the report lands. After a
        // new snapshot (a reconnect, the room on another pod) that may be
        // someone else, so send nothing and the sheet shows it couldn't be
        // sent (#1158). A rename keeps the snapshot, so it still sends.
        let opened = rawRoom?.snapshotId ?? 0
        let now = currentSnapshot
        let send = reportSender(.person(participantId: id))
        return ReportRequest(
            subject: .person(nickname: name), relay: server,
            send: { category, note in
                guard opened != 0, now.value == opened else { throw RoomChangedSinceOpened() }
                try send(category, note)
            },
            block: blockRequest(participant: id, name: name, safety: safety))
    }

    func blockRequest(person p: CallPerson, safety: Safety) -> BlockRequest? {
        if p.native, let session = p.session {
            let (server, code) = (server, room?.code ?? self.code)
            return BlockRequest(relay: server, nickname: p.name) {
                safety.blockVoiceUser(relay: server, roomCode: code, session: session, name: p.name)
            }
        }
        guard let id = p.participantId else { return nil }
        return blockRequest(participant: id, name: p.name, safety: safety)
    }

    func blockRequest(participant id: UInt16, name: String, safety: Safety) -> BlockRequest {
        let server = server
        let opened = rawRoom
        return BlockRequest(relay: server, nickname: name) { [weak self] in
            // The roster as the relay sent it, so the block takes their
            // stream and camera IDs too: the current one while it is the
            // same snapshot as when the sheet opened (a rename since is
            // still them), else the one the sheet opened with. After a new
            // snapshot (a reconnect, the room on another pod) the ID may be
            // someone else's (review of #1114).
            // Someone who left meanwhile is gone from the current roster
            // (leaving starts no new snapshot), so then it's the opening one
            // too, or the block would save no nickname and no streams.
            let now = self?.rawRoom
            let same = now != nil && opened != nil && now?.snapshotId == opened?.snapshotId && opened?.snapshotId != 0
            let present = now?.people.contains { $0.id == id } ?? false
            guard let raw = same && present ? now : (opened ?? now) else { return }
            safety.blockPerson(relay: server, room: raw, participantId: id)
        }
    }

    /// The collapsed "Blocked person" row's Unblock.
    func unblock(participant id: UInt16, safety: Safety) {
        guard let raw = rawRoom, let b = safety.block(for: id, relay: server, room: raw) else { return }
        safety.unblock(b.id)
    }

    /// The people People shows collapsed: blocked participants still in
    /// the room.
    var blockedHere: [UInt16] {
        let present = Set(rawRoom?.people.map(\.id) ?? [])
        return blocks.people.filter { present.contains($0) && $0 != room?.yourId }
    }
}
