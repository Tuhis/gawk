import SwiftUI

/// What a Report sheet is about and how it sends (docs/103 §5.4). `send`
/// blocks for up to ten seconds, so it runs off the main actor, and says
/// whether the relay acked. `block` is the thank-you's Block, when there is
/// one to offer.
struct ReportRequest: Identifiable {
    let id = UUID()
    let subject: ReportSubject
    let relay: String
    let send: @Sendable (ReportCategory, String) throws -> Void
    var block: BlockRequest?
}

/// A Block confirmation (docs/103 §5.6). `nickname` is empty for a stream
/// without one ("Block this stream").
struct BlockRequest: Identifiable {
    let id = UUID()
    let relay: String
    let nickname: String
    let confirm: @MainActor () -> Void
}

/// The app's contact at a sheet's foot and in About (D22).
struct ContactLine: View {
    var body: some View {
        if let url = URL(string: appContactMailto()) {
            Link(destination: url) {
                Text("Contact: \(appContact())")
                    .font(.footnote)
                    .foregroundStyle(Theme.accentText)
                    // A footnote alone is 15 pt high, too small to tap.
                    .frame(minHeight: 44)
                    .contentShape(.rect)
            }
            .accessibilityIdentifier("safety.contact")
        }
    }
}

/// Report (docs/103 §5.4): one category, an optional note counted to 280,
/// Send; then the thank-you with Block, or the line that it wasn't sent.
struct ReportSheet: View {
    let request: ReportRequest
    @Environment(\.dismiss) private var dismiss
    @State private var category: ReportCategory?
    @State private var note = ""
    @State private var phase: Phase = .form
    @State private var blocking: BlockRequest?

    enum Phase: Equatable {
        case form, sending, sent, failed
    }

    private var copy: ReportSheetCopy { reportSheetCopy(relayUrl: request.relay, subject: request.subject) }

    var body: some View {
        let copy = copy
        NavigationStack {
            List {
                if phase == .sent {
                    Section {
                        Text(copy.thanks)
                            .foregroundStyle(Theme.text)
                            .accessibilityIdentifier("report.thanks")
                            .gawkRow()
                        if let block = request.block {
                            Button(blockSheetCopy(relayUrl: block.relay, nickname: block.nickname).title) {
                                blocking = block
                            }
                            .foregroundStyle(Theme.dangerText)
                            .accessibilityIdentifier("report.block")
                            .gawkRow()
                        }
                    }
                } else {
                    Section {
                        ForEach(reportCategories(), id: \.self) { c in
                            Button {
                                category = c
                            } label: {
                                HStack {
                                    Text(reportCategoryLabel(category: c)).foregroundStyle(Theme.text)
                                    Spacer(minLength: 8)
                                    if category == c {
                                        Image(systemName: "checkmark")
                                            .font(.body.weight(.semibold))
                                            .foregroundStyle(Theme.accent)
                                    }
                                }
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(category == c ? .isSelected : [])
                            .accessibilityIdentifier("report.category.\(reportCategoryLabel(category: c))")
                            .gawkRow()
                        }
                    }
                    Section {
                        TextField(copy.notePlaceholder, text: $note, axis: .vertical)
                            .lineLimit(2...6)
                            .foregroundStyle(Theme.text)
                            .onChange(of: note) { _, value in
                                if reportNoteLength(note: value) > reportNoteMax() {
                                    note = reportNoteClamp(note: value)
                                }
                            }
                            .accessibilityIdentifier("report.note")
                            .gawkRow()
                    } footer: {
                        HStack {
                            Spacer()
                            Text("\(reportNoteLength(note: note))/\(reportNoteMax())")
                                .font(.footnote.monospacedDigit())
                                .foregroundStyle(Theme.muted)
                        }
                    }
                    Section {
                        if phase == .failed {
                            Text(copy.failed)
                                .font(.footnote)
                                .foregroundStyle(Theme.warnText)
                                .accessibilityIdentifier("report.failed")
                        }
                        Text(copy.whereItGoes)
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                            .accessibilityIdentifier("report.where")
                    }
                    .listRowBackground(Color.clear)
                }
                Section {
                    ContactLine()
                }
                .listRowBackground(Color.clear)
            }
            .gawkList()
            .navigationTitle(copy.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if phase == .sent {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                            .accessibilityIdentifier("report.done")
                    }
                } else {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if phase == .sending {
                            ProgressView()
                        } else {
                            Button(copy.send, action: send)
                                .disabled(category == nil)
                                .accessibilityIdentifier("report.send")
                        }
                    }
                }
            }
            .sheet(item: $blocking) { block in
                BlockSheet(request: block) { dismiss() }
            }
        }
        .presentationDetents([.large])
        .accessibilityIdentifier("report.sheet")
    }

    private func send() {
        guard let category else { return }
        phase = .sending
        let send = request.send
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            let ok = await Task.detached { (try? send(category, note)) != nil }.value
            phase = ok ? .sent : .failed
        }
    }
}

