import SwiftUI

/// The room player (docs/70 C1, C2, C1b, C2b; D19): the single-stream
/// player with more tiles, laid out like the web room screen (OD9). Black,
/// tiles edge to edge with 2 pt gaps, and the same glass controls that hide
/// after 3 s. A room with cameras is a call (docs/95, docs/98 §3.6): a call
/// link looks before it joins (the lobby), the stage arranges itself, and
/// Leave ends on the after-call screen.
struct RoomPlayerScreen: View {
    let code: String
    let linkRelay: String?
    let linkNick: String?
    /// docs/95 D2: this screen starts a call on the server picked in
    /// Settings (`code` is empty).
    var startCall = false
    /// The room grants kept on this device (docs/70 K12; R97's pass).
    var identity = IdentityStore()
    @Environment(AppSettings.self) private var settings
    @Environment(AppRouter.self) private var router
    @Environment(LocalRelaySwitcher.self) private var switcher
    @Environment(BroadcastSession.self) private var broadcast
    @Environment(Capture.self) private var capture
    @Environment(Safety.self) private var safety
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var model: RoomPlayerModel?
    @State private var controls = ControlsVisibility()
    @State private var showPeople = false
    /// docs/95 §5.10: where this screen is in a call's life.
    @State private var entry: Entry = .joined
    @State private var peek = PeekModel()
    @State private var lobbyName = ""
    /// R97 (docs/100 §5.3): asking to be let in, and how many were in the
    /// call when you asked.
    @State private var knock = KnockModel()
    @State private var knockCount: Int?
    /// A phone held upright: a call with two or more screens shows them
    /// one at a time (docs/95 D8).
    @State private var portraitPhone = false

    enum Entry: Equatable {
        /// The peek has not answered yet.
        case looking
        case lobby
        case joined
        /// Leave in a call: who is still there, Rejoin.
        case left
        /// The lobby saw the call end.
        case over
        /// R97: asking to be let in, and how the asking ended.
        case knocking
        /// R97 (D13): a keeper removed you; Ask to join goes back to the
        /// lobby.
        case removed(staticRoom: Bool)
    }

    var body: some View {
        GeometryReader { geo in
            let landscape = geo.size.width > geo.size.height
            ZStack {
                Color.black.ignoresSafeArea()
                switch entry {
                case .looking:
                    VStack(spacing: 14) {
                        ProgressView().controlSize(.large).tint(Theme.text)
                        Text(CallCopy.lobbyLooking).font(.subheadline).foregroundStyle(Theme.muted)
                    }
                    .accessibilityElement(children: .combine)
                    .overlay(alignment: .topLeading) { closeButton }
                case .lobby:
                    let asks = lobbyAsks
                    CallLobby(
                        code: code, peek: peek, micOn: CallModel.wouldJoinWithMicrophone,
                        name: $lobbyName, asks: asks, join: asks ? askFromLobby : joinFromLobby, close: close)
                case .knocking:
                    KnockScreen(
                        code: code, name: lobbyName, count: knockCount, knock: knock, cancel: cancelKnock,
                        close: close)
                case .removed(let staticRoom):
                    AskOutcomeCard(
                        systemImage: "person.fill.xmark", title: CallCopy.removedTitle,
                        message: CallCopy.removedBody(staticRoom: staticRoom),
                        action: (CallCopy.lobbyAsk, true, { lookAgain() }), close: close, id: "call.removed")
                case .left:
                    CallEnded(peek: peek, left: true, rejoin: rejoin, close: close)
                case .over:
                    CallEnded(peek: peek, left: false, rejoin: {}, close: close)
                case .joined:
                    if let model {
                        joined(model, landscape: landscape, size: geo.size)
                    }
                }
            }
            .onChange(of: geo.size, initial: true) { _, size in
                portraitPhone = size.width < size.height && sizeClass == .compact
                model?.phoneTabs = portraitPhone
            }
        }
        .statusBarHidden(entry == .joined && !controls.visible)
        .persistentSystemOverlays(entry == .joined && !controls.visible ? .hidden : .automatic)
        .onAppear(perform: appear)
        .onDisappear {
            model?.stop()
            peek.stop()
            knock.stop()
            switcher.onSwitch = nil
        }
        .onChange(of: pinnedKey) { _, pinned in
            controls.pinned = pinned
        }
        .onChange(of: peek.state) { _, state in peekAnswered(state) }
        .onChange(of: model?.removed ?? false) { _, removed in
            // D13: removed; the pass is revoked, so it is forgotten.
            guard removed, let model else { return }
            forgetPass(model)
            entry = .removed(staticRoom: !(model.room?.dynamic ?? true))
        }
        .onChange(of: model?.passRefused ?? false) { _, refused in
            // A kept pass from an earlier open period: ask again.
            guard refused, let model else { return }
            forgetPass(model)
            lookAgain()
        }
        .onChange(of: broadcast.isActive) { _, active in
            if !active { model?.shareEnded(failure: broadcast.failure) }
        }
        .sheet(isPresented: $showPeople) {
            if let model { PeopleSheet(model: model) }
        }
        .sheet(isPresented: Binding(
            get: { model?.call.showJoin ?? false },
            set: { model?.call.showJoin = $0 }
        )) {
            if let model { JoinSheet(model: model) }
        }
        .sheet(item: Binding(
            get: { model?.call.volumeFor },
            set: { model?.call.volumeFor = $0 }
        )) { person in
            if let model { FaceVolumeSheet(person: person, call: model.call) }
        }
        // R100 (docs/103 §5.4, §5.6): a tile's or a face's Report and Block.
        .sheet(item: Binding(get: { model?.reporting }, set: { model?.reporting = $0 })) { ReportSheet(request: $0) }
        .sheet(item: Binding(get: { model?.blocking }, set: { model?.blocking = $0 })) { BlockSheet(request: $0) }
        .onChange(of: safety.blocks) { _, _ in model?.blocksChanged() }
    }

