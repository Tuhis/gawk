package events

// The `data` of every event type, one struct per type (docs/52 D2), each a
// mirror of `schema/<type>.json`. The D7 tests hold the two together: every
// vector must both validate against the schema and be the byte-exact
// marshalling of the fixture built from the struct.
//
// Field tags are the contract's property names. A property that carries a raw
// broadcast ID or a room code is marked `x-gawk-sensitive: true` in the
// schema — since D9 it is present on BOTH channels, the bus and every webhook
// delivery, and the mark warns a consumer that the value is joinable rather
// than naming something a projection removes. Nothing here ever carries an IP:
// that half of the rule did not move.
//
// Two conventions:
//
//   - `omitempty` on every string that is optional in the schema, so an
//     absent value is absent rather than "". Booleans and counters that the
//     schema requires carry no `omitempty`: a false or a zero is a value.
//   - Delivery is embedded LAST in every struct. Its two properties are the
//     ones gawk-admin adds on delivery (D4) and the relay never sets, so the
//     schemas declare them optional through common.json and they marshal
//     after the type's own properties.

// Delivery holds the two delivery-added properties every data schema declares
// optional (D4): a producer leaves them empty; gawk-admin fills them when it
// posts a webhook.
type Delivery struct {
	// Summary is the one human sentence docs/42 §4.10 promises every
	// receiver, so a webhook-to-push bridge (ntfy) needs no templating.
	Summary string `json:"summary,omitempty"`
	// PortalURL is the deep link into the portal — filtered by the HMAC'd
	// key, because that is what the portal's own routes take. It carries no
	// capability either way: acting requires logging in.
	PortalURL string `json:"portalUrl,omitempty"`
}

// Closed vocabularies. Consumers are told (asyncapi.yaml) to treat an unknown
// value as unknown, because a vocabulary may grow additively (D6 b).
const (
	// EnforcementPending is the only enforcement value: present when the
	// Kubernetes object that would MAKE a moderation event true had not been
	// written when the event was recorded, absent when record and
	// enforcement agree (gawk-admin's store.EnforcementState).
	EnforcementPending = "pending"

	// Room kinds.
	RoomKindStatic  = "static"
	RoomKindDynamic = "dynamic"

	// Client kinds — the JSON spelling of wire.RoomClient*.
	ClientKindWebViewer      = "web-viewer"
	ClientKindWebBroadcaster = "web-broadcaster"
	ClientKindNative         = "native"

	// Broadcast roles — the R17 vocabulary /statusz uses.
	RoleOrigin = "origin"
	RoleEdge   = "edge"

	// BroadcastKindCamera is the `kind` of a room camera's broadcast (R89,
	// docs/93 D12). A stream carries no kind at all, so every event a relay
	// older than R89 publishes reads as a stream. A consumer that announces
	// streams skips an event with this value (OD20).
	BroadcastKindCamera = "camera"

	// Why a broadcast ended.
	BroadcastEndedGC       = "gc"
	BroadcastEndedKilled   = "killed"
	BroadcastEndedReplaced = "replaced"
	// BroadcastEndedStopped: the broadcaster stopped on purpose and the
	// relay ended the broadcast without a grace (R78, docs/79 D10).
	BroadcastEndedStopped = "stopped"

	// Why a room closed.
	RoomClosedGrace    = "grace"
	RoomClosedCreator  = "creator"
	RoomClosedOperator = "operator"

	// Why a participant left. Only the first is somebody leaving: the others
	// are the room happening TO them, and a consumer that announces
	// departures wants to tell them apart.
	ParticipantLeft = "left"
	// ParticipantLeftTimeout: the control session stopped keeping up and was
	// evicted (wire close 4001, non-terminal — a fresh session restores it).
	ParticipantLeftTimeout = "timeout"
	// ParticipantLeftRoomEnded: the room ended under them. It follows a
	// room.closed for the same room.
	ParticipantLeftRoomEnded = "room_ended"
	// ParticipantLeftHomeMoved: the room moved to another pod and they are
	// reconnecting there. It follows a room.home_changed published by the NEW
	// home, and the joins that follow carry rejoin: true — nobody left.
	ParticipantLeftHomeMoved = "home_moved"
	// ParticipantLeftRemoved: a keeper removed them from an Ask to join room
	// (docs/100 D13). They may ask to join again.
	ParticipantLeftRemoved = "removed"

	// How a content flag ended (R40, docs/71 D9). Every flag ends in exactly
	// one of them, carried by content_flag.resolved.
	ContentFlagResolutionCleared    = "cleared"
	ContentFlagResolutionDismissed  = "dismissed"
	ContentFlagResolutionKilled     = "killed"
	ContentFlagResolutionAutoKilled = "auto_killed"
	ContentFlagResolutionEnded      = "ended"

	// The state of a flag's signal when it is re-paged (docs/71 D9): live
	// while the sampler keeps reporting the window tripped, unknown once it
	// has gone quiet for longer than the portal's stale-after. A silent
	// sampler is not evidence of a clean broadcast, so both re-page.
	ContentFlagSignalLive    = "live"
	ContentFlagSignalUnknown = "unknown"

	// A room's screening (docs/71 D11): exempt from the sampler, or screened
	// like every other broadcast.
	RoomScreeningExempt   = "exempt"
	RoomScreeningScreened = "screened"

	// Report categories (R100, docs/103 §5.3): the reporter's one choice,
	// wire.ReportCategoryName's words. A new category is a wire change.
	ReportCategorySexual     = "sexual"
	ReportCategoryViolence   = "violence"
	ReportCategoryHarassment = "harassment"
	ReportCategorySpam       = "spam"
	ReportCategoryIllegal    = "illegal"
	ReportCategoryOther      = "other"

	// What a report is about (docs/103 D4): a stream, a person in a room, or
	// a native Mumble user in a room's voice. adminapi.ReportTarget*'s words.
	ReportTargetStream    = "stream"
	ReportTargetPerson    = "person"
	ReportTargetVoiceUser = "voiceUser"

	// How a report incident ended (docs/103 D12). Every incident ends in
	// exactly one of them, carried by report.resolved.
	ReportResolutionDismissed     = "dismissed"
	ReportResolutionKilled        = "killed"
	ReportResolutionBanned        = "banned"
	ReportResolutionRemoved       = "removed"
	ReportResolutionRemovedBanned = "removed_banned"
)

