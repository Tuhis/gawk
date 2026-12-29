package wire

import (
	"encoding/binary"
	"errors"
	"fmt"
	"unicode/utf8"
)

// Reports (R100, docs/103 D4): a viewer tells the server's operator about a
// stream or a person. Two shapes carry the same body:
//
//   - In a room, RoomCommandReport (0xA0, the moderation sub-range
//     0xA0–0xAF) on the room control stream, answered by RoomEventReportAck
//     (0xA0) out of sequence, like CommandRejected. Its payload, after the
//     RoomCommand kind byte:
//
//     uint16 reportID     the client's own number, echoed in the ack
//     uint8  category     ReportCategory* (1–6); anything else is malformed
//     uint8  targetKind   ReportTarget*
//     target, by kind:
//     stream     uint8 idLen + broadcast ID
//     person     uint16 participantID (never 0)
//     voiceUser  uint32 Mumble session, uint8 nameLen (1–MaxVoiceNameLen)
//     + the Mumble name
//     uint16 noteLen + note   valid UTF-8, ≤ MaxReportNoteBytes bytes and
//     ≤ MaxReportNoteRunes characters
//
//     RoomEventReportAck's payload is the uint16 reportID.
//
//   - On a standalone /subscribe session, TypeReport (0x22) on a
//     client-opened bidirectional stream, answered by TypeReportAck (0x23)
//     on the same stream. Its target is the session's broadcast, so it has
//     no target field. Layouts after the common Version ‖ Type prefix:
//
//     0x22 Report:    uint8 flags (0), uint8 category, uint16 noteLen + note
//     0x23 ReportAck: uint8 flags (0)
//
//     The client writes one Report and closes its side; the relay answers
//     one ReportAck and closes. Neither has a length prefix: the stream's
//     end is the message's end.
//
// An ack says only "received" (D5): a relay that drops a report for a rate
// limit or a duplicate acks it all the same.
//
// Strict in the house style: exact length, reserved bits zero.

// TypeReport identifies a standalone Report (client → relay, on a
// bidirectional stream of a /subscribe session). Allocated 2026-12-24 (R100
// RB1).
const TypeReport = 0x22

// TypeReportAck identifies the relay's answer to a TypeReport. Allocated
// 2026-12-24 (R100 RB1).
const TypeReportAck = 0x23

// RoomCommandReport is a room participant's report (docs/103 D4).
const RoomCommandReport = 0xA0

// RoomEventReportAck answers a RoomCommandReport, out of sequence, to the
// reporter only.
const RoomEventReportAck = 0xA0

// RoomEventStreamOwners is who attached each of the room's streams (docs/103
// D18): what a person's block needs to reach their streams. The camera
// roster carries the same list, but only in rooms with cameras and only to
// participants that asked for them; this goes to every participant of
// every room, after every RoomState and whenever the list changes. A
// snapshot, replace never merge; out of sequence, like the report ack.
// Older clients skip it as an unknown kind. Allocated 2026-12-25 (R100).
//
//	uint8 count, then count RoomStreamOwner records (room.go's layout)
const RoomEventStreamOwners = 0xA1

// Report categories (docs/103 §5.3). A new category is a wire change.
const (
	ReportCategorySexual     = 1
	ReportCategoryViolence   = 2
	ReportCategoryHarassment = 3
	ReportCategorySpam       = 4
	ReportCategoryIllegal    = 5
	ReportCategoryOther      = 6
	reportCategoryMax        = ReportCategoryOther
)

// Report target kinds (room reports only).
const (
	ReportTargetStream    = 1
	ReportTargetPerson    = 2
	ReportTargetVoiceUser = 3
	reportTargetMax       = ReportTargetVoiceUser
)

const (
	// MaxReportNoteRunes bounds a report's note in characters (OD6).
	MaxReportNoteRunes = 280
	// MaxReportNoteBytes bounds its UTF-8 encoding: four bytes a character.
	MaxReportNoteBytes = 4 * MaxReportNoteRunes
	// MaxReportSize is the largest standalone Report.
	MaxReportSize = 6 + MaxReportNoteBytes
	// ReportAckSize is a ReportAck's exact size.
	ReportAckSize = 3
)

// ErrBadReport indicates a Report, ReportAck or room report that fails
// validation.
var ErrBadReport = errors.New("wire: invalid report")