    /// The controls stay while there is nothing to fade them over: no room
    /// yet, People open, a call with no screen on its stage (docs/95 OD7),
    /// or Hold to talk held (the bar must not fade from under a finger).
    private var pinnedKey: Bool {
        guard let model else { return true }
        return model.room == nil || model.endedReason != nil || showPeople
            || (model.isCall && model.tiles.isEmpty) || model.call.talkHeld
    }

    @ViewBuilder private func joined(_ model: RoomPlayerModel, landscape: Bool, size: CGSize) -> some View {
        let isCall = model.isCall
        if isCall {
            callStage(model, landscape: landscape)
        } else {
            content(model, landscape: landscape)
            callLayer(model, landscape: landscape)
        }
        // Said, not left to the order here: once the controls have hidden and
        // come back, iOS's accessibility hit test misses their buttons though
        // a touch lands (CI, 2026-12-30). Everything from the controls up is in the
        // group, so its own order stays.
        Group {
            chrome(model, landscape: landscape)
            if isCall, model.room != nil, model.endedReason == nil, !showPeople,
                !model.waiting.isEmpty || model.askNote != nil
            {
                // R97 (D16, board PhoneCall): under the header, full width on a
                // phone and at the trailing side on an iPad; it never fades with
                // the chrome, and People open is the prompt instead.
                let wide = sizeClass == .regular
                VStack(alignment: .trailing, spacing: 8) {
                    KnockPrompt(
                        knocks: model.waiting, letIn: { model.letIn($0) }, decline: { model.decline($0) },
                        seeWho: { showPeople = true })
                    if let note = model.askNote {
                        Chip { Text(note).lineLimit(2) }
                            .accessibilityIdentifier("knock.note")
                    }
                }
                .frame(maxWidth: wide ? 420 : .infinity)
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: wide ? .topTrailing : .top)
                .padding(.top, headerInset(model, landscape: landscape))
                .animation(.snappy, value: model.waiting.map(\.knockId))
            }
            if model.room != nil, model.endedReason == nil,
                model.room?.voiceCapable == true || isCall
            {
                // docs/98 D10: above the chrome's bottom row. A call's bar fades
                // with the chrome (docs/95 OD7); a voice room's never does.
                CallBar(
                    model: model,
                    onShare: {
                        controls.touch()
                        model.startShare(session: broadcast, capture: capture, settings: settings)
                    },
                    onLeave: leaveCall
                )
                .frame(maxHeight: .infinity, alignment: .bottom)
                .padding(.bottom, landscape ? 12 : 72)
                .opacity(isCall && !controls.visible ? 0 : 1)
                .allowsHitTesting(!isCall || controls.visible)
                .animation(.easeOut(duration: 0.25), value: controls.visible)
                .simultaneousGesture(TapGesture().onEnded { controls.touch() })
            }
            if let reason = model.endedReason {
                PlayerCard(
                    card: .init(
                        systemImage: "square.grid.2x2",
                        title: startCall && model.room == nil ? CallCopy.callFailedTitle : "Room closed",
                        body: reason, canRetry: true),
                    close: close, retry: model.start)
            } else if model.room == nil {
                VStack(spacing: 14) {
                    ProgressView().controlSize(.large).tint(Theme.text)
                    Text(startCall && model.code.isEmpty ? CallCopy.callStarting : "Joining \(model.code)…")
                        .font(.subheadline).foregroundStyle(Theme.muted)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .zIndex(1)
    }

    private var closeButton: some View {
        GlassCircleButton(systemImage: "xmark", label: "Close", action: close)
            .padding(16)
            .accessibilityIdentifier("room.close")
    }

    // MARK: Entering and leaving (docs/95 §5.10)

    private func appear() {
        guard model == nil, entry == .joined || entry == .looking else { return }
        if startCall {
            // An empty call is its own waiting room: no look first.
            startModel(nickname: settings.nickname, mintCall: true)
            return
        }
        let relay = linkRelay ?? settings.relayURL
        lobbyName = linkNick ?? settings.nickname
        entry = .looking
        peek.start(
            relay: relay, code: code, insecure: settings.insecure, certHashes: settings.certHashes(for: relay))
    }

    /// The look decides once (§5.10): a call shows the lobby; anything else
    /// — a room without cameras, no answer, an older relay — joins as before.
    private func peekAnswered(_ state: PeekModel.State) {
        switch entry {
        case .looking:
            switch state {
            case .looking: break
            case .seen(let info) where info.cameras:
                entry = .lobby
            case .seen, .unavailable:
                peek.stop()
                entry = .joined
                startModel(nickname: lobbyName)
            case .ended:
                entry = .over
            }
        case .lobby:
            if state == .ended { entry = .over }
        default:
            break
        }
    }

    /// The space the header takes, for what sits under it.
    private func headerInset(_ model: RoomPlayerModel, landscape: Bool) -> CGFloat {
        (landscape ? 64 : 112) + (AppRouter.chip(for: linkRelay) != nil || model.localRelay != nil ? 52 : 0)
    }

    /// The relay this screen joins on (a link's, or the one in Settings).
    private var joinRelay: String { linkRelay ?? settings.relayURL }

    /// R97 (docs/100 D2, D26): a grant of yours that walks into a call
    /// that asks — a pass kept from a Let in, or a static room's attach
    /// key. Credentials from the Keychain, for this relay and room only.
    private var heldPass: String { identity.roomCredential(.pass, relay: joinRelay, code: code) }
    private var heldAttachKey: String { identity.roomCredential(.attachKey, relay: joinRelay, code: code) }

    /// The lobby asks (§5.2) when the call does and you hold nothing that
    /// walks in.
    private var lobbyAsks: Bool {
        guard case .seen(let info) = peek.state, info.asks else { return false }
        return heldPass.isEmpty && heldAttachKey.isEmpty
    }

    /// Ask to join (§5.3): the lobby becomes the wait; Let in lands in the
    /// call exactly as Join call does (D17); a call that no longer asks is
    /// joined as before.
    private func askFromLobby() {
        let name = PeopleSheet.clamp(lobbyName.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !name.isEmpty else { return }
        if name != settings.nickname { settings.nickname = name }
        lobbyName = name
        if case .seen(let info) = peek.state { knockCount = Int(info.count) } else { knockCount = nil }
        peek.stop()
        entry = .knocking
        let relay = joinRelay
        knock.onAdmitted = { [identity, code] pass in
            identity.setRoomCredential(pass, .pass, relay: relay, code: code)
            entry = .joined
            startModel(nickname: name, passHex: pass)
        }
        knock.onNotAsking = {
            entry = .joined
            startModel(nickname: name)
        }
        knock.start(
            relay: relay, code: code, name: name, insecure: settings.insecure,
            certHashes: settings.certHashes(for: relay))
    }

    /// Cancel: back to the lobby, which looks again.
    private func cancelKnock() {
        knock.stop()
        entry = .lobby
        peek.start(
            relay: joinRelay, code: code, insecure: settings.insecure, certHashes: settings.certHashes(for: joinRelay))
    }

    /// Back to the start of the way in: a fresh look, then the lobby.
    private func lookAgain() {
        model?.stop()
        model = nil
        knock.stop()
        entry = .looking
        peek.start(
            relay: joinRelay, code: code, insecure: settings.insecure, certHashes: settings.certHashes(for: joinRelay))
    }

    private func forgetPass(_ model: RoomPlayerModel) {
        let room = model.room?.code ?? model.code
        guard !room.isEmpty else { return }
        identity.setRoomCredential("", .pass, relay: joinRelay, code: room)
    }

    private func joinFromLobby() {
        let name = PeopleSheet.clamp(lobbyName.trimmingCharacters(in: .whitespacesAndNewlines))
        if !name.isEmpty, name != settings.nickname { settings.nickname = name }
        peek.stop()
        entry = .joined
        startModel(nickname: name)
    }

    /// The bar's Leave in a call: the room is left (voice, camera and a
    /// shared screen with it), and the after-call screen looks at who is
    /// still there.
    private func leaveCall() {
        guard let model else { return close() }
        guard model.isCall else { return close() }
        let relay = model.relayUrl, code = model.code, insecure = model.insecure, pins = model.certHashes
        model.stop()
        entry = .left
        peek.start(relay: relay, code: code, insecure: insecure, certHashes: pins)
    }

    /// Rejoin: straight back in, no lobby, as the creator again when this
    /// screen started the call.
    private func rejoin() {
        guard let old = model else { return }
        peek.stop()
        entry = .joined
        let m = RoomPlayerModel(
            code: old.code, relayUrl: old.relayUrl, insecure: old.insecure, nickname: old.nickname,
            certHashes: old.certHashes, creatorToken: old.creatorToken, passHex: old.passHex,
            attachKey: old.attachKey)
        wire(m, relay: old.relayUrl)
        model = m
        controls.pinned = true
        m.start()
    }

    /// `passHex`: a Let in's pass; nil uses the one kept for this room.
    private func startModel(nickname: String, mintCall: Bool = false, passHex: String? = nil) {
        guard model == nil else { return }
        let relay = mintCall ? settings.relayURL : (linkRelay ?? settings.relayURL)
        let pass = mintCall ? "" : (passHex ?? heldPass)
        let attachKey = mintCall ? "" : heldAttachKey
        let m: RoomPlayerModel
        if mintCall {
            m = RoomPlayerModel(
                code: "", relayUrl: settings.relayURL, insecure: settings.insecure, nickname: nickname,
                certHashes: settings.relayCertHashes, mintCall: true,
                publishSecret: capture.publishSecret(settings), askRequested: settings.callAsk)
        } else if relay == settings.relayURL {
            // R74 (docs/76 §6.12): on home, a held party relay takes the
            // room at once; otherwise it is watched on home with lr=1, and
            // a fresh offer on its room session switches it, once, as the
            // player does. Another stream ends an opt-out picked elsewhere
            // (OD18).
            switcher.enterStream(LocalRelaySwitcher.roomStream(code))
            let t = switcher.target(home: settings.relayURL, homeCertHashes: settings.relayCertHashes)
            m = RoomPlayerModel(
                code: code, relayUrl: t.url, insecure: t.pop == nil ? settings.insecure : false,
                nickname: nickname, certHashes: t.certHashes, followOffers: t.followOffers,
                localRelay: t.pop,
                home: WatchModel.Endpoint(
                    url: settings.relayURL, insecure: settings.insecure, certHashes: settings.relayCertHashes),
                passHex: pass, attachKey: attachKey)
            m.onOffer = { [switcher, home = settings.relayURL] offer in
                switcher.consider(offer, live: false, home: home)
            }
            m.onLocalRelayFailed = { [switcher, weak m] in switcher.refused(pop: m?.localRelay) }
            switcher.onSwitch = { [weak m, home = settings.relayURL] pop in
                if pop.home == home { m?.switchTo(pop) }
            }
        } else {
            m = RoomPlayerModel(
                code: code, relayUrl: relay, insecure: settings.insecure,
                nickname: nickname, certHashes: settings.certHashes(for: relay), passHex: pass,
                attachKey: attachKey)
        }
        wire(m, relay: relay)
        model = m
        controls.pinned = true
        m.start()
    }

    /// Your rooms (K12): the room moves to the front once, then keeps the
    /// name the relay gives it.
    private func wire(_ m: RoomPlayerModel, relay: String) {
        m.phoneTabs = portraitPhone
        // R100 (docs/103 D18): the core decides what a block hides.
        m.blocker = { [safety] room in safety.roomBlocks(relay: relay, room: room) }
        m.call.reportPerson = { [weak m, safety] p in m?.reporting = m?.reportRequest(person: p, safety: safety) }
        m.call.blockPerson = { [weak m, safety] p in m?.blocking = m?.blockRequest(person: p, safety: safety) }
        // R97 (§5.5): the pass is the room grant a later join presents,
        // kept for this relay and room only (docs/68 D5a).
        m.onPass = { [identity, weak m] pass in
            guard let code = m?.room?.code ?? m?.code, !code.isEmpty else { return }
            identity.setRoomCredential(pass, .pass, relay: relay, code: code)
        }
        m.onRoom = { [settings] room, first in
            if first {
                settings.noteRoom(room.code, name: room.displayName, server: relay)
            } else {
                settings.nameRoom(room.code, name: room.displayName, server: relay)
            }
        }
    }

    private func close() {
        model?.stop()
        peek.stop()
        knock.stop()
        router.screen = nil
    }

    // MARK: The call's stage (docs/95 D8, D9; docs/98 §3.6)

    @ViewBuilder private func callStage(_ model: RoomPlayerModel, landscape: Bool) -> some View {
        if let room = model.room {
            let call = model.call
            let people = call.stagePeople(in: room)
            let you = people.first(where: \.isYou) ?? call.selfPerson(in: room)
            let others = people.filter { !$0.isYou }
            let shown = Set(model.tiles.map(\.broadcastId))
            // The bar, and the line above it while it says something.
            let line = model.shareError != nil || call.statusLine(call: true) != nil
            let clearance = CallMetrics.barClearance(landscape: landscape) + (line ? (landscape ? 52 : 64) : 0)
            let topInset = headerInset(model, landscape: landscape)
            let ownOnStage = model.sharedId.map { id in
                shown.contains(id)
                    && (model.layout == .fit || model.focused?.broadcastId == id)
            } ?? false
            ZStack {
                if model.tiles.isEmpty {
                    if others.isEmpty {
                        // Centred in the space above your circle and the bar.
                        InviteCard(
                            link: roomLink(code: room.code, grant: nil, relay: joinRelay), wide: sizeClass == .regular,
                            askLine: CallCopy.inviteAskLine(requested: model.askRequested, room: room))
                            .padding(.top, topInset)
                            .padding(.bottom, clearance + CallMetrics.selfBubble + 24)
                    } else {
                        CallPeopleTiles(people: others, call: call, landscape: landscape, barClearance: clearance)
                    }
                } else if model.phoneTabs && model.tiles.count >= 2 {
                    PhoneScreensPage(
                        model: model, controls: controls, others: others, barClearance: clearance,
                        topInset: topInset
                    ) { showPeople = true }
                } else {
                    content(model, landscape: landscape)
                    // The people not riding a screen of their own.
                    let column = others.filter { p in p.stream.map { !shown.contains($0) } ?? true }
                    if !column.isEmpty {
                        FaceColumn(
                            people: column, call: call, topInset: topInset, bottomInset: clearance
                        ) { showPeople = true }
                    }
                }
                if !ownOnStage {
                    SelfCircle(person: you, call: call)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                        .padding(.trailing, 14)
                        .padding(.bottom, clearance)
                }
            }
        }
    }

    // MARK: The call in a room with voice and no cameras (docs/98 D12)

    /// The people in the call: the stage when nothing is streamed, a column
    /// of faces over the streams otherwise.
    @ViewBuilder private func callLayer(_ model: RoomPlayerModel, landscape: Bool) -> some View {
        if let room = model.room {
            let people = model.call.people(in: room)
            if !people.isEmpty {
                if model.tiles.isEmpty {
                    PeopleStage(people: people, call: model.call, landscape: landscape)
                } else {
                    FaceStack(people: people, call: model.call) { showPeople = true }
                        .padding(.top, 120)
                        .padding(.bottom, 150)
                }
            }
        }
    }

    // MARK: Layout (D19, D26)

    /// Grid columns: portrait is one column up to four streams and two
    /// above; landscape 2 × 2 up to four and three above. An iPad adds one
    /// above four (D26).
    static func columns(count: Int, landscape: Bool, wide: Bool) -> Int {
        if count <= 1 { return 1 }
        if count <= 4 { return landscape ? 2 : (wide ? 2 : 1) }
        let base = landscape ? 3 : 2
        return wide ? base + 1 : base
    }

    /// The largest 16:9 tile that lets `count` tiles in `columns` fit
    /// `space` whole. The grid never scrolls: when the rows are too tall
    /// for the screen the tiles shrink, and the black around them is the
    /// letterbox.
    static func tileSize(count: Int, columns: Int, in space: CGSize, spacing: CGFloat = 2) -> CGSize {
        let cols = max(columns, 1)
        let rows = max((count + cols - 1) / cols, 1)
        let byWidth = (space.width - CGFloat(cols - 1) * spacing) / CGFloat(cols)
        let byHeight = (space.height - CGFloat(rows - 1) * spacing) / CGFloat(rows) * 16 / 9
        let width = max(min(byWidth, byHeight), 0)
        return CGSize(width: width, height: width * 9 / 16)
    }

    @ViewBuilder private func content(_ model: RoomPlayerModel, landscape: Bool) -> some View {
        switch model.layout {
        case .grid: grid(model, landscape: landscape)
        case .fit: fit(model, landscape: landscape)
        case .focus: focus(model, landscape: landscape)
        }
    }

    private func grid(_ model: RoomPlayerModel, landscape: Bool) -> some View {
        let tiles = model.tiles
        let n = Self.columns(count: tiles.count, landscape: landscape, wide: sizeClass == .regular)
        return VStack(spacing: 8) {
            RoomGridLayout(columns: n, spacing: 2) {
                ForEach(tiles, id: \.broadcastId) { tile in
                    RoomTileView(tile: tile, model: model, controls: controls)
                }
            }
            if tiles.count > RoomPlayerModel.maxPlaying {
                Text("Four play at once. Tap a paused stream to play it instead.")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("room.hint")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .ignoresSafeArea(edges: landscape ? .all : [])
        .contentShape(.rect)
        .onTapGesture { controls.toggle() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("room.grid")
    }

    /// R83 Fit (docs/87): every stream at its own shape, placed by
    /// `FitLayout` so as much of the screen as the shapes allow is video.
    private func fit(_ model: RoomPlayerModel, landscape: Bool) -> some View {
        let tiles = model.tiles
        let aspects = model.aspects
        return VStack(spacing: 8) {
            RoomFitLayout(aspects: aspects, spacing: 2) {
                ForEach(tiles, id: \.broadcastId) { tile in
                    RoomTileView(tile: tile, model: model, controls: controls)
                }
            }
            .animation(.snappy, value: aspects)
            if tiles.count > RoomPlayerModel.maxPlaying {
                Text("Four play at once. Tap a paused stream to play it instead.")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("room.hint")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .ignoresSafeArea(edges: landscape ? .all : [])
        .contentShape(.rect)
        .onTapGesture { controls.toggle() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("room.fit")
    }

    private func focus(_ model: RoomPlayerModel, landscape: Bool) -> some View {
        VStack(spacing: 2) {
            Spacer(minLength: 0)
            if let tile = model.focused {
                RoomTileView(tile: tile, model: model, controls: controls, large: true)
                    .aspectRatio(16 / 9, contentMode: .fit)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            Spacer(minLength: 0)
            let others = model.tiles.filter { $0.broadcastId != model.focused?.broadcastId }
            if !others.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 2) {
                        ForEach(others, id: \.broadcastId) { tile in
                            RoomTileView(tile: tile, model: model, controls: controls, thumb: true)
                                .aspectRatio(16 / 9, contentMode: .fit)
                                .frame(height: landscape ? 72 : 96)
                        }
                    }
                }
                .scrollIndicators(.hidden)
                .padding(.bottom, landscape ? 60 : 64)
                .accessibilityIdentifier("room.strip")
            }
        }
        .contentShape(.rect)
        .onTapGesture { controls.toggle() }
    }

    // MARK: Controls

    private func chrome(_ model: RoomPlayerModel, landscape: Bool) -> some View {
        PlayerChrome(controls: controls) {
            // docs/95 D10: a call's Leave is in its bar.
            if !model.isCall {
                GlassCircleButton(systemImage: "xmark", label: "Leave the room", action: close)
                    .accessibilityIdentifier("room.close")
            }
            if model.reconnectAttempt != nil {
                ReconnectingChip()
            } else if model.room != nil {
                Chip { Text("\(model.streamingCount) streaming").monospacedDigit() }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("room.streaming")
            }
        } topTrailing: {
            if let room = model.room {
                CodePill(code: room.code, link: roomLink(code: room.code, grant: nil, relay: joinRelay), onCopy: controls.touch)
                    .accessibilityLabel("Copy room link")
                // D16: who waits shows on People.
                PeopleButton(waiting: model.isCall ? model.waiting.count : 0) { showPeople = true }
                    .accessibilityIdentifier("room.people")
            }
        } below: {
            if let chip = AppRouter.chip(for: linkRelay) { ServerChip(url: chip) }
            // R74 (docs/76 §7.3, item 43.6): the party's local relay this
            // room is watched on, and the way back to home for this room.
            if let pop = model.localRelay {
                Menu {
                    Button("Use \(LocalRelayCopy.homeHost(settings)) instead") {
                        switcher.optOut(stream: LocalRelaySwitcher.roomStream(code), pop: pop)
                        model.useHome()
                        controls.touch()
                    }
                    .accessibilityIdentifier("room.localRelay.optOut")
                } label: {
                    Chip {
                        Image(systemName: "wifi")
                        Text("\(pop.name) · local relay").lineLimit(1)
                    }
                }
                .accessibilityIdentifier("room.localRelay")
            }
        } bottomLeading: {
            if model.isCall {
                // docs/95 D8, OD8: the stage arranges itself; with two or
                // more screens, All screens or One big.
                if model.tiles.count >= 2 && !model.phoneTabs {
                    ScreensSwitch(choice: model.call.screens) { model.setScreens($0); controls.touch() }
                }
            } else if model.room != nil {
                LayoutToggle(layout: Binding(get: { model.layout }, set: { model.layout = $0; controls.touch() }))
            }
        } bottomTrailing: {
            PlayerSettingsMenu(
                preset: Binding(get: { model.preset }, set: { model.preset = $0; controls.touch() }),
                shareURL: roomLink(code: model.room?.code ?? code, grant: nil, relay: joinRelay))
            FullScreenButton(isLandscape: landscape)
        }
    }
}

/// The room grid (D19): rows of 16:9 tiles, sized by
/// `RoomPlayerScreen.tileSize` to fit the space it's offered and centred in
/// it, so it never needs to scroll. A short last row keeps to the left, as
/// a grid's does.
struct RoomGridLayout: Layout {
    let columns: Int
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let space = proposal.replacingUnspecifiedDimensions(by: CGSize(width: 393, height: 852))
        return gridSize(count: subviews.count, in: space)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let tile = RoomPlayerScreen.tileSize(count: subviews.count, columns: columns, in: bounds.size, spacing: spacing)
        let grid = gridSize(count: subviews.count, in: bounds.size)
        let origin = CGPoint(x: bounds.midX - grid.width / 2, y: bounds.midY - grid.height / 2)
        let cols = max(columns, 1)
        for (i, subview) in subviews.enumerated() {
            let x = origin.x + CGFloat(i % cols) * (tile.width + spacing)
            let y = origin.y + CGFloat(i / cols) * (tile.height + spacing)
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(tile))
        }
    }

    private func gridSize(count: Int, in space: CGSize) -> CGSize {
        guard count > 0 else { return .zero }
        let tile = RoomPlayerScreen.tileSize(count: count, columns: columns, in: space, spacing: spacing)
        let cols = min(max(columns, 1), count)
        let rows = (count + max(columns, 1) - 1) / max(columns, 1)
        return CGSize(
            width: CGFloat(cols) * tile.width + CGFloat(cols - 1) * spacing,
            height: CGFloat(rows) * tile.height + CGFloat(rows - 1) * spacing)
    }
}

/// R83 Fit (docs/87): each tile at its stream's own shape, where
/// `FitLayout` puts it in the space offered. The cache keeps the last
/// result, so a rotation or a resize keeps the arrangement in use unless a
/// better one is clearly better (D5).
struct RoomFitLayout: Layout {
    let aspects: [Double]
    let spacing: CGFloat

    final class Cache {
        var previous: FitLayout.Result?
    }

    func makeCache(subviews: Subviews) -> Cache { Cache() }

    /// Kept across subview changes: `FitLayout` starts fresh by itself when
    /// the shapes or the count differ.
    func updateCache(_ cache: inout Cache, subviews: Subviews) {}

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        proposal.replacingUnspecifiedDimensions(by: CGSize(width: 393, height: 852))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        let result = FitLayout.layout(aspects, in: bounds.size, gap: spacing, previous: cache.previous)
        cache.previous = result
        for (i, subview) in subviews.enumerated() {
            guard i < result.rects.count else {
                subview.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: .zero)
                continue
            }
            let rect = result.rects[i]
            subview.place(
                at: CGPoint(x: bounds.minX + rect.minX, y: bounds.minY + rect.minY),
                proposal: ProposedViewSize(rect.size))
        }
    }
}

/// Grid / Fit / Focus, a glass segmented control with icon and label
/// (docs/70 §3.3, OD9; Fit from R83).
struct LayoutToggle: View {
    @Binding var layout: RoomPlayerModel.Layout

    var body: some View {
        HStack(spacing: 2) {
            segment(.grid, symbol: "square.grid.2x2")
            segment(.fit, symbol: "rectangle.3.group")
            segment(.focus, symbol: "rectangle.split.3x1")
        }
        .padding(3)
        .glassEffect(.regular, in: .capsule)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Layout")
    }

    private func segment(_ value: RoomPlayerModel.Layout, symbol: String) -> some View {
        let on = layout == value
        return Button {
            layout = value
        } label: {
            Label(value.rawValue, systemImage: symbol)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(on ? Theme.text : Theme.muted)
                .padding(.horizontal, 12)
                .frame(height: 32)
                .background(on ? Theme.text.opacity(0.14) : .clear, in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("room.layout.\(value.rawValue.lowercased())")
    }
}

/// One stream in the room (D19): its video, its name chip, and the away
/// card or the play badge over it.
struct RoomTileView: View {
    let tile: RoomTile
    let model: RoomPlayerModel
    let controls: ControlsVisibility
    @Environment(Safety.self) private var safety
    var large = false
    /// A thumbnail in One big's strip: its sharer's face is small.
    var thumb = false

    /// Who shares this screen, in a call: you on your own (not on a
    /// thumbnail, where the corner circle stands for you), else its owner.
    private var sharer: CallPerson? {
        guard let room = model.room else { return nil }
        if model.sharedId == tile.broadcastId {
            return thumb ? nil : model.call.selfPerson(in: room)
        }
        return model.call.stagePeople(in: room).first { !$0.isYou && $0.stream == tile.broadcastId }
    }

    /// The tile's label, or its code when the broadcaster gave no name.
    private var name: String { tile.label.isEmpty ? tile.broadcastId : tile.label }

    var body: some View {
        let playing = model.isPlaying(tile.broadcastId)
        ZStack(alignment: .topLeading) {
            Color(white: 0.06)
            if let engine = model.engines[tile.broadcastId] {
                PlayerView(layer: engine.displayLayer)
            }
            if !tile.live {
                VStack(spacing: 4) {
                    Text("\(name) is away")
                        .font(large ? .headline : .footnote.weight(.semibold))
                        .foregroundStyle(Theme.text)
                    Text("Their stream comes back here on its own.")
                        .font(large ? .subheadline : .caption2)
                        .foregroundStyle(Theme.muted)
                        .multilineTextAlignment(.center)
                }
                .padding(8)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(.black.opacity(0.55))
            } else if !playing, model.layout.showsAll {
                // Grid and Fit: in Focus a tap focuses, it doesn't play.
                Image(systemName: "play.fill")
                    .font(.system(size: large ? 22 : 15, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .frame(width: large ? 52 : 38, height: large ? 52 : 38)
                    .glassEffect(.regular, in: .circle)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityHidden(true)
            }
            nameChip
                .padding(6)
        }
        .overlay {
            // docs/95 OD19, OD18: in a call, the sharer's face rides the top
            // right of their screen; yours is your self view, never twice.
            if model.isCall, let p = sharer {
                SharerFace(person: p, call: model.call, fixedSize: thumb ? 28 : nil)
            }
        }
        .clipped()
        .contentShape(.rect)
        // R100 (docs/103 §5.4, §5.6): the tile's menu, never on your own.
        .contextMenu {
            if model.sharedId != tile.broadcastId {
                if model.reportOffered {
                    Button("Report stream", systemImage: "flag") {
                        model.reporting = model.reportRequest(stream: tile, safety: safety)
                    }
                    .accessibilityIdentifier("room.tile.report")
                }
                Button("Block stream", systemImage: "hand.raised", role: .destructive) {
                    model.blocking = model.blockRequest(stream: tile, safety: safety)
                }
                .accessibilityIdentifier("room.tile.block")
            }
        }
        // A tap that swaps or focuses a stream shows the controls with it;
        // one on a stream already playing or in focus is a tap on the
        // video, and shows or hides them as on a single stream.
        .onTapGesture {
            if model.tap(tile.broadcastId) {
                controls.show()
            } else {
                controls.toggle()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText(playing: playing))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("room.tile.\(tile.broadcastId)")
    }

    private var nameChip: some View {
        HStack(spacing: 5) {
            Circle()
                .fill(tile.live ? Theme.live : Theme.warn)
                .frame(width: 7, height: 7)
            Text(name)
                .lineLimit(1)
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(Theme.text)
        .padding(.horizontal, 8)
        .frame(height: 24)
        .glassEffect(.regular, in: .capsule)
    }

    private func accessibilityText(playing: Bool) -> String {
        let name = self.name
        if !tile.live { return "\(name), away" }
        if playing { return "\(name), playing" }
        return model.layout.showsAll ? "\(name), paused. Tap to play" : "\(name). Tap to focus"
    }
}
