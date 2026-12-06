package roomsrv

// R91 CL3 (docs/95 D13, §5.3, §9): the private mark at the room's home.
// Which rooms ask the bridge for a locked channel, what the registry makes
// of each voice session's answer, and who is told, when and in what order.
// The transport tests run the asking and the answer over real links.

import (
	"context"
	"net/netip"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// privacyFixture has calls, cameras and voice on, with room for the four
// voice sessions the aggregate test opens.
func privacyFixture(t *testing.T, mutate func(*Options)) *fixture {
	t.Helper()
	return newFixture(t, func(o *Options) {
		callOpts(o)
		voiceOpts(o)
		o.Voice.MaxRooms = 8
		o.Voice.MaxUsersPerRoom = 4
		if mutate != nil {
			mutate(o)
		}
	})
}

// observe plays the observer link for code: in the channel, nobody in it.
// private is the Roster's own field, which the relay must not count.
func (f *fixture) observe(t *testing.T, code string, private bool) VoiceRoom {
	t.Helper()
	for _, v := range f.reg.VoiceRooms() {
		if v.Code == code {
			f.reg.ApplyVoiceRoster(code, v.ID, voice.Message{Type: voice.TypeRoster, Available: true, Private: private})
			return v
		}
	}
	t.Fatalf("%s is not voice-live: %+v", code, f.reg.VoiceRooms())
	return VoiceRoom{}
}

// registerVoice opens p's voice session as a session link's Register does.
func (f *fixture) registerVoice(t *testing.T, code string, p *Participant, c *fakeConn) (*VoiceSession, VoiceAccepted) {
	t.Helper()
	vs, acc, err := f.reg.RegisterVoice(code, f.ticket(t, p, c), netip.MustParseAddr("198.51.100.4"), &fakeLink{})
	if err != nil {
		t.Fatalf("RegisterVoice: %v", err)
	}
	return vs, acc
}

// privacyOf waits for the next VoicePrivacy on c and returns its value.
func privacyOf(t *testing.T, c *fakeConn) bool {
	t.Helper()
	return nextEv(t, c, wire.RoomEventVoicePrivacy).VoicePrivacyFlags&wire.RoomVoicePrivacyFlagPrivate != 0
}

// privacySent reports how many VoicePrivacy records c was ever written.
// The writer is a goroutine, so the caller first waits for a record it
// knows was enqueued after whatever it is checking for (settle).
func privacySent(c *fakeConn) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, rec := range c.records {
		if e, err := wire.ParseRoomEvent(rec[2:]); err == nil && e.Kind == wire.RoomEventVoicePrivacy {
			n++
		}
	}
	return n
}

// settle waits until everything enqueued for c so far has been written: a
// rejected command is answered to the caller alone, in order, behind it.
func settle(t *testing.T, p *Participant, c *fakeConn) {
	t.Helper()
	p.HandleCommand(wire.RoomCommand{Kind: 0x4f})
	for {
		if e, ok := c.next(t).(wire.RoomEvent); ok && e.Kind == wire.RoomEventCommandRejected && e.Command == 0x4f {
			return
		}
	}
}

