import CoreImage.CIFilterBuiltins
import SwiftUI

// docs/98 §3.6: a call's stage as the web's R91 has it (docs/95 D8, D9,
// §5.5), drawn in Liquid Glass. You are one circle in the corner; the
// others fill the stage edge to edge when nobody shares, and are circles
// beside the screens when someone does. Nothing moves when someone speaks.

enum CallMetrics {
    /// A circle in the column and your own corner circle (docs/95 D9: one
    /// size, never larger for speaking).
    static let bubble: CGFloat = 64
    static let selfBubble: CGFloat = 76
    /// How far above the bottom edge the call bar's top is, so what stands
    /// above the bar clears it.
    static func barClearance(landscape: Bool) -> CGFloat { landscape ? 80 : 140 }
}

/// The others, edge to edge with 2 pt gaps and no corners (docs/95 OD3),
/// when nobody shares a screen. The bottom row's name chips sit above the
/// bar.
struct CallPeopleTiles: View {
    let people: [CallPerson]
    let call: CallModel
    let landscape: Bool
    let barClearance: CGFloat

    /// Columns for `n` faces: one or two side by side, then a grid that
    /// keeps the tiles near square on a phone.
    static func columns(_ n: Int, landscape: Bool) -> Int {
        switch n {
        case ...1: 1
        case 2: landscape ? 2 : 1
        case 3...4: 2
        case 5...6: landscape ? 3 : 2
        default: 3
        }
    }

    var body: some View {
        let cols = Self.columns(people.count, landscape: landscape)
        let rows = max((people.count + cols - 1) / cols, 1)
        GeometryReader { geo in
            let h = (geo.size.height - CGFloat(rows - 1) * 2) / CGFloat(rows)
            let w = (geo.size.width - CGFloat(cols - 1) * 2) / CGFloat(cols)
            VStack(spacing: 2) {
                ForEach(0..<rows, id: \.self) { r in
                    HStack(spacing: 2) {
                        ForEach(Array(people.enumerated()).filter { $0.offset / cols == r }, id: \.element.id) { _, p in
                            FaceView(
                                person: p, call: call, size: h, tile: true, corner: 0,
                                chipLift: r == rows - 1 ? barClearance : 0
                            )
                            .frame(width: w, height: h)
                        }
                    }
                    .frame(maxWidth: .infinity)
                }
            }
        }
        .ignoresSafeArea()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.stage")
    }
}

/// You (docs/95 OD5, D9): one circle in the bottom-right corner above the
/// bar, with "You" and your microphone's state. It never fades.
struct SelfCircle: View {
    let person: CallPerson
    let call: CallModel

    var body: some View {
        VStack(spacing: 4) {
            FaceView(person: person, call: call, size: CallMetrics.selfBubble)
            NameChip(text: "You", listening: false)
                .accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.self")
    }
}

/// A small name chip in glass.
struct NameChip: View {
    let text: String
    var listening: Bool
    var native = false

    var body: some View {
        HStack(spacing: 4) {
            if listening {
                Image(systemName: "headphones")
                    .font(.caption2.weight(.bold))
                    .accessibilityLabel(CallCopy.listeningMark)
            }
            Text(text).lineLimit(1)
            if native {
                Text("Mumble").font(.caption2.weight(.bold)).foregroundStyle(Theme.muted)
            }
        }
        .font(.caption2.weight(.semibold))
        .foregroundStyle(Theme.text)
        .padding(.horizontal, 8)
        .frame(height: 22)
        .glassEffect(.regular, in: .capsule)
    }
}

/// The people who are not sharing, as circles at one edge, over the
/// screens (docs/95 D8, OD17). The column drags to the other edge as one;
/// "+N" opens People. A tap on someone opens their volume.
struct FaceColumn: View {
    let people: [CallPerson]
    let call: CallModel
    let topInset: CGFloat
    let bottomInset: CGFloat
    var openPeople: () -> Void
    @AppStorage("gawk.call.facesTrailing") private var trailing = false
    @State private var drag: CGFloat = 0

