package bridge

// docs/95 CL2 against REAL murmur: the private channel of a room with
// cameras. Same gate as murmur_integration_test.go (GAWK_TEST_MURMUR and
// GAWK_TEST_MURMUR_ICE, testdata/murmur.sh). Every test runs in observer
// mode and in Ice mode: the observer creates the channel in the first, the
// first voice user in the second (docs/89 D5).
//
// "Stranger" below is a Mumble client without the access token: a native
// user of the same server. A client WITH the token that is not a bridge
// stands in for a bridge pod's connection where a test needs to read what
// such a connection reads.

import (
	"context"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble"
	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// privateRig is one murmur parent channel, a fake relay that asks for
// private channels, and bridge pods in one roster mode.
type privateRig struct {
	t          *testing.T
	e          murmurIceEnv
	mode       string
	su         *mumble.Client
	parentName string
	parent     uint32
	fr         *fakeRelay
}

func privateModes(t *testing.T, f func(t *testing.T, r *privateRig)) {
	e := needMurmurIce(t)
	bothModes(t, func(t *testing.T, mode string) {
		if mode == "ice" {
			e.callbacksSafe(t)
		}
		r := &privateRig{t: t, e: e, mode: mode, fr: startRelay(t)}
		r.su, r.parentName, r.parent = superuser(t, e.addr, e.supw)
		askPrivate(t, r.fr)
		f(t, r)
	})
}

// staleACLs reports murmur 1.6.870 (1.6.x RC1), which gives EVERY temporary
// channel the ID 2002 and keeps its permission cache for an ID when a client
// removes the channel. Measured 2026-12-06: after the creator removed a
// locked channel, the next channel of that ID refuses a tokenless client
// before any ACL is set and refuses its own creator Write ("not allowed to
// Write ACL"), so the bridge can neither lock nor read the recreated
// channel and reports it not private. A channel that empties by itself
// leaves nothing behind. Two temporary channels alive at once share the ID
// there, and murmur crashed when their parent was removed, so these tests
// never hold two. Fixed in 1.6.1001.
func (r *privateRig) staleACLs() bool { return r.e.version == "1.6.870" }

func (r *privateRig) pod(mod ...func(*Options)) *testBridge {
	r.t.Helper()
	mods := []func(*Options){func(o *Options) { o.Timings.LockWait = time.Second }}
	if r.mode == "ice" {
		mods = append(mods, r.e.withIce(r.e.ice, 5*time.Second))
	}
	return murmurBridge(r.t, r.fr, r.e.addr, r.parentName, append(mods, mod...)...)
}

// observe opens the room's observer link the way the relay does for a
// dynamic room with cameras, and waits for its first available roster. In
// observer mode that is when the channel exists.
func (r *privateRig) observe(tb *testBridge, code string, private bool) (*observerLink, voice.Message) {
	r.t.Helper()
	ol, _, err := dialObserver(r.t, tb.internal, testPSK, voice.Message{Type: voice.TypeObserve, Code: code, Temporary: true, Private: private, Epoch: 1})
	if err != nil {
		r.t.Fatal(err)
	}
	return ol, ol.waitRoster(r.t, func(m voice.Message) bool { return m.Available })
}

// join brings one voice user in and returns its browser, its Joined and its
// first connected state.
func (r *privateRig) join(tb *testBridge, code, nick string) (*browser, voice.Message, wire.VoiceState) {
	r.t.Helper()
	b := joinVoice(r.t, tb, code, nick, 0)
	j := r.fr.nextLink(r.t).next(r.t, voice.TypeJoined)
	return b, j, b.waitState(connected)
}

func (r *privateRig) stranger() *mumble.Client {
	return murmurDial(r.t, r.e.addr, uniq("stranger-"), "")
}

func (r *privateRig) tokenHolder() *mumble.Client {
	return murmurDial(r.t, r.e.addr, uniq("pod-"), "", func(c *mumble.Config) { c.Tokens = []string{murmurToken} })
}

func ownEntries(st mumble.ACLState) []mumble.ACLEntry {
	var own []mumble.ACLEntry
	for _, e := range st.Entries {
		if !e.Inherited {
			own = append(own, e)
		}
	}
	return own
}

func short() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 3*time.Second)
}

// refused asserts a *DeniedError for one permission.
func refused(t *testing.T, what string, err error, perm uint32) {
	t.Helper()
	var den *mumble.DeniedError
	if !errors.As(err, &den) || den.Type != mumble.DenyPermission || den.Permission != perm {
		t.Fatalf("%s: %v, want permission %#x denied", what, err, perm)
	}
}

