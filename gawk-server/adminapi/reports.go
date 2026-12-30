package adminapi

import "time"

// SchemaReports names GET /internal/admin/reports (R100, docs/103 D8).
const SchemaReports = "gawk.admin.reports.v1"

// SchemaRoomParticipantAddress names GET
// /internal/admin/rooms/{code}/participants/{id} (R100, docs/103 D15).
const SchemaRoomParticipantAddress = "gawk.admin.room-participant-address.v1"

// Report target kinds, as ReportRecord.TargetKind carries them. The same
// words events use (docs/103 D13).
const (
	ReportTargetStream    = "stream"
	ReportTargetPerson    = "person"
	ReportTargetVoiceUser = "voiceUser"
)

// MaxReportsPage bounds one GET /internal/admin/reports answer; More says
// whether a further page is waiting.
const MaxReportsPage = 500

// ReportsResponse is the body of GET /internal/admin/reports?after=&boot=.
// It lists the records this pod queued after Seq `after`, oldest first. When
// `boot` is not the pod's Boot (a restart, or the first scan) it lists from
// the start of the queue: sequence numbers restart with every boot (D9).
type ReportsResponse struct {
	Schema string `json:"schema"`
	Pod    string `json:"pod"`
	// Boot is a random ID the pod minted at start; a new one means the
	// sequence restarted.
	Boot    string         `json:"boot"`
	Reports []ReportRecord `json:"reports"`
	// More is true when records after the last one listed were left for the
	// next page.
	More bool `json:"more,omitempty"`
}

// ReportRecord is one report as the relay resolved and queued it (docs/103
// D6). It carries the reporter's ADDRESS: this route is ClusterIP-only and
// credential-gated (docs/42 D8, extended by docs/103 D8), and gawk-admin
// hashes the address and drops it (D10). It never carries the reported
// person's address (OD7).
type ReportRecord struct {
	// Seq is the pod's sequence number for the record, from 1 per boot.
	Seq        uint64    `json:"seq"`
	ReceivedAt time.Time `json:"receivedAt"`
	// Category is the events vocabulary (wire.ReportCategoryName).
	Category string `json:"category"`
	// Note is the reporter's own words, at most 280 characters, possibly
	// empty.
	Note string `json:"note,omitempty"`
	// TargetKind is one of the ReportTarget* words.
	TargetKind string `json:"targetKind"`
	// RoomCode is the RAW normalized room code of a room report, empty for
	// a standalone one; RoomEpoch is the room's home epoch when the report
	// arrived. Participant IDs are only meaningful with both.
	RoomCode  string `json:"roomCode,omitempty"`
	RoomEpoch uint64 `json:"roomEpoch,omitempty"`
	// ParticipantID is the reported person's participant ID (a person
	// target, or a stream or camera whose owner the room knew).
	ParticipantID int `json:"participantId,omitempty"`
	// VoiceSession and VoiceName name a native Mumble user.
	VoiceSession uint32 `json:"voiceSession,omitempty"`
	VoiceName    string `json:"voiceName,omitempty"`
	// TargetNickname is the reported person's nickname as the room showed
	// it, or a stream's label.
	TargetNickname string `json:"targetNickname,omitempty"`
	// BroadcastIDs is every RAW broadcast ID the target had when the report
	// arrived: their stream and their camera, or the one stream reported.
	BroadcastIDs []string `json:"broadcastIds,omitempty"`
	// VoiceLive is true when the target was in the room's voice.
	VoiceLive bool `json:"voiceLive,omitempty"`
	// ReporterNickname is the reporter's room nickname; empty for a
	// standalone report. Shown in the portal only, never in an event (OD16).
	ReporterNickname string `json:"reporterNickname,omitempty"`
	// ReporterAddr is the reporter's IP address, empty when the pod could
	// not tell (a PoP guest). gawk-admin hashes it and keeps only the hash.
	ReporterAddr string `json:"reporterAddr,omitempty"`
}

// RoomParticipantAddress is the body of GET
// /internal/admin/rooms/{code}/participants/{id}?epoch=: the address
// gawk-admin writes into an IP Ban before Remove and ban (docs/103 D15). It
// is never stored with a report.
type RoomParticipantAddress struct {
	Schema   string `json:"schema"`
	Pod      string `json:"pod"`
	Code     string `json:"code"`
	Epoch    uint64 `json:"epoch"`
	ID       int    `json:"id"`
	Nickname string `json:"nickname"`
	// RemoteIP is the participant's address; empty when the pod could not
	// tell (a PoP guest), and then there is nothing to ban.
	RemoteIP string `json:"remoteIp,omitempty"`
}
