import AVFoundation
import Foundation
import Observation

/// One person in the call (docs/98 D12): everyone in voice — gawk users and
/// native Mumble users — and everyone with a camera on.
struct CallPerson: Identifiable, Equatable {
    /// "p<participant>" for a room participant, "m<session>" for a native
    /// Mumble user.
    let id: String
    let name: String
    let participantId: UInt16?
    /// Their Mumble session, while in voice.
    let session: UInt32?
    /// Their camera's broadcast, while it is on.
    let camera: String?
    let isYou: Bool
    let native: Bool
    let muted: Bool
    let deafened: Bool
    /// They own one of the room's streams.
    let streaming: Bool
    /// docs/95 OD15: they joined voice listening (never a native user).
    var listening = false
    /// The stream they share, whose top right carries their face (OD19).
    var stream: String?
}

/// docs/95 D8: with two or more screens, all of them or one big.
enum ScreensChoice: String {
    case all, one
}

enum TalkModeChoice: String, CaseIterable {
    case voiceActivity = "Voice activity"
    case pushToTalk = "Push to talk"
}

enum FaceState: Equatable {
    case connecting, live, unavailable
}

/// The call in a room (docs/98 §3.4): voice, this participant's camera, and
/// the faces of everyone else's. Owned by the room player's model, which
/// forwards the core's call callbacks here.
@MainActor
@Observable
final class CallModel {
    /// docs/98 D12: at most four camera pictures at once; the rest initials.
    static let visibleFaces = 4

    private(set) var voice = VoiceStatus(
        phase: .idle, message: "", listenOnly: false, muted: false, deafened: false,
        serverMute: false, serverDeaf: false, suppressed: false, session: 0)
    private(set) var camera = CameraStatus(phase: .off, message: "")
    /// Mumble sessions speaking now, and whether you are being sent.
    private(set) var speaking: Set<UInt32> = []
    private(set) var sending = false
    /// A local failure the core never saw (the microphone or the camera
    /// refused).
    private(set) var localError: String?
    private(set) var faceEngines: [String: PlayerEngine] = [:]
    private(set) var faceStates: [String: FaceState] = [:]
    /// The join sheet (docs/98 D13): rooms with voice and no cameras.
    var showJoin = false
    /// docs/95 D6: voice was joined (listening) for this room join, once.
    private(set) var autoJoined = false
    /// docs/95 §5.4: "You're listening…" stands until the first Unmute
    /// that worked on this device.
    private(set) var unmutedOnce: Bool
    /// An Unmute is restarting voice with the microphone (D7): the old
    /// session's end is not the call's.
    @ObservationIgnored private var rejoining = false
    /// The face whose volume is open (docs/95 FaceMenu).
    var volumeFor: CallPerson?
    /// R100 (docs/103 D18): participants this device blocked. They are on
    /// no stage and in no face; People shows them collapsed.
    var hiddenPeople: Set<UInt16> = []
    /// R100: a face's menu. Set by the room player; Report only where the
    /// session offers it (D19).
    @ObservationIgnored var reportPerson: ((CallPerson) -> Void)?
    @ObservationIgnored var blockPerson: ((CallPerson) -> Void)?
    var reportOffered = false
    /// Hold to talk is held: the chrome stays up until it is let go.
    private(set) var talkHeld = false
    /// The camera in use: the self view mirrors only the front one (D11).
    /// Kept here, on the main actor, so the view observes a switch.
    private(set) var cameraPosition: AVCaptureDevice.Position = .front
    /// Volumes by Mumble name (D14), as stored; observed so a row's label
    /// follows its slider.
    private var volumes: [String: Double] = [:]
    /// docs/95 D8: All screens or One big, remembered.
    var screens: ScreensChoice {
        didSet { defaults.set(screens.rawValue, forKey: "gawk.call.screens") }
    }

