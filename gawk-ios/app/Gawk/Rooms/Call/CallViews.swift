import SwiftUI

// R94 (docs/98 D10–D13): the call in the room player, in Liquid Glass.

/// A press that scales, for glass that gives no feedback of its own
/// (docs/70 §10 row 4: never `.interactive()`).
private struct CallPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.92 : 1)
            .animation(.snappy(duration: 0.15), value: configuration.isPressed)
    }
}

/// One round control in the call bar: 52 pt of glass, tinted when it says
/// something (muted, deafened, leave).
struct CallCircle: View {
    let systemImage: String
    let label: String
    var tint: Color?
    let id: String
    let namespace: Namespace.ID
    var size: CGFloat = 52
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: size * 0.38, weight: .semibold))
                .foregroundStyle(Theme.text)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: size, height: size)
                .glassEffect(tint.map { Glass.regular.tint($0) } ?? .regular, in: .circle)
                .glassEffectID(id, in: namespace)
                .contentShape(.circle)
        }
        .buttonStyle(CallPressStyle())
        .accessibilityLabel(label)
        .accessibilityIdentifier("call.\(id)")
    }
}

/// The call bar (D10): one glass container whose shapes morph between the
/// Join state and the in-call controls. In a room with voice and no
/// cameras it never fades with the chrome; in a call (a room with cameras,
/// docs/95 D10) it is Unmute or the microphone with its settings, Camera,
/// Share screen, Deafen and Leave, and fades with the chrome.
struct CallBar: View {
    let model: RoomPlayerModel
    var onShare: () -> Void = {}
    var onLeave: () -> Void = {}
    @Namespace private var glass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var micSettings = false

    private var call: CallModel { model.call }