func listensTo(c *mumble.Client, session, channel uint32) bool {
	u, _ := c.User(session)
	return slices.Contains(u.Listening, channel)
}

// The acceptance row's first clauses: a private room's channel carries
// exactly D12's two entries of its own, refuses a stranger's Enter and
// Listen, admits a second bridged user, and that user's session, on another
// pod, reads the lock back and reports private.
func TestMurmurPrivateChannelRefusesStrangers(t *testing.T) {
	privateModes(t, func(t *testing.T, r *privateRig) {
		podA, podB := r.pod(), r.pod()
		code := uniq("call-")
		ol, first := r.observe(podA, code, true)
		if want := r.mode == "observer"; first.Private != want {
			t.Fatalf("the first roster's private is %v, want %v (only a Mumble connection can verify)", first.Private, want)
		}
		_, ja, sa := r.join(podA, code, uniq("a"))
		if !ja.Private {
			t.Fatalf("the first user joined %+v, want private", ja)
		}
		ch := suChild(t, r.su, r.parent, podA.tempChannel(code, ""))
		suInChannel(t, r.su, sa.Session, ch)

		// The channel's own ACL, as another pod's connection reads it and
		// as the server's admin sees it.
		holder := r.tokenHolder()
		for who, c := range map[string]*mumble.Client{"a token holder": holder, "SuperUser": r.su} {
			ctx, cancel := short()
			st, err := c.QueryACL(ctx, ch)
			cancel()
			if err != nil {
				t.Fatalf("%s reads the ACL: %v", who, err)
			}
			if own := ownEntries(st); !slices.Equal(own, lockACL(murmurToken)) {
				t.Fatalf("%s: the channel's own entries are %+v, want %+v", who, own, lockACL(murmurToken))
			}
			if !aclLocked(st, murmurToken) {
				t.Fatalf("%s: aclLocked is false for %+v", who, st)
			}
		}
		if c, _ := holder.Channel(ch); !c.EnterRestricted {
			t.Fatal("a connection made after the lock is not told the channel is enter-restricted")
		}

		// A stranger: no Enter, no Listen, and not the ACL either.
		n := r.stranger()
		ctx, cancel := short()
		defer cancel()
		refused(t, "a stranger's Enter", n.JoinChannel(ctx, ch), mumble.PermEnter)
		refused(t, "a stranger's Listen", n.Listen(ctx, ch), mumble.PermListen)
		_, err := n.QueryACL(ctx, ch)
		refused(t, "a stranger's ACL read", err, mumble.PermWrite)
		if n.Self().Channel == ch || listensTo(r.su, n.Session(), ch) {
			t.Fatal("the stranger is in the channel or listening to it")
		}

		// A second bridged user, on the other pod.
		_, jb, sb := r.join(podB, code, uniq("b"))
		if !jb.Private {
			t.Fatalf("the second pod's user joined %+v, want private", jb)
		}
		suInChannel(t, r.su, sb.Session, ch)
		roster := ol.waitRoster(t, func(m voice.Message) bool { return rosterHas(m, sa.Name) && rosterHas(m, sb.Name) })
		if want := r.mode == "observer"; roster.Private != want {
			t.Fatalf("the roster's private is %v, want %v", roster.Private, want)
		}

		// What the stranger hears: nothing. A token holder is let in and
		// speaks; the bridged users are deafened to nobody, so they hear.
		if err := holder.JoinChannel(ctx, ch); err != nil {
			t.Fatalf("a token holder's Enter: %v", err)
		}
		// A second token holder in the channel hears the holder: once it has
		// the last packet, murmur has routed all ten.
		ear := r.tokenHolder()
		if err := ear.JoinChannel(ctx, ch); err != nil {
			t.Fatalf("a second token holder's Enter: %v", err)
		}
		q := n.AddAudioListener(64)
		for i := 0; i < 10; i++ {
			if _, err := holder.WriteAudio(int64(i), []byte{0xf8, 0xff, 0xfe}, i == 9); err != nil {
				t.Fatal(err)
			}
		}
		for {
			p, err := ear.Audio().Pop(ctx)
			if err != nil {
				t.Fatalf("the token holder in the channel heard no end packet: %v", err)
			}
			if p.Session == holder.Session() && p.End {
				break
			}
		}
		// A round trip on the stranger's own connection: anything murmur
		// sent it while routing came before the answer.
		_, err = n.QueryACL(ctx, ch)
		refused(t, "a stranger's ACL read", err, mumble.PermWrite)
		if q.Len() != 0 {
			t.Fatalf("the stranger received %d audio packets", q.Len())
		}

		for _, tb := range []*testBridge{podA, podB} {
			room := tb.Status().Rooms[tb.roomKeyOf(code)]
			if room == nil || !room.PrivateRequested || room.PrivateSessions != 1 {
				t.Fatalf("/statusz room %+v", room)
			}
		}
	})
}