    var body: some View {
        GeometryReader { geo in
            let slot = CallMetrics.bubble + 30
            let room = max(Int((geo.size.height - topInset - bottomInset) / slot), 1)
            let fits = people.count <= room
            let shown = Array(people.prefix(fits ? people.count : max(room - 1, 0)))
            let more = people.count - shown.count
            VStack(spacing: 8) {
                ForEach(shown) { p in
                    Button {
                        if p.session != nil, !p.isYou, call.inVoice { call.volumeFor = p }
                    } label: {
                        VStack(spacing: 4) {
                            FaceView(person: p, call: call, size: CallMetrics.bubble)
                            NameChip(text: p.name, listening: p.listening)
                                .frame(maxWidth: CallMetrics.bubble + 24)
                                .accessibilityHidden(true)
                        }
                    }
                    .buttonStyle(.plain)
                }
                if more > 0 {
                    Button(action: openPeople) {
                        Text("+\(more)")
                            .font(.headline)
                            .foregroundStyle(Theme.text)
                            .frame(width: 52, height: 52)
                            .glassEffect(.regular, in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(more) more \(more == 1 ? "person" : "people"): open People")
                }
            }
            .padding(.vertical, 8)
            .offset(x: drag)
            .gesture(
                DragGesture(minimumDistance: 12)
                    .onChanged { drag = $0.translation.width }
                    .onEnded { v in
                        if trailing ? v.translation.width < -80 : v.translation.width > 80 { trailing.toggle() }
                        withAnimation(.snappy) { drag = 0 }
                    }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: trailing ? .trailing : .leading)
            .padding(.horizontal, 12)
            .padding(.top, topInset)
            .padding(.bottom, bottomInset)
            .animation(.snappy, value: trailing)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.faces")
    }
}

/// A sharer's face on their own screen (docs/95 OD19): the top right of
/// the picture, 10 pt in, a fifth of the screen's shorter side (72–144 pt),
/// below the header band when the picture starts under it. Yours is your
/// self view (OD18).
struct SharerFace: View {
    let person: CallPerson
    let call: CallModel
    /// The phone's screens page and thumbnails use a fixed size.
    var fixedSize: CGFloat?

    var body: some View {
        GeometryReader { geo in
            let size = fixedSize ?? min(max(min(geo.size.width, geo.size.height) / 5, 72), 144)
            let top = geo.frame(in: .global).minY < 72 && fixedSize == nil ? 72 : 10
            VStack(spacing: 4) {
                FaceView(person: person, call: call, size: size)
                if size >= 60 {
                    NameChip(text: person.isYou ? "You" : person.name, listening: person.listening)
                        .accessibilityHidden(true)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
            .padding(.top, CGFloat(top))
            .padding(.trailing, fixedSize != nil && size < 40 ? 4 : 10)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(person.isYou ? "call.self" : "call.sharer.\(person.id)")
    }
}

/// Alone in a call (docs/95 §5.4): the way to get someone else in.
struct InviteCard: View {
    let link: String
    let wide: Bool
    /// R97 (docs/100 D15): what the relay made of "Ask before people join"
    /// (`CallCopy.inviteAskLine`); nil when it wasn't asked for.
    var askLine: String?
    @State private var copied = false

    var body: some View {
        VStack(spacing: 16) {
            VStack(spacing: 6) {
                Text(CallCopy.inviteTitle)
                    .font(.title3.bold())
                    .foregroundStyle(Theme.text)
                // A call that asks: the link alone no longer lets anyone in,
                // so "Anyone with the link can join" would be wrong.
                Text(askLine == CallCopy.inviteAskOn ? CallCopy.inviteAskOn : CallCopy.inviteBody)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("call.invite.body")
                if askLine == CallCopy.inviteAskUnsupported {
                    // Fail loud (D15): an older relay minted an open call.
                    Label(CallCopy.inviteAskUnsupported, systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.warnText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("call.invite.askUnsupported")
                }
            }
            Text(link)
                .font(.footnote.monospaced())
                .foregroundStyle(Theme.text)
                .lineLimit(1)
                .truncationMode(.middle)
                .padding(.horizontal, 14)
                .frame(height: 36)
                .background(Theme.s3.opacity(0.7), in: .capsule)
                .accessibilityIdentifier("call.invite.link")
            GlassEffectContainer(spacing: 12) {
                HStack(spacing: 12) {
                    Button {
                        UIPasteboard.general.string = link
                        copied = true
                    } label: {
                        Label(copied ? "Copied" : CallCopy.copyLink, systemImage: copied ? "checkmark" : "doc.on.doc")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("call.invite.copy")
                    ShareLink(item: URL(string: link) ?? URL(string: "https://gawk.ioio.fi")!) {
                        Label(CallCopy.shareLink, systemImage: "square.and.arrow.up")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(Theme.accent)
                    .accessibilityIdentifier("call.invite.share")
                }
                .controlSize(.large)
            }
            if wide, let qr = QRImage.make(link) {
                VStack(spacing: 8) {
                    Image(uiImage: qr)
                        .interpolation(.none)
                        .resizable()
                        .frame(width: 160, height: 160)
                        .padding(10)
                        .background(.white, in: .rect(cornerRadius: 12))
                        .accessibilityLabel(CallCopy.inviteScanLabel)
                    Text(CallCopy.inviteScanTitle)
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                }
            }
        }
        .padding(22)
        .frame(maxWidth: 420)
        .background(Theme.s1.opacity(0.92), in: .rect(cornerRadius: 28, style: .continuous))
        .glassEffect(.regular, in: .rect(cornerRadius: 28, style: .continuous))
        .padding(.horizontal, 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.invite")
    }
}

/// The call link as a QR code, wider than a phone (docs/95 CL12). Core
/// Image's generator: the app takes no dependency for one picture.
enum QRImage {
    static func make(_ text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let image = filter.outputImage else { return nil }
        let scaled = image.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        guard let cg = CIContext().createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/// All screens · One big (docs/95 D8, OD8), in place of Grid · Fit · Focus,
/// only with two or more screens.
struct ScreensSwitch: View {
    let choice: ScreensChoice
    let pick: (ScreensChoice) -> Void

    var body: some View {
        HStack(spacing: 2) {
            segment(.all, CallCopy.allScreens, "rectangle.3.group")
            segment(.one, CallCopy.oneBig, "rectangle.inset.filled")
        }
        .padding(3)
        .glassEffect(.regular, in: .capsule)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(CallCopy.screens)
    }

    private func segment(_ value: ScreensChoice, _ title: String, _ symbol: String) -> some View {
        let on = choice == value
        return Button {
            pick(value)
        } label: {
            Label(title, systemImage: symbol)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(on ? Theme.text : Theme.muted)
                .padding(.horizontal, 12)
                .frame(height: 32)
                .background(on ? Theme.text.opacity(0.14) : .clear, in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("call.screens.\(value.rawValue)")
    }
}

/// A phone held upright with two or more screens (docs/95 D8, board S3):
/// the focused screen under the header at its own shape (at most 40 % of
/// the height), a tab per screen, then everyone else as tiles, two to a row,
/// down to the bar. A sideways swipe on the screen goes to the next one.
struct PhoneScreensPage: View {
    let model: RoomPlayerModel
    let controls: ControlsVisibility
    let others: [CallPerson]
    let you: CallPerson?
    let barClearance: CGFloat
    /// Below the chrome's top rows.
    let topInset: CGFloat
    var openPeople: () -> Void

    var body: some View {
        let tiles = model.tiles
        let focused = model.focused
        GeometryReader { geo in
            VStack(spacing: 10) {
                if let focused {
                    let shape = model.shapes[focused.broadcastId] ?? FitLayout.defaultAspect
                    RoomTileView(tile: focused, model: model, controls: controls, large: true)
                        .aspectRatio(shape, contentMode: .fit)
                        .frame(maxWidth: .infinity, maxHeight: geo.size.height * 0.4)
                        .gesture(
                            DragGesture(minimumDistance: 24).onEnded { v in
                                guard abs(v.translation.width) > abs(v.translation.height),
                                    let i = tiles.firstIndex(where: { $0.broadcastId == focused.broadcastId })
                                else { return }
                                let next = v.translation.width < 0 ? i + 1 : i - 1
                                if tiles.indices.contains(next) {
                                    withAnimation(.snappy) { model.focusedId = tiles[next].broadcastId }
                                }
                            })
                }
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(tiles, id: \.broadcastId) { t in
                            let on = t.broadcastId == focused?.broadcastId
                            Button {
                                withAnimation(.snappy) { model.focusedId = t.broadcastId }
                            } label: {
                                Text(t.label.isEmpty ? t.broadcastId : t.label)
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(on ? Theme.text : Theme.muted)
                                    .lineLimit(1)
                                    .padding(.horizontal, 12)
                                    .frame(height: 32)
                                    .glassEffect(on ? .regular.tint(Theme.accent.opacity(0.45)) : .regular, in: .capsule)
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(on ? .isSelected : [])
                            .accessibilityIdentifier("call.screenTab.\(t.broadcastId)")
                        }
                    }
                    .padding(.horizontal, 12)
                }
                .scrollIndicators(.hidden)
                .accessibilityLabel(CallCopy.phoneScreens)
                Text(CallCopy.phoneScreensHint)
                    .font(.caption)
                    .foregroundStyle(Theme.muted)
                peopleGrid
                    .padding(.bottom, barClearance)
            }
            .padding(.top, topInset)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.phoneScreens")
    }

    /// Everyone else, sharers included, two to a row; "+N" past what fits.
    private var peopleGrid: some View {
        GeometryReader { geo in
            let rowH: CGFloat = max(min(geo.size.width / 2 * 0.75, 150), 90)
            let rows = max(Int((geo.size.height + 2) / (rowH + 2)), 1)
            let capacity = rows * 2
            let shown = others.count <= capacity ? others : Array(others.prefix(max(capacity - 1, 0)))
            let more = others.count - shown.count
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 2), GridItem(.flexible(), spacing: 2)], spacing: 2) {
                ForEach(shown) { p in
                    FaceView(person: p, call: model.call, size: rowH, tile: true, corner: 0)
                        .frame(height: rowH)
                }
                if more > 0 {
                    Button(action: openPeople) {
                        Text("+\(more)")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(Theme.text)
                            .frame(maxWidth: .infinity)
                            .frame(height: rowH)
                            .background(Theme.s3)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

/// The microphone's settings (docs/95 D10's arrow, D14): how you talk, and
/// who can hear you.
struct MicSettingsSheet: View {
    let model: RoomPlayerModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        @Bindable var call = model.call
        let camerasCapable = model.room?.camerasCapable == true
        NavigationStack {
            List {
                Section {
                    Picker("Talk mode", selection: $call.talkMode) {
                        ForEach(TalkModeChoice.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("mic.talkMode")
                    if call.talkMode == .voiceActivity {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Sensitivity").font(.footnote).foregroundStyle(Theme.muted)
                            Slider(value: $call.threshold, in: -60 ... -20)
                                .accessibilityLabel("Level threshold")
                                .accessibilityValue("\(Int(call.threshold)) dBFS")
                            Text("Noise getting through: raise it. Words cut off: lower it.")
                                .font(.caption)
                                .foregroundStyle(Theme.muted)
                        }
                    } else {
                        Text("Sends while you hold Hold to talk.")
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                    }
                } header: {
                    SectionHeader("How do you want to talk?")
                }
                .gawkRow()
                Section {
                    Label(
                        model.room?.voicePrivate == true ? CallCopy.privateNotice : CallCopy.sharedNotice,
                        systemImage: model.room?.voicePrivate == true ? "lock.fill" : "person.wave.2"
                    )
                    .accessibilityIdentifier("mic.notice")
                    if camerasCapable {
                        Label(CallCopy.cameraNotice, systemImage: "video")
                    }
                }
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .gawkRow()
            }
            .gawkList()
            .navigationTitle(CallCopy.micSettings)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium])
    }
}

/// Someone's volume, from a tap on their face (the web's face menu).
struct FaceVolumeSheet: View {
    let person: CallPerson
    let call: CallModel
    @State private var gain: Double = 1

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                FaceView(person: person, call: call, size: 44)
                VStack(alignment: .leading, spacing: 2) {
                    Text(person.name).font(.headline).foregroundStyle(Theme.text)
                    if person.listening {
                        Text(CallCopy.listeningRow).font(.footnote).foregroundStyle(Theme.muted)
                    } else if person.native {
                        Text("Mumble").font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
                Spacer()
                Text("\(Int((gain * 100).rounded()))%")
                    .font(.body.monospacedDigit())
                    .foregroundStyle(gain > 1 ? Theme.warnText : Theme.muted)
            }
            HStack(spacing: 10) {
                Image(systemName: "speaker.fill").foregroundStyle(Theme.muted)
                Slider(value: $gain, in: 0...2)
                    .tint(gain > 1 ? Theme.warn : Theme.accent)
                    .accessibilityLabel("Volume of \(person.name)")
                    .accessibilityValue("\(Int((gain * 100).rounded())) percent")
                    .onChange(of: gain) { _, g in
                        if let s = person.session { call.setVolume(g, session: s, name: person.name) }
                    }
                Image(systemName: "speaker.wave.3.fill").foregroundStyle(Theme.muted)
            }
        }
        .padding(22)
        .onAppear { gain = call.volume(session: person.session, name: person.name) }
        .presentationDetents([.height(170)])
        .accessibilityIdentifier("call.volume")
    }
}
