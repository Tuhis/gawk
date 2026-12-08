import Foundation

/// The call's words (docs/98 §3.6), the web's own where the web has them
/// (`roomCopy.ts`, `voiceCopy.ts`, `lobby/lobbyCopy.ts`, docs/95 §5.7), so
/// a call reads the same on both.
enum CallCopy {
    // The bar (docs/95 D10).
    static let unmute = "Unmute"
    static let joinVoice = "Join voice"
    static let leave = "Leave"
    static let shareScreen = "Share screen"
    static let stopSharing = "Stop sharing"
    static let sharingStarting = "Starting…"
    static let micSettings = "Microphone settings"
    static let cameraSettings = "Camera settings"

    // Voice (docs/95 D6, D7, D14; §5.8).
    static let listeningLine = "You’re listening. The others can’t hear you until you unmute."
    static let listeningMark = "Listening"
    static let listeningRow = "listening"
    static let privateNotice = "Only people in this call can hear you."
    static let sharedNotice = "This is a Mumble channel shared with people outside gawk; anyone in it can hear you."
    static let cameraNotice = "Your camera is seen only by people in this gawk room."
    static let voiceUnavailable = "Voice is unavailable right now."
    static let micRefused =
        "Couldn’t use the microphone. You’re still listening. Allow microphone access for gawk in Settings, then try again."
    static let micBusy = "Couldn’t use the microphone. Another app may be using it. You’re still listening."

    // The stage (docs/95 §5.4, §5.5).
    static let inviteTitle = "Invite people"
    static let inviteBody = "Anyone with the link can join. The call stays open while someone is in it."
    static let inviteScanTitle = "Or scan with a phone"
    static let inviteScanLabel = "QR code for the call link"
    static let copyLink = "Copy link"
    static let shareLink = "Share link"
    static let screens = "Screens"
    static let allScreens = "All screens"
    static let oneBig = "One big"
    static let phoneScreens = "Shared screens"
    static let phoneScreensHint = "Swipe the screen to switch. Turn the phone to fill it."

    // Starting a call (docs/95 §5.4).
    static let startCall = "Start a call"
    static let startCallHint = "A room with cameras and voice, and nobody streaming."
    static let callStarting = "Starting the call…"
    static let callFailedTitle = "Call not started"
    static let callsNotOffered = "This server doesn’t offer calls."

    // Share screen (docs/93 D18).
    static let shareFailed = "Couldn’t share your screen"
    static let shareBusy = "You’re already broadcasting from the Broadcast tab. Stop that first to share here."
    static let shareOtherServer = "Sharing works only in a room on the server picked in Settings."

    // The lobby and the after-call screen (docs/95 §5.10).
    static let lobbyTitle = "Ready to join?"
    static let lobbyJoin = "Join call"
    static let lobbyName = "What should we call you?"
    static let lobbyLooking = "Opening the room…"
    static let lobbyMicOn = "You hear the call straight away, and your microphone is on, as you left it."
    static let lobbyListening =
        "Your microphone and camera are off until you turn them on in the call. iOS asks the first time you do."
    static let callOverTitle = "This call has ended"
    static let callOverBody =
        "Everyone left, or the person who started it ended it. A call stays open only while someone is in it."
    static let leftTitle = "You left the call"
    static let rejoin = "Rejoin"
    static let leftCallEnded = "The call has ended."
    static let leftNobody = "Nobody is in the call now."
    static let close = "Close"

    // People (docs/95 D15).
    static let endRoom = "End call for everyone"
    static let endRoomConfirm = "Everyone in the call is disconnected."

    /// Who is in the room, for the line beside the faces (`whoIsHere`): up
    /// to three names said, the rest counted.
    static func whoIsHere(count: Int, names: [String]) -> String {
        let names = names.filter { !$0.isEmpty }
        if count <= 0 { return "Nobody is here yet." }
        if names.isEmpty { return count == 1 ? "1 person is here" : "\(count) people are here" }
        if count == 1 { return "\(names[0]) is here" }
        if count == 2 && names.count >= 2 { return "\(names[0]) and \(names[1]) are here" }
        if count == 3 && names.count >= 3 { return "\(names[0]), \(names[1]) and \(names[2]) are here" }
        let said = Array(names.prefix(min(2, names.count, count - 1)))
        let others = count - said.count
        return "\(said.joined(separator: ", ")) and \(others) \(others == 1 ? "other" : "others") are here"
    }

    // Ask to join (R97, docs/100 §5.1–§5.6): the web's `lobbyCopy.ts` and
    // `roomCopy.ts` words, "page" and "browser" said as an app says them.

    // Start a call's option (OD1: unticked, remembered on the device).
    static let startAskLabel = "Ask before people join"
    static let startAskLine =
        "Someone already in the call lets each new person in. Without it, anyone with the link walks straight in."

    // The lobby of a call that asks: the count only, one line, a required
    // name (OD5, OD6).
    static let lobbyAskLine = "Someone in the call lets you in. They see the name you give."
    static let lobbyAskNameHint =
        "Shown to the others in the room. Remembered on this device; no account needed. A name is needed to ask."
    static let lobbyAsk = "Ask to join"
    static let lobbyAskListening =
        "Once you’re in, you hear the call straight away. The others see you as listening until you unmute."

