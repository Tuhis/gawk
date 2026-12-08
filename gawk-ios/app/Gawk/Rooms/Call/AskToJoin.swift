import AVFoundation
import Observation
import SwiftUI

// R97 AJ8 (docs/100): Ask to join in the iOS app, as R94 brought R91's call
// here (docs/98 §3.6): the knock and its screens, the chime, and the
// prompt the people inside see. The words are `CallCopy`'s, the web's own.

/// Asking to be let in (docs/100 §5.3): the core's `RoomKnocker`, its own
/// session — no roster, no media, no room session. Let in hands the pass to
/// `onAdmitted`, once; a call that no longer asks (409) goes to
/// `onNotAsking`, which joins as before.
@MainActor
@Observable
final class KnockModel {
    enum State: Equatable {
        case idle
        /// Asking. Clear `answerable`: nobody inside can answer yet (D6).
        case waiting(answerable: Bool)
        /// Ask again from `until` on.
        case declined(until: Date)
        case expired
        case ended
        /// Not in this call again (D9), or the relay refused the address.
        case refused
        /// The knock dropped with no answer; `message` says why when the
        /// relay refused it outright.
        case lost(message: String?)
    }

    private(set) var state: State = .idle
    /// Let in: the pass (hex). A credential, never logged.
    @ObservationIgnored var onAdmitted: ((String) -> Void)?
    @ObservationIgnored var onNotAsking: (() -> Void)?
    @ObservationIgnored private var knocker: RoomKnocker?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var target: (relay: String, code: String, name: String, insecure: Bool, pins: [String])?
    /// Knocks dialed (for tests).
    @ObservationIgnored private(set) var dials = 0

    func start(relay: String, code: String, name: String, insecure: Bool, certHashes: [String]) {
        target = (relay, code, name, insecure, certHashes)
        ask()
    }

    /// Ask again: a new knock with the same name.
    func askAgain() { ask() }

    /// Cancel: the knock is closed, and nothing more is heard from it.
    func stop() {
        target = nil
        generation += 1
        knocker?.stop()
        knocker = nil
        state = .idle
    }

    var currentGeneration: Int { generation }

    private func ask() {
        guard let target else { return }
        knocker?.stop()
        generation += 1
        dials += 1
        state = .waiting(answerable: true)
        knocker = RoomKnocker.start(
            relayUrl: target.relay, code: target.code, name: target.name, insecure: target.insecure,
            listener: Listener(model: self, generation: generation), certHashes: target.pins)
    }

    func knocked(_ info: KnockInfo, generation: Int, now: Date = .now) {
        guard generation == self.generation else { return }
        if info.phase == .admitted {
            guard !info.passHex.isEmpty else {
                state = .lost(message: nil)
                return
            }
            // Over: later callbacks of this knock are not ours.
            self.generation += 1
            knocker = nil
            state = .idle
            onAdmitted?(info.passHex)
            return
        }
        if let next = Self.state(for: info, now: now) { state = next }
    }

    func closed(_ end: KnockEnd, generation: Int) {
        guard generation == self.generation else { return }
        knocker = nil
        switch end {
        case .answered:
            break
        case .notAsking:
            state = .idle
            onNotAsking?()
        case .dialRefused(let status, let message):
            state = Self.refused(status: status, message: message)
        case .lost:
            if case .waiting = state { state = .lost(message: nil) }
        }
    }

    /// The state a snapshot means (nil for Admitted, which is the pass's).
    /// A decline with no cooldown is "not in this call again" (the web's
    /// `viewFor`).
    static func state(for info: KnockInfo, now: Date) -> State? {
        switch info.phase {
        case .waiting: .waiting(answerable: info.answerable)
        case .admitted: nil
        case .declined:
            info.retryAfterSecs == 0 ? .refused : .declined(until: now.addingTimeInterval(Double(info.retryAfterSecs)))
        case .expired: .expired
        case .ended: .ended
        case .refused: .refused
        }
    }