    var body: some View {
        let room = model.room
        let voiceCapable = room?.voiceCapable == true
        let camerasCapable = room?.camerasCapable == true && room?.attachOk == true
        let isCall = room?.camerasCapable == true
        VStack(spacing: 10) {
            if let line = model.shareError ?? call.statusLine(call: isCall) {
                statusLine(line)
            }
            GlassEffectContainer(spacing: isCall ? 8 : 12) {
                HStack(spacing: isCall ? 8 : 12) {
                    if isCall {
                        callControls(voiceCapable: voiceCapable, camerasCapable: camerasCapable)
                    } else if call.inVoice {
                        inCall(camerasCapable: camerasCapable)
                    } else {
                        if voiceCapable {
                            joinButton(available: room?.voiceAvailable == true)
                        }
                        if camerasCapable {
                            cameraButton
                        }
                    }
                }
            }
            .animation(reduceMotion ? nil : .bouncy(duration: 0.35), value: call.inVoice)
            .animation(reduceMotion ? nil : .bouncy(duration: 0.35), value: call.cameraOn)
            .animation(reduceMotion ? nil : .bouncy(duration: 0.35), value: call.voice.listenOnly)
            .animation(reduceMotion ? nil : .bouncy(duration: 0.35), value: model.share)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Call controls")
        .sheet(isPresented: $micSettings) { MicSettingsSheet(model: model) }
    }

    // MARK: A call's bar (docs/95 D10)

    private static let size: CGFloat = 48

    @ViewBuilder private func callControls(voiceCapable: Bool, camerasCapable: Bool) -> some View {
        if voiceCapable {
            if !call.inVoice {
                // D6: voice is joined on the way in; this is the way back
                // when it was unavailable or left.
                capsule(CallCopy.joinVoice, systemImage: "headphones", tint: Theme.accent, id: "join") {
                    Task { await call.join(listenOnly: !call.joinsWithMicrophone, withCamera: false) }
                }
                .disabled(model.room?.voiceAvailable != true)
                .opacity(model.room?.voiceAvailable == true ? 1 : 0.5)
            } else if call.voice.listenOnly {
                // D7: the green Unmute while listening.
                capsule(CallCopy.unmute, systemImage: "mic.fill", tint: Theme.ok, id: "unmute") {
                    Task { await call.unmute() }
                }
            } else if call.talkMode == .pushToTalk {
                pushToTalk
            } else {
                CallCircle(
                    systemImage: call.voice.muted ? "mic.slash.fill" : "mic.fill",
                    label: call.voice.muted ? "Unmute microphone" : "Mute microphone",
                    tint: call.voice.muted ? Theme.live.opacity(0.55) : (call.sending ? Theme.ok.opacity(0.55) : nil),
                    id: "mic", namespace: glass, size: Self.size
                ) { call.toggleMute() }
            }
            if call.inVoice {
                Button {
                    micSettings = true
                } label: {
                    Image(systemName: "chevron.up")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Theme.text)
                        .frame(width: 30, height: Self.size)
                        .glassEffect(.regular, in: .capsule)
                        .glassEffectID("micSettings", in: glass)
                        .contentShape(.capsule)
                }
                .buttonStyle(CallPressStyle())
                .accessibilityLabel(CallCopy.micSettings)
                .accessibilityIdentifier("call.micSettings")
            }
        }
        if camerasCapable {
            CallCircle(
                systemImage: call.cameraOn ? "video.fill" : "video.slash.fill",
                label: call.cameraOn ? "Turn camera off" : "Turn camera on",
                id: "camera", namespace: glass, size: Self.size
            ) {
                Task { await call.setCamera(!call.cameraOn) }
            }
            if call.cameraOn, CameraCapture.canSwitch {
                CallCircle(
                    systemImage: "arrow.triangle.2.circlepath.camera.fill", label: "Switch camera",
                    id: "switch", namespace: glass, size: Self.size
                ) { call.switchCamera() }
            }
        }
        shareButton
        if call.inVoice {
            CallCircle(
                systemImage: call.voice.deafened ? "speaker.slash.fill" : "speaker.wave.2.fill",
                label: call.voice.deafened ? "Undeafen" : "Deafen",
                tint: call.voice.deafened ? Theme.live.opacity(0.55) : nil,
                id: "deafen", namespace: glass, size: Self.size
            ) { call.toggleDeafen() }
        }
        CallCircle(
            systemImage: "phone.down.fill", label: CallCopy.leave, tint: Theme.live.opacity(0.85),
            id: "leave", namespace: glass, size: Self.size, action: onLeave)
    }

    @ViewBuilder private var shareButton: some View {
        switch model.share {
        case .idle:
            CallCircle(
                systemImage: "rectangle.on.rectangle", label: CallCopy.shareScreen,
                id: "share", namespace: glass, size: Self.size, action: onShare)
        case .starting, .stopping:
            ProgressView()
                .tint(Theme.text)
                .frame(width: Self.size, height: Self.size)
                .glassEffect(.regular, in: .circle)
                .glassEffectID("share", in: glass)
                .accessibilityLabel(CallCopy.sharingStarting)
                .accessibilityIdentifier("call.share")
        case .sharing:
            CallCircle(
                systemImage: "rectangle.on.rectangle.slash", label: CallCopy.stopSharing,
                tint: Theme.accent.opacity(0.7), id: "share", namespace: glass, size: Self.size
            ) { model.stopShare() }
        }
    }

