package roomsrv

// R91 CL11 (docs/95 OD15): the listening mark at the room's home. Which
// participants the registry names as listen-only, who is told, when and in
// what order. The transport tests run the bridge's answer over real links.

import (
	"reflect"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// listeningOf waits for the next VoiceListening on c and returns its set.
func listeningOf(t *testing.T, c *fakeConn) []uint16 {
	t.Helper()
	return nextEv(t, c, wire.RoomEventVoiceListening).VoiceListening
}

// listeningSent reports how many VoiceListening records c was ever written
// (call settle first, as for privacySent).
func listeningSent(c *fakeConn) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, rec := range c.records {
		if e, err := wire.ParseRoomEvent(rec[2:]); err == nil && e.Kind == wire.RoomEventVoiceListening {
			n++
		}
	}
	return n
}

func sameIDs(got []uint16, want ...uint16) bool {
	return len(got) == len(want) && (len(want) == 0 || reflect.DeepEqual(got, want))
}

// The set is the participants whose voice session JOINED listen-only. It is
// pushed on every change and on no other occasion, and a participant who
// unmutes (a new session of the same participant, docs/95 D7) leaves it as
// soon as the new session registers.
func TestVoiceListeningNamesTheListenOnlySessions(t *testing.T) {
	f := privacyFixture(t, nil)
	res := f.mintCall(t, callAddrA)
	f.observe(t, res.Code, false)
	a, ac, _ := f.creatorJoin(t, res, wire.RoomCapVoice)
	join := func(nick string) (*Participant, *fakeConn) {
		p, c := f.joinVoice(t, res.Code, nick, true)
		c.nextState(t)
		return p, c
	}
	b, bc := join("bob")
	cp, cc := join("carol")

	sent := 0
	step := func(what string, changed bool, want ...uint16) {
		t.Helper()
		if changed {
			if got := listeningOf(t, ac); !sameIDs(got, want...) {
				t.Fatalf("%s: told %v, want %v", what, got, want)
			}
			sent++
		}
		settle(t, a, ac)
		if n := listeningSent(ac); n != sent {
			t.Fatalf("%s: %d voice listening events, want %d", what, n, sent)
		}
	}
	step("nobody in voice", false)

	vb, _ := f.registerVoice(t, res.Code, b, bc)
	step("b registered, not joined", false)
	vb.Joined(12, "bob [web]", true, true)
	step("b joined listening", true, b.ID())

	va, _ := f.registerVoice(t, res.Code, a, ac)
	va.Joined(11, "creator [web]", true, false)
	step("a joined with a microphone", false, b.ID())

	vc, _ := f.registerVoice(t, res.Code, cp, cc)
	vc.Joined(13, "carol [web]", true, true)
	step("c joined listening", true, b.ID(), cp.ID())

	// Mute and deafen are the roster's business, not this set's.
	vb.State(12, wire.RoomVoiceUserSelfMute|wire.RoomVoiceUserSelfDeaf)
	step("b's state changed", false, b.ID(), cp.ID())

	// Unmute from listening: the new session replaces the old one at its
	// Register, before it has joined, and joins with a microphone.
	vb2, _ := f.registerVoice(t, res.Code, b, bc)
	step("b unmuting: the new session registered", true, cp.ID())
	vb2.Joined(14, "bob [web]", true, false)
	step("b's new session joined with a microphone", false, cp.ID())
	vb.Left()
	step("b's old session's link closed late", false, cp.ID())

	// A participant whose room session ends takes its mark with it.
	cp.Leave()
	step("c's room session ended", true)
	_ = vc

	// Back to listening: Mute does not do that (the session keeps its
	// microphone); only a session that says so at its hello does.
	vb3, _ := f.registerVoice(t, res.Code, b, bc)
	vb3.Joined(15, "bob [web]", true, true)
	step("b back, listening", true, b.ID())
	vb3.Left()
	step("b left voice", true)
}