// ReportCategories returns the report category vocabulary in wire order.
func ReportCategories() []string {
	return []string{ReportCategorySexual, ReportCategoryViolence, ReportCategoryHarassment,
		ReportCategorySpam, ReportCategoryIllegal, ReportCategoryOther}
}

// ReportResolutions returns the report resolution vocabulary.
func ReportResolutions() []string {
	return []string{ReportResolutionDismissed, ReportResolutionKilled, ReportResolutionBanned,
		ReportResolutionRemoved, ReportResolutionRemovedBanned}
}

// ---------------------------------------------------------------------------
// Moderation events (portal-originated; one per moderation_events row)
// ---------------------------------------------------------------------------

// BroadcastKilledData is `fi.ioio.gawk.broadcast.killed`.
type BroadcastKilledData struct {
	// Actor is who did it: an operator's identity, or `system`.
	Actor string `json:"actor"`
	// BroadcastKey is the HMAC'd key of the broadcast.
	BroadcastKey string `json:"broadcastKey,omitempty"`
	// BroadcastID is the raw, joinable ID. Sensitive (D9): delivered.
	BroadcastID string `json:"broadcastId,omitempty"`
	// Reason is the operator's free text.
	Reason string `json:"reason,omitempty"`
	// Enforcement is EnforcementPending or absent.
	Enforcement string `json:"enforcement,omitempty"`
	Delivery
}

// BanCreatedData is `fi.ioio.gawk.ban.created`. A ban on a publisher IP has
// no broadcast identity at all; the IP is never in any event.
type BanCreatedData struct {
	Actor        string `json:"actor"`
	BroadcastKey string `json:"broadcastKey,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	Reason       string `json:"reason,omitempty"`
	Enforcement  string `json:"enforcement,omitempty"`
	Delivery
}

// BanExpiredData is `fi.ioio.gawk.ban.expired`.
type BanExpiredData struct {
	Actor        string `json:"actor"`
	BroadcastKey string `json:"broadcastKey,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	Reason       string `json:"reason,omitempty"`
	Enforcement  string `json:"enforcement,omitempty"`
	Delivery
}

