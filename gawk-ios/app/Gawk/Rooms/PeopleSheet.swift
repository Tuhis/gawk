import SwiftUI

/// People (docs/70 C2c, D20): the web room's people panel as a sheet
/// (`RoomPanel.tsx`, without its chat placeholder). A tap on a stream
/// focuses it; your own row's Edit renames you in the room and in Settings.
/// This is where the web's "Watching as …" bar went (OD9).
struct PeopleSheet: View {
    let model: RoomPlayerModel
    @Environment(AppSettings.self) private var settings
    @Environment(\.dismiss) private var dismiss
    @State private var editing = false
    @State private var newName = ""
    /// The voice row whose volume is open (docs/98 D14).
    @State private var volumeOpen: String?
    @State private var confirmEnd = false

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
                                }
                            }
                            .gawkRow()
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
                }
                .accessibilityIdentifier("people.person.\(p.id)")
                .gawkRow()
            }
        } header: {
            SectionHeader("People · \(people.count)")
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