// strangerAt makes a stranger get into the channel (or listen to it) in the
// instant between its creation and its lock, the first `wins` times a pod
// creates one. It returns the channels the pod created.
func (r *privateRig) strangerAt(tb *testBridge, n *mumble.Client, listen bool, wins int32) func() []uint32 {
	var mu sync.Mutex
	var created []uint32
	var calls atomic.Int32
	tb.onTempCreated(func(ch uint32) {
		mu.Lock()
		created = append(created, ch)
		mu.Unlock()
		if calls.Add(1) > wins {
			return
		}
		ctx, cancel := short()
		defer cancel()
		var err error
		if listen {
			err = n.Listen(ctx, ch)
		} else {
			err = n.JoinChannel(ctx, ch)
		}
		if err != nil {
			r.t.Errorf("the stranger could not get into a channel that has no ACL yet: %v", err)
		}
	})
	return func() []uint32 {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(created)
	}
}

// A stranger inside, or listening, before the lock stays (docs/95 OD14): the
// channel is made once and is private, the roster names the stranger, and
// whoever comes after the lock is refused.
func TestMurmurPrivateStrangerBeforeTheLockStays(t *testing.T) {
	for _, how := range []string{"inside", "listening"} {
		t.Run(how, func(t *testing.T) {
			privateModes(t, func(t *testing.T, r *privateRig) {
				pod := r.pod()
				code := uniq("call-")
				n := r.stranger()
				created := r.strangerAt(pod, n, how == "listening", 1)
				ol, first := r.observe(pod, code, true)
				if want := r.mode == "observer"; first.Private != want {
					t.Fatalf("the first roster's private is %v, want %v", first.Private, want)
				}
				b := joinVoice(t, pod, code, uniq("a"), 0)
				rl := r.fr.nextLink(t)
				j, st := rl.next(t, voice.TypeJoined), b.waitState(connected)
				if !j.Private {
					t.Fatalf("joined %+v, want private", j)
				}
				got := created()
				if len(got) != 1 {
					t.Fatalf("channels created %v, want one", got)
				}
				kept := got[0]
				suInChannel(t, r.su, st.Session, kept)
				holder := r.tokenHolder()
				if how == "inside" {
					if n.Self().Channel != kept {
						t.Fatalf("the stranger is in %d, want %d", n.Self().Channel, kept)
					}
				} else if !listensTo(holder, n.Session(), kept) {
					t.Fatal("murmur no longer lists the stranger as a listener")
				}
				// The roster names them. Ice mode's comes from murmur's
				// Ice users, which carry no listeners.
				name := n.Self().Name
				if r.mode == "observer" || how == "inside" {
					m := ol.waitRoster(t, func(m voice.Message) bool { return rosterHas(m, name) && rosterHas(m, st.Name) })
					if want := r.mode == "observer"; m.Private != want {
						t.Fatalf("roster private %v, want %v", m.Private, want)
					}
				}
				// A listener reaches the relay on the session's own link,
				// in both modes: Ice mode's only source for one.
				if how == "listening" {
					if ls := rl.next(t, voice.TypeListeners); len(ls.Users) != 1 || ls.Users[0].Name != name {
						t.Fatalf("the session's listeners %+v, want %s", ls.Users, name)
					}
				}
				late := r.stranger()
				ctx, cancel := short()
				defer cancel()
				refused(t, "a later stranger's Enter", late.JoinChannel(ctx, kept), mumble.PermEnter)
				refused(t, "a later stranger's Listen", late.Listen(ctx, kept), mumble.PermListen)
			})
		})
	}
}