    /// A knock refused before it began: 403 is the address refused for now
    /// (D9), 404 a call that is over (or a relay before R97, which has no
    /// knock route); anything else can be tried again.
    static func refused(status: UInt16, message: String) -> State {
        switch status {
        case 403: .refused
        case 404: .ended
        default: .lost(message: message)
        }
    }

    private final class Listener: KnockListener, @unchecked Sendable {
        private weak var model: KnockModel?
        private let generation: Int

        @MainActor init(model: KnockModel, generation: Int) {
            self.model = model
            self.generation = generation
        }

        func onKnock(knock: KnockInfo) {
            let gen = generation
            Task { @MainActor [weak model] in model?.knocked(knock, generation: gen) }
        }

        func onClosed(end: KnockEnd) {
            let gen = generation
            Task { @MainActor [weak model] in model?.closed(end, generation: gen) }
        }
    }
}

/// Which knocks are new (D16): the chime plays when a knock ID first
/// appears, never twice for the same knock, a reconnect included.
struct KnockTracker {
    private(set) var seen: Set<UInt16> = []

    /// The knocks in `knocks` not seen before; they count as seen now.
    mutating func arrived(_ knocks: [Knocker]) -> [Knocker] {
        let new = knocks.filter { !seen.contains($0.knockId) }
        seen.formUnion(new.map(\.knockId))
        return new
    }
}

/// One soft two-note tone per new knock (D16), made here so no sound file
/// ships. It mixes with whatever plays: the call's own session category.
@MainActor
enum KnockChime {
    private static var player: AVAudioPlayer?

    static func play() {
        if player == nil {
            player = try? AVAudioPlayer(data: wav())
            player?.volume = 0.35
            player?.prepareToPlay()
        }
        player?.currentTime = 0
        player?.play()
    }

    /// 16-bit mono PCM in a WAV container: 660 Hz then 990 Hz, each with a
    /// short attack and a soft decay.
    static func wav(rate: Int = 44_100) -> Data {
        var samples: [Int16] = []
        for (freq, seconds) in [(660.0, 0.09), (990.0, 0.16)] {
            let n = Int(Double(rate) * seconds)
            for i in 0..<n {
                let t = Double(i) / Double(rate)
                let env = min(1, Double(i) / (0.005 * Double(rate))) * exp(-t * 18)
                samples.append(Int16(sin(2 * .pi * freq * t) * env * 0.5 * Double(Int16.max)))
            }
        }
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        let bytes = UInt32(samples.count * 2)
        d.append(contentsOf: Array("RIFF".utf8))
        u32(36 + bytes)
        d.append(contentsOf: Array("WAVEfmt ".utf8))
        u32(16)
        u16(1)
        u16(1)
        u32(UInt32(rate))
        u32(UInt32(rate * 2))
        u16(2)
        u16(16)
        d.append(contentsOf: Array("data".utf8))
        u32(bytes)
        for s in samples { u16(UInt16(bitPattern: s)) }
        return d
    }
}

// MARK: - Outside: the waiting page and the outcome cards (§5.3)

/// The lobby's form become the wait (board PhoneWaiting): your initial and
/// name, "Asking to be let in…", the count, the name they see you as,
/// Cancel, and how long a request lasts.
struct KnockWaiting: View {
    let code: String
    let name: String
    /// How many are in the call, from the lobby's peek.
    let count: Int?
    let cancel: () -> Void