    private func capsule(
        _ title: String, systemImage: String, tint: Color, id: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Label(title, systemImage: systemImage)
                .font(.body.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 18)
                .frame(height: Self.size)
                .glassEffect(.regular.tint(tint), in: .capsule)
                .glassEffectID("mic", in: glass)
                .contentShape(.capsule)
        }
        .buttonStyle(CallPressStyle())
        .accessibilityIdentifier("call.\(id)")
    }

    private var pushToTalk: some View {
        Text(call.sending ? "Talking…" : "Hold to talk")
            .font(.body.weight(.semibold))
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 18)
            .frame(height: Self.size)
            .glassEffect(call.sending ? .regular.tint(Theme.ok) : .regular, in: .capsule)
            .glassEffectID("mic", in: glass)
            .contentShape(.capsule)
            .onLongPressGesture(minimumDuration: 0, maximumDistance: .infinity, perform: {}) { pressing in
                call.setTalking(pressing)
            }
            .accessibilityLabel("Hold to talk")
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("call.ptt")
    }

    private func statusLine(_ line: String) -> some View {
        HStack(spacing: 8) {
            Text(line)
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if call.voice.phase == .failed {
                Button("Try again") {
                    if model.isCall {
                        Task { await call.join(listenOnly: !call.joinsWithMicrophone, withCamera: false) }
                    } else {
                        call.showJoin = true
                    }
                }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.accentText)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 24)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("call.status")
    }

    private func joinButton(available: Bool) -> some View {
        Button {
            call.showJoin = true
        } label: {
            Label("Join voice", systemImage: "headphones")
                .font(.body.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 22)
                .frame(height: 52)
                .glassEffect(.regular.tint(Theme.accent), in: .capsule)
                .glassEffectID("join", in: glass)
                .contentShape(.capsule)
        }
        .buttonStyle(CallPressStyle())
        .disabled(!available)
        .opacity(available ? 1 : 0.5)
        .accessibilityHint(available ? "" : "Voice is unavailable right now.")
        .accessibilityIdentifier("call.join")
    }

    private var cameraButton: some View {
        CallCircle(
            systemImage: call.cameraOn ? "video.fill" : "video.slash.fill",
            label: call.cameraOn ? "Turn camera off" : "Turn camera on",
            id: "camera", namespace: glass
        ) {
            Task { await call.setCamera(!call.cameraOn) }
        }
    }

    @ViewBuilder private func inCall(camerasCapable: Bool) -> some View {
        if call.voice.listenOnly {
            Label("Listening only", systemImage: "headphones")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.text)
                .padding(.horizontal, 16)
                .frame(height: 52)
                .glassEffect(.regular, in: .capsule)
                .glassEffectID("mic", in: glass)
                .accessibilityIdentifier("call.listening")
        } else if call.talkMode == .pushToTalk {
            Text(call.sending ? "Talking…" : "Hold to talk")
                .font(.body.weight(.semibold))
                .foregroundStyle(Theme.text)
                .padding(.horizontal, 20)
                .frame(height: 52)
                .glassEffect(call.sending ? .regular.tint(Theme.ok) : .regular, in: .capsule)
                .glassEffectID("mic", in: glass)
                .contentShape(.capsule)
                .onLongPressGesture(minimumDuration: 0, maximumDistance: .infinity, perform: {}) { pressing in
                    call.setTalking(pressing)
                }
                .accessibilityLabel("Hold to talk")
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("call.ptt")
        } else {
            CallCircle(
                systemImage: call.voice.muted ? "mic.slash.fill" : "mic.fill",
                label: call.voice.muted ? "Unmute microphone" : "Mute microphone",
                tint: call.voice.muted ? Theme.live.opacity(0.55) : (call.sending ? Theme.ok.opacity(0.55) : nil),
                id: "mic", namespace: glass
            ) { call.toggleMute() }
        }
        if camerasCapable {
            cameraButton
            if call.cameraOn, CameraCapture.canSwitch {
                CallCircle(
                    systemImage: "arrow.triangle.2.circlepath.camera.fill", label: "Switch camera",
                    id: "switch", namespace: glass
                ) { call.switchCamera() }
            }
        }
        CallCircle(
            systemImage: call.voice.deafened ? "speaker.slash.fill" : "speaker.wave.2.fill",
            label: call.voice.deafened ? "Undeafen" : "Deafen",
            tint: call.voice.deafened ? Theme.live.opacity(0.55) : nil,
            id: "deafen", namespace: glass
        ) { call.toggleDeafen() }
        CallCircle(
            systemImage: "phone.down.fill", label: "Leave voice", tint: Theme.live.opacity(0.85),
            id: "leave", namespace: glass
        ) { call.leave() }
    }
}