// BanRemovedData is `fi.ioio.gawk.ban.removed`.
type BanRemovedData struct {
	Actor        string `json:"actor"`
	BroadcastKey string `json:"broadcastKey,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	Reason       string `json:"reason,omitempty"`
	Enforcement  string `json:"enforcement,omitempty"`
	Delivery
}

// ContentFlagRaisedData is `fi.ioio.gawk.content_flag.raised`: a sampler's
// window tripped on a broadcast and a flag was raised (R40, docs/71 D9). The
// webhook IS the page. `fi.ioio.gawk.content_flag.observed` carries the same
// shape for a sampler in observe mode, which pages nobody unless asked.
//
// Scores and metadata only — never a frame, never a thumbnail (docs/71 D8).
// The four R40 fields are additive to the shape docs/42 §4.11 reserved.
type ContentFlagRaisedData struct {
	// Actor is the sampler's service identity.
	Actor        string `json:"actor"`
	BroadcastKey string `json:"broadcastKey,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	Reason       string `json:"reason,omitempty"`
	// FlagID identifies the flag in the portal; reminded and resolved carry
	// the same number.
	FlagID    int64              `json:"flagId,omitempty"`
	SamplerID string             `json:"samplerId,omitempty"`
	Window    *ContentFlagWindow `json:"window,omitempty"`
	Scores    *ContentFlagScores `json:"scores,omitempty"`
	// Labels are the detector labels that fired in the window.
	Labels []string `json:"labels,omitempty"`
	// ReturnedAfterReview is true when an operator acknowledged or dismissed
	// an earlier flag on this broadcast and the signal came back (R70,
	// docs/72 D4): the strongest evidence a flag can carry, there for a
	// pager to route at a higher priority. Never set on an observed flag.
	ReturnedAfterReview bool `json:"returnedAfterReview,omitempty"`
	// Kind is BroadcastKindCamera when the flagged broadcast is a room
	// camera, absent for a stream (R89, docs/93 D23): a pager can say what
	// the moderator is about to look at.
	Kind string `json:"kind,omitempty"`
	Delivery
}

// ContentFlagWindow is the sampler's window when the flag was raised.
type ContentFlagWindow struct {
	// Start and End are RFC 3339 UTC.
	Start          string `json:"start"`
	End            string `json:"end"`
	Samples        int    `json:"samples"`
	FlaggedSamples int    `json:"flaggedSamples"`
}

// ContentFlagScores are the window's highest and mean sample score, 0–1.
type ContentFlagScores struct {
	Max  float64 `json:"max"`
	Mean float64 `json:"mean"`
}

// ContentFlagRemindedData is `fi.ioio.gawk.content_flag.reminded`: a flag is
// still open — nobody has acknowledged it — and its signal is live or unknown
// (docs/71 D9). Sent every -content-flag-repage until someone acts.
type ContentFlagRemindedData struct {
	// Actor is `system`: the portal re-pages on its own.
	Actor        string `json:"actor"`
	BroadcastKey string `json:"broadcastKey,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	FlagID       int64  `json:"flagId,omitempty"`
	// RaisedAt is when the flag was raised, RFC 3339 UTC.
	RaisedAt string `json:"raisedAt,omitempty"`
	// Reminder counts this flag's reminders, 1 for the first.
	Reminder int `json:"reminder"`
	// Signal is ContentFlagSignalLive or ContentFlagSignalUnknown.
	Signal string `json:"signal"`
	Delivery
}

// ContentFlagResolvedData is `fi.ioio.gawk.content_flag.resolved`: a flag
// ended, by the sampler clearing it, an operator dismissing it or killing the
// broadcast, an automatic kill, or the publisher session ending (docs/71 D9).
type ContentFlagResolvedData struct {
	// Actor is the operator, the sampler's identity for a clear, or
	// `system` (`system:content-flag` for an automatic kill).
	Actor        string `json:"actor"`
	BroadcastKey string `json:"broadcastKey,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	FlagID       int64  `json:"flagId,omitempty"`
	// Resolution is one of the ContentFlagResolution* values.
	Resolution string `json:"resolution"`
	// Reason qualifies it: `deadline` or `policy` for an automatic kill.
	Reason string `json:"reason,omitempty"`
	Delivery
}

