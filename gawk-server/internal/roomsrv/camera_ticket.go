package roomsrv

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Camera tickets (R89, docs/93 D7, D22): the two credentials a room's home
// pod hands a participant, in the docs/80 D7 shape. Any pod verifies one
// offline, with the key every pod of the fleet derives from an explicit
// resume-token key (Tokens.CameraKey), so no new secret is configured.
//
//   - a PUBLISH ticket opens CONNECT /publish?camera=<ticket> once. Single
//     use is the home pod's: it consumes the nonce before a broadcast ID is
//     minted (ConsumeCameraTicket).
//   - a VIEW ticket opens /subscribe/<id>?camera=<ticket> for any camera of
//     the room, as often as wanted until it expires. It names the
//     participant, so a pod can refuse and close what a removed participant
//     holds.
//
// Layout, big-endian:
//
//	byte 0     version (1)
//	byte 1     kind (CameraTicketPublish, CameraTicketView)
//	uint8      codeLen, then the normalized room code
//	uint16     participant ID
//	16 bytes   nonce (all zero in a view ticket)
//	uint64     epoch: the minting home's room lease generation in cluster
//	           mode, a random per-process value on a single pod
//	int64      expiry, Unix milliseconds
//	32 bytes   HMAC-SHA256(key, cameraTicketDomain ‖ all preceding bytes)
//
// The kind is under the MAC, so a view ticket never opens a publish. A
// ticket is opaque to the client and never logged.

// Camera ticket kinds.
const (
	CameraTicketPublish = 1
	CameraTicketView    = 2
)

const (
	cameraTicketVersion = 1
	cameraTicketDomain  = "gawk-camera-ticket-v1\x00"
	cameraTicketFixed   = 1 + 1 + 1 + 2 + wire.CameraNonceSize + 8 + 8 + sha256.Size
	// MinCameraKeyLen is the shortest key tickets are minted or verified
	// under.
	MinCameraKeyLen = 16
)

// Sentinel errors of a ticket check.
var (
	// ErrCameraBadTicket: malformed, forged, or the wrong kind.
	ErrCameraBadTicket = errors.New("roomsrv: camera ticket invalid")
	// ErrCameraTicketExpired: a genuine ticket past its expiry.
	ErrCameraTicketExpired = errors.New("roomsrv: camera ticket expired")
)

// CameraTicket is what the home pod vouches for.
type CameraTicket struct {
	Kind        uint8
	Code        string
	Participant uint16
	Nonce       [wire.CameraNonceSize]byte
	Epoch       uint64
	Expiry      time.Time
}

// MintCameraTicket encodes and signs t.
func MintCameraTicket(key []byte, t CameraTicket) ([]byte, error) {
	if len(key) < MinCameraKeyLen {
		return nil, fmt.Errorf("%w: no ticket key", ErrCameraBadTicket)
	}
	if norm, err := rooms.NormalizeCode(t.Code); err != nil || norm != t.Code {
		return nil, fmt.Errorf("%w: code is not normalized", ErrCameraBadTicket)
	}
	if t.Kind != CameraTicketPublish && t.Kind != CameraTicketView {
		return nil, fmt.Errorf("%w: kind %d", ErrCameraBadTicket, t.Kind)
	}
	b := make([]byte, 0, cameraTicketFixed+len(t.Code))
	b = append(b, cameraTicketVersion, t.Kind, uint8(len(t.Code)))
	b = append(b, t.Code...)
	b = binary.BigEndian.AppendUint16(b, t.Participant)
	b = append(b, t.Nonce[:]...)
	b = binary.BigEndian.AppendUint64(b, t.Epoch)
	b = binary.BigEndian.AppendUint64(b, uint64(t.Expiry.UnixMilli()))
	return append(b, cameraTicketMAC(key, b)...), nil
}

func cameraTicketMAC(key, body []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(cameraTicketDomain))
	m.Write(body)
	return m.Sum(nil)
}

// VerifyCameraTicket checks raw's MAC under key, that it is a ticket of
// kind, and its expiry against now. ErrCameraBadTicket for anything
// malformed, forged or of the other kind; ErrCameraTicketExpired (with the
// parsed ticket) for a genuine one past its expiry. Single use, the home
// epoch and the deny-list are the caller's.
func VerifyCameraTicket(key, raw []byte, kind uint8, now time.Time) (CameraTicket, error) {
	if len(key) < MinCameraKeyLen {
		return CameraTicket{}, fmt.Errorf("%w: no ticket key", ErrCameraBadTicket)
	}
	if len(raw) < cameraTicketFixed+rooms.MinCodeLen || len(raw) > wire.MaxCameraTicketLen {
		return CameraTicket{}, fmt.Errorf("%w: %d bytes", ErrCameraBadTicket, len(raw))
	}
	body, tag := raw[:len(raw)-sha256.Size], raw[len(raw)-sha256.Size:]
	if !hmac.Equal(tag, cameraTicketMAC(key, body)) {
		return CameraTicket{}, fmt.Errorf("%w: bad MAC", ErrCameraBadTicket)
	}
	// Past the MAC the bytes are our own, but parse defensively anyway.
	if body[0] != cameraTicketVersion || body[1] != kind {
		return CameraTicket{}, fmt.Errorf("%w: version %d kind %d", ErrCameraBadTicket, body[0], body[1])
	}
	codeLen := int(body[2])
	if len(body) != 3+codeLen+2+wire.CameraNonceSize+16 {
		return CameraTicket{}, fmt.Errorf("%w: length", ErrCameraBadTicket)
	}
	t := CameraTicket{Kind: kind, Code: string(body[3 : 3+codeLen])}
	rest := body[3+codeLen:]
	t.Participant = binary.BigEndian.Uint16(rest)
	copy(t.Nonce[:], rest[2:2+wire.CameraNonceSize])
	tail := rest[2+wire.CameraNonceSize:]
	t.Epoch = binary.BigEndian.Uint64(tail[:8])
	t.Expiry = time.UnixMilli(int64(binary.BigEndian.Uint64(tail[8:])))
	if norm, err := rooms.NormalizeCode(t.Code); err != nil || norm != t.Code {
		return CameraTicket{}, fmt.Errorf("%w: code", ErrCameraBadTicket)
	}
	if !now.Before(t.Expiry) {
		return t, ErrCameraTicketExpired
	}
	return t, nil
}
