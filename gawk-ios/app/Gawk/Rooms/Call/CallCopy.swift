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

    /// After leaving: who is still in the call.
    static func stillThere(count: Int) -> String {
        if count <= 0 { return leftNobody }
        return count == 1 ? "1 person is still there" : "\(count) people are still there"
    }
}