/// One face (D11): live video in a circle (or a rounded tile on the people
/// stage), the initial when the camera is off, a green ring while
/// speaking, and a mute badge.
struct FaceView: View {
    let person: CallPerson
    let call: CallModel
    let size: CGFloat
    var tile = false
    /// A tile's corners: 0 edge to edge on a call's stage (docs/95 OD3).
    var corner: CGFloat = 22
    /// Lifts a tile's name chip above the call bar (bottom row).
    var chipLift: CGFloat = 0

    var body: some View {
        let speaking = call.isSpeaking(person)
        let shape = tile ? AnyShape(RoundedRectangle(cornerRadius: corner, style: .continuous)) : AnyShape(Circle())
        ZStack {
            Theme.s3
            picture
        }
        .frame(width: tile ? nil : size, height: size)
        .frame(maxWidth: tile ? .infinity : nil)
        .clipShape(shape)
        .overlay {
            shape.stroke(speaking ? Theme.ok : Color.white.opacity(0.18), lineWidth: speaking ? 3 : 1)
        }
        .overlay(alignment: tile ? .bottomLeading : .bottom) {
            if tile {
                nameChip
                    .padding(8)
                    .padding(.bottom, chipLift)
            }
        }
        .overlay(alignment: .topTrailing) {
            if person.listening && tile {
                // docs/95 OD15: they hear you and have no microphone on.
                Label(CallCopy.listeningMark, systemImage: "headphones")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.text)
                    .padding(.horizontal, 9)
                    .frame(height: 26)
                    .glassEffect(.regular, in: .capsule)
                    .padding(8)
                    .padding(.top, corner == 0 ? 56 : 0)
                    .accessibilityHidden(true)
            } else if (person.muted || person.deafened) && !person.listening {
                Image(systemName: person.deafened ? "speaker.slash.fill" : "mic.slash.fill")
                    .font(.system(size: tile ? 13 : 10, weight: .bold))
                    .foregroundStyle(Theme.text)
                    .frame(width: tile ? 28 : 22, height: tile ? 28 : 22)
                    .glassEffect(.regular.tint(Theme.live.opacity(0.5)), in: .circle)
                    .padding(tile ? 8 : 0)
                    .accessibilityHidden(true)
            }
        }
        .animation(.easeOut(duration: 0.15), value: speaking)
        // R100 (docs/103 §5.4, §5.6): a face's menu, never on yours.
        .contextMenu {
            if !person.isYou {
                if call.reportOffered, let report = call.reportPerson {
                    Button("Report", systemImage: "flag") { report(person) }
                        .accessibilityIdentifier("face.report")
                }
                if let block = call.blockPerson {
                    Button("Block", systemImage: "hand.raised", role: .destructive) { block(person) }
                        .accessibilityIdentifier("face.block")
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label(speaking: speaking))
        .accessibilityIdentifier("face.\(person.id)")
    }

    @ViewBuilder private var picture: some View {
        if person.isYou, call.cameraOn, let capture = call.capture {
            PlayerView(layer: capture.previewLayer)
                .scaleEffect(x: call.mirror && call.cameraPosition == .front ? -1 : 1, y: 1)
        } else if let cam = person.camera, let engine = call.faceEngines[cam], call.faceStates[cam] == .live {
            PlayerView(layer: engine.displayLayer)
        } else {
            Text(RoomText.initial(person.name))
                .font(.system(size: min(max(size * 0.38, 16), 88), weight: .semibold, design: .rounded))
                .foregroundStyle(Theme.accentText)
        }
    }

    private var nameChip: some View {
        HStack(spacing: 5) {
            if person.streaming {
                Image(systemName: "rectangle.on.rectangle").font(.caption2.weight(.bold))
            }
            if person.listening {
                Image(systemName: "headphones").font(.caption2.weight(.bold))
            }
            Text(person.isYou ? "\(person.name) (you)" : person.name).lineLimit(1)
            if person.native {
                Text("Mumble").font(.caption2.weight(.bold)).foregroundStyle(Theme.muted)
            }
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(Theme.text)
        .padding(.horizontal, 9)
        .frame(height: 26)
        .glassEffect(.regular, in: .capsule)
    }

    private func label(speaking: Bool) -> String {
        var s = person.isYou ? "Your camera" : "\(person.name)’s camera"
        if person.camera == nil && !(person.isYou && call.cameraOn) { s += ", off" }
        if person.native { s += ", Mumble" }
        if person.listening {
            s += ", listening"
        } else if person.muted {
            s += ", muted"
        }
        if speaking { s += ", speaking" }
        return s
    }
}

/// Everyone in the call as tiles, when nothing is streamed (D12).
struct PeopleStage: View {
    let people: [CallPerson]
    let call: CallModel
    let landscape: Bool

    var body: some View {
        let cols = people.count <= 1 ? 1 : (landscape ? 3 : 2)
        let rows = max((people.count + cols - 1) / cols, 1)
        GeometryReader { geo in
            let h = min((geo.size.height - CGFloat(rows - 1) * 10) / CGFloat(rows), cols == 1 ? 320 : 240)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: cols), spacing: 10) {
                ForEach(people) { p in
                    FaceView(person: p, call: call, size: max(h, 96), tile: true)
                }
            }
            .padding(.horizontal, 12)
            .frame(maxHeight: .infinity)
        }
        .padding(.top, 110)
        .padding(.bottom, 150)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.stage")
    }
}