// ReportIncident is what every report event says about its incident
// (docs/103 D11, D13): the target and the reports so far. It names the
// TARGET only. There is deliberately no field for the reporter — not their
// address, their nickname or their keyed hash (OD9, OD16): those live in the
// portal, behind OIDC, and a schema test refuses a property that could carry
// one.
type ReportIncident struct {
	// IncidentID identifies the incident in the portal; received, reminded
	// and resolved carry the same number.
	IncidentID int64 `json:"incidentId"`
	// Categories are every category reported so far, in wire order.
	Categories []string `json:"categories"`
	// Count is the number of reports the incident holds; Reporters how many
	// distinct reporters made them.
	Count     int `json:"count"`
	Reporters int `json:"reporters"`
	// TargetKind is one of the ReportTarget* words.
	TargetKind string `json:"targetKind"`
	// BroadcastIDs are the raw IDs of the target's stream and camera.
	// Sensitive (D9): delivered.
	BroadcastIDs []string `json:"broadcastIds,omitempty"`
	// RoomCode is the raw code of the room the target was in, absent for a
	// standalone stream. Sensitive (D9): delivered.
	RoomCode string `json:"roomCode,omitempty"`
	// TargetNickname is the target's nickname as the room showed it, or a
	// native Mumble user's name.
	TargetNickname string `json:"targetNickname,omitempty"`
	// Note is the newest non-empty note: the reporter's own words about the
	// target, at most 280 characters.
	Note string `json:"note,omitempty"`
}

// ReportReceivedData is `fi.ioio.gawk.report.received`: a report opened an
// incident (R100, docs/103 D13). The webhook IS the page. A further report on
// the open incident updates it and pages nothing.
type ReportReceivedData struct {
	// Actor is `system`: reports arrive from the relay scan.
	Actor string `json:"actor"`
	ReportIncident
	Delivery
}

// ReportRemindedData is `fi.ioio.gawk.report.reminded`: an incident is still
// open — nobody has acknowledged it — and its target is still live (D14).
// Sent every -report-repage until someone acts.
type ReportRemindedData struct {
	// Actor is `system`: the portal re-pages on its own.
	Actor string `json:"actor"`
	ReportIncident
	// FirstReportAt is when the incident's first report arrived, RFC 3339
	// UTC.
	FirstReportAt string `json:"firstReportAt,omitempty"`
	// Reminder counts this incident's reminders, 1 for the first.
	Reminder int `json:"reminder"`
	Delivery
}

// ReportResolvedData is `fi.ioio.gawk.report.resolved`: an incident ended
// (D12), dismissed by an operator or answered by a kill, a ban or a removal.
type ReportResolvedData struct {
	// Actor is the operator who resolved it.
	Actor string `json:"actor"`
	ReportIncident
	// Resolution is one of the ReportResolution* values.
	Resolution string `json:"resolution"`
	// Reason qualifies a dismissal: `not_a_violation`, `duplicate` or
	// `other`.
	Reason string `json:"reason,omitempty"`
	Delivery
}

// RoomCreatedData is `fi.ioio.gawk.room.created`: an operator created a
// static room in the portal.
type RoomCreatedData struct {
	Actor string `json:"actor"`
	// RoomKey is the fleet's HMAC'd handle for the room (docs/44 D16).
	// Absent until a pod has homed the room.
	RoomKey string `json:"roomKey,omitempty"`
	// RoomCode is the joinable code. Sensitive (D9): delivered.
	RoomCode string `json:"roomCode,omitempty"`
	// DisplayCode is the code as shown to people: a static room's slug with
	// its configured casing, a dynamic room's code in upper case. Sensitive:
	// joinable, exactly like RoomCode, whose normalisation it undoes.
	DisplayCode string `json:"displayCode,omitempty"`
	// Kind is RoomKindStatic or RoomKindDynamic.
	Kind string `json:"kind,omitempty"`
	Delivery
}