    var talkMode: TalkModeChoice {
        didSet {
            defaults.set(talkMode.rawValue, forKey: "gawk.voice.talkMode")
            applyMode()
        }
    }
    var threshold: Float {
        didSet {
            defaults.set(threshold, forKey: "gawk.voice.threshold")
            applyMode()
        }
    }
    /// Mirror my view (docs/93 §4.4): the self view only, never the sent picture.
    var mirror: Bool {
        didSet { defaults.set(mirror, forKey: "gawk.camera.mirror") }
    }
    /// The join sheet's camera toggle: off the first time, then as last used.
    var joinWithCamera: Bool {
        didSet { defaults.set(joinWithCamera, forKey: "gawk.camera.joinOn") }
    }

    @ObservationIgnored private let defaults = UserDefaults.standard
    @ObservationIgnored private(set) var watcher: RoomWatcher?
    @ObservationIgnored private var audio: CallAudio?
    @ObservationIgnored private(set) var capture: CameraCapture?
    @ObservationIgnored private var poll: Task<Void, Never>?
    @ObservationIgnored private var viewTicket: String?
    /// The faces on screen, kept for when the ticket they wait on arrives.
    @ObservationIgnored private var wantedFaces: Set<String> = []
    /// The voice roster last seen, and the gain last sent for each session
    /// in it. The core keeps one playout, and its gains, for the watcher's
    /// life; a session not in this map has an unknown gain, so it is sent,
    /// and a session that leaves the roster is forgotten, because Mumble
    /// gives its ID to the next person (docs/98 D14).
    @ObservationIgnored private var voiceMembers: [VoiceMember] = []
    @ObservationIgnored private var gainsApplied: [UInt32: Double] = [:]
    /// Where a gain goes; the watcher unless a test listens.
    @ObservationIgnored var applyGain: ((_ session: UInt32, _ gain: Float) -> Void)?
    /// Builds a face's viewer options from its broadcast and ticket.
    @ObservationIgnored var faceOptions: ((_ id: String, _ ticket: String) -> ViewerOptions)?

    init() {
        talkMode = TalkModeChoice(rawValue: UserDefaults.standard.string(forKey: "gawk.voice.talkMode") ?? "")
            ?? .voiceActivity
        let t = UserDefaults.standard.object(forKey: "gawk.voice.threshold") as? Float
        threshold = t ?? -45
        mirror = UserDefaults.standard.object(forKey: "gawk.camera.mirror") as? Bool ?? true
        joinWithCamera = UserDefaults.standard.bool(forKey: "gawk.camera.joinOn")
        unmutedOnce = UserDefaults.standard.bool(forKey: "gawk.call.unmutedOnce")
        screens = ScreensChoice(rawValue: UserDefaults.standard.string(forKey: "gawk.call.screens") ?? "") ?? .all
    }

    /// docs/95 D7: the microphone was on when this device last left a call.
    var micRemembered: Bool {
        get { defaults.bool(forKey: "gawk.call.mic") }
        set { defaults.set(newValue, forKey: "gawk.call.mic") }
    }

    /// The next join starts with the microphone: it was on last time and
    /// iOS already allows it (no prompt on the way in).
    var joinsWithMicrophone: Bool { Self.wouldJoinWithMicrophone }

    static var wouldJoinWithMicrophone: Bool {
        UserDefaults.standard.bool(forKey: "gawk.call.mic") && AVAudioApplication.shared.recordPermission == .granted
    }

    func attach(_ watcher: RoomWatcher?) {
        if watcher !== self.watcher {
            // Audio and the camera push to the watcher they were built
            // with; a new room session needs new ones.
            dropDevices()
        }
        self.watcher = watcher
        applyMode()
    }

    var inVoice: Bool {
        switch voice.phase {
        case .joining, .connecting, .connected, .reconnecting: true
        default: false
        }
    }

    var cameraOn: Bool { camera.phase == .on || camera.phase == .starting }