    var body: some View {
        VStack(spacing: 20) {
            Text(code)
                .font(.footnote.monospaced().weight(.semibold))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 12)
                .frame(height: 28)
                .glassEffect(.regular, in: .capsule)
            VStack(spacing: 8) {
                Text(RoomText.initial(name))
                    .font(.system(size: 30, weight: .semibold, design: .rounded))
                    .foregroundStyle(Theme.accentText)
                    .frame(width: 72, height: 72)
                    .background(Theme.s3, in: .circle)
                Text(name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text)
            }
            .accessibilityHidden(true)
            VStack(spacing: 8) {
                HStack(spacing: 10) {
                    ProgressView().tint(Theme.muted)
                    Text(CallCopy.knockWaitingTitle)
                        .font(.title2.bold())
                        .foregroundStyle(Theme.text)
                }
                .accessibilityElement(children: .combine)
                Text(CallCopy.knockWaitingLine(count: count))
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("knock.count")
                (Text("\(CallCopy.knockSeenAs) ") + Text(name).bold() + Text("."))
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .accessibilityIdentifier("knock.seenAs")
            }
            Button(action: cancel) {
                Text(CallCopy.knockCancel).frame(maxWidth: .infinity)
            }
            .buttonStyle(.glass)
            .controlSize(.large)
            .accessibilityIdentifier("knock.cancel")
            Text(CallCopy.knockKeepOpen)
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(24)
        .frame(maxWidth: 440)
        .background(Theme.s1.opacity(0.92), in: .rect(cornerRadius: 32, style: .continuous))
        .glassEffect(.regular, in: .rect(cornerRadius: 32, style: .continuous))
        .padding(.horizontal, 20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("knock.waiting")
    }
}

/// One card of a knock's ending, in the after-call screen's look; also the
/// removed person's card. `action` is the prominent button, when there is
/// one; Close is always there.
struct AskOutcomeCard: View {
    let systemImage: String
    let title: String
    var message: String?
    var action: (label: String, enabled: Bool, run: () -> Void)?
    let close: () -> Void
    let id: String

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: systemImage)
                .font(.system(size: 44, weight: .regular))
                .foregroundStyle(Theme.muted)
                .accessibilityHidden(true)
            Text(title)
                .font(.title2.bold())
                .foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
            if let message {
                Text(message)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 10) {
                if let action {
                    Button(action: action.run) {
                        Text(action.label).monospacedDigit().frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(Theme.accent)
                    .disabled(!action.enabled)
                    .accessibilityIdentifier("\(id).action")
                }
                Button(action: close) {
                    Text(CallCopy.close).frame(maxWidth: .infinity)
                }
                .buttonStyle(.glass)
                .accessibilityIdentifier("\(id).close")
            }
            .controlSize(.large)
        }
        .padding(24)
        .frame(maxWidth: 420)
        .background(Theme.s1.opacity(0.92), in: .rect(cornerRadius: 32, style: .continuous))
        .glassEffect(.regular, in: .rect(cornerRadius: 32, style: .continuous))
        .padding(.horizontal, 20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

/// The knock's screens, by state: the wait, "Nobody is in the call yet",
/// and each ending (boards PhoneWaiting, LobbyWaiting, LobbyOutcomes).
struct KnockScreen: View {
    let code: String
    let name: String
    let count: Int?
    let knock: KnockModel
    let cancel: () -> Void
    let close: () -> Void

    var body: some View {
        switch knock.state {
        case .idle, .waiting(answerable: true):
            KnockWaiting(code: code, name: name, count: count, cancel: cancel)
        case .waiting(answerable: false):
            AskOutcomeCard(
                systemImage: "person.crop.circle.badge.clock", title: CallCopy.knockNobodyTitle,
                message: CallCopy.knockNobodyBody,
                action: (CallCopy.knockCancel, true, cancel), close: close, id: "knock.nobody")
        case .declined(let until):
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let left = max(0, Int(until.timeIntervalSince(context.date).rounded(.up)))
                AskOutcomeCard(
                    systemImage: "hand.raised", title: CallCopy.knockDeclinedTitle,
                    message: CallCopy.knockDeclinedBody,
                    action: (CallCopy.askAgainLabel(secondsLeft: left), left == 0, { knock.askAgain() }),
                    close: close, id: "knock.declined")
            }
        case .expired:
            AskOutcomeCard(
                systemImage: "clock", title: CallCopy.knockExpiredTitle, message: CallCopy.knockExpiredBody,
                action: (CallCopy.askAgain, true, { knock.askAgain() }), close: close, id: "knock.expired")
        case .ended:
            AskOutcomeCard(
                systemImage: "phone.down.circle", title: CallCopy.callOverTitle, message: CallCopy.callOverBody,
                close: close, id: "call.over")
        case .refused:
            AskOutcomeCard(
                systemImage: "nosign", title: CallCopy.knockRefusedTitle, close: close, id: "knock.refused")
        case .lost(let message):
            AskOutcomeCard(
                systemImage: "wifi.exclamationmark", title: CallCopy.knockLostTitle,
                message: message ?? CallCopy.knockLostBody,
                action: (CallCopy.askAgain, true, { knock.askAgain() }), close: close, id: "knock.lost")
        }
    }
}

// MARK: - Inside: the prompt (§5.4, D16)

/// The prompt under the header (board PhoneCall): the knocker's initial,
/// "Mikko wants to join", "Anyone here can let them in", Decline and Let in;
/// two or more fold into "3 people want to join" with See who. A glass card
/// over the call, not a modal: the call keeps running, and it never fades
/// with the chrome.
struct KnockPrompt: View {
    let knocks: [Knocker]
    let letIn: (UInt16) -> Void
    let decline: (UInt16) -> Void
    let seeWho: () -> Void