// RoomEndedData is `fi.ioio.gawk.room.ended`: a room ended, by an operator
// (Actor is their identity) or by the relay on its own (Actor `system`, and
// Reason says why once R50's bus feeds this row).
type RoomEndedData struct {
	Actor       string `json:"actor"`
	RoomKey     string `json:"roomKey,omitempty"`
	RoomCode    string `json:"roomCode,omitempty"`
	DisplayCode string `json:"displayCode,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Reason      string `json:"reason,omitempty"`
	Delivery
}

// RoomSecretRotatedData is `fi.ioio.gawk.room.secret_rotated`.
type RoomSecretRotatedData struct {
	Actor       string `json:"actor"`
	RoomKey     string `json:"roomKey,omitempty"`
	RoomCode    string `json:"roomCode,omitempty"`
	DisplayCode string `json:"displayCode,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Delivery
}

// RoomScreeningChangedData is `fi.ioio.gawk.room.screening_changed`: an
// operator exempted a static room from content screening, or put it back
// (docs/71 D11). Its audit trail is this event.
type RoomScreeningChangedData struct {
	Actor       string `json:"actor"`
	RoomKey     string `json:"roomKey,omitempty"`
	RoomCode    string `json:"roomCode,omitempty"`
	DisplayCode string `json:"displayCode,omitempty"`
	Kind        string `json:"kind,omitempty"`
	// Screening is RoomScreeningExempt or RoomScreeningScreened: the value
	// after the change.
	Screening string `json:"screening"`
	Delivery
}

// PopCreatedData is `fi.ioio.gawk.pop.created`: an operator created a PoP
// relay (R74, docs/76 §7.2). Like every pop.* type it names the PoP and
// nothing else about it: no address, pairing string or credential.
type PopCreatedData struct {
	Actor string `json:"actor"`
	// Pop is the Pop resource's name, a DNS label.
	Pop string `json:"pop"`
	// DisplayName is the PoP's name as shown to people.
	DisplayName string `json:"displayName,omitempty"`
	Delivery
}

// PopUpdatedData is `fi.ioio.gawk.pop.updated`: an operator edited a PoP's
// name, expiry, budgets, limits or guest settings.
type PopUpdatedData struct {
	Actor       string `json:"actor"`
	Pop         string `json:"pop"`
	DisplayName string `json:"displayName,omitempty"`
	Delivery
}

// PopRepairedData is `fi.ioio.gawk.pop.repaired`: an operator minted a new
// pairing string, which refuses the credential paired under the old one.
type PopRepairedData struct {
	Actor       string `json:"actor"`
	Pop         string `json:"pop"`
	DisplayName string `json:"displayName,omitempty"`
	Delivery
}

// PopRevokedData is `fi.ioio.gawk.pop.revoked`: an operator revoked a PoP,
// which ends its link and its outside copies.
type PopRevokedData struct {
	Actor       string `json:"actor"`
	Pop         string `json:"pop"`
	DisplayName string `json:"displayName,omitempty"`
	Delivery
}

// PopDeletedData is `fi.ioio.gawk.pop.deleted`: an operator deleted a PoP
// and, with it, its party wall.
type PopDeletedData struct {
	Actor       string `json:"actor"`
	Pop         string `json:"pop"`
	DisplayName string `json:"displayName,omitempty"`
	Delivery
}

// ---------------------------------------------------------------------------
// Bus events (relay-published; docs/51 D3)
// ---------------------------------------------------------------------------

// BroadcastStartedData is `fi.ioio.gawk.broadcast.started`.
type BroadcastStartedData struct {
	BroadcastID  string `json:"broadcastId,omitempty"`
	BroadcastKey string `json:"broadcastKey"`
	// Role is RoleOrigin or RoleEdge — which side of the R17 cascade this
	// pod plays for the broadcast.
	Role string `json:"role"`
	// StartedAt is RFC 3339 UTC.
	StartedAt string `json:"startedAt"`
	// Pop names the R74 PoP relay the broadcast is published through
	// (docs/76), absent for a broadcast published at home. A name, never an
	// address: no event carries a publisher or venue IP.
	Pop string `json:"pop,omitempty"`
	// Kind is BroadcastKindCamera for a room camera and absent for a stream
	// (docs/93 D12). Every broadcast.* bus event carries it, so a consumer
	// can skip a camera's events without remembering its start.
	Kind string `json:"kind,omitempty"`
	Delivery
}