// A room that did not ask: its channel is as murmur made it. No own entry
// but murmur's for the creator, no restriction, and a stranger enters and
// listens, as before R91. (That not one ACL message is sent is counted by
// the fake in TestNonPrivateRoomSendsNoACLMessage; real murmur shows what a
// client sent only by its effect.)
func TestMurmurNonPrivateChannelIsLeftAlone(t *testing.T) {
	privateModes(t, func(t *testing.T, r *privateRig) {
		r.fr.onRegister = nil // plain Accepted
		pod := r.pod()
		pod.onTempCreated(func(uint32) { t.Error("the private path ran for a room that did not ask") })
		code := uniq("room-")
		if _, first := r.observe(pod, code, false); first.Private {
			t.Fatalf("roster %+v", first)
		}
		_, j, st := r.join(pod, code, uniq("a"))
		if j.Private {
			t.Fatalf("joined %+v", j)
		}
		ch := suChild(t, r.su, r.parent, pod.tempChannel(code, ""))
		suInChannel(t, r.su, st.Session, ch)
		ctx, cancel := short()
		defer cancel()
		acl, err := r.su.QueryACL(ctx, ch)
		if err != nil {
			t.Fatal(err)
		}
		own := ownEntries(acl)
		if len(own) != 1 || own[0].Group == "" || own[0].Group[0] != '$' || own[0].Deny != 0 {
			t.Fatalf("the channel's own entries %+v, want only murmur's entry for its creator's certificate", own)
		}
		if c, _ := r.su.Channel(ch); c.EnterRestricted {
			t.Fatal("the channel is enter-restricted")
		}
		n := r.stranger()
		if err := n.Listen(ctx, ch); err != nil {
			t.Fatalf("a stranger's Listen: %v", err)
		}
		if err := n.JoinChannel(ctx, ch); err != nil {
			t.Fatalf("a stranger's Enter: %v", err)
		}
		room := pod.Status().Rooms[pod.roomKeyOf(code)]
		if room == nil || room.PrivateRequested || room.PrivateSessions != 0 {
			t.Fatalf("/statusz room %+v", room)
		}
	})
}

// A channel that exists without the lock (a bridge pod from before R91 made
// it): joined, not private, not an error.
func TestMurmurPrivateJoinOfAnUnlockedChannel(t *testing.T) {
	privateModes(t, func(t *testing.T, r *privateRig) {
		pod := r.pod(func(o *Options) { o.Timings.LockWait = 300 * time.Millisecond })
		pod.onTempCreated(func(uint32) { t.Error("the bridge created a channel beside the existing one") })
		code := uniq("call-")
		old := r.tokenHolder()
		ctx, cancel := short()
		defer cancel()
		ch, err := old.CreateChannel(ctx, r.parent, pod.tempChannel(code, ""), true)
		if err != nil {
			t.Fatal(err)
		}
		ol, first := r.observe(pod, code, true)
		if first.Private {
			t.Fatalf("roster %+v", first)
		}
		_, j, st := r.join(pod, code, uniq("a"))
		if j.Private {
			t.Fatalf("joined %+v, want not private", j)
		}
		suInChannel(t, r.su, st.Session, ch)
		if roster := ol.waitRoster(t, func(m voice.Message) bool { return rosterHas(m, st.Name) }); roster.Private {
			t.Fatalf("roster %+v", roster)
		}
		if st := pod.Status(); st.MumbleFailures[ReasonPermissionDenied] != 0 {
			t.Fatalf("the refused read was counted as a failure: %+v", st.MumbleFailures)
		}
	})
}

// docs/89 F10 with the lock: users of two pods arrive at once, one creates
// and the other gets ChannelName. Both end in one channel, both private, and
// nobody's channel is removed for the other having been "inside before the
// lock": the loser waits for the lock before entering.
func TestMurmurPrivateRacingCreators(t *testing.T) {
	privateModes(t, func(t *testing.T, r *privateRig) {
		podA, podB := r.pod(), r.pod()
		for round := 0; round < 4; round++ {
			code := uniq("call-")
			var ol *observerLink
			if r.mode == "observer" {
				// The observer races the two users too.
				var err error
				if ol, _, err = dialObserver(t, podA.internal, testPSK, voice.Message{Type: voice.TypeObserve, Code: code, Temporary: true, Private: true, Epoch: 1}); err != nil {
					t.Fatal(err)
				}
			}
			a := joinVoice(t, podA, code, uniq("a"), 0)
			b := joinVoice(t, podB, code, uniq("b"), 0)
			for i := 0; i < 2; i++ {
				if j := r.fr.nextLink(t).next(t, voice.TypeJoined); !j.Private {
					t.Fatalf("round %d: joined %+v, want private", round, j)
				}
			}
			sa, sb := a.waitState(connected), b.waitState(connected)
			ch := suChild(t, r.su, r.parent, podA.tempChannel(code, ""))
			suInChannel(t, r.su, sa.Session, ch)
			suInChannel(t, r.su, sb.Session, ch)
			// One room at a time: its channel is gone before the next
			// one is made (see staleACLs for why never two).
			_ = a.sess.CloseWithError(0, "")
			_ = b.sess.CloseWithError(0, "")
			if ol != nil {
				_ = ol.sess.CloseWithError(0, "")
			}
			eventually(t, "the round's channel to go", func() bool {
				_, ok := r.su.FindChild(r.parent, podA.tempChannel(code, ""))
				return !ok
			})
		}
	})
}