// ReportCategoryName is the events vocabulary for a category (docs/103
// §5.3), or "" for a value that is not one.
func ReportCategoryName(c uint8) string {
	switch c {
	case ReportCategorySexual:
		return "sexual"
	case ReportCategoryViolence:
		return "violence"
	case ReportCategoryHarassment:
		return "harassment"
	case ReportCategorySpam:
		return "spam"
	case ReportCategoryIllegal:
		return "illegal"
	case ReportCategoryOther:
		return "other"
	}
	return ""
}

// ReportTarget is who or what a room report is about. Which fields are set
// depends on Kind.
type ReportTarget struct {
	Kind uint8
	// BroadcastID is a stream target's broadcast.
	BroadcastID string
	// ParticipantID is a person target's room participant ID.
	ParticipantID uint16
	// VoiceSession and VoiceName are a native Mumble user's roster session
	// and name.
	VoiceSession uint32
	VoiceName    string
}

// Report is the body every report carries: a category and an optional
// note.
type Report struct {
	Category uint8
	Note     string
}

func validReportBody(rep Report) error {
	if rep.Category == 0 || rep.Category > reportCategoryMax {
		return fmt.Errorf("%w: category %d", ErrBadReport, rep.Category)
	}
	if len(rep.Note) > MaxReportNoteBytes {
		return fmt.Errorf("%w: note %d bytes, max %d", ErrBadReport, len(rep.Note), MaxReportNoteBytes)
	}
	if !utf8.ValidString(rep.Note) {
		return fmt.Errorf("%w: note is not valid UTF-8", ErrBadReport)
	}
	if n := utf8.RuneCountInString(rep.Note); n > MaxReportNoteRunes {
		return fmt.Errorf("%w: note %d characters, max %d", ErrBadReport, n, MaxReportNoteRunes)
	}
	return nil
}

func appendReportNote(dst []byte, note string) []byte {
	dst = binary.BigEndian.AppendUint16(dst, uint16(len(note)))
	return append(dst, note...)
}

// reportCategory reads a category byte and refuses any value outside 1–6.
func (r *roomReader) reportCategory(sentinel error) uint8 {
	c := r.u8(sentinel)
	if r.err == nil && (c == 0 || c > reportCategoryMax) {
		r.fail(sentinel, "report category %d", c)
	}
	return c
}

func (r *roomReader) reportNote(sentinel error) string {
	b := r.bytes16(sentinel, "report note", MaxReportNoteBytes)
	if r.err != nil {
		return ""
	}
	if !utf8.Valid(b) {
		r.fail(sentinel, "report note is not valid UTF-8")
		return ""
	}
	if n := utf8.RuneCount(b); n > MaxReportNoteRunes {
		r.fail(sentinel, "report note %d characters, max %d", n, MaxReportNoteRunes)
		return ""
	}
	return string(b)
}

// AppendReport appends a standalone Report (0x22) to dst.
func AppendReport(dst []byte, rep Report) ([]byte, error) {
	if err := validReportBody(rep); err != nil {
		return nil, err
	}
	dst = append(dst, Version, TypeReport, 0, rep.Category)
	return appendReportNote(dst, rep.Note), nil
}

// ParseReport parses a standalone Report (0x22).
func ParseReport(msg []byte) (Report, error) {
	if err := checkPrefix(msg, TypeReport, 6, "report"); err != nil {
		return Report{}, err
	}
	if msg[2] != 0 {
		return Report{}, fmt.Errorf("%w: reserved flag bits set (0x%02x)", ErrBadReport, msg[2])
	}
	r := &roomReader{buf: msg, off: 3}
	var rep Report
	rep.Category = r.reportCategory(ErrBadReport)
	rep.Note = r.reportNote(ErrBadReport)
	if err := r.done(ErrBadReport); err != nil {
		return Report{}, err
	}
	return rep, nil
}

// AppendReportAck appends a ReportAck (0x23) to dst.
func AppendReportAck(dst []byte) []byte {
	return append(dst, Version, TypeReportAck, 0)
}