/// Block's confirmation (docs/103 §5.6): what happens, its limits (OD15),
/// Block and Cancel.
struct BlockSheet: View {
    let request: BlockRequest
    /// After Block, so a thank-you under it closes too.
    var done: () -> Void = {}
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let copy = blockSheetCopy(relayUrl: request.relay, nickname: request.nickname)
        VStack(alignment: .leading, spacing: 14) {
            Text(copy.title)
                .font(.title3.bold())
                .foregroundStyle(Theme.text)
            Text(copy.body)
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
            Text(copy.help)
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button(copy.block) {
                request.confirm()
                dismiss()
                done()
            }
            .buttonStyle(.gawkDanger)
            .accessibilityIdentifier("block.confirm")
            Button("Cancel") { dismiss() }
                .buttonStyle(.gawkGhost)
                .frame(maxWidth: .infinity)
            ContactLine()
                .frame(maxWidth: .infinity)
        }
        .padding(22)
        .presentationDetents([.medium, .large])
        // Solid: the system's glass lets a bright video show behind the text.
        .presentationBackground(Theme.s1)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("block.sheet")
    }
}

/// The community rules (docs/103 §5.7): in Settings › About to read, and
/// before the first watch, room, call or broadcast to agree to (D20).
struct CommunityRulesView: View {
    /// Agree and Not now under the rules; nil reads them only.
    var agreement: (agree: @MainActor () -> Void, notNow: @MainActor () -> Void)?

    var body: some View {
        let rules = communityRules()
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(Array(rules.paragraphs.enumerated()), id: \.offset) { _, p in
                        paragraph(p)
                    }
                }
                .padding(22)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityIdentifier("rules.text")
            if let agreement {
                VStack(spacing: 10) {
                    Text(rules.zeroTolerance)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("rules.zeroTolerance")
                    Button(rules.agree, action: agreement.agree)
                        .buttonStyle(.gawkPrimary)
                        .accessibilityIdentifier("rules.agree")
                    Button(rules.notNow, action: agreement.notNow)
                        .buttonStyle(.gawkGhost)
                        .accessibilityIdentifier("rules.notNow")
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 14)
                .background(Theme.s1)
            }
        }
        .background(Theme.bg)
        .navigationTitle(rules.title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func paragraph(_ p: RulesParagraph) -> some View {
        var text = AttributedString(p.text)
        if !p.lead.isEmpty {
            var lead = AttributedString(p.lead + " ")
            lead.font = .body.bold()
            text = lead + text
        }
        return Text(text)
            .foregroundStyle(Theme.text)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The agreement sheet (D20), presented by the app root over the tabs.
struct AgreementSheet: View {
    let safety: Safety

    var body: some View {
        NavigationStack {
            CommunityRulesView(agreement: (agree: { safety.agree() }, notNow: { safety.notNow() }))
        }
        .interactiveDismissDisabled()
        .accessibilityIdentifier("rules.sheet")
    }
}

/// Settings › Blocked (docs/103 §5.6): by server, each row the nickname as
/// seen (or "Stream *code*") and when, with Unblock.
struct BlockedScreen: View {
    @Environment(Safety.self) private var safety

    var body: some View {
        List {
            if safety.blocks.isEmpty {
                Section {
                    Text("You haven't blocked anyone.")
                        .foregroundStyle(Theme.muted)
                        .gawkRow()
                }
            }
            ForEach(safety.blocksByServer, id: \.server) { group in
                Section {
                    ForEach(group.entries, id: \.id) { b in
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(blockTitle(entry: b)).foregroundStyle(Theme.text)
                                Text(Date(timeIntervalSince1970: Double(b.blockedAtMs) / 1000), style: .date)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.muted)
                            }
                            .accessibilityElement(children: .combine)
                            Spacer(minLength: 8)
                            Button("Unblock") { safety.unblock(b.id) }
                                .buttonStyle(.borderless)
                                .foregroundStyle(Theme.accentText)
                                .accessibilityIdentifier("blocked.unblock.\(b.id)")
                        }
                        .accessibilityIdentifier("blocked.row.\(b.id)")
                        .gawkRow()
                    }
                } header: {
                    SectionHeader(serverHost(relayUrl: group.server))
                }
            }
        }
        .gawkList()
        .navigationTitle("Blocked")
        .navigationBarTitleDisplayMode(.inline)
    }
}
