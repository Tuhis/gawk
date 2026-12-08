package roomsrv

import (
	"context"
	"fmt"
	"net/netip"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// Calls (R91, docs/95 §5.1). A call is not a kind of room: it is a dynamic
// room with cameras, and with voice where the relay has a bridge (D1). What
// is here is only the second way such a room is minted, with no broadcast
// to prove ownership of, and the cap that stands in for "one room per
// broadcast" (D3).

// DefaultMaxCallsPerIP is -max-calls-per-ip's default. It lives with the
// flag: Options.Calls.MaxPerIP is taken as given, and 0 there is unlimited.
const DefaultMaxCallsPerIP = 2

// CallOptions is the registry's half of R91; the zero value is the off-path.
type CallOptions struct {
	// Enabled is -room-calls. Calls also need Cameras.Enabled (D2).
	Enabled bool
	// MaxPerIP is -max-calls-per-ip: the call rooms one source address may
	// have open on this pod. 0 is unlimited.
	MaxPerIP int
}

// MintCallRequest is a /room/new?call=1 request after the transport's own
// gates (drain, rate limit, ban, the publish secret).
type MintCallRequest struct {
	// CreateSecret is the presented -room-create-secret.
	CreateSecret string
	// Source is the address -max-calls-per-ip counts the room against. The
	// zero value is not counted: the transport passes it for the addresses
	// its connection rate limiter also exempts.
	Source netip.Addr
	// Ask makes the call ask before people join (?ask=1, R97 docs/100 D1).
	Ask bool
}

// CallsEnabled reports whether this relay mints calls: -room-calls and
// -room-cameras (docs/95 D2).
func (r *Registry) CallsEnabled() bool {
	return r.opts.Calls.Enabled && r.opts.Cameras.Enabled
}

// MintCall creates a dynamic room with no broadcast (docs/95 D2): cameras
// on, and a temporary Mumble channel when voice is configured and
// -voice-max-rooms has room (a call without voice is still created). Gate
// order: calls enabled (ErrCallsDisabled), create secret (ErrForbidden),
// the source's open calls (ErrMaxCalls), -max-rooms (ErrMaxRooms), the
// store (ErrUnavailable). Like Mint, the room starts its empty grace at
// once, so a call whose session never arrives is reclaimed.
//
// There is no repeat: a call has no minter to recognise one by, so a
// creator whose answer was lost mints another, under the cap, and the
// first ends with its empty grace.
func (r *Registry) MintCall(ctx context.Context, req MintCallRequest) (MintResult, error) {
	if !r.CallsEnabled() {
		return MintResult{}, ErrCallsDisabled
	}
	if err := r.CheckCreateSecret(req.CreateSecret); err != nil {
		return MintResult{}, err
	}
	r.mu.Lock()
	tokens := r.tokens
	r.mu.Unlock()
	if tokens == nil {
		// Without the transport's key there is no creator token to hand out.
		return MintResult{}, fmt.Errorf("%w: no token key", ErrUnavailable)
	}
	res, _, err := r.mintDynamic(ctx, mintPlan{
		tokens:  tokens,
		voice:   r.opts.Voice.Enabled,
		cameras: true,
		ask:     req.Ask,
		source:  req.Source,
		// Run again once a cluster reservation returned: two mints from one
		// address may both have passed while the lock was free.
		admit: func(bool) (*MintResult, error) {
			if max := r.opts.Calls.MaxPerIP; max > 0 && r.callCountLocked(req.Source) >= max {
				return nil, ErrMaxCalls
			}
			return nil, nil
		},
	})
	if err != nil {
		return MintResult{}, err
	}
	// Never the source: it is not logged with the room (docs/95 §6).
	r.log.Info("call minted", "room_key", r.opts.Obfuscate(res.Code), "voice", res.Voice, "ask", res.Ask)
	return res, nil
}

// callCountLocked is how many call rooms src has open on this pod. It walks
// the rooms, as dynamicCountLocked does, so there is no second count to
// release: a room that is gone from r.rooms (EndRoom, by any path) no
// longer counts.
func (r *Registry) callCountLocked(src netip.Addr) int {
	n := 0
	if !src.IsValid() {
		return 0
	}
	for _, rm := range r.rooms {
		if rm.kind == rooms.KindDynamic && rm.source == src {
			n++
		}
	}
	return n
}