// ParseReportAck parses a ReportAck (0x23).
func ParseReportAck(msg []byte) error {
	if err := checkPrefix(msg, TypeReportAck, ReportAckSize, "report ack"); err != nil {
		return err
	}
	if msg[2] != 0 {
		return fmt.Errorf("%w: reserved flag bits set (0x%02x)", ErrBadReport, msg[2])
	}
	if len(msg) != ReportAckSize {
		return fmt.Errorf("%w: %d trailing bytes", ErrBadReport, len(msg)-ReportAckSize)
	}
	return nil
}

// appendRoomReport appends RoomCommandReport's payload.
func appendRoomReport(dst []byte, c RoomCommand) ([]byte, error) {
	if err := validReportBody(c.Report); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrBadRoomCommand, err)
	}
	dst = binary.BigEndian.AppendUint16(dst, c.ReportID)
	dst = append(dst, c.Report.Category, c.ReportTarget.Kind)
	var err error
	switch t := c.ReportTarget; t.Kind {
	case ReportTargetStream:
		if dst, err = appendBroadcastID(dst, t.BroadcastID, ErrBadRoomCommand); err != nil {
			return nil, err
		}
	case ReportTargetPerson:
		if t.ParticipantID == 0 {
			return nil, fmt.Errorf("%w: report participant 0", ErrBadRoomCommand)
		}
		dst = binary.BigEndian.AppendUint16(dst, t.ParticipantID)
	case ReportTargetVoiceUser:
		if t.VoiceName == "" {
			return nil, fmt.Errorf("%w: report voice user without a name", ErrBadRoomCommand)
		}
		dst = binary.BigEndian.AppendUint32(dst, t.VoiceSession)
		if dst, err = appendStr8(dst, t.VoiceName, MaxVoiceNameLen, ErrBadRoomCommand, "voice name"); err != nil {
			return nil, err
		}
	default:
		return nil, fmt.Errorf("%w: report target kind %d", ErrBadRoomCommand, t.Kind)
	}
	return appendReportNote(dst, c.Report.Note), nil
}

// roomReport reads RoomCommandReport's payload into c.
func (r *roomReader) roomReport(c *RoomCommand) {
	c.ReportID = r.u16(ErrBadRoomCommand)
	c.Report.Category = r.reportCategory(ErrBadRoomCommand)
	c.ReportTarget.Kind = r.u8(ErrBadRoomCommand)
	if r.err != nil {
		return
	}
	switch c.ReportTarget.Kind {
	case ReportTargetStream:
		c.ReportTarget.BroadcastID = r.broadcastID(ErrBadRoomCommand)
	case ReportTargetPerson:
		c.ReportTarget.ParticipantID = r.u16(ErrBadRoomCommand)
		if r.err == nil && c.ReportTarget.ParticipantID == 0 {
			r.fail(ErrBadRoomCommand, "report participant 0")
		}
	case ReportTargetVoiceUser:
		c.ReportTarget.VoiceSession = r.u32(ErrBadRoomCommand)
		c.ReportTarget.VoiceName = r.str8(ErrBadRoomCommand, "voice name", MaxVoiceNameLen)
		if r.err == nil && c.ReportTarget.VoiceName == "" {
			r.fail(ErrBadRoomCommand, "report voice user without a name")
		}
	default:
		r.fail(ErrBadRoomCommand, "report target kind %d", c.ReportTarget.Kind)
		return
	}
	c.Report.Note = r.reportNote(ErrBadRoomCommand)
}

// RelayNoticeReports is the Notices bit a relay sets when it takes reports
// (docs/103 D2, -reports). Apps offer Report only where it is set (D19).
const RelayNoticeReports uint8 = 0x02

// MaxTermsURLLen bounds RelayIdentity's TermsURL (docs/103 D1).
const MaxTermsURLLen = 200

// ValidTermsURL reports whether u is a terms URL the wire carries
// (docs/103 D21): "https://", then a host that does not start with '/', '?'
// or '#', all printable ASCII without spaces, at most MaxTermsURLLen bytes.
// The rule is byte-wise so that all three wire copies apply it identically.
func ValidTermsURL(u string) bool {
	const scheme = "https://"
	if len(u) <= len(scheme) || len(u) > MaxTermsURLLen || u[:len(scheme)] != scheme {
		return false
	}
	switch u[len(scheme)] {
	case '/', '?', '#':
		return false
	}
	for i := 0; i < len(u); i++ {
		if u[i] < 0x21 || u[i] > 0x7e {
			return false
		}
	}
	return true
}