    // Waiting to be let in.
    static let knockWaitingTitle = "Asking to be let in…"
    static func knockWaitingLine(count: Int?) -> String {
        guard let count, count > 0 else { return "You join as soon as someone lets you in." }
        if count == 1 { return "1 person is here. You join as soon as they let you in." }
        return "\(count) people are here. You join as soon as one of them lets you in."
    }
    static let knockSeenAs = "They see you as"
    static let knockCancel = "Cancel"
    static let knockKeepOpen = "Keep this screen open. The request ends after 10 minutes without an answer."

    // How a knock ends. No card names who declined (docs/100 §8).
    static let knockDeclinedTitle = "You weren’t let in"
    static let knockDeclinedBody = "Someone in the call said no. You can ask once more in a moment."
    static let knockExpiredTitle = "Nobody answered"
    static let knockExpiredBody =
        "Your request ended after 10 minutes. The people in the call may have stepped away."
    static let knockNobodyTitle = "Nobody is in the call yet"
    static let knockNobodyBody =
        "Your request stays open. You’re let in when someone arrives who can answer it."
    static let knockRefusedTitle = "This call isn’t taking requests from you"
    static let knockLostTitle = "Lost the room"
    static let knockLostBody =
        "The connection dropped and couldn’t be restored. The streams may still be live — try again in a moment."
    static let askAgain = "Ask again"
    /// Ask again, counted down while the cooldown runs.
    static func askAgainLabel(secondsLeft: Int) -> String {
        guard secondsLeft > 0 else { return askAgain }
        return "\(askAgain) · \(secondsLeft / 60):\(String(format: "%02d", secondsLeft % 60))"
    }

    // Removed from the call (OD4, D13). A static room has no person who
    // started it: its keepers hold the room's secret (D26).
    static let removedTitle = "You were removed from the call"
    static func removedBody(staticRoom: Bool) -> String {
        staticRoom
            ? "Someone with the room’s secret took you out. To come back, ask to join again."
            : "The person who started it took you out. To come back, ask to join again."
    }

    // Inside the call: the prompt, its fold, People's Waiting section.
    static func knockWantsToJoin(_ name: String) -> String { "\(name) wants to join" }
    static func knocksWantToJoin(_ count: Int) -> String { "\(count) people want to join" }
    static let knockAnyoneLine = "Anyone here can let them in"
    static let letIn = "Let in"
    static let decline = "Decline"
    static let seeWho = "See who"
    static func declineName(_ name: String) -> String { "Decline \(name)" }
    static func letInName(_ name: String) -> String { "Let \(name) in" }
    static func peopleWaiting(_ count: Int) -> String { "People, \(count) waiting" }
    static func waitingTitle(_ count: Int) -> String { "Waiting · \(count)" }
    static let letEveryoneIn = "Let everyone in"
    static let askedBefore = "asked before"
    /// How long a knock has waited, as its row says it.
    static func waitedLabel(seconds: Int) -> String {
        seconds < 60 ? "just now" : "\(seconds / 60) min"
    }
    static let answerByYou = "You"
    /// The line under the list for a few seconds after an answer; nil for
    /// an outcome nobody chose, or a name the room never showed.
    static func knockAnswerLine(_ a: KnockAnswered) -> String? {
        let by = a.byYou ? answerByYou : a.byName
        guard !a.name.isEmpty, !by.isEmpty else { return nil }
        switch a.outcome {
        case .letIn: return "\(by) let \(a.name) in."
        case .declined: return "\(by) declined \(a.name)."
        case .cancelled, .expired: return nil
        }
    }

    // The keepers' switch and Remove (D26, D13).
    static let askSwitchLabel = "Ask to join"
    static func askSwitchLine(staticRoom: Bool) -> String {
        staticRoom
            ? "New people ask first, and anyone in the call can let them in. Turning it off lets in everyone waiting. Only people with the room’s secret can change this."
            : "New people ask first, and anyone in the call can let them in. Only you can change this. Turning it off lets in everyone waiting."
    }
    static let removeLabel = "Remove from call"
    static let removeLine = "They leave, and the link alone doesn’t bring them back: they have to ask again."
    static func removeConfirmTitle(_ name: String) -> String { "Remove \(name) from the call?" }
    static let removeConfirm = "Remove"
    static func personMenu(_ name: String) -> String { "More for \(name)" }

    /// A refused Ask to join command (Gone is never said: someone else
    /// answered first).
    static func askRefused(_ action: AskAction) -> String {
        switch action {
        case .letIn: return "Couldn’t let them in"
        case .decline: return "Couldn’t decline"
        case .setAskToJoin: return "Couldn’t change Ask to join"
        case .remove: return "Couldn’t remove them"
        }
    }

    // The invite card of a call the creator asked to ask (D15).
    static let inviteAskOn = "People with the link ask to join. Anyone in the call can let them in."
    static let inviteAskUnsupported = "This server doesn’t support Ask to join. Anyone with the link can join."

    /// D15: what the relay made of the creator's "Ask before people join".
    /// Trusted only once confirmed — an older relay ignores `ask=1` and
    /// mints an open call, which must be said, never implied away. The
    /// AskToJoin event always carries the keeper bit for a call's creator,
    /// so `keeper` is how the creator knows the event has arrived.
    static func inviteAskLine(requested: Bool, room: RoomView) -> String? {
        if room.askToJoin { return inviteAskOn }
        if requested && room.creator && (!room.askCapable || room.keeper) { return inviteAskUnsupported }
        return nil
    }

    /// After leaving: who is still in the call.
    static func stillThere(count: Int) -> String {
        if count <= 0 { return leftNobody }
        return count == 1 ? "1 person is still there" : "\(count) people are still there"
    }
}
