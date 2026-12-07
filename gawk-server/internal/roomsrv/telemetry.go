package roomsrv

import "github.com/Tuhis/gawk/gawk-server/wire"

// CallTelemetryFunc mints one participant's call telemetry identity (R93,
// docs/97 D8, D9): a hello whose token's role is TelemetryRoleParticipant
// and whose key is roomKey, plus the fleet's advertised ingest URL ("" for
// none). ok is false when there is nothing to give. Called under the
// registry lock, so it must not block.
type CallTelemetryFunc func(roomKey []byte) (hello wire.TelemetryHello, url string, ok bool)

// SetCallTelemetry installs the minting hook (the transport owns the
// telemetry key, so it is wired after construction, like SetTokens). Nil
// turns the call session's hello off.
func (r *Registry) SetCallTelemetry(f CallTelemetryFunc) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.opts.CallTelemetry = f
}

// sendTelemetryHelloToLocked sends p its call session's identity, out of
// sequence (the current seq, not advanced), right behind the RoomState and
// rosters of its join (docs/97 D9). Only to a participant that asked for
// cameras in a room that has them: that is a call (D1), and the only room
// whose client consults the consent gate before reporting. A session over a
// PoP's link never has wantCamera, so it sees no call and gets no hello
// (docs/97 D11). Never on a resync: the client keeps its session. The
// token is never logged.
func (r *Registry) sendTelemetryHelloToLocked(rm *room, p *Participant) {
	mint := r.opts.CallTelemetry
	if mint == nil || !p.wantCamera || rm.cam == nil {
		return
	}
	key := r.roomKey(rm.code)
	if key == nil {
		return
	}
	hello, url, ok := mint(key)
	if !ok {
		return
	}
	rec, err := wire.AppendRoomEvent(nil, wire.RoomEvent{Seq: rm.seq, Kind: wire.RoomEventTelemetryHello, TelemetryHello: hello, TelemetryURL: url})
	if err != nil {
		r.log.Warn("call telemetry hello skipped: encode failed", "err", err)
		return
	}
	p.enqueueLocked(frame(rec))
}