// The relay asks the bridge for a private channel, on Observe (VoiceRoom)
// and on Accepted (VoiceAccepted), only for a dynamic room with cameras.
func TestVoicePrivateIsAskedOnlyForADynamicRoomWithCameras(t *testing.T) {
	asked := func(t *testing.T, f *fixture, code string) (observe, accepted bool) {
		t.Helper()
		v := f.observe(t, code, false)
		p, c := f.joinVoice(t, code, "alice", true)
		_, acc := f.registerVoice(t, code, p, c)
		if !v.Temporary && v.Channel == "" {
			t.Fatalf("VoiceRoom = %+v", v)
		}
		return v.Private, acc.Private
	}
	mint := func(t *testing.T, f *fixture, cameras bool) string {
		t.Helper()
		f.bc.set("AAAAAA", BroadcastState{Live: true})
		res, err := f.reg.Mint(context.Background(), MintRequest{BroadcastID: "AAAAAA", ResumeToken: f.tokens.MintResume("AAAAAA"), Voice: true, Cameras: cameras})
		if err != nil || !res.Voice {
			t.Fatalf("Mint = %+v, %v", res, err)
		}
		return res.Code
	}
	static := func(t *testing.T, f *fixture, m *rooms.MumbleIntegration) string {
		t.Helper()
		if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", Cameras: true, Mumble: m}); err != nil {
			t.Fatal(err)
		}
		return "friends"
	}
	for _, tc := range []struct {
		name string
		opts func(*Options)
		room func(*testing.T, *fixture) string
		want bool
	}{
		{"a call", nil, func(t *testing.T, f *fixture) string { return f.mintCall(t, callAddrA).Code }, true},
		{"a dynamic room minted with cameras", nil, func(t *testing.T, f *fixture) string { return mint(t, f, true) }, true},
		{"a dynamic room without cameras", nil, func(t *testing.T, f *fixture) string { return mint(t, f, false) }, false},
		{"a dynamic room that asked for cameras on a relay without them", func(o *Options) { o.Cameras.Enabled = false },
			func(t *testing.T, f *fixture) string { return mint(t, f, true) }, false},
		{"a static room with cameras", nil,
			func(t *testing.T, f *fixture) string {
				return static(t, f, &rooms.MumbleIntegration{Channel: "Friends/Gaming"})
			}, false},
		{"a static room with cameras and a temporary channel", nil,
			func(t *testing.T, f *fixture) string { return static(t, f, &rooms.MumbleIntegration{Temporary: true}) }, false},
		{"a dynamic room with cameras adopted from its CR", nil, func(t *testing.T, f *fixture) string {
			cr := &rooms.Room{Spec: rooms.RoomSpec{Kind: rooms.KindDynamic, Cameras: true,
				Integrations: rooms.Integrations{Mumble: &rooms.MumbleIntegration{Temporary: true}}}}
			cr.Name = "k7xq2m"
			if !f.reg.AdoptDynamic(cr) {
				t.Fatal("not adopted")
			}
			return cr.Name
		}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := privacyFixture(t, tc.opts)
			code := tc.room(t, f)
			observe, accepted := asked(t, f, code)
			if observe != tc.want || accepted != tc.want {
				t.Fatalf("private asked on observe %v, on accepted %v; want %v", observe, accepted, tc.want)
			}
			if row := f.reg.Stats()[code]; row.VoicePrivateRequested != tc.want || row.VoicePrivate {
				t.Fatalf("stats row = %+v", row)
			}
		})
	}
}