    /// The line over the call bar: progress, a failure, or nothing.
    /// `call`: a room with cameras, where joining listens (docs/95 §5.4).
    func statusLine(call: Bool) -> String? {
        if let localError { return localError }
        switch voice.phase {
        case .joining: return "Joining voice…"
        case .reconnecting: return "Reconnecting voice…"
        case .connecting: return "Connecting to Mumble…"
        case .failed: return voice.message.isEmpty ? "Voice is unavailable right now." : voice.message
        case .removed: return voice.message
        default: break
        }
        if voice.serverDeaf { return "A Mumble admin deafened you." }
        if voice.serverMute { return "A Mumble admin muted you." }
        if voice.suppressed { return "You can’t speak in this Mumble channel." }
        if camera.phase == .failed || camera.phase == .moderated { return camera.message }
        if call, voice.phase == .connected, voice.listenOnly, !unmutedOnce { return CallCopy.listeningLine }
        return nil
    }

    // MARK: The call (docs/95 D6, D7)

    /// docs/95 D6: in a room with cameras and voice, joining the room joins
    /// voice, listening (or with the microphone, D7), once per room join.
    func roomChanged(_ room: RoomView) {
        voiceMembers = room.voice
        applyVolumes()
        guard room.camerasCapable, room.voiceCapable, room.voiceAvailable, !autoJoined, watcher != nil else { return }
        guard voice.phase == .idle else { return }
        autoJoined = true
        Task { await join(listenOnly: !joinsWithMicrophone, withCamera: false, quiet: true) }
    }

    /// Unmute from listening (D7): the microphone first, with the
    /// listening session still playing; then voice again with it, unmuted.
    /// A refusal leaves the listening session as it was.
    func unmute() async {
        localError = nil
        guard let watcher else { return }
        guard await CallAudio.requestMicrophone() else {
            localError = CallCopy.micRefused
            return
        }
        let next = CallAudio(watcher: watcher)
        rejoining = true
        audio?.stop()
        do {
            try next.start(microphone: true)
        } catch {
            rejoining = false
            next.stop()
            localError = CallCopy.micBusy
            // Back to listening as it was.
            try? audio?.start(microphone: false)
            return
        }
        audio = next
        applyMode()
        watcher.voiceLeave()
        setTalking(false)
        watcher.voiceJoin(listenOnly: false)
        startPolling()
        micRemembered = true
        if !unmutedOnce {
            unmutedOnce = true
            defaults.set(true, forKey: "gawk.call.unmutedOnce")
        }
    }

    // MARK: Voice

    /// Join voice, or Listen only (never opens the microphone). The
    /// microphone is asked for first: a prompt can outlast the ticket.
    func join(listenOnly: Bool, withCamera: Bool, quiet: Bool = false) async {
        localError = nil
        guard let watcher else { return }
        var listenOnly = listenOnly
        if !listenOnly {
            if !(await CallAudio.requestMicrophone()) {
                if quiet {
                    // The remembered microphone went: listen instead.
                    listenOnly = true
                    micRemembered = false
                } else {
                    localError =
                        "Couldn’t use the microphone. Allow microphone access for gawk in Settings, then try again."
                    return
                }
            }
        }
        // A fresh engine each join: one left from an Unmute has voice
        // processing on its input, which records even when listening.
        audio?.stop()
        audio = CallAudio(watcher: watcher)
        do {
            try audio?.start(microphone: !listenOnly)
        } catch {
            localError = "Couldn’t use the microphone. Another app may be using it."
            audio?.stop()
            return
        }
        applyMode()
        setTalking(false)
        watcher.voiceJoin(listenOnly: listenOnly)
        startPolling()
        if withCamera { await setCamera(true) }
    }

    func leave() {
        watcher?.voiceLeave()
        stopAudio()
    }

    func toggleMute() {
        let muted = !voice.muted
        watcher?.voiceSetMuted(muted: muted)
        // D7: the state the next call starts in.
        micRemembered = !muted
    }

