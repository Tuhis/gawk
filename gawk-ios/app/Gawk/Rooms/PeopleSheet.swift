import SwiftUI

/// People (docs/70 C2c, D20): the web room's people panel as a sheet
/// (`RoomPanel.tsx`, without its chat placeholder). A tap on a stream
/// focuses it; your own row's Edit renames you in the room and in Settings.
/// This is where the web's "Watching as …" bar went (OD9).
struct PeopleSheet: View {
    let model: RoomPlayerModel
    @Environment(AppSettings.self) private var settings
    @Environment(Safety.self) private var safety
    @Environment(\.dismiss) private var dismiss
    /// R100 (docs/103 §5.4, §5.6): Report and Block from a row's menu.
    @State private var reporting: ReportRequest?
    @State private var blocking: BlockRequest?
    @State private var editing = false
    @State private var newName = ""
    /// The voice row whose volume is open (docs/98 D14).
    @State private var volumeOpen: String?
    @State private var confirmEnd = false
    /// R97 (docs/100 D13): the person Remove from call asks about.
    @State private var removing: CallPerson?

    /// The wire's `MaxRoomNicknameLen`, in UTF-8 bytes.
    static let maxNicknameBytes = 32

    var body: some View {
        NavigationStack {
            List {
                if let room = model.room {
                    if !room.tiles.isEmpty {
                    Section {
                        ForEach(room.tiles, id: \.broadcastId) { tile in
                            Button {
                                model.focus(tile.broadcastId)
                                dismiss()
                            } label: {
                                HStack(spacing: 12) {
                                    Circle().fill(tile.live ? Theme.live : Theme.warn).frame(width: 8, height: 8)
                                    Text(tile.label.isEmpty ? tile.broadcastId : tile.label)
                                        .foregroundStyle(Theme.text)
                                    Spacer(minLength: 8)
                                    Label("\(tile.viewerCount)", systemImage: "eye")
                                        .font(.footnote.monospacedDigit())
                                        .foregroundStyle(Theme.muted)
                                        .accessibilityLabel("\(tile.viewerCount) watching")
                                }
                            }
                            .accessibilityIdentifier("people.stream.\(tile.broadcastId)")
                            .contextMenu {
                                // R100: the room's stream list, never your own.
                                if model.sharedId != tile.broadcastId {
                                    safetyItems(
                                        id: tile.broadcastId, reportLabel: "Report stream", blockLabel: "Block stream",
                                        report: { reporting = model.reportRequest(stream: tile, safety: safety) },
                                        block: { blocking = model.blockRequest(stream: tile, safety: safety) })
                                }
                            }
                            .gawkRow()
                        }
                    } header: {
                        SectionHeader("Streaming")
                    }
                    }
                    if room.camerasCapable {
                        callPeople(room)
                    } else {
                    if room.voiceCapable {
                        voiceSection(room)
                    }
                    Section {
                        // You first, where Edit is in reach; then the
                        // relay's order.
                        ForEach(room.people.filter { $0.id == room.yourId } + room.people.filter { $0.id != room.yourId }, id: \.id) { p in
                            if model.blocks.people.contains(p.id) && p.id != room.yourId {
                                blockedRow(p.id)
                            } else {
                            HStack(spacing: 12) {
                                HStack(spacing: 12) {
                                    Avatars(people: [p])
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(p.id == room.yourId ? "\(p.nickname) (you)" : p.nickname)
                                            .foregroundStyle(Theme.text)
                                        Text(p.streaming ? "Streaming" : "Watching")
                                            .font(.footnote)
                                            .foregroundStyle(Theme.muted)
                                    }
                                }
                                .accessibilityElement(children: .combine)
                                Spacer(minLength: 8)
                                if p.id == room.yourId {
                                    Button("Edit") {
                                        newName = p.nickname
                                        editing = true
                                    }
                                    .buttonStyle(.borderless)
                                    .foregroundStyle(Theme.accentText)
                                    .accessibilityLabel("Edit your nickname")
                                    .accessibilityIdentifier("people.edit")
                                } else {
                                    personMenu(id: "p\(p.id)", name: p.nickname) {
                                        safetyItems(
                                            id: "p\(p.id)", reportLabel: "Report", blockLabel: "Block",
                                            report: { reporting = model.reportRequest(participant: p.id, name: p.nickname, safety: safety) },
                                            block: { blocking = model.blockRequest(participant: p.id, name: p.nickname, safety: safety) })
                                    }
                                }
                            }
                            .gawkRow()
                            }
                        }
                    } header: {
                        SectionHeader("People")
                    }
                    }
                }
            }
            .gawkList()
            .navigationTitle(model.room.map { $0.displayName.isEmpty ? $0.code : $0.displayName } ?? model.code)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text(model.room.map { $0.displayName.isEmpty ? $0.code : $0.displayName } ?? model.code)
                            .font(.headline)
                        Text("Room \(model.room?.code ?? model.code)")
                            .font(.caption)
                            .foregroundStyle(Theme.muted)
                    }
                    .accessibilityElement(children: .combine)
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
            .sheet(item: $reporting) { ReportSheet(request: $0) }
            .sheet(item: $blocking) { BlockSheet(request: $0) }
            .alert("Your nickname", isPresented: $editing) {
                TextField("Nickname", text: $newName)
                    .textInputAutocapitalization(.words)
                    .accessibilityIdentifier("people.nickname")
                Button("Save") { rename() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Shown to others in the room.")
            }
        }
        .presentationDetents([.medium, .large])
        .presentationSizing(.form)
    }

    /// A call's people (docs/95 D15, OD9): no Voice section (the bar has
    /// it), no kind line under a name, "listening" for someone who has no
    /// microphone on (OD15), and the creator's End.
    @ViewBuilder private func callPeople(_ room: RoomView) -> some View {
        let call = model.call
        let people = call.stagePeople(in: room)
        if room.keeper && room.askCapable {
            askSwitch(room)
        }
        if !model.waiting.isEmpty {
            waitingSection(model.waiting)
        } else if let note = model.askNote {
            Section {
                answerNote(note)
            }
        }
        Section {
            ForEach(people) { p in
                HStack(spacing: 12) {
                    HStack(spacing: 12) {
                        Text(RoomText.initial(p.name))
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.accentText)
                            .frame(width: 30, height: 30)
                            .background(Theme.s3, in: .circle)
                            .overlay(Circle().stroke(call.isSpeaking(p) ? Theme.ok : .clear, lineWidth: 2))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(p.isYou ? "\(p.name) (you)" : p.name)
                                .foregroundStyle(call.isSpeaking(p) ? Theme.ok : Theme.text)
                            if p.listening {
                                Text(CallCopy.listeningRow)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.muted)
                            }
                        }
                        Spacer(minLength: 8)
                        if p.deafened {
                            Image(systemName: "speaker.slash.fill").foregroundStyle(Theme.muted)
                                .accessibilityLabel("Deafened")
                        } else if p.muted && !p.listening && p.session != nil {
                            Image(systemName: "mic.slash.fill").foregroundStyle(Theme.muted)
                                .accessibilityLabel("Muted")
                        }
                    }
                    .accessibilityElement(children: .combine)
                    if p.isYou {
                        Button("Edit") {
                            newName = p.name
                            editing = true
                        }
                        .buttonStyle(.borderless)
                        .foregroundStyle(Theme.accentText)
                        .accessibilityLabel("Edit your nickname")
                        .accessibilityIdentifier("people.edit")
                    } else if p.session != nil, call.inVoice {
                        Button {
                            dismiss()
                            call.volumeFor = p
                        } label: {
                            Image(systemName: "speaker.wave.2")
                        }
                        .buttonStyle(.borderless)
                        .foregroundStyle(Theme.accentText)
                        .accessibilityLabel("Volume of \(p.name)")
                    }
                    if !p.isYou {
                        // D13: a keeper's Remove, in a call that asks only;
                        // R100: Report and Block for everyone else.
                        personMenu(id: p.id, name: p.name) {
                            if canRemove(p, in: room) {
                                Button(CallCopy.removeLabel, systemImage: "person.fill.xmark", role: .destructive) {
                                    removing = p
                                }
                                .accessibilityIdentifier("people.remove.\(p.id)")
                            }
                            safetyItems(
                                id: p.id, reportLabel: "Report", blockLabel: "Block",
                                report: { reporting = model.reportRequest(person: p, safety: safety) },
                                block: { blocking = model.blockRequest(person: p, safety: safety) })
                        }
                    }
                }
                .accessibilityIdentifier("people.person.\(p.id)")
                .gawkRow()
            }
            ForEach(model.blockedHere, id: \.self) { id in
                blockedRow(id)
            }
        } header: {
            SectionHeader("People · \(people.count)")
        }
        .confirmationDialog(
            removing.map { CallCopy.removeConfirmTitle($0.name) } ?? CallCopy.removeLabel,
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible,
            presenting: removing
        ) { p in
            Button(CallCopy.removeConfirm, role: .destructive) {
                if let id = p.participantId { model.remove(id) }
                removing = nil
            }
            .accessibilityIdentifier("people.remove.confirm")
            Button(CallCopy.knockCancel, role: .cancel) { removing = nil }
        } message: { _ in
            Text(CallCopy.removeLine)
        }
        if room.creator {
            Section {
                Button(CallCopy.endRoom, role: .destructive) { confirmEnd = true }
                    .foregroundStyle(Theme.dangerText)
                    .accessibilityIdentifier("people.endRoom")
                    .gawkRow()
                    .confirmationDialog(CallCopy.endRoom, isPresented: $confirmEnd, titleVisibility: .visible) {
                        Button(CallCopy.endRoom, role: .destructive) {
                            model.endRoom()
                            dismiss()
                        }
                    } message: {
                        Text(CallCopy.endRoomConfirm)
                    }
            }
        }
    }

    // MARK: Ask to join (R97, docs/100 §5.4, D26)

    /// Remove is a keeper's, in a call that asks, for someone else in the
    /// room (never a native Mumble user, who is not a participant).
    private func canRemove(_ p: CallPerson, in room: RoomView) -> Bool {
        room.keeper && room.askToJoin && !p.isYou && p.participantId != nil
    }

    /// The keepers' switch at the top of People: drawn exactly while the
    /// room's latest AskToJoin has the keeper bit.
    private func askSwitch(_ room: RoomView) -> some View {
        Section {
            Toggle(isOn: Binding(get: { room.askToJoin }, set: { model.setAskToJoin($0) })) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(CallCopy.askSwitchLabel)
                        .foregroundStyle(Theme.text)
                    Text(CallCopy.askSwitchLine(staticRoom: !room.dynamic))
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .tint(Theme.accent)
            .accessibilityIdentifier("people.askToJoin")
            .gawkRow()
        }
    }

    /// Waiting · N (board PanelSetting): oldest first, each with how long
    /// they waited, "asked before", Decline and Let in; Let everyone in in
    /// the head; the answer line under the list.
    private func waitingSection(_ waiting: [Knocker]) -> some View {
        Section {
            ForEach(waiting, id: \.knockId) { k in
                HStack(spacing: 12) {
                    HStack(spacing: 12) {
                        Text(RoomText.initial(k.nickname))
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.accentText)
                            .frame(width: 30, height: 30)
                            .background(Theme.s3, in: .circle)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(k.nickname)
                                .foregroundStyle(Theme.text)
                                .lineLimit(1)
                            Text(
                                [CallCopy.waitedLabel(seconds: Int(k.waitedSecs)), k.askedBefore ? CallCopy.askedBefore : nil]
                                    .compactMap { $0 }.joined(separator: " · ")
                            )
                            .font(.footnote)
                            .foregroundStyle(k.askedBefore ? Theme.warnText : Theme.muted)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    Spacer(minLength: 8)
                    Button {
                        model.decline(k.knockId)
                    } label: {
                        Image(systemName: "xmark")
                            .frame(width: 44, height: 44)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(Theme.muted)
                    .accessibilityLabel(CallCopy.declineName(k.nickname))
                    .accessibilityIdentifier("people.knock.decline.\(k.knockId)")
                    Button(CallCopy.letIn) { model.letIn(k.knockId) }
                        .buttonStyle(.glassProminent)
                        .tint(Theme.accent)
                        .accessibilityLabel(CallCopy.letInName(k.nickname))
                        .accessibilityIdentifier("people.knock.letIn.\(k.knockId)")
                }
                .accessibilityIdentifier("people.knock.\(k.knockId)")
                .gawkRow()
            }
            if let note = model.askNote {
                answerNote(note)
            }
        } header: {
            HStack {
                SectionHeader(CallCopy.waitingTitle(waiting.count))
                Spacer(minLength: 8)
                Button(CallCopy.letEveryoneIn) { model.letIn(0) }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.accentText)
                    .accessibilityIdentifier("people.knock.letEveryoneIn")
            }
        }
        .accessibilityIdentifier("people.waiting")
    }

    private func answerNote(_ note: String) -> some View {
        Text(note)
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            .accessibilityIdentifier("people.askNote")
            .gawkRow()
    }

    /// R94 (docs/98 D14): who is in voice, with their speaking ring and
    /// icons; a tap on someone else opens their volume.
    @ViewBuilder private func voiceSection(_ room: RoomView) -> some View {
        let call = model.call
        let inVoice = call.people(in: room).filter { $0.session != nil }
        Section {
            ForEach(inVoice) { p in
                VStack(alignment: .leading, spacing: 8) {
                    Button {
                        guard !p.isYou, call.inVoice else { return }
                        volumeOpen = volumeOpen == p.id ? nil : p.id
                    } label: {
                        HStack(spacing: 12) {
                            Text(RoomText.initial(p.name))
                                .font(.caption.weight(.bold))
                                .foregroundStyle(Theme.accentText)
                                .frame(width: 30, height: 30)
                                .background(Theme.s3, in: .circle)
                                .overlay(Circle().stroke(call.isSpeaking(p) ? Theme.ok : .clear, lineWidth: 2))
                            Text(p.isYou ? "\(p.name) (you)" : p.name)
                                .foregroundStyle(Theme.text)
                            if p.native {
                                Text("Mumble")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(Theme.muted)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Theme.s3, in: .capsule)
                            }
                            Spacer(minLength: 8)
                            if p.deafened {
                                Image(systemName: "speaker.slash.fill").foregroundStyle(Theme.muted)
                                    .accessibilityLabel("Deafened")
                            } else if p.muted {
                                Image(systemName: "mic.slash.fill").foregroundStyle(Theme.muted)
                                    .accessibilityLabel("Muted")
                            }
                            if let session = p.session, !p.isYou, call.volume(session: p.session, name: p.name) != 1 {
                                Text("\(Int((call.volume(session: p.session, name: p.name) * 100).rounded()))%")
                                    .font(.footnote.monospacedDigit())
                                    .foregroundStyle(call.volume(session: p.session, name: p.name) > 1 ? Theme.warnText : Theme.muted)
                                    .id(session)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(p.isYou ? "\(p.name), you" : "\(p.name): volume")
                    .contextMenu {
                        // R100: Report and Block, a native Mumble user too.
                        if !p.isYou {
                            safetyItems(
                                id: p.id, reportLabel: "Report", blockLabel: "Block",
                                report: { reporting = model.reportRequest(person: p, safety: safety) },
                                block: { blocking = model.blockRequest(person: p, safety: safety) })
                        }
                    }
                    if volumeOpen == p.id, let session = p.session {
                        HStack(spacing: 10) {
                            Image(systemName: "speaker.fill").foregroundStyle(Theme.muted)
                            Slider(
                                value: Binding(
                                    get: { call.volume(session: p.session, name: p.name) },
                                    set: { call.setVolume($0, session: session, name: p.name) }),
                                in: 0...2
                            )
                            .tint(call.volume(session: p.session, name: p.name) > 1 ? Theme.warn : Theme.accent)
                            .accessibilityLabel("Volume of \(p.name)")
                            .accessibilityValue("\(Int((call.volume(session: p.session, name: p.name) * 100).rounded())) percent")
                            Image(systemName: "speaker.wave.3.fill").foregroundStyle(Theme.muted)
                        }
                    }
                }
                .accessibilityIdentifier("people.voice.\(p.id)")
                .gawkRow()
            }
            if call.inVoice {
                Button("Leave voice", role: .destructive) { call.leave() }
                    .foregroundStyle(Theme.dangerText)
                    .accessibilityIdentifier("people.voice.leave")
                    .gawkRow()
            } else {
                Button {
                    dismiss()
                    call.showJoin = true
                } label: {
                    ListRow(systemImage: "headphones", title: "Join voice", subtitle: room.voiceAvailable ? nil : "Voice is unavailable right now.", action: true)
                }
                .disabled(!room.voiceAvailable)
                .accessibilityIdentifier("people.voice.join")
                .gawkRow()
            }
        } header: {
            SectionHeader("Voice · \(inVoice.count)")
        }
    }

    // MARK: Report and block (R100, docs/103 §5.4, §5.6)

    /// A row's "…" menu.
    private func personMenu<Items: View>(id: String, name: String, @ViewBuilder items: () -> Items) -> some View {
        Menu {
            items()
        } label: {
            Image(systemName: "ellipsis")
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .foregroundStyle(Theme.accentText)
        .accessibilityLabel(CallCopy.personMenu(name))
        .accessibilityIdentifier("people.menu.\(id)")
    }

    /// Report, where the session offers it (D19), and Block.
    @ViewBuilder private func safetyItems(
        id: String, reportLabel: String, blockLabel: String,
        report: @escaping () -> Void, block: @escaping () -> Void
    ) -> some View {
        if model.reportOffered {
            Button(reportLabel, systemImage: "flag", action: report)
                .accessibilityIdentifier("people.report.\(id)")
        }
        Button(blockLabel, systemImage: "hand.raised", role: .destructive, action: block)
            .accessibilityIdentifier("people.block.\(id)")
    }

    /// D18: a blocked participant, without their nickname, with Unblock.
    private func blockedRow(_ id: UInt16) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "hand.raised")
                .foregroundStyle(Theme.muted)
                .frame(width: 30, height: 30)
                .background(Theme.s3, in: .circle)
                .accessibilityHidden(true)
            Text("Blocked person")
                .foregroundStyle(Theme.muted)
            Spacer(minLength: 8)
            Button("Unblock") { model.unblock(participant: id, safety: safety) }
                .buttonStyle(.borderless)
                .foregroundStyle(Theme.accentText)
                .accessibilityIdentifier("people.unblock.\(id)")
        }
        .accessibilityIdentifier("people.blocked.\(id)")
        .gawkRow()
    }

    /// The room hears it at once (SetNickname, 0x03), and it becomes
    /// Settings' nickname.
    private func rename() {
        let name = Self.clamp(newName.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !name.isEmpty else { return }
        model.setNickname(name)
        settings.nickname = name
    }

    /// At most `maxNicknameBytes` of UTF-8, cut on a character boundary.
    static func clamp(_ name: String) -> String {
        var out = ""
        for ch in name {
            if out.utf8.count + String(ch).utf8.count > maxNicknameBytes { break }
            out.append(ch)
        }
        return out
    }
}