// In a room that asked, VoicePrivacy follows every RoomState a participant
// with the voice capability gets: the join's, a resync's. It sits behind
// the voice roster and before the camera roster, carries the current seq
// and takes none. A participant that did not ask for voice never gets it.
func TestVoicePrivacyFollowsEveryRoomStateOutOfSequence(t *testing.T) {
	f := privacyFixture(t, nil)
	res := f.mintCall(t, callAddrA)
	f.observe(t, res.Code, false)
	p, c, st := f.creatorJoin(t, res, wire.RoomCapVoice|wire.RoomCapCamera)
	after := func(st wire.RoomState) {
		t.Helper()
		want := []uint8{wire.RoomEventVoiceRosterUpdated, wire.RoomEventVoicePrivacy, wire.RoomEventCameraRosterUpdated}
		for _, kind := range want {
			e, ok := c.next(t).(wire.RoomEvent)
			if !ok || e.Kind != kind || e.Seq != st.Seq {
				t.Fatalf("after RoomState (seq %d): %+v, want kind 0x%02x at the same seq", st.Seq, e, kind)
			}
			if e.Kind == wire.RoomEventVoicePrivacy && e.VoicePrivacyFlags != 0 {
				t.Fatalf("private before any voice session: %+v", e)
			}
		}
	}
	after(st)
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	after(c.nextState(t))

	// A change is pushed at the current seq too, and the next sequenced
	// event is still the one after the snapshot's.
	vs, _ := f.registerVoice(t, res.Code, p, c)
	vs.Joined(9, "creator [web]", true, false)
	if e := nextEv(t, c, wire.RoomEventVoicePrivacy); e.Seq != st.Seq || e.VoicePrivacyFlags != wire.RoomVoicePrivacyFlagPrivate {
		t.Fatalf("pushed privacy = %+v (state seq %d)", e, st.Seq)
	}
	// Someone without the voice capability: gets the state and the camera
	// roster, never the privacy, while the creator sees their join at the
	// very next seq.
	q, qc, qst := f.joinCaps(t, res.Code, "plain", wire.RoomCapCamera, Grants{AttachOK: true})
	if e := nextEv(t, c, wire.RoomEventParticipantJoined); e.Seq != st.Seq+1 || qst.Seq != st.Seq+1 {
		t.Fatalf("joined seq %d, joiner's state seq %d, after state seq %d: a voice privacy event took a seq", e.Seq, qst.Seq, st.Seq)
	}
	vs.Left()
	if privacyOf(t, c) {
		t.Fatal("still private after the last session left")
	}
	settle(t, q, qc)
	if n := privacySent(qc); n != 0 {
		t.Fatalf("a participant without RoomCapVoice got %d voice privacy events", n)
	}
	// A late joiner with voice hears the value of the moment after its
	// state.
	vs2, _ := f.registerVoice(t, res.Code, p, c)
	vs2.Joined(10, "creator [web]", true, false)
	if !privacyOf(t, c) {
		t.Fatal("not private again")
	}
	_, lc := f.joinVoice(t, res.Code, "late", true)
	lc.nextState(t)
	if !privacyOf(t, lc) {
		t.Fatal("a late joiner was told not private in a private room")
	}
}

// A room that did not ask never sends the event: a dynamic room without
// cameras and a static room with them, even when a (wrong) bridge says
// private on Joined and on the observer's roster.
func TestVoicePrivacyIsNeverSentInARoomThatDidNotAsk(t *testing.T) {
	for name, room := range map[string]func(*testing.T, *fixture) string{
		"dynamic without cameras": func(t *testing.T, f *fixture) string {
			f.bc.set("AAAAAA", BroadcastState{Live: true})
			res, err := f.reg.Mint(context.Background(), MintRequest{BroadcastID: "AAAAAA", ResumeToken: f.tokens.MintResume("AAAAAA"), Voice: true})
			if err != nil || !res.Voice || res.Cameras {
				t.Fatalf("Mint = %+v, %v", res, err)
			}
			return res.Code
		},
		"static with cameras": func(t *testing.T, f *fixture) string {
			if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", Cameras: true, Mumble: &rooms.MumbleIntegration{Temporary: true}}); err != nil {
				t.Fatal(err)
			}
			return "friends"
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := privacyFixture(t, nil)
			code := room(t, f)
			f.observe(t, code, true)
			p, c, _ := f.joinCaps(t, code, "alice", wire.RoomCapVoice|wire.RoomCapCamera, Grants{AttachOK: true})
			vs, _ := f.registerVoice(t, code, p, c)
			vs.Joined(9, "alice [web]", true, false)
			p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
			vs.Left()
			settle(t, p, c)
			if n := privacySent(c); n != 0 {
				t.Fatalf("%d voice privacy events in a room that did not ask", n)
			}
			if row := f.reg.Stats()[code]; row.VoicePrivateRequested || row.VoicePrivate {
				t.Fatalf("stats row = %+v", row)
			}
		})
	}
}