    func toggleDeafen() { watcher?.voiceSetDeafened(deafened: !voice.deafened) }

    /// Push to talk: the button is held.
    func setTalking(_ held: Bool) {
        talkHeld = held
        watcher?.voiceSetTalking(held: held)
    }

    func volume(of name: String) -> Double {
        volumes[name] ?? defaults.object(forKey: "gawk.voice.volume.\(name)") as? Double ?? 1
    }

    /// Someone's volume, by their Mumble name when they are in voice: the
    /// room nickname can change after joining, the Mumble name doesn't.
    func volume(session: UInt32?, name: String) -> Double {
        volume(of: mumbleName(session: session, fallback: name))
    }

    private func mumbleName(session: UInt32?, fallback: String) -> String {
        guard let session else { return fallback }
        return voiceMembers.first { $0.session == session }?.name ?? fallback
    }

    /// A person's volume, 0–2, kept per Mumble name (the web's rule).
    func setVolume(_ gain: Double, session: UInt32, name: String) {
        let key = mumbleName(session: session, fallback: name)
        defaults.set(gain, forKey: "gawk.voice.volume.\(key)")
        volumes[key] = gain
        gainsApplied[session] = gain
        send(gain: gain, to: session)
    }

    private func send(gain: Double, to session: UInt32) {
        if let applyGain {
            applyGain(session, Float(gain))
        } else {
            watcher?.voiceSetVolume(session: session, gain: Float(gain))
        }
    }

    /// Gives each person in voice the volume remembered for their name.
    private func applyVolumes() {
        let present = Set(voiceMembers.map(\.session))
        gainsApplied = gainsApplied.filter { present.contains($0.key) }
        guard voice.phase == .connected else { return }
        for m in voiceMembers where m.session != voice.session {
            let gain = volume(of: m.name)
            guard gainsApplied[m.session] != gain else { continue }
            gainsApplied[m.session] = gain
            send(gain: gain, to: m.session)
        }
    }

    private func applyMode() {
        watcher?.voiceSetMode(pushToTalk: talkMode == .pushToTalk, thresholdDb: threshold)
    }

