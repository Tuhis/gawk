import Observation
import SwiftUI

/// A look at a room without joining it (docs/95 D17, §5.9): the core's
/// `RoomPeeker`, which is in no roster and keeps no room open. A peek lost
/// after it answered (the room moved, ten minutes passed) is started again,
/// after 1, 2, 4 and then 8 s between tries; a record resets that. Four
/// refusals in a row with no record between them read as unavailable.
@MainActor
@Observable
final class PeekModel {
    enum State: Equatable {
        /// No answer yet.
        case looking
        case seen(PeekInfo)
        /// The relay showed nothing: an older relay, an unknown code, a
        /// refusal, or no record within 5 s.
        case unavailable
        case ended
    }

    private(set) var state: State = .looking
    @ObservationIgnored private var peeker: RoomPeeker?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var target: (relay: String, code: String, insecure: Bool, pins: [String])?
    /// Tries since the last record, and the wait before the next one.
    @ObservationIgnored private(set) var failures = 0
    @ObservationIgnored private var redial: Task<Void, Never>?
    /// Dials made (for tests).
    @ObservationIgnored private(set) var dials = 0
    /// The wait before redial number `n` (1-based); tests shorten it.
    @ObservationIgnored var backoff: (Int) -> Duration = { n in .seconds(min(8, 1 << min(n - 1, 3))) }
    static let refusalsBeforeUnavailable = 4

    func start(relay: String, code: String, insecure: Bool, certHashes: [String]) {
        target = (relay, code, insecure, certHashes)
        state = .looking
        failures = 0
        dial()
    }

    private func dial() {
        guard let target else { return }
        redial?.cancel()
        redial = nil
        peeker?.stop()
        generation += 1
        dials += 1
        peeker = RoomPeeker.start(
            relayUrl: target.relay, code: target.code, insecure: target.insecure,
            listener: Listener(model: self, generation: generation), certHashes: target.pins)
    }

    func stop() {
        target = nil
        redial?.cancel()
        redial = nil
        generation += 1
        peeker?.stop()
        peeker = nil
    }

    func peeked(_ info: PeekInfo, generation: Int) {
        guard generation == self.generation else { return }
        failures = 0
        state = info.ended ? .ended : .seen(info)
    }

    func closed(_ end: PeekEnd, generation: Int) {
        guard generation == self.generation else { return }
        switch end {
        case .ended:
            state = .ended
        case .unavailable:
            guard case .seen = state else {
                state = .unavailable
                return
            }
            failures += 1
            if failures >= Self.refusalsBeforeUnavailable {
                state = .unavailable
            } else {
                scheduleRedial()
            }
        case .lost:
            // docs/95 §5.9: the room moved (4002) or the peek timed out
            // (408): look again, backing off while it keeps failing.
            failures += 1
            scheduleRedial()
        }
    }

    /// The current generation, for tests that play the listener's part.
    var currentGeneration: Int { generation }

    private func scheduleRedial() {
        redial?.cancel()
        let wait = backoff(failures)
        let gen = generation
        redial = Task { [weak self] in
            try? await Task.sleep(for: wait)
            guard !Task.isCancelled, let self, self.generation == gen, self.target != nil else { return }
            self.dial()
        }
    }

    private final class Listener: PeekListener, @unchecked Sendable {
        private weak var model: PeekModel?
        private let generation: Int

        @MainActor init(model: PeekModel, generation: Int) {
            self.model = model
            self.generation = generation
        }

        func onPeek(peek: PeekInfo) {
            let gen = generation
            Task { @MainActor [weak model] in model?.peeked(peek, generation: gen) }
        }

        func onClosed(end: PeekEnd) {
            let gen = generation
            Task { @MainActor [weak model] in model?.closed(end, generation: gen) }
        }
    }
}

/// Up to three initials and the line naming who is there.
struct PeekPeople: View {
    let info: PeekInfo

    var body: some View {
        VStack(spacing: 12) {
            if !info.names.isEmpty {
                HStack(spacing: -12) {
                    ForEach(Array(info.names.prefix(3).enumerated()), id: \.offset) { _, name in
                        Text(RoomText.initial(name))
                            .font(.system(size: 22, weight: .semibold, design: .rounded))
                            .foregroundStyle(Theme.accentText)
                            .frame(width: 56, height: 56)
                            .background(Theme.s3, in: .circle)
                            .overlay(Circle().strokeBorder(Theme.s1, lineWidth: 3))
                    }
                }
                .accessibilityHidden(true)
            }
            Text(CallCopy.whoIsHere(count: Int(info.count), names: info.names))
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("lobby.who")
        }
    }
}