// The room is private only while at least one session is joined and every
// joined session said so.
func TestVoicePrivacyIsTrueOnlyWhileEveryJoinedSessionReportedPrivate(t *testing.T) {
	f := privacyFixture(t, nil)
	res := f.mintCall(t, callAddrA)
	// The observer's own roster says private throughout: it is not counted
	// (docs/95 §5.3).
	f.observe(t, res.Code, true)
	a, ac, _ := f.creatorJoin(t, res, wire.RoomCapVoice)
	if privacyOf(t, ac) {
		t.Fatal("private from the observer's roster alone")
	}
	join := func(nick string) (*Participant, *fakeConn) {
		p, c := f.joinVoice(t, res.Code, nick, true)
		c.nextState(t)
		return p, c
	}
	b, bc := join("bob")
	cp, cc := join("carol")
	// sent is how many privacy events a has been written; each step says
	// whether it must add one and what the room's value is afterwards.
	sent := privacySent(ac)
	step := func(what string, changed, want bool) {
		t.Helper()
		if changed {
			if got := privacyOf(t, ac); got != want {
				t.Fatalf("%s: told private=%v, want %v", what, got, want)
			}
			sent++
		}
		settle(t, a, ac)
		if n := privacySent(ac); n != sent {
			t.Fatalf("%s: %d voice privacy events, want %d", what, n, sent)
		}
		if row := f.reg.Stats()[res.Code]; !row.VoicePrivateRequested || row.VoicePrivate != want {
			t.Fatalf("%s: stats row = %+v, want private=%v", what, row, want)
		}
	}
	step("nobody in voice", false, false)

	va, _ := f.registerVoice(t, res.Code, a, ac)
	step("a registered, not joined", false, false)
	va.Joined(11, "creator [web]", true, false)
	step("a joined private", true, true)

	vb, _ := f.registerVoice(t, res.Code, b, bc)
	step("b registered, not joined", false, true)
	vb.Joined(12, "bob [web]", false, false)
	step("b joined not private", true, false)
	vb.Left()
	step("b left", true, true)

	vc, _ := f.registerVoice(t, res.Code, cp, cc)
	vc.Joined(13, "carol [web]", true, false)
	step("c joined private", false, true)
	va.Left()
	step("a left, c still in", false, true)

	// A not-private session whose participant's control session ends takes
	// its vote with it.
	vb2, _ := f.registerVoice(t, res.Code, b, bc)
	vb2.Joined(14, "bob [web]", false, false)
	step("b back, not private", true, false)
	b.Leave()
	step("b's room session ended", true, true)

	// A newer session of the same participant replaces the older one's
	// answer.
	vc2, _ := f.registerVoice(t, res.Code, cp, cc)
	step("c replaced by a session not joined yet", true, false)
	vc2.Joined(15, "carol [web]", true, false)
	step("c's new session joined private", true, true)
	_ = vc

	vc2.Left()
	step("the last session left", true, false)
}

// A bridge that does not know the field never sets it on Joined: the room
// stays not private however many sessions join, and says so after every
// RoomState.
func TestVoicePrivacyStaysFalseWithABridgeThatNeverAnswers(t *testing.T) {
	f := privacyFixture(t, nil)
	res := f.mintCall(t, callAddrA)
	f.observe(t, res.Code, false)
	a, ac, _ := f.creatorJoin(t, res, wire.RoomCapVoice)
	if privacyOf(t, ac) {
		t.Fatal("private before anything")
	}
	b, bc := f.joinVoice(t, res.Code, "bob", true)
	bc.nextState(t)
	va, _ := f.registerVoice(t, res.Code, a, ac)
	va.Joined(11, "creator [web]", false, false)
	vb, _ := f.registerVoice(t, res.Code, b, bc)
	vb.Joined(12, "bob [web]", false, false)
	settle(t, a, ac)
	if n := privacySent(ac); n != 1 {
		t.Fatalf("%d voice privacy events, want only the one after the state", n)
	}
	a.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	ac.nextState(t)
	if privacyOf(t, ac) {
		t.Fatal("private with a bridge that never answered")
	}
	if row := f.reg.Stats()[res.Code]; !row.VoicePrivateRequested || row.VoicePrivate || row.VoiceSessions != 2 {
		t.Fatalf("stats row = %+v", row)
	}
}