    private func startPolling() {
        guard poll == nil else { return }
        poll = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(100))
                guard let self, let w = self.watcher else { return }
                let now = Set(w.voiceSpeaking())
                if now != self.speaking { self.speaking = now }
                let s = w.voiceSending()
                if s != self.sending { self.sending = s }
            }
        }
    }

    private func stopAudio() {
        // A Hold to talk press whose view went away (voice failed, Leave
        // with another finger) never says it ended: let it go here, or the
        // next join transmits from its first block.
        setTalking(false)
        poll?.cancel()
        poll = nil
        speaking = []
        sending = false
        audio?.stop()
    }

    func voiceChanged(_ status: VoiceStatus) {
        if rejoining {
            // D7's restart: the listening session's end is not the call's,
            // and the bar keeps its place until the new one reports.
            if status.phase == .idle { return }
            rejoining = false
        }
        let was = inVoice
        voice = status
        applyVolumes()
        if was && !inVoice { stopAudio() }
        if status.phase == .connected { localError = nil }
    }

    // MARK: Camera

    /// The camera button. The camera opens before the core asks for a
    /// ticket (docs/93 §5.3).
    func setCamera(_ on: Bool) async {
        localError = nil
        guard let watcher else { return }
        if on {
            guard await CameraCapture.requestAccess() else {
                localError = "Couldn’t use the camera. Allow camera access for gawk in Settings, then try again."
                return
            }
            if capture == nil { capture = CameraCapture(watcher: watcher) }
            capture?.start(position: cameraPosition)
            watcher.cameraSetOn(on: true)
        } else {
            watcher.cameraSetOn(on: false)
            capture?.stop()
        }
    }

    func switchCamera() {
        cameraPosition = cameraPosition == .front ? .back : .front
        capture?.switchCamera(to: cameraPosition)
    }

    func cameraChanged(_ status: CameraStatus) {
        camera = status
        if status.phase == .off || status.phase == .failed || status.phase == .moderated {
            capture?.stop()
        }
    }

    // MARK: Faces

    /// The people in the call: you first, then everyone else in the order
    /// they came (participants by ID, then Mumble users by session). Nothing
    /// moves when someone speaks (docs/95 OD6, D9).
    func people(in room: RoomView) -> [CallPerson] {
        var out: [CallPerson] = []
        var seen = Set<UInt16>()
        let cameraOf = Dictionary(
            room.cameras.filter(\.live).map { ($0.participantId, $0.broadcastId) }, uniquingKeysWith: { a, _ in a })
        let owners = Set(room.streamOwners.map(\.participantId))
        let streamOf = Dictionary(
            room.streamOwners.map { ($0.participantId, $0.broadcastId) }, uniquingKeysWith: { a, _ in a })
        func nick(_ id: UInt16) -> String? { room.people.first { $0.id == id }?.nickname }
        for m in room.voice {
            if m.native {
                out.append(CallPerson(
                    id: "m\(m.session)", name: m.name, participantId: nil, session: m.session, camera: nil,
                    isYou: false, native: true, muted: m.selfMute || m.serverMute,
                    deafened: m.selfDeaf || m.serverDeaf, streaming: false))
            } else {
                let pid = m.participantId
                seen.insert(pid)
                let you = pid == room.yourId
                out.append(CallPerson(
                    id: "p\(pid)", name: nick(pid) ?? m.name, participantId: pid, session: m.session,
                    camera: cameraOf[pid], isYou: you, native: false,
                    muted: you ? (voice.muted || voice.listenOnly) : (m.selfMute || m.serverMute),
                    deafened: m.selfDeaf || m.serverDeaf, streaming: owners.contains(pid),
                    // OD15: your own circle keeps its muted mark.
                    listening: !you && m.listening, stream: streamOf[pid]))
            }
        }
        for (pid, cam) in cameraOf where !seen.contains(pid) {
            out.append(CallPerson(
                id: "p\(pid)", name: nick(pid) ?? "Camera", participantId: pid, session: nil, camera: cam,
                isYou: pid == room.yourId, native: false, muted: false, deafened: false,
                streaming: owners.contains(pid), stream: streamOf[pid]))
        }
        // You show while your camera is on even before the roster says so.
        if cameraOn, !out.contains(where: \.isYou) {
            out.append(CallPerson(
                id: "p\(room.yourId)", name: nick(room.yourId) ?? "You", participantId: room.yourId,
                session: nil, camera: nil, isYou: true, native: false, muted: false, deafened: false,
                streaming: owners.contains(room.yourId), stream: streamOf[room.yourId]))
        }
        return out.sorted { a, b in
            if a.isYou != b.isYou { return a.isYou }
            if a.native != b.native { return !a.native }
            if let pa = a.participantId, let pb = b.participantId { return pa < pb }
            return (a.session ?? 0) < (b.session ?? 0)
        }
    }

    /// A call's stage (docs/95 D9): everyone in the room — in voice or
    /// not, with a camera or not — and the room's Mumble users, in
    /// `people(in:)`'s order, participants not in voice after them.
    func stagePeople(in room: RoomView) -> [CallPerson] {
        var out = people(in: room)
        let listed = Set(out.compactMap(\.participantId))
        let owners = Dictionary(
            room.streamOwners.map { ($0.participantId, $0.broadcastId) }, uniquingKeysWith: { a, _ in a })
        for p in room.people where !listed.contains(p.id) && !hiddenPeople.contains(p.id) {
            if p.id == room.yourId {
                out.insert(selfPerson(in: room), at: 0)
            } else {
                out.append(CallPerson(
                    id: "p\(p.id)", name: p.nickname, participantId: p.id, session: nil, camera: nil,
                    isYou: false, native: false, muted: false, deafened: false, streaming: p.streaming,
                    stream: owners[p.id]))
            }
        }
        return out
    }

    /// You, as your corner circle draws you: your name, your microphone's
    /// state (muted while listening, OD15), your camera when it is on.
    func selfPerson(in room: RoomView) -> CallPerson {
        if let you = people(in: room).first(where: \.isYou) { return you }
        let name = room.people.first { $0.id == room.yourId }?.nickname ?? "You"
        let stream = room.streamOwners.first { $0.participantId == room.yourId }?.broadcastId
        return CallPerson(
            id: "p\(room.yourId)", name: name, participantId: room.yourId, session: nil, camera: nil,
            isYou: true, native: false, muted: !inVoice || voice.muted || voice.listenOnly,
            deafened: voice.deafened, streaming: stream != nil, stream: stream)
    }

    func isSpeaking(_ p: CallPerson) -> Bool {
        if p.isYou { return sending }
        return p.session.map(speaking.contains) ?? false
    }

    /// The faces that get a picture: the first four cameras in the stage's
    /// order, never your own (the self view is local).
    func pictured(_ people: [CallPerson]) -> Set<String> {
        Set(people.filter { !$0.isYou && $0.camera != nil }.prefix(Self.visibleFaces).compactMap(\.camera))
    }

    /// Subscribes the faces on screen and drops the rest (docs/93 D11).
    func showFaces(_ ids: Set<String>) {
        wantedFaces = ids
        watcher?.cameraSetFacesWanted(wanted: !ids.isEmpty)
        for (id, engine) in faceEngines where !ids.contains(id) {
            engine.stop()
            faceEngines[id] = nil
            faceStates[id] = nil
        }
        guard let ticket = viewTicket, let faceOptions else { return }
        for id in ids where faceEngines[id] == nil {
            let engine = PlayerEngine { [weak self] event in
                guard case .status(let s) = event else { return }
                Task { @MainActor in self?.faceStatus(id, s) }
            }
            engine.displayLayer.videoGravity = .resizeAspectFill
            faceEngines[id] = engine
            faceStates[id] = .connecting
            engine.start(faceOptions(id, ticket))
        }
    }

    private func faceStatus(_ id: String, _ s: ViewerStatus) {
        guard faceEngines[id] != nil else { return }
        switch s {
        case .live: faceStates[id] = .live
        case .connecting, .reconnecting: faceStates[id] = .connecting
        case .broadcastStopped, .ended: faceStates[id] = .unavailable
        }
    }

    /// The room's view ticket: new faces dial with it; a fresh room session
    /// redials every face.
    func viewTicketChanged(_ hex: String, freshSession: Bool) {
        viewTicket = hex
        if freshSession {
            faceEngines.values.forEach { $0.stop() }
            faceEngines = [:]
            faceStates = [:]
        }
        // Every face on screen, those that waited for this ticket included.
        showFaces(wantedFaces)
    }

    func stop() {
        autoJoined = false
        rejoining = false
        localError = nil
        leave()
        watcher?.cameraSetOn(on: false)
        capture?.stop()
        faceEngines.values.forEach { $0.stop() }
        faceEngines = [:]
        faceStates = [:]
        dropDevices()
        watcher = nil
        // The old watcher's Idle and Off arrive after a new one started and
        // are dropped, so the mirror resets here, as a fresh model has it.
        voice = VoiceStatus(
            phase: .idle, message: "", listenOnly: false, muted: false, deafened: false,
            serverMute: false, serverDeaf: false, suppressed: false, session: 0)
        camera = CameraStatus(phase: .off, message: "")
        speaking = []
        sending = false
        talkHeld = false
        voiceMembers = []
        gainsApplied = [:]
    }

    /// The audio engine this call plays from (for tests).
    var audioIO: (any VoiceIO)? { audio?.io }

    private func dropDevices() {
        audio?.stop()
        audio = nil
        capture?.stop()
        capture = nil
    }
}