/// The faces over the streams (D12): a column of bubbles at one edge,
/// speakers first, four pictures at most and "+N" for the rest. The column
/// drags to the other edge.
struct FaceStack: View {
    let people: [CallPerson]
    let call: CallModel
    var openPeople: () -> Void
    @State private var leading = false
    @State private var drag: CGFloat = 0

    var body: some View {
        let shown = Array(people.prefix(CallModel.visibleFaces))
        let more = people.count - shown.count
        VStack(spacing: 10) {
            ForEach(shown) { p in
                VStack(spacing: 4) {
                    FaceView(person: p, call: call, size: 64)
                    Text(p.isYou ? "You" : p.name)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                        .frame(maxWidth: 76)
                        .shadow(color: .black.opacity(0.6), radius: 2)
                        .accessibilityHidden(true)
                }
            }
            if more > 0 {
                Button(action: openPeople) {
                    Text("+\(more)")
                        .font(.headline)
                        .foregroundStyle(Theme.text)
                        .frame(width: 52, height: 52)
                        .glassEffect(.regular, in: .circle)
                }
                .buttonStyle(CallPressStyle())
                .accessibilityLabel("\(more) more \(more == 1 ? "person" : "people"): open People")
            }
        }
        .padding(.vertical, 8)
        .offset(x: drag)
        .gesture(
            DragGesture(minimumDistance: 12)
                .onChanged { drag = $0.translation.width }
                .onEnded { v in
                    if leading ? v.translation.width > 80 : v.translation.width < -80 { leading.toggle() }
                    withAnimation(.snappy) { drag = 0 }
                }
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: leading ? .leading : .trailing)
        .padding(.horizontal, 12)
        .animation(.snappy, value: leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.faces")
    }
}

/// Join voice (D13): your preview, the microphone and camera toggles, how
/// you talk, the notices, and Join voice or Listen only.
struct JoinSheet: View {
    let model: RoomPlayerModel
    @Environment(AppSettings.self) private var settings
    @Environment(\.dismiss) private var dismiss
    @State private var micOn = true

