package bridge

// docs/95 CL2 against the in-process fake. The fake stores an ACL and
// answers a query; it keeps nobody out (mumbletest's package comment). What
// the lock does to a stranger is murmur_private_integration_test.go's, on
// real murmur.

import (
	"bytes"
	"context"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble"
	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble/mumbletest"
	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

const fakeToken = "tok"

// withToken gives the bridge an access token and a short LockWait.
func withToken(o *Options) {
	o.Mumble.AccessToken = fakeToken
	o.Timings.LockWait = 300 * time.Millisecond
}

// askPrivate makes the fake relay accept every registration the way a relay
// does for a dynamic room with cameras.
func askPrivate(t testing.TB, fr *fakeRelay) {
	fr.onRegister = func(rs *relaySide) {
		rs.send(t, voice.Message{Type: voice.TypeAccepted, Code: rs.code, DisplayCode: strings.ToUpper(rs.code), Temporary: true, Private: true})
	}
}

// onTempCreated installs the seam between a private channel's creation and
// its lock; nil removes it.
func (tb *testBridge) onTempCreated(f func(channel uint32)) {
	if f == nil {
		tb.testHookTempCreated.Store(nil)
		return
	}
	tb.testHookTempCreated.Store(&f)
}

func fakeDial(t *testing.T, m *mumbletest.Server, name string, tokens ...string) *mumble.Client {
	t.Helper()
	c, err := mumble.Dial(context.Background(), mumble.Config{Addr: m.Addr(), Username: name, Tokens: tokens,
		TLS: mumble.TLSOptions{InsecureSkipVerify: true}, DialTimeout: 3 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

func TestLockACLAndItsReadBack(t *testing.T) {
	want := lockACL(fakeToken, true)
	if len(want) != 2 ||
		want[0] != (mumble.ACLEntry{Group: "all", ApplyHere: true, ApplySubs: true, Deny: 0xb0e}) ||
		want[1] != (mumble.ACLEntry{Group: "#tok", ApplyHere: true, ApplySubs: true, Grant: 0xb0e | mumble.PermWrite | mumble.PermMove}) {
		t.Fatalf("lockACL = %+v", want)
	}
	// D12's six permissions, by name.
	if lockPerms != mumble.PermEnter|mumble.PermTraverse|mumble.PermSpeak|mumble.PermWhisper|mumble.PermTextMessage|mumble.PermListen {
		t.Fatalf("lockPerms %#x", lockPerms)
	}
	inherited := []mumble.ACLEntry{
		{Group: "admin", ApplyHere: true, ApplySubs: true, Grant: mumble.PermWrite, Inherited: true},
		{Group: "#tok", ApplyHere: true, ApplySubs: true, Grant: mumble.PermMakeTempChannel | mumble.PermEnter, Inherited: true},
	}
	with := func(own ...mumble.ACLEntry) mumble.ACLState {
		return mumble.ACLState{Channel: 7, Inherit: true, Entries: append(slices.Clone(inherited), own...)}
	}
	asInherited := slices.Clone(want)
	for i := range asInherited {
		asInherited[i].Inherited = true
	}
	weaker := slices.Clone(want)
	weaker[0].Deny &^= mumble.PermListen
	hereOnly := slices.Clone(want)
	hereOnly[0].ApplySubs = false
	forUser := slices.Clone(want)
	forUser[1].UserID, forUser[1].HasUserID = 3, true
	for _, tc := range []struct {
		name string
		st   mumble.ACLState
		ok   bool
	}{
		{"the two entries after the parent's", with(want...), true},
		{"the two entries alone", mumble.ACLState{Entries: want}, true},
		{"no own entries", with(), false},
		{"only the deny", with(want[0]), false},
		{"only the grant", with(want[1]), false},
		{"the reverse order", with(want[1], want[0]), false},
		{"a third own entry after them", with(want[0], want[1], mumble.ACLEntry{Group: "all", ApplyHere: true, Grant: mumble.PermEnter}), false},
		{"the creator's own entry still there", with(mumble.ACLEntry{Group: "$abc", ApplyHere: true, Grant: mumble.PermWrite | mumble.PermTraverse}, want[0], want[1]), false},
		{"both entries, but inherited", mumble.ACLState{Entries: asInherited}, false},
		{"a deny that leaves Listen", with(weaker...), false},
		{"a deny for this channel only", with(hereOnly...), false},
		{"a grant for one user", with(forUser...), false},
		{"another token's grant", with(lockACL("other", true)...), false},
		{"the give-up ACL (no Write)", with(lockACL(fakeToken, false)...), false},
	} {
		if got := aclLocked(tc.st, fakeToken); got != tc.ok {
			t.Errorf("%s: aclLocked = %v, want %v", tc.name, got, tc.ok)
		}
	}
	if g := lockACL(fakeToken, false); g[0] != want[0] || g[1].Grant != 0xb0e {
		t.Fatalf("the give-up ACL %+v", g)
	}
}

func TestStrangers(t *testing.T) {
	for _, tc := range []struct {
		with []uint32
		self uint32
		want int
	}{
		{nil, 4, 0},
		{[]uint32{4}, 4, 0},          // the creator alone
		{[]uint32{2, 4}, 4, 1},       // someone inside, or listening
		{[]uint32{2, 4, 9}, 4, 2},    // both
		{[]uint32{2, 9}, 4, 2},       // the creator itself not counted in
		{[]uint32{4, 4, 4, 5}, 4, 1}, // (never sent twice; the count is of others)
	} {
		if got := strangers(tc.with, tc.self); got != tc.want {
			t.Errorf("strangers(%v, %d) = %d, want %d", tc.with, tc.self, got, tc.want)
		}
	}
}

// Observer mode: the observer creates the channel, locks it and says so in
// its Roster; a session that joins reads the lock back and says so in its
// Joined; /statusz shows both.
func TestPrivateRoomObserverLocksAndSessionVerifies(t *testing.T) {
	tb, fr, m := fakeStack(t, withToken)
	askPrivate(t, fr)
	ol, _, err := dialObserver(t, tb.internal, testPSK, voice.Message{Type: voice.TypeObserve, Code: "call-a", Temporary: true, Private: true})
	if err != nil {
		t.Fatal(err)
	}
	if r := ol.waitRoster(t, func(m voice.Message) bool { return m.Available }); !r.Private {
		t.Fatalf("the observer's first roster is not private: %+v", r)
	}
	parent, _ := m.Channel(0, "Gawk")
	ch, ok := m.Channel(parent, tb.tempChannel("call-a", ""))
	if !ok {
		t.Fatal("no channel")
	}
	if got := m.ACL(ch); !slices.Equal(got, lockACL(fakeToken, true)) {
		t.Fatalf("the channel's ACL %+v", got)
	}
	b := joinVoice(t, tb, "call-a", "alice", 0)
	if j := fr.nextLink(t).next(t, voice.TypeJoined); !j.Private {
		t.Fatalf("joined %+v, want private", j)
	}
	b.waitState(connected)
	st := tb.Status()
	room := st.Rooms[RoomKey([]byte("stats-key"), "call-a")]
	if room == nil || !room.PrivateRequested || room.PrivateSessions != 1 || room.VoiceSessions != 1 || room.Observer == nil || !room.Observer.Private {
		t.Fatalf("status %+v %+v", room, room.Observer)
	}
	if _, body := tb.get(t, "/statusz"); !strings.Contains(body, `"privateRequested": true`) || !strings.Contains(body, `"privateSessions": 1`) || !strings.Contains(body, `"private": true`) {
		t.Fatalf("statusz %s", body)
	}
}

// A room that did not ask is created and joined exactly as before: not one
// ACL message, set or query, in either mode.
func TestNonPrivateRoomSendsNoACLMessage(t *testing.T) {
	for _, mode := range []string{"observer", "ice"} {
		t.Run(mode, func(t *testing.T) {
			var tb *testBridge
			var fr *fakeRelay
			var m *mumbletest.Server
			if mode == "ice" {
				tb, fr, m, _ = iceStack(t, withToken)
			} else {
				tb, fr, m = fakeStack(t, withToken)
			}
			ol, _, err := dialObserver(t, tb.internal, testPSK, voice.Message{Type: voice.TypeObserve, Code: "room-a", Temporary: true})
			if err != nil {
				t.Fatal(err)
			}
			if r := ol.waitRoster(t, func(m voice.Message) bool { return m.Available }); r.Private {
				t.Fatalf("roster %+v", r)
			}
			for _, nick := range []string{"alice", "bob"} {
				b := joinVoice(t, tb, "room-a", nick, 0)
				if j := fr.nextLink(t).next(t, voice.TypeJoined); j.Private {
					t.Fatalf("joined %+v", j)
				}
				b.waitState(connected)
			}
			r := ol.waitRoster(t, func(m voice.Message) bool { return len(m.Users) == 2 })
			if r.Private {
				t.Fatalf("roster %+v", r)
			}
			if n := m.ACLMessages(); n != 0 {
				t.Fatalf("%d ACL messages for a room that did not ask", n)
			}
			parent, _ := m.Channel(0, "Gawk")
			ch, _ := m.Channel(parent, tb.tempChannel("room-a", ""))
			if got := m.ACL(ch); got != nil {
				t.Fatalf("ACL %+v", got)
			}
			room := tb.Status().Rooms[RoomKey([]byte("stats-key"), "room-a")]
			if room == nil || room.PrivateRequested || room.PrivateSessions != 0 || room.Observer.Private {
				t.Fatalf("status %+v", room)
			}
		})
	}
}

// Without -mumble-access-token there is no group to let back in: the channel
// is made as before, nothing is private, and the log says why once per room.
func TestPrivateWithoutAccessTokenIsNotPrivateAndSaysSoOnce(t *testing.T) {
	var buf bytes.Buffer
	var bmu sync.Mutex
	lw := writerFunc(func(p []byte) (int, error) { bmu.Lock(); defer bmu.Unlock(); return buf.Write(p) })
	tb, fr, m := fakeStack(t, func(o *Options) { o.Logger = slog.New(slog.NewTextHandler(lw, nil)) })
	askPrivate(t, fr)
	for _, code := range []string{"call-a", "call-b"} {
		ol, _, err := dialObserver(t, tb.internal, testPSK, voice.Message{Type: voice.TypeObserve, Code: code, Temporary: true, Private: true})
		if err != nil {
			t.Fatal(err)
		}
		if r := ol.waitRoster(t, func(m voice.Message) bool { return m.Available }); r.Private {
			t.Fatalf("roster %+v", r)
		}
		for _, nick := range []string{"alice-" + code, "bob-" + code} {
			b := joinVoice(t, tb, code, nick, 0)
			if j := fr.nextLink(t).next(t, voice.TypeJoined); j.Private {
				t.Fatalf("joined %+v", j)
			}
			b.waitState(connected)
		}
	}
	if n := m.ACLMessages(); n != 0 {
		t.Fatalf("%d ACL messages without a token", n)
	}
	bmu.Lock()
	out := buf.String()
	bmu.Unlock()
	if n := strings.Count(out, "-mumble-access-token is unset"); n != 2 {
		t.Fatalf("the warning was logged %d times for two rooms of three connections each, want 2:\n%s", n, out)
	}
	room := tb.Status().Rooms[RoomKey([]byte("stats-key"), "call-a")]
	if room == nil || !room.PrivateRequested || room.PrivateSessions != 0 {
		t.Fatalf("status %+v", room)
	}
}

// The burn: someone in the channel, or listening to it, between its creation
// and the lock makes the creator remove it and start again; twice, and the
// third channel is kept, locked so that nobody reads it as private.
func TestPrivateBurnsAndGivesUp(t *testing.T) {
	for _, tc := range []struct {
		name    string
		listen  bool
		wins    int32 // how many creations the stranger gets into
		private bool
		burns   float64
	}{
		{"inside once", false, 1, true, 1},
		{"listening once", true, 1, true, 1},
		{"inside twice", false, 2, false, 2},
		{"inside every time", false, 99, false, 2},
		{"listening every time", true, 99, false, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tb, fr, m, _ := iceStack(t, withToken)
			askPrivate(t, fr)
			stranger := fakeDial(t, m, "stranger")
			var cmu sync.Mutex
			var seen []uint32
			var calls atomic.Int32
			tb.onTempCreated(func(ch uint32) {
				cmu.Lock()
				seen = append(seen, ch)
				cmu.Unlock()
				if calls.Add(1) > tc.wins {
					return
				}
				ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				defer cancel()
				var err error
				if tc.listen {
					err = stranger.Listen(ctx, ch)
				} else {
					err = stranger.JoinChannel(ctx, ch)
				}
				if err != nil {
					t.Errorf("the stranger: %v", err)
				}
			})
			b := joinVoice(t, tb, "call-a", "alice", 0)
			rs := fr.nextLink(t)
			if j := rs.next(t, voice.TypeJoined); j.Private != tc.private {
				t.Fatalf("joined %+v, want private %v", j, tc.private)
			}
			st := b.waitState(connected)
			cmu.Lock()
			created := slices.Clone(seen)
			cmu.Unlock()
			wantCreated := int(min(tc.wins, maxBurns)) + 1
			if len(created) != wantCreated {
				t.Fatalf("channels created %v, want %d", created, wantCreated)
			}
			last := created[len(created)-1]
			if u, _ := m.UserByName("alice [web]"); u.Channel != last || u.Session != st.Session {
				t.Fatalf("alice is in %d, want %d", u.Channel, last)
			}
			if got := m.ACL(last); !slices.Equal(got, lockACL(fakeToken, tc.private)) {
				t.Fatalf("the kept channel's ACL %+v", got)
			}
			if got := testCounter(t, tb, "gawk_bridge_private_channels_removed_total"); got != tc.burns {
				t.Fatalf("burn counter %v, want %v", got, tc.burns)
			}
			// A second user, on another connection, reports what the
			// first did: the give-up ACL cannot be read back.
			tb.onTempCreated(func(uint32) { t.Error("the second user created a channel") })
			b2 := joinVoice(t, tb, "call-a", "bob", 0)
			if j := fr.nextLink(t).next(t, voice.TypeJoined); j.Private != tc.private {
				t.Fatalf("the second user joined %+v, want private %v", j, tc.private)
			}
			b2.waitState(connected)
			if u, _ := m.UserByName("bob [web]"); u.Channel != last {
				t.Fatalf("bob is in %d, want %d", u.Channel, last)
			}
		})
	}
}

// A channel that exists without the lock (made by a bridge that does not
// know of it) is joined after LockWait, is not private, and is not an error.
func TestPrivateJoinOfAnUnlockedChannelIsNotPrivate(t *testing.T) {
	tb, fr, m, _ := iceStack(t, withToken)
	askPrivate(t, fr)
	parent, _ := m.Channel(0, "Gawk")
	old := fakeDial(t, m, "old-pod-user", fakeToken)
	ch, err := old.CreateChannel(context.Background(), parent, tb.tempChannel("call-a", ""), true)
	if err != nil {
		t.Fatal(err)
	}
	tb.onTempCreated(func(uint32) { t.Error("created a second channel") })
	start := time.Now()
	b := joinVoice(t, tb, "call-a", "alice", 0)
	if j := fr.nextLink(t).next(t, voice.TypeJoined); j.Private {
		t.Fatalf("joined %+v", j)
	}
	if d := time.Since(start); d < 300*time.Millisecond {
		t.Fatalf("joined after %v: it did not wait LockWait for a creator's lock", d)
	}
	b.waitState(connected)
	if u, _ := m.UserByName("alice [web]"); u.Channel != ch {
		t.Fatalf("alice in %d, want %d", u.Channel, ch)
	}
	if n := m.ACLMessages(); n != 0 {
		t.Fatalf("%d ACL messages: a channel murmur does not call restricted needs no read", n)
	}
}

// A session whose private room's channel is removed under it re-enters,
// once; the second time it ends with 4016. The channel's users are back in
// one channel, and what the session says is dropped while it is outside.
func TestPrivateSessionReentersOnce(t *testing.T) {
	tb, fr, m, _ := iceStack(t, withToken)
	askPrivate(t, fr)
	var creations atomic.Int32
	tb.onTempCreated(func(uint32) { creations.Add(1) })
	a := joinVoice(t, tb, "call-a", "alice", 0)
	ra := fr.nextLink(t)
	ra.next(t, voice.TypeJoined)
	a.waitState(connected)
	b := joinVoice(t, tb, "call-a", "bob", 0)
	rb := fr.nextLink(t)
	rb.next(t, voice.TypeJoined)
	b.waitState(connected)
	parent, _ := m.Channel(0, "Gawk")
	name := tb.tempChannel("call-a", "")
	first, _ := m.Channel(parent, name)
	m.RemoveChannel(first)
	// The new channel has the old one's ID (murmur's numbering), so the
	// second creation is what shows the re-entry: one of the two made the
	// channel again and the other joined it.
	var second uint32
	eventually(t, "both users back in one channel, made again", func() bool {
		var ok bool
		second, ok = m.Channel(parent, name)
		ua, _ := m.UserByName("alice [web]")
		ub, _ := m.UserByName("bob [web]")
		return ok && creations.Load() == 2 && ua.Channel == second && ub.Channel == second
	})
	if second != first {
		t.Fatalf("the fake gave the new channel ID %d, not the old one's %d: it no longer models murmur's reuse", second, first)
	}
	if got := m.ACL(second); !slices.Equal(got, lockACL(fakeToken, true)) {
		t.Fatalf("the new channel's ACL %+v", got)
	}
	select {
	case msg := <-ra.msgs:
		t.Fatalf("the relay heard %+v after a re-entry that kept the channel private", msg)
	case <-time.After(200 * time.Millisecond):
	}
	// The second removal ends both sessions: 4016, and Left to the relay.
	m.RemoveChannel(second)
	for _, rs := range []*relaySide{ra, rb} {
		if left := rs.next(t, voice.TypeLeft); left.CloseCode != wire.CloseCodeVoiceUnavailable || left.Reason != failureText[ReasonChannelRemoved] {
			t.Fatalf("left %+v", left)
		}
	}
	a.expectClose(wire.CloseCodeVoiceUnavailable)
	b.expectClose(wire.CloseCodeVoiceUnavailable)
	if st := tb.Status(); st.MumbleFailures[ReasonChannelRemoved] != 2 {
		t.Fatalf("failures %+v", st.MumbleFailures)
	}
}

// A re-entry that lands in a channel that is not private, after a Joined
// that said private, restarts the session (4002: rejoin at once) so that the
// relay hears the truth from a new Joined.
func TestPrivateSessionRestartsWhenItsChannelIsNoLongerPrivate(t *testing.T) {
	tb, fr, m, _ := iceStack(t, withToken)
	askPrivate(t, fr)
	a := joinVoice(t, tb, "call-a", "alice", 0)
	ra := fr.nextLink(t)
	if j := ra.next(t, voice.TypeJoined); !j.Private {
		t.Fatalf("joined %+v", j)
	}
	a.waitState(connected)
	parent, _ := m.Channel(0, "Gawk")
	name := tb.tempChannel("call-a", "")
	first, _ := m.Channel(parent, name)
	// Someone gets into every channel alice makes from now on.
	stranger := fakeDial(t, m, "stranger")
	tb.onTempCreated(func(ch uint32) {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := stranger.JoinChannel(ctx, ch); err != nil {
			t.Errorf("the stranger: %v", err)
		}
	})
	m.RemoveChannel(first)
	if left := ra.next(t, voice.TypeLeft); left.CloseCode != wire.CloseCodeServerDraining {
		t.Fatalf("left %+v", left)
	}
	a.expectClose(wire.CloseCodeServerDraining)
}

// A room that did not ask keeps today's behaviour when its channel goes: no
// re-entry, no close; the browser sees Connected go off.
func TestNonPrivateSessionDoesNotReenter(t *testing.T) {
	tb, fr, m, _ := iceStack(t, withToken)
	a := joinVoice(t, tb, "room-a", "alice", 0)
	ra := fr.nextLink(t)
	ra.next(t, voice.TypeJoined)
	a.waitState(connected)
	parent, _ := m.Channel(0, "Gawk")
	name := tb.tempChannel("room-a", "")
	first, _ := m.Channel(parent, name)
	m.RemoveChannel(first)
	a.waitState(func(s wire.VoiceState) bool { return !connected(s) })
	time.Sleep(300 * time.Millisecond)
	if _, ok := m.Channel(parent, name); ok {
		t.Fatal("the channel was created again for a room that did not ask")
	}
	if u, ok := m.UserByName("alice [web]"); !ok || u.Channel != parent {
		t.Fatalf("alice %+v, want still connected and in the parent", u)
	}
	select {
	case <-a.sess.Context().Done():
		t.Fatal("the session ended")
	case msg := <-ra.msgs:
		t.Fatalf("the relay heard %+v", msg)
	default:
	}
	if n := m.ACLMessages(); n != 0 {
		t.Fatalf("%d ACL messages", n)
	}
}

// While a private room's user is outside the channel it belongs in, nothing
// it says is sent to Mumble: not to the parent it was dropped into, and not
// to a channel it has just made again and not yet locked (D12: locked
// before any audio goes there).
func TestPrivateAudioIsDroppedOutsideTheLockedChannel(t *testing.T) {
	tb, fr, m, _ := iceStack(t, withToken)
	askPrivate(t, fr)
	a := joinVoice(t, tb, "call-a", "alice", 0)
	fr.nextLink(t).next(t, voice.TypeJoined)
	a.waitState(connected)
	parent, _ := m.Channel(0, "Gawk")
	first, _ := m.Channel(parent, tb.tempChannel("call-a", ""))
	const dropped = `gawk_bridge_frames_dropped_total{direction="to_mumble",reason="outside_channel"}`
	const forwarded = `gawk_bridge_frames_forwarded_total{direction="to_mumble"}`
	a.sendFrame(1, []byte("opus-before"), false)
	eventually(t, "a frame forwarded while inside", func() bool { return testCounter(t, tb, forwarded) == 1 })
	// Hold the re-entry between the create and the lock.
	native := fakeDial(t, m, "native")
	q := native.AddAudioListener(64)
	reached, release := make(chan uint32), make(chan struct{})
	var held atomic.Bool
	tb.onTempCreated(func(ch uint32) {
		if held.CompareAndSwap(false, true) {
			reached <- ch
			<-release
		}
	})
	m.RemoveChannel(first)
	var second uint32
	select {
	case second = <-reached:
	case <-time.After(5 * time.Second):
		t.Fatal("no re-entry")
	}
	if err := native.JoinChannel(context.Background(), second); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		a.sendFrame(uint32(10+i), []byte("opus-outside"), false)
	}
	eventually(t, "the frames dropped", func() bool { return testCounter(t, tb, dropped) == 5 })
	if q.Len() != 0 || testCounter(t, tb, forwarded) != 1 {
		t.Fatalf("someone in the unlocked channel heard %d frames; forwarded %v", q.Len(), testCounter(t, tb, forwarded))
	}
	// Released: the native user was inside before the lock, so that
	// channel is burnt and the next one is alice's alone.
	close(release)
	a.waitState(connected)
	eventually(t, "frames forwarded again once inside the locked channel", func() bool {
		a.sendFrame(100, []byte("opus-after"), false)
		return testCounter(t, tb, forwarded) > 1
	})
	if q.Len() != 0 {
		t.Fatalf("the user left behind heard %d frames", q.Len())
	}
}

// testCounter reads one sample from /metrics; a series not yet created is 0.
func testCounter(t *testing.T, tb *testBridge, name string) float64 {
	t.Helper()
	v := metricValue(t, tb, name)
	if v == "" {
		return 0
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil {
		t.Fatalf("metric %s = %q", name, v)
	}
	return f
}