/// The lobby (docs/95 §5.10): a call link looks before it joins. The
/// room's code, "Ready to join?", who is there, your name, and Join call.
/// It opens neither the microphone nor the camera.
///
/// R97 (docs/100 §5.2, board LobbyAsk): in a call that asks, and with no
/// grant of yours to walk in with, the lobby shows the count only (OD5),
/// says someone inside lets you in, needs a name (OD6), and its button is
/// Ask to join.
struct CallLobby: View {
    let code: String
    let peek: PeekModel
    let micOn: Bool
    @Binding var name: String
    /// Ask to join instead of Join call.
    var asks = false
    let join: () -> Void
    let close: () -> Void
    @FocusState private var nameFocused: Bool

    /// OD6: a name is needed to ask.
    private var canGo: Bool {
        !asks || !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func go() {
        if canGo { join() }
    }

    var body: some View {
        VStack(spacing: 22) {
            Text(code)
                .font(.footnote.monospaced().weight(.semibold))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 12)
                .frame(height: 28)
                .glassEffect(.regular, in: .capsule)
            Text(CallCopy.lobbyTitle)
                .font(.largeTitle.bold())
                .foregroundStyle(Theme.text)
            if case .seen(let info) = peek.state {
                // A call that asks sends no names: the count line only.
                PeekPeople(info: info)
            }
            if asks {
                Text(CallCopy.lobbyAskLine)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("lobby.askLine")
            }
            VStack(alignment: .leading, spacing: 8) {
                Text(CallCopy.lobbyName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text)
                TextField("Guest", text: $name)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .submitLabel(.join)
                    .focused($nameFocused)
                    .onSubmit(go)
                    .padding(.horizontal, 16)
                    .frame(height: 50)
                    .background(Theme.s3.opacity(0.7), in: .capsule)
                    .accessibilityIdentifier("lobby.name")
                if asks {
                    Text(CallCopy.lobbyAskNameHint)
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Button(action: go) {
                Text(asks ? CallCopy.lobbyAsk : CallCopy.lobbyJoin).frame(maxWidth: .infinity)
            }
            .buttonStyle(.glassProminent)
            .tint(Theme.accent)
            .controlSize(.large)
            .disabled(!canGo)
            .accessibilityIdentifier(asks ? "lobby.ask" : "lobby.join")
            Text(asks ? CallCopy.lobbyAskListening : micOn ? CallCopy.lobbyMicOn : CallCopy.lobbyListening)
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
        .overlay(alignment: .topLeading) {
            GlassCircleButton(systemImage: "xmark", label: "Close", action: close)
                .padding(16)
                .accessibilityIdentifier("lobby.close")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.lobby")
    }
}

/// After Leave in a call (docs/95 §5.10): who is still there, Rejoin, and
/// the way out. A call that ended says so and has no Rejoin. Also the
/// lobby's "This call has ended".
struct CallEnded: View {
    let peek: PeekModel
    /// You left (Rejoin offered while the call goes on); false: the call
    /// was already over when the lobby looked.
    let left: Bool
    let rejoin: () -> Void
    let close: () -> Void

    var body: some View {
        let over = peek.state == .ended || !left
        VStack(spacing: 18) {
            Image(systemName: over ? "phone.down.circle" : "phone.arrow.up.right.circle")
                .font(.system(size: 44, weight: .regular))
                .foregroundStyle(Theme.muted)
                .accessibilityHidden(true)
            Text(left ? CallCopy.leftTitle : CallCopy.callOverTitle)
                .font(.title2.bold())
                .foregroundStyle(Theme.text)
            if !left {
                Text(CallCopy.callOverBody)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
            } else {
                switch peek.state {
                case .ended:
                    Text(CallCopy.leftCallEnded).font(.subheadline).foregroundStyle(Theme.muted)
                case .seen(let info):
                    VStack(spacing: 10) {
                        if !info.names.isEmpty {
                            HStack(spacing: -12) {
                                ForEach(Array(info.names.prefix(3).enumerated()), id: \.offset) { _, name in
                                    Text(RoomText.initial(name))
                                        .font(.system(size: 20, weight: .semibold, design: .rounded))
                                        .foregroundStyle(Theme.accentText)
                                        .frame(width: 50, height: 50)
                                        .background(Theme.s3, in: .circle)
                                        .overlay(Circle().strokeBorder(Theme.s1, lineWidth: 3))
                                }
                            }
                            .accessibilityHidden(true)
                        }
                        Text(CallCopy.stillThere(count: Int(info.count)))
                            .font(.subheadline)
                            .foregroundStyle(Theme.muted)
                            .accessibilityIdentifier("left.count")
                    }
                default:
                    EmptyView()
                }
            }
            VStack(spacing: 10) {
                if left && !over {
                    Button(action: rejoin) {
                        Text(CallCopy.rejoin).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(Theme.accent)
                    .accessibilityIdentifier("left.rejoin")
                }
                Button(action: close) {
                    Text(CallCopy.close).frame(maxWidth: .infinity)
                }
                .buttonStyle(.glass)
                .accessibilityIdentifier("left.close")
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
        .accessibilityIdentifier(left ? "call.left" : "call.over")
    }
}