// A voice session's Mumble connection sees who listens to the channel from
// outside it; in Ice mode the observer's roster cannot (docs/95 OD14). The
// room's roster names them, once each, for as long as a session that
// reported them is there, and only in a room that asked for a private
// channel.
func TestVoiceRosterNamesTheListenersSessionsReport(t *testing.T) {
	f := privacyFixture(t, nil)
	res := f.mintCall(t, callAddrA)
	v := f.observe(t, res.Code, false)
	a, ac, _ := f.creatorJoin(t, res, wire.RoomCapVoice)
	b, bc := f.joinVoice(t, res.Code, "bob", true)
	bc.nextState(t)
	va, _ := f.registerVoice(t, res.Code, a, ac)
	vb, _ := f.registerVoice(t, res.Code, b, bc)
	va.Joined(11, "alice [web]", true, false)
	vb.Joined(12, "bob [web]", true, false)
	f.reg.ApplyVoiceRoster(res.Code, v.ID, voice.Message{Type: voice.TypeRoster, Available: true, Users: []voice.User{
		{Session: 11, Name: "alice [web]"}, {Session: 12, Name: "bob [web]"}, {Session: 30, Name: "inside"}}})
	names := func() []string {
		t.Helper()
		settle(t, a, ac)
		ev := rosterNow(t, f, res.Code)
		var out []string
		for _, e := range ev.VoiceRoster {
			out = append(out, e.Name)
			if (e.Name == "lurker" || e.Name == "inside") && e.Kind != wire.RoomVoiceKindMumble {
				t.Fatalf("%s is not a Mumble user: %+v", e.Name, e)
			}
		}
		return out
	}
	eq := func(what string, want ...string) {
		t.Helper()
		got := names()
		if len(got) != len(want) {
			t.Fatalf("%s: roster %v, want %v", what, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%s: roster %v, want %v", what, got, want)
			}
		}
	}
	eq("before", "alice [web]", "bob [web]", "inside")
	lurker := []voice.User{{Session: 40, Name: "lurker", Flags: wire.RoomVoiceUserSelfMute}}
	va.Listeners(lurker)
	eq("one session reports", "alice [web]", "bob [web]", "inside", "lurker")
	// Both sessions see the same listener; someone in the channel who
	// also shows up as a listener is listed once.
	vb.Listeners(append([]voice.User{{Session: 30, Name: "inside"}}, lurker...))
	eq("both report", "alice [web]", "bob [web]", "inside", "lurker")
	va.Left()
	// The observer has not reported alice gone yet; the listener is
	// still bob's to report.
	eq("the first reporter left", "alice [web]", "bob [web]", "inside", "lurker")
	vb.Listeners(nil)
	eq("the listener stopped", "alice [web]", "bob [web]", "inside")
}

func TestVoiceRosterIgnoresListenersInARoomThatDidNotAsk(t *testing.T) {
	f := privacyFixture(t, nil)
	if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", Cameras: true, Mumble: &rooms.MumbleIntegration{Temporary: true}}); err != nil {
		t.Fatal(err)
	}
	v := f.observe(t, "friends", false)
	p, c, _ := f.joinCaps(t, "friends", "alice", wire.RoomCapVoice|wire.RoomCapCamera, Grants{AttachOK: true})
	vs, _ := f.registerVoice(t, "friends", p, c)
	vs.Joined(11, "alice [web]", false, false)
	f.reg.ApplyVoiceRoster("friends", v.ID, voice.Message{Type: voice.TypeRoster, Available: true, Users: []voice.User{{Session: 11, Name: "alice [web]"}}})
	vs.Listeners([]voice.User{{Session: 40, Name: "lurker"}})
	settle(t, p, c)
	if ev := rosterNow(t, f, "friends"); len(ev.VoiceRoster) != 1 {
		t.Fatalf("roster %+v", ev.VoiceRoster)
	}
}

// rosterNow is the voice roster the room would send at this moment.
func rosterNow(t *testing.T, f *fixture, code string) wire.RoomEvent {
	t.Helper()
	f.reg.mu.Lock()
	defer f.reg.mu.Unlock()
	norm, _ := rooms.NormalizeCode(code)
	rm := f.reg.rooms[norm]
	if rm == nil {
		t.Fatalf("no room %q", code)
	}
	return f.reg.voiceRosterEventLocked(rm, 0)
}