// A session whose private channel is removed under it (by an admin)
// re-enters once: all
// users are back in one new private channel. A second removal ends the
// sessions with 4016.
func TestMurmurPrivateSessionReentersOnce(t *testing.T) {
	privateModes(t, func(t *testing.T, r *privateRig) {
		if r.staleACLs() {
			t.Skip("murmur 1.6.870 cannot lock a recreated channel (staleACLs)")
		}
		podA, podB := r.pod(), r.pod()
		code := uniq("call-")
		r.observe(podA, code, true)
		a := joinVoice(t, podA, code, uniq("a"), 0)
		ra := r.fr.nextLink(t)
		ra.next(t, voice.TypeJoined)
		sa := a.waitState(connected)
		b := joinVoice(t, podB, code, uniq("b"), 0)
		rb := r.fr.nextLink(t)
		rb.next(t, voice.TypeJoined)
		sb := b.waitState(connected)
		name := podA.tempChannel(code, "")
		first := suChild(t, r.su, r.parent, name)
		suInChannel(t, r.su, sb.Session, first)
		was, _ := r.su.Channel(first)
		if err := r.su.RemoveChannel(first); err != nil {
			t.Fatal(err)
		}
		// The new channel may have the old one's ID: Instance tells.
		var second uint32
		eventually(t, "both users back in one new channel", func() bool {
			var ok bool
			second, ok = r.su.FindChild(r.parent, name)
			now, _ := r.su.Channel(second)
			ua, _ := r.su.User(sa.Session)
			ub, _ := r.su.User(sb.Session)
			return ok && now.Instance != was.Instance && ua.Channel == second && ub.Channel == second
		})
		ctx, cancel := short()
		defer cancel()
		st, err := r.su.QueryACL(ctx, second)
		if err != nil || !aclLocked(st, murmurToken) {
			t.Fatalf("the new channel's ACL %+v %v", st, err)
		}
		refused(t, "a stranger's Enter", r.stranger().JoinChannel(ctx, second), mumble.PermEnter)
		select {
		case m := <-ra.msgs:
			t.Fatalf("the relay heard %+v after a re-entry that kept the channel private", m)
		case m := <-rb.msgs:
			t.Fatalf("the relay heard %+v after a re-entry that kept the channel private", m)
		case <-time.After(300 * time.Millisecond):
		}
		if err := r.su.RemoveChannel(second); err != nil {
			t.Fatal(err)
		}
		for _, rs := range []*relaySide{ra, rb} {
			if left := rs.next(t, voice.TypeLeft); left.CloseCode != wire.CloseCodeVoiceUnavailable || left.Reason != failureText[ReasonChannelRemoved] {
				t.Fatalf("left %+v", left)
			}
		}
		a.expectClose(wire.CloseCodeVoiceUnavailable)
		b.expectClose(wire.CloseCodeVoiceUnavailable)
	})
}

// The parent needs nothing beyond what docs/80 §5 asked for: with #token
// granted only MakeTempChannel and Enter there, the creator still locks its
// own temporary channel (murmur gives it Write on the channel it made).
func TestMurmurPrivateNeedsNothingMoreOnTheParent(t *testing.T) {
	e := needMurmur(t)
	su := murmurDial(t, e.addr, "SuperUser", e.supw)
	parentName := uniq("Gawk-")
	ctx, cancel := short()
	defer cancel()
	parent, err := su.CreateChannel(ctx, 0, parentName, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { removeChannel(t, su, parent) })
	if err := su.SetACL(parent, []mumble.ACLEntry{{Group: "#" + murmurToken, ApplyHere: true, ApplySubs: true,
		Grant: mumble.PermMakeTempChannel | mumble.PermEnter}}); err != nil {
		t.Fatal(err)
	}
	roundTrip(t, su, parent)
	fr := startRelay(t)
	askPrivate(t, fr)
	tb := murmurBridge(t, fr, e.addr, parentName)
	code := uniq("call-")
	ol, _, err := dialObserver(t, tb.internal, testPSK, voice.Message{Type: voice.TypeObserve, Code: code, Temporary: true, Private: true})
	if err != nil {
		t.Fatal(err)
	}
	if r := ol.waitRoster(t, func(m voice.Message) bool { return m.Available }); !r.Private {
		t.Fatalf("roster %+v, want private", r)
	}
	b := joinVoice(t, tb, code, uniq("a"), 0)
	if j := fr.nextLink(t).next(t, voice.TypeJoined); !j.Private {
		t.Fatalf("joined %+v, want private", j)
	}
	b.waitState(connected)
}