// BroadcastPublisherAwayData is `fi.ioio.gawk.broadcast.publisher_away`: the
// publisher stalled and viewers are being held on the keepalive.
type BroadcastPublisherAwayData struct {
	BroadcastID  string `json:"broadcastId,omitempty"`
	BroadcastKey string `json:"broadcastKey"`
	// Pop: as on BroadcastStartedData.
	Pop string `json:"pop,omitempty"`
	// Kind: as on BroadcastStartedData.
	Kind string `json:"kind,omitempty"`
	Delivery
}

// BroadcastPublisherBackData is `fi.ioio.gawk.broadcast.publisher_back`.
type BroadcastPublisherBackData struct {
	BroadcastID  string `json:"broadcastId,omitempty"`
	BroadcastKey string `json:"broadcastKey"`
	// Pop: as on BroadcastStartedData.
	Pop string `json:"pop,omitempty"`
	// Kind: as on BroadcastStartedData.
	Kind string `json:"kind,omitempty"`
	Delivery
}

// BroadcastEndedData is `fi.ioio.gawk.broadcast.ended`.
type BroadcastEndedData struct {
	BroadcastID  string `json:"broadcastId,omitempty"`
	BroadcastKey string `json:"broadcastKey"`
	// Reason is BroadcastEndedGC, BroadcastEndedKilled,
	// BroadcastEndedReplaced or BroadcastEndedStopped.
	Reason string `json:"reason"`
	// Pop: as on BroadcastStartedData.
	Pop string `json:"pop,omitempty"`
	// Kind: as on BroadcastStartedData.
	Kind string `json:"kind,omitempty"`
	Delivery
}

// BroadcastViewersData is `fi.ioio.gawk.broadcast.viewers`, coalesced to at
// most one per broadcast per interval and only on change. Published by both
// roles: the origin knows the global count, each edge its own local one.
type BroadcastViewersData struct {
	BroadcastID   string `json:"broadcastId,omitempty"`
	BroadcastKey  string `json:"broadcastKey"`
	Role          string `json:"role"`
	ViewersLocal  int    `json:"viewersLocal"`
	ViewersGlobal int    `json:"viewersGlobal"`
	// Pop: as on BroadcastStartedData.
	Pop string `json:"pop,omitempty"`
	// Kind: as on BroadcastStartedData.
	Kind string `json:"kind,omitempty"`
	Delivery
}

// RoomOpenedData is `fi.ioio.gawk.room.opened`: the home pod took a room
// live — a dynamic room's birth, or a static room's first attach.
type RoomOpenedData struct {
	RoomCode    string `json:"roomCode,omitempty"`
	RoomKey     string `json:"roomKey"`
	DisplayCode string `json:"displayCode,omitempty"`
	Kind        string `json:"kind"`
	CreatedAt   string `json:"createdAt"`
	Delivery
}

// RoomClosedData is `fi.ioio.gawk.room.closed`.
type RoomClosedData struct {
	RoomCode    string `json:"roomCode,omitempty"`
	RoomKey     string `json:"roomKey"`
	DisplayCode string `json:"displayCode,omitempty"`
	// Kind is RoomKindStatic or RoomKindDynamic, as room.opened carries it.
	// gawk-admin's room.ended row has always named the kind, and the sentence
	// it renders says it ("a dynamic room ended"), so an end that did not
	// carry it would read worse than the poll it replaced.
	Kind string `json:"kind,omitempty"`
	// Reason is RoomClosedGrace, RoomClosedCreator or RoomClosedOperator.
	Reason string `json:"reason"`
	Delivery
}

// RoomAttachedData is `fi.ioio.gawk.room.attached`: a broadcast joined a
// room's tiles.
type RoomAttachedData struct {
	RoomCode     string `json:"roomCode,omitempty"`
	RoomKey      string `json:"roomKey"`
	DisplayCode  string `json:"displayCode,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	BroadcastKey string `json:"broadcastKey"`
	// Label is the tile's free text.
	Label string `json:"label,omitempty"`
	Delivery
}

// RoomDetachedData is `fi.ioio.gawk.room.detached`.
type RoomDetachedData struct {
	RoomCode     string `json:"roomCode,omitempty"`
	RoomKey      string `json:"roomKey"`
	DisplayCode  string `json:"displayCode,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	BroadcastKey string `json:"broadcastKey"`
	Label        string `json:"label,omitempty"`
	Delivery
}