    var body: some View {
        if let first = knocks.first {
            let one = knocks.count == 1
            HStack(spacing: 12) {
                Text(one ? RoomText.initial(first.nickname) : "\(knocks.count)")
                    .font(.system(size: 17, weight: .semibold, design: .rounded))
                    .foregroundStyle(Theme.accentText)
                    .frame(width: 40, height: 40)
                    .background(Theme.s3, in: .circle)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(one ? CallCopy.knockWantsToJoin(first.nickname) : CallCopy.knocksWantToJoin(knocks.count))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(2)
                    if one {
                        Text(CallCopy.knockAnyoneLine)
                            .font(.caption)
                            .foregroundStyle(Theme.muted)
                    }
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 4)
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        if one {
                            Button(CallCopy.decline) { decline(first.knockId) }
                                .buttonStyle(.glass)
                                .accessibilityLabel(CallCopy.declineName(first.nickname))
                                .accessibilityIdentifier("knock.prompt.decline")
                            Button(CallCopy.letIn) { letIn(first.knockId) }
                                .buttonStyle(.glassProminent)
                                .tint(Theme.accent)
                                .accessibilityLabel(CallCopy.letInName(first.nickname))
                                .accessibilityIdentifier("knock.prompt.letIn")
                        } else {
                            Button(CallCopy.seeWho, action: seeWho)
                                .buttonStyle(.glassProminent)
                                .tint(Theme.accent)
                                .accessibilityIdentifier("knock.prompt.seeWho")
                        }
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
                }
            }
            .padding(.leading, 12)
            .padding(.trailing, 8)
            .padding(.vertical, 8)
            .background(Theme.s1.opacity(0.85), in: .rect(cornerRadius: 24, style: .continuous))
            .glassEffect(.regular, in: .rect(cornerRadius: 24, style: .continuous))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("knock.prompt")
        }
    }
}

/// The People button with who waits on it (D16's badge).
struct PeopleButton: View {
    let waiting: Int
    let action: () -> Void

    var body: some View {
        GlassCircleButton(
            systemImage: "person.2", label: waiting > 0 ? CallCopy.peopleWaiting(waiting) : "People", action: action
        )
        .overlay(alignment: .topTrailing) {
            if waiting > 0 {
                Text("\(waiting)")
                    .font(.caption2.weight(.bold).monospacedDigit())
                    .foregroundStyle(Theme.bg)
                    .padding(.horizontal, 5)
                    .frame(minWidth: 18, minHeight: 18)
                    .background(Theme.warn, in: .capsule)
                    .offset(x: 4, y: -4)
                    .accessibilityHidden(true)
            }
        }
    }
}