    private var call: CallModel { model.call }

    var body: some View {
        @Bindable var call = model.call
        let camerasCapable = model.room?.camerasCapable == true && model.room?.attachOk == true
        NavigationStack {
            ScrollView {
                VStack(spacing: 22) {
                    preview(camera: camerasCapable && call.joinWithCamera)
                    GlassEffectContainer(spacing: 16) {
                        HStack(spacing: 16) {
                            toggle(
                                on: micOn, onImage: "mic.fill", offImage: "mic.slash.fill",
                                label: micOn ? "Mute microphone" : "Unmute microphone", id: "join.mic"
                            ) { micOn.toggle() }
                            if camerasCapable {
                                toggle(
                                    on: call.joinWithCamera, onImage: "video.fill", offImage: "video.slash.fill",
                                    label: call.joinWithCamera ? "Turn camera off" : "Turn camera on", id: "join.camera"
                                ) { model.call.joinWithCamera.toggle() }
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        Text("How do you want to talk?")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.text)
                        Picker("Talk mode", selection: $call.talkMode) {
                            ForEach(TalkModeChoice.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .accessibilityIdentifier("join.talkMode")
                        Text(call.talkMode == .pushToTalk
                            ? "Sends while you hold Hold to talk."
                            : "Sends while you speak.")
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                        if call.talkMode == .voiceActivity {
                            HStack {
                                Text("Sensitivity").font(.footnote).foregroundStyle(Theme.muted)
                                Slider(value: $call.threshold, in: -60 ... -20)
                                    .accessibilityLabel("Level threshold")
                                    .accessibilityValue("\(Int(call.threshold)) dBFS")
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        Label(
                            "This is a Mumble channel shared with people outside gawk; anyone in it can hear you.",
                            systemImage: "person.wave.2")
                        if camerasCapable {
                            Label("Your camera is seen only by people in this gawk room.", systemImage: "video")
                        }
                    }
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    VStack(spacing: 10) {
                        Button {
                            join(listenOnly: !micOn)
                        } label: {
                            Text("Join voice").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glassProminent)
                        .tint(Theme.accent)
                        .controlSize(.large)
                        .accessibilityIdentifier("join.voice")
                        Button {
                            join(listenOnly: true)
                        } label: {
                            Text("Listen only").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glass)
                        .controlSize(.large)
                        .accessibilityIdentifier("join.listen")
                    }
                }
                .padding(20)
            }
            .navigationTitle("Join voice")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationSizing(.form)
    }

    private func join(listenOnly: Bool) {
        let camera = model.room?.camerasCapable == true && call.joinWithCamera
        dismiss()
        Task { await call.join(listenOnly: listenOnly, withCamera: camera) }
    }

    @ViewBuilder private func preview(camera: Bool) -> some View {
        let name = settings.nickname
        VStack(spacing: 8) {
            ZStack {
                Theme.s3
                Text(RoomText.initial(name))
                    .font(.system(size: 44, weight: .semibold, design: .rounded))
                    .foregroundStyle(Theme.accentText)
                if camera {
                    Image(systemName: "video.fill")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Theme.text)
                        .frame(width: 28, height: 28)
                        .glassEffect(.regular, in: .circle)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                        .padding(10)
                }
            }
            .frame(width: 120, height: 120)
            .clipShape(.circle)
            .overlay(Circle().strokeBorder(Color.white.opacity(0.18)))
            Text(name.isEmpty ? "You" : name)
                .font(.headline)
                .foregroundStyle(Theme.text)
        }
        .accessibilityElement(children: .combine)
    }

    private func toggle(
        on: Bool, onImage: String, offImage: String, label: String, id: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: on ? onImage : offImage)
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(Theme.text)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 60, height: 60)
                .glassEffect(on ? .regular : .regular.tint(Theme.live.opacity(0.5)), in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(CallPressStyle())
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}