// After a RoomState the set follows only while it is not empty, behind the
// voice roster and the voice privacy and before the camera roster, at the
// state's seq and taking none. A participant that did not ask for voice
// never gets it.
func TestVoiceListeningFollowsARoomStateOutOfSequence(t *testing.T) {
	f := privacyFixture(t, nil)
	res := f.mintCall(t, callAddrA)
	f.observe(t, res.Code, false)
	p, c, st := f.creatorJoin(t, res, wire.RoomCapVoice|wire.RoomCapCamera)
	after := func(st wire.RoomState, want ...uint8) {
		t.Helper()
		for _, kind := range want {
			e, ok := c.next(t).(wire.RoomEvent)
			if !ok || e.Kind != kind || e.Seq != st.Seq {
				t.Fatalf("after RoomState (seq %d): %+v, want kind 0x%02x at the same seq", st.Seq, e, kind)
			}
			if e.Kind == wire.RoomEventVoiceListening && !sameIDs(e.VoiceListening, p.ID()) {
				t.Fatalf("listening after the state = %v, want [%d]", e.VoiceListening, p.ID())
			}
		}
	}
	// Nobody listening: the three records a relay before CL11 sent, and
	// nothing between them.
	after(st, wire.RoomEventVoiceRosterUpdated, wire.RoomEventVoicePrivacy, wire.RoomEventCameraRosterUpdated)

	vs, _ := f.registerVoice(t, res.Code, p, c)
	vs.Joined(9, "creator [web]", true, true)
	if e := nextEv(t, c, wire.RoomEventVoiceListening); e.Seq != st.Seq || !sameIDs(e.VoiceListening, p.ID()) {
		t.Fatalf("pushed listening = %+v (state seq %d)", e, st.Seq)
	}
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	after(c.nextState(t), wire.RoomEventVoiceRosterUpdated, wire.RoomEventVoicePrivacy, wire.RoomEventVoiceListening, wire.RoomEventCameraRosterUpdated)

	// Someone without the voice capability: their join takes the very next
	// seq, and they are never sent the set.
	q, qc, qst := f.joinCaps(t, res.Code, "plain", wire.RoomCapCamera, Grants{AttachOK: true})
	if e := nextEv(t, c, wire.RoomEventParticipantJoined); e.Seq != st.Seq+1 || qst.Seq != st.Seq+1 {
		t.Fatalf("joined seq %d, joiner's state seq %d, after state seq %d: a voice listening event took a seq", e.Seq, qst.Seq, st.Seq)
	}
	// A late joiner with voice hears the set of the moment after its state.
	_, lc := f.joinVoice(t, res.Code, "late", true)
	lc.nextState(t)
	if got := listeningOf(t, lc); !sameIDs(got, p.ID()) {
		t.Fatalf("a late joiner was told %v", got)
	}
	vs.Left()
	if got := listeningOf(t, c); len(got) != 0 {
		t.Fatalf("after the session left: %v", got)
	}
	settle(t, q, qc)
	if n := listeningSent(qc); n != 0 {
		t.Fatalf("a participant without RoomCapVoice got %d voice listening events", n)
	}
}

// The mark is not a call's alone: a voice room without cameras, static or
// dynamic, names its listeners too. And a room where nobody listens never
// sends the kind at all, so a client that predates it sees nothing new.
func TestVoiceListeningInARoomWithoutCameras(t *testing.T) {
	f := voiceRoomFixture(t, nil)
	p, c := f.joinVoice(t, "friends", "alice", true)
	c.nextState(t)
	vs, _ := f.registerVoice(t, "friends", p, c)
	vs.Joined(9, "Alice [web]", false, false)
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	settle(t, p, c)
	if n := listeningSent(c); n != 0 {
		t.Fatalf("%d voice listening events with nobody listening", n)
	}
	q, qc := f.joinVoice(t, "friends", "bob", true)
	qc.nextState(t)
	vq, _ := f.registerVoice(t, "friends", q, qc)
	vq.Joined(21, "bob [web]", false, true)
	if got := listeningOf(t, c); !sameIDs(got, q.ID()) {
		t.Fatalf("told %v, want [%d]", got, q.ID())
	}

	// A remapped channel ends every voice session (4016): the marks the old
	// channel earned are taken back.
	if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", Mumble: &rooms.MumbleIntegration{Channel: "Elsewhere"}}); err != nil {
		t.Fatal(err)
	}
	if got := listeningOf(t, c); len(got) != 0 {
		t.Fatalf("after the remap: %v", got)
	}
}

// A bridge that does not know the field never sets it: nobody is marked and
// the kind is never sent.
func TestVoiceListeningStaysEmptyWithABridgeThatNeverSaysSo(t *testing.T) {
	f := privacyFixture(t, nil)
	res := f.mintCall(t, callAddrA)
	f.observe(t, res.Code, false)
	p, c, _ := f.creatorJoin(t, res, wire.RoomCapVoice)
	vs, _ := f.registerVoice(t, res.Code, p, c)
	vs.Joined(9, "creator [web]", true, false)
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	vs.Left()
	settle(t, p, c)
	if n := listeningSent(c); n != 0 {
		t.Fatalf("%d voice listening events", n)
	}
}
