import AVFoundation
import Foundation
import Observation

/// One person in the call (docs/95 D12): everyone in voice — gawk users and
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
}

enum TalkModeChoice: String, CaseIterable {
    case voiceActivity = "Voice activity"
    case pushToTalk = "Push to talk"
}

enum FaceState: Equatable {
    case connecting, live, unavailable
}

/// The call in a room (docs/95 §3.4): voice, this participant's camera, and
/// the faces of everyone else's. Owned by the room player's model, which
/// forwards the core's call callbacks here.
@MainActor
@Observable
final class CallModel {
    /// docs/95 D12: at most four camera pictures at once; the rest initials.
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
    /// The join sheet (docs/95 D13).
    var showJoin = false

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
    /// Builds a face's viewer options from its broadcast and ticket.
    @ObservationIgnored var faceOptions: ((_ id: String, _ ticket: String) -> ViewerOptions)?

    init() {
        talkMode = TalkModeChoice(rawValue: UserDefaults.standard.string(forKey: "gawk.voice.talkMode") ?? "")
            ?? .voiceActivity
        let t = UserDefaults.standard.object(forKey: "gawk.voice.threshold") as? Float
        threshold = t ?? -45
        mirror = UserDefaults.standard.object(forKey: "gawk.camera.mirror") as? Bool ?? true
        joinWithCamera = UserDefaults.standard.bool(forKey: "gawk.camera.joinOn")
    }

    func attach(_ watcher: RoomWatcher?) {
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
    var statusLine: String? {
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
        return nil
    }

    // MARK: Voice

    /// Join voice, or Listen only (never opens the microphone). The
    /// microphone is asked for first: a prompt can outlast the ticket.
    func join(listenOnly: Bool, withCamera: Bool) async {
        localError = nil
        guard let watcher else { return }
        if !listenOnly {
            guard await CallAudio.requestMicrophone() else {
                localError = "Couldn’t use the microphone. Allow microphone access for gawk in Settings, then try again."
                return
            }
        }
        if audio == nil { audio = CallAudio(watcher: watcher) }
        do {
            try audio?.start(microphone: !listenOnly)
        } catch {
            localError = "Couldn’t use the microphone. Another app may be using it."
            audio?.stop()
            return
        }
        applyMode()
        watcher.voiceJoin(listenOnly: listenOnly)
        startPolling()
        if withCamera { await setCamera(true) }
    }

    func leave() {
        watcher?.voiceLeave()
        stopAudio()
    }

    func toggleMute() { watcher?.voiceSetMuted(muted: !voice.muted) }

    func toggleDeafen() { watcher?.voiceSetDeafened(deafened: !voice.deafened) }

    /// Push to talk: the button is held.
    func setTalking(_ held: Bool) { watcher?.voiceSetTalking(held: held) }

    func volume(of name: String) -> Double {
        defaults.object(forKey: "gawk.voice.volume.\(name)") as? Double ?? 1
    }

    /// A person's volume, 0–2, kept per Mumble name (the web's rule).
    func setVolume(_ gain: Double, session: UInt32, name: String) {
        defaults.set(gain, forKey: "gawk.voice.volume.\(name)")
        watcher?.voiceSetVolume(session: session, gain: Float(gain))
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
        poll?.cancel()
        poll = nil
        speaking = []
        sending = false
        audio?.stop()
    }

    func voiceChanged(_ status: VoiceStatus) {
        let was = inVoice
        voice = status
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
            capture?.start()
            watcher.cameraSetOn(on: true)
        } else {
            watcher.cameraSetOn(on: false)
            capture?.stop()
        }
    }

    func switchCamera() { capture?.switchCamera() }

    func cameraChanged(_ status: CameraStatus) {
        camera = status
        if status.phase == .off || status.phase == .failed || status.phase == .moderated {
            capture?.stop()
        }
    }

    // MARK: Faces

    /// The people in the call, you first, then speakers, then by name.
    func people(in room: RoomView) -> [CallPerson] {
        var out: [CallPerson] = []
        var seen = Set<UInt16>()
        let cameraOf = Dictionary(
            room.cameras.filter(\.live).map { ($0.participantId, $0.broadcastId) }, uniquingKeysWith: { a, _ in a })
        let owners = Set(room.streamOwners.map(\.participantId))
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
                    deafened: m.selfDeaf || m.serverDeaf, streaming: owners.contains(pid)))
            }
        }
        for (pid, cam) in cameraOf where !seen.contains(pid) {
            out.append(CallPerson(
                id: "p\(pid)", name: nick(pid) ?? "Camera", participantId: pid, session: nil, camera: cam,
                isYou: pid == room.yourId, native: false, muted: false, deafened: false,
                streaming: owners.contains(pid)))
        }
        // You show while your camera is on even before the roster says so.
        if cameraOn, !out.contains(where: \.isYou) {
            out.append(CallPerson(
                id: "p\(room.yourId)", name: nick(room.yourId) ?? "You", participantId: room.yourId,
                session: nil, camera: nil, isYou: true, native: false, muted: false, deafened: false,
                streaming: owners.contains(room.yourId)))
        }
        let speaking = self.speaking
        return out.sorted { a, b in
            if a.isYou != b.isYou { return a.isYou }
            let sa = a.session.map(speaking.contains) ?? false
            let sb = b.session.map(speaking.contains) ?? false
            if sa != sb { return sa }
            return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
        }
    }

    func isSpeaking(_ p: CallPerson) -> Bool {
        if p.isYou { return sending }
        return p.session.map(speaking.contains) ?? false
    }

    /// The faces that get a picture: up to four cameras, speakers first,
    /// never your own (the self view is local).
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
        leave()
        watcher?.cameraSetOn(on: false)
        capture?.stop()
        faceEngines.values.forEach { $0.stop() }
        faceEngines = [:]
        faceStates = [:]
        watcher = nil
    }
}