// RoomAttachmentUpdatedData is `fi.ioio.gawk.room.attachment_updated`,
// coalesced like BroadcastViewersData.
type RoomAttachmentUpdatedData struct {
	RoomCode     string `json:"roomCode,omitempty"`
	RoomKey      string `json:"roomKey"`
	DisplayCode  string `json:"displayCode,omitempty"`
	BroadcastID  string `json:"broadcastId,omitempty"`
	BroadcastKey string `json:"broadcastKey"`
	Live         bool   `json:"live"`
	Viewers      int    `json:"viewers"`
	Delivery
}

// RoomParticipantJoinedData is `fi.ioio.gawk.room.participant_joined`.
type RoomParticipantJoinedData struct {
	RoomCode    string `json:"roomCode,omitempty"`
	RoomKey     string `json:"roomKey"`
	DisplayCode string `json:"displayCode,omitempty"`
	// ParticipantID is the room-scoped id the roster uses (wire
	// Participant.id). Not a join capability.
	ParticipantID int    `json:"participantId"`
	Nickname      string `json:"nickname,omitempty"`
	ClientKind    string `json:"clientKind"`
	Streaming     bool   `json:"streaming"`
	Speaking      bool   `json:"speaking"`
	// Rejoin is true when the same participant resumed within the rejoin
	// window rather than arriving fresh (docs/50 D6's filter token).
	Rejoin bool `json:"rejoin"`
	Delivery
}

// RoomParticipantLeftData is `fi.ioio.gawk.room.participant_left`.
type RoomParticipantLeftData struct {
	RoomCode      string `json:"roomCode,omitempty"`
	RoomKey       string `json:"roomKey"`
	DisplayCode   string `json:"displayCode,omitempty"`
	ParticipantID int    `json:"participantId"`
	Nickname      string `json:"nickname,omitempty"`
	ClientKind    string `json:"clientKind"`
	// Reason is one of the ParticipantLeft* values. Absent means the plain
	// one: treat an unknown value as unknown, and an absent one as `left`.
	//
	// It exists because three of the four are not departures at all — the
	// room ended, the room moved, the session was evicted — and a consumer
	// that announced "tuhis left" for a pod rollout would be lying.
	Reason string `json:"reason,omitempty"`
	Delivery
}

// RoomHomeChangedData is `fi.ioio.gawk.room.home_changed`: this pod adopted a
// room that another pod was serving (docs/44 §4.5's re-home).
//
// It is published by the NEW home, so the CloudEvent's `source` names it — and
// that is deliberately the only place the new pod's name appears, because a
// second copy in `data` could disagree with it. PreviousPod names the other
// end when the CR still records it.
//
// The new home is the one publisher that can be relied on here: a pod that
// loses a room because it is being deleted may publish nothing at all, so a
// consumer tracking where a room lives should follow this event rather than
// the departures on the old side.
type RoomHomeChangedData struct {
	RoomCode    string `json:"roomCode,omitempty"`
	RoomKey     string `json:"roomKey"`
	DisplayCode string `json:"displayCode,omitempty"`
	Kind        string `json:"kind,omitempty"`
	// PreviousPod is the pod that held the home lease before this one, as the
	// Room CR recorded it. Absent when the lease was already released or the
	// record is gone.
	PreviousPod string `json:"previousPod,omitempty"`
	Delivery
}

// RoomParticipantUpdatedData is `fi.ioio.gawk.room.participant_updated`: a
// nickname, streaming or speaking change.
type RoomParticipantUpdatedData struct {
	RoomCode      string `json:"roomCode,omitempty"`
	RoomKey       string `json:"roomKey"`
	DisplayCode   string `json:"displayCode,omitempty"`
	ParticipantID int    `json:"participantId"`
	Nickname      string `json:"nickname,omitempty"`
	ClientKind    string `json:"clientKind"`
	Streaming     bool   `json:"streaming"`
	Speaking      bool   `json:"speaking"`
	Delivery
}

// ---------------------------------------------------------------------------
// Delivery-only
// ---------------------------------------------------------------------------

// WebhookTestData is `fi.ioio.gawk.webhook.test`: nothing but the two
// delivery properties, because a test has nothing to say about any broadcast
// and must not invent any.
type WebhookTestData struct {
	Delivery
}
