package mumble_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble"
	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble/mumbletest"
)

func dial(t *testing.T, srv *mumbletest.Server, name string, mod ...func(*mumble.Config)) (*mumble.Client, error) {
	t.Helper()
	cfg := mumble.Config{Addr: srv.Addr(), Username: name, TLS: mumble.TLSOptions{InsecureSkipVerify: true}, AudioQueue: 16, DialTimeout: 3 * time.Second}
	for _, m := range mod {
		m(&cfg)
	}
	c, err := mumble.Dial(context.Background(), cfg)
	if c != nil {
		t.Cleanup(func() { c.Close() })
	}
	return c, err
}

func mustDial(t *testing.T, srv *mumbletest.Server, name string, mod ...func(*mumble.Config)) *mumble.Client {
	t.Helper()
	c, err := dial(t, srv, name, mod...)
	if err != nil {
		t.Fatalf("dial %s: %v", name, err)
	}
	return c
}

func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestLoginStateAndReportedVersion(t *testing.T) {
	srv := mumbletest.Start(t)
	gaming := srv.AddChannel(0, "Gaming")
	sub := srv.AddChannel(gaming, "Sub")
	a := mustDial(t, srv, "alice")
	if a.Session() == 0 || a.Self().Name != "alice" {
		t.Fatalf("self %+v", a.Self())
	}
	if id, ok := a.FindPath([]string{"Gaming", "Sub"}); !ok || id != sub {
		t.Fatalf("FindPath = %d %v, want %d", id, ok, sub)
	}
	if id, ok := a.FindPath(nil); !ok || id != 0 {
		t.Fatalf("root = %d %v", id, ok)
	}
	if _, ok := a.FindPath([]string{"Nope"}); ok {
		t.Fatal("found a missing channel")
	}
	if len(a.Channels()) != 3 {
		t.Fatalf("channels %+v", a.Channels())
	}
	b := mustDial(t, srv, "bob", func(c *mumble.Config) { c.SelfMute, c.SelfDeaf = true, true })
	eventually(t, "alice sees bob", func() bool { u, ok := a.User(b.Session()); return ok && u.SelfDeaf && u.SelfMute })
	if len(a.UsersIn(0)) != 2 {
		t.Fatalf("users in root %+v", a.UsersIn(0))
	}
	// The default reported version is 1.4.0 in both forms.
	want := mumble.DefaultVersion.V2()
	for _, v := range srv.Versions() {
		if v != want {
			t.Fatalf("reported version_v2 %x, want %x (1.4.0)", v, want)
		}
	}
	if mumble.DefaultVersion.V1() != 0x010400 {
		t.Fatalf("V1 = %x", mumble.DefaultVersion.V1())
	}
	// A configured version reaches the server.
	mustDial(t, srv, "carol", func(c *mumble.Config) { c.Version = mumble.Version{Major: 1, Minor: 3, Patch: 4} })
	vs := srv.Versions()
	if got := vs[len(vs)-1]; got != (mumble.Version{Major: 1, Minor: 3, Patch: 4}).V2() {
		t.Fatalf("configured version_v2 %x", got)
	}
	b.Close()
	eventually(t, "bob gone", func() bool { _, ok := a.User(b.Session()); return !ok })
}

func TestRejectsAreTyped(t *testing.T) {
	srv := mumbletest.Start(t)
	srv.UsernameRule = regexp.MustCompile(`^[-=\w\[\]\{\}\(\)\@\|\.]+$`)
	mustDial(t, srv, "alice")
	cases := []struct {
		name string
		mod  func(*mumble.Config)
		want mumble.RejectType
	}{
		{"alice", nil, mumble.RejectUsernameInUse},
		{"ALICE", nil, mumble.RejectUsernameInUse},
		{"alice [web]", nil, mumble.RejectInvalidUsername},
	}
	for _, c := range cases {
		var mods []func(*mumble.Config)
		if c.mod != nil {
			mods = append(mods, c.mod)
		}
		_, err := dial(t, srv, c.name, mods...)
		var rej *mumble.RejectError
		if !errors.As(err, &rej) || rej.Type != c.want {
			t.Errorf("%q: %v, want %s", c.name, err, c.want)
		}
		if rej != nil && rej.Error() == "" {
			t.Error("empty error text")
		}
	}
	srv.Password = "pw"
	_, err := dial(t, srv, "dave")
	var rej *mumble.RejectError
	if !errors.As(err, &rej) || rej.Type != mumble.RejectWrongServerPW {
		t.Errorf("password: %v", err)
	}
	mustDial(t, srv, "dave", func(c *mumble.Config) { c.Password = "pw" })
	srv.MaxUsers = 2
	_, err = dial(t, srv, "erin", func(c *mumble.Config) { c.Password = "pw" })
	if !errors.As(err, &rej) || rej.Type != mumble.RejectServerFull {
		t.Errorf("full: %v", err)
	}
	if mumble.RejectType(99).String() != "RejectType(99)" || mumble.RejectServerFull.String() != "ServerFull" {
		t.Error("RejectType names")
	}
}

// Murmur's autoban closes a banned address's connection without a word: the
// client must say so (ErrRefused), not "unreachable".
func TestSilentCloseIsRefused(t *testing.T) {
	srv := mumbletest.Start(t)
	srv.Refuse.Store(true)
	if _, err := dial(t, srv, "alice"); !errors.Is(err, mumble.ErrRefused) {
		t.Fatalf("got %v, want ErrRefused", err)
	}
	var de *mumble.DialError
	if _, err := dial(t, srv, "alice", func(c *mumble.Config) { c.Addr = "127.0.0.1:1" }); !errors.As(err, &de) {
		t.Fatalf("closed port: %v, want DialError", err)
	}
	if _, err := dial(t, srv, "alice", func(c *mumble.Config) { c.Addr = "no-port" }); !errors.As(err, &de) {
		t.Fatalf("bad address: %v, want DialError", err)
	}
}

func TestKickBanAndGhostAreTyped(t *testing.T) {
	srv := mumbletest.Start(t)
	for _, tc := range []struct {
		name  string
		do    func(session uint32)
		ban   bool
		ghost bool
	}{
		{"kicked", func(s uint32) { srv.Kick(s, "bye", false) }, false, false},
		{"banned", func(s uint32) { srv.Kick(s, "go", true) }, true, false},
		{"ghosted", func(s uint32) { srv.Ghost(s) }, false, true},
	} {
		c := mustDial(t, srv, tc.name)
		tc.do(c.Session())
		select {
		case <-c.Done():
		case <-time.After(3 * time.Second):
			t.Fatalf("%s: not ended", tc.name)
		}
		var rem *mumble.RemovedError
		if !errors.As(c.Err(), &rem) || rem.Ban != tc.ban || rem.Ghost() != tc.ghost {
			t.Fatalf("%s: %#v", tc.name, c.Err())
		}
		if rem.Error() == "" {
			t.Fatal("empty error")
		}
	}
	// A connection dropped without a word is an I/O error, not a removal.
	c := mustDial(t, srv, "dropped")
	srv.DropAll()
	<-c.Done()
	var rem *mumble.RemovedError
	if errors.As(c.Err(), &rem) || c.Err() == nil {
		t.Fatalf("drop: %v", c.Err())
	}
}

func TestChannelsTemporaryAndDenied(t *testing.T) {
	srv := mumbletest.Start(t)
	parent := srv.AddChannel(0, "Gawk")
	srv.TempToken = "tok"
	ctx := context.Background()
	a := mustDial(t, srv, "a", func(c *mumble.Config) { c.Tokens = []string{"tok"} })
	id, err := a.CreateChannel(ctx, parent, "gawk ABC", true)
	if err != nil || a.Self().Channel != id {
		t.Fatalf("create temp: %d %v self %+v", id, err, a.Self())
	}
	ch, ok := a.Channel(id)
	if !ok || !ch.Temporary || ch.Parent != parent {
		t.Fatalf("channel %+v", ch)
	}
	// Without the token: PermissionDenied, typed.
	b := mustDial(t, srv, "b")
	_, err = b.CreateChannel(ctx, parent, "gawk DEF", true)
	var den *mumble.DeniedError
	if !errors.As(err, &den) || den.Type != mumble.DenyPermission {
		t.Fatalf("no token: %v", err)
	}
	// A duplicate name is DenyChannelName.
	c := mustDial(t, srv, "c", func(c *mumble.Config) { c.Tokens = []string{"tok"} })
	if err := c.JoinChannel(ctx, parent); err != nil {
		t.Fatal(err)
	}
	// An existing channel is returned, not re-created.
	if got, err := b.CreateChannel(ctx, 0, "Gawk", false); err != nil || got != parent {
		t.Fatalf("existing: %d %v", got, err)
	}
	if mumble.DenyType(77).String() != "DenyType(77)" {
		t.Fatal("deny names")
	}
	// Join, and a denied join.
	if err := b.JoinChannel(ctx, id); err != nil || b.Self().Channel != id {
		t.Fatalf("join: %v", err)
	}
	srv.DenyEnter = map[uint32]bool{parent: true}
	if err := b.JoinChannel(ctx, parent); !errors.As(err, &den) {
		t.Fatalf("denied join: %v", err)
	}
	// The temporary channel goes when the last user leaves.
	a.Close()
	if err := b.JoinChannel(ctx, 0); err != nil {
		t.Fatal(err)
	}
	eventually(t, "temporary channel removed", func() bool { _, ok := c.Channel(id); return !ok })
	// A wait ends with ctx.
	short, cancel := context.WithTimeout(ctx, 20*time.Millisecond)
	defer cancel()
	if err := b.JoinChannel(short, 9999); err == nil {
		t.Fatal("join to a missing channel succeeded")
	}
}

// D6: every Opus packet reaches the listener with sender session, sequence,
// target and end bit, byte-identical; a stalled listener does not stall the
// connection.
func TestAudioPassesThroughUndecoded(t *testing.T) {
	srv := mumbletest.Start(t)
	a := mustDial(t, srv, "a")
	b := mustDial(t, srv, "b")
	extra := a.AddAudioListener(2) // never read: must not stall a.Audio()
	payloads := [][]byte{{0xFC, 0xFF, 0xFE}, {1, 2, 3, 4, 5}, {}}
	for i, p := range payloads {
		if ok, err := b.WriteAudio(int64(10+i), p, i == len(payloads)-1); !ok || err != nil {
			t.Fatalf("write %d: %v %v", i, ok, err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for i, want := range payloads {
		p, err := a.Audio().Pop(ctx)
		if err != nil {
			t.Fatalf("pop %d: %v", i, err)
		}
		if p.Session != b.Session() || p.Seq != int64(10+i) || p.Target != 0 || p.End != (i == len(payloads)-1) || !bytes.Equal(p.Opus, want) {
			t.Fatalf("packet %d: %+v", i, p)
		}
	}
	// The read loop pushes to a.Audio() before extra, so the last packet can
	// be popped above before it reaches extra (CI, PR #595): wait for it.
	eventually(t, "the stalled listener to drop its oldest packet", func() bool { return extra.Dropped() == 1 })
	if extra.Len() != 2 {
		t.Fatalf("stalled listener: len %d dropped %d", extra.Len(), extra.Dropped())
	}
	if st := a.Stats(); st.AudioReceived != 3 {
		t.Fatalf("stats %+v", st)
	}
	if st := b.Stats(); st.AudioSent != 3 {
		t.Fatalf("stats %+v", st)
	}
	if _, err := b.WriteAudioTarget(32, 0, []byte{1}, false); err == nil {
		t.Fatal("target 32 accepted")
	}
	b.Close()
	if _, err := b.WriteAudio(0, []byte{1}, false); !errors.Is(err, mumble.ErrClosed) {
		t.Fatalf("after close: %v", err)
	}
	if !errors.Is(b.Err(), mumble.ErrClosed) || b.SetSelf(true, true) == nil {
		t.Fatalf("closed client: %v", b.Err())
	}
	b.Close() // idempotent
}

func TestSelfAndAdminState(t *testing.T) {
	srv := mumbletest.Start(t)
	a := mustDial(t, srv, "a")
	b := mustDial(t, srv, "b")
	if err := a.SetSelf(true, false); err != nil {
		t.Fatal(err)
	}
	eventually(t, "self mute", func() bool { return a.Self().SelfMute })
	if err := a.SetServerMute(b.Session(), true); err != nil {
		t.Fatal(err)
	}
	eventually(t, "server mute", func() bool { return b.Self().Mute })
	_ = a.SetServerDeaf(b.Session(), true)
	if err := a.Move(b.Session(), 0); err != nil {
		t.Fatal(err)
	}
	if err := a.SetACL(0, []mumble.ACLEntry{{Group: "#tok", ApplyHere: true, Grant: mumble.PermMakeTempChannel}}); err != nil {
		t.Fatal(err)
	}
	if err := a.Kick(b.Session(), "bye", false); err != nil {
		t.Fatal(err)
	}
	<-b.Done()
	var rem *mumble.RemovedError
	if !errors.As(b.Err(), &rem) || !rem.HasActor || rem.Actor != a.Session() {
		t.Fatalf("kick by a: %#v", b.Err())
	}
}

func TestCertificatePinAndCAFile(t *testing.T) {
	srv := mumbletest.Start(t)
	sum := sha256.Sum256(srv.CertDER())
	pin := hex.EncodeToString(sum[:])
	mustDial(t, srv, "pinned", func(c *mumble.Config) { c.TLS = mumble.TLSOptions{CertSHA256: pin} })
	wrong := make([]byte, 32)
	var de *mumble.DialError
	if _, err := dial(t, srv, "wrongpin", func(c *mumble.Config) { c.TLS = mumble.TLSOptions{CertSHA256: hex.EncodeToString(wrong)} }); !errors.As(err, &de) {
		t.Fatalf("wrong pin: %v", err)
	}
	if _, err := dial(t, srv, "badpin", func(c *mumble.Config) { c.TLS = mumble.TLSOptions{CertSHA256: "zz"} }); !errors.As(err, &de) {
		t.Fatalf("bad pin: %v", err)
	}
	// Colon-separated pins (openssl's form) parse.
	if _, err := mumble.ParseCertPin("AB:" + pin[2:]); err != nil {
		t.Fatal(err)
	}
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.CertDER()}), 0o600); err != nil {
		t.Fatal(err)
	}
	mustDial(t, srv, "ca", func(c *mumble.Config) { c.TLS = mumble.TLSOptions{CAFile: ca} })
	if _, err := dial(t, srv, "noca", func(c *mumble.Config) { c.TLS = mumble.TLSOptions{} }); !errors.As(err, &de) {
		t.Fatalf("system roots must refuse a self-signed murmur: %v", err)
	}
	if _, err := dial(t, srv, "missingca", func(c *mumble.Config) { c.TLS = mumble.TLSOptions{CAFile: ca + ".missing"} }); !errors.As(err, &de) {
		t.Fatalf("missing CA: %v", err)
	}
	empty := filepath.Join(t.TempDir(), "empty.pem")
	_ = os.WriteFile(empty, []byte("nothing"), 0o600)
	if _, err := dial(t, srv, "emptyca", func(c *mumble.Config) { c.TLS = mumble.TLSOptions{CAFile: empty} }); !errors.As(err, &de) {
		t.Fatalf("empty CA: %v", err)
	}
}

func TestParseVersion(t *testing.T) {
	v, err := mumble.ParseVersion("1.4.0")
	if err != nil || v != mumble.DefaultVersion || v.String() != "1.4.0" {
		t.Fatalf("%v %v", v, err)
	}
	for _, bad := range []string{"", "1.4", "1.4.0.1", "a.b.c", "1.4.0 x"} {
		if _, err := mumble.ParseVersion(bad); err == nil {
			t.Errorf("%q parsed", bad)
		}
	}
	if !(mumble.Version{Major: 1, Minor: 4, Patch: 300}).Less(mumble.LegacyAudioBefore) {
		t.Fatal("Less")
	}
	if (mumble.Version{Major: 1, Minor: 2, Patch: 300}).V1() != 0x0102ff {
		t.Fatal("V1 clamps the patch")
	}
}

func TestRemoveChannelSends(t *testing.T) {
	srv := mumbletest.Start(t)
	a := mustDial(t, srv, "a")
	if err := a.RemoveChannel(1); err != nil {
		t.Fatal(err)
	}
}

// docs/95 D12: channel listeners as murmur reports them, to every
// connection and to one made later, and gone with their channel.
func TestListeningIsTracked(t *testing.T) {
	srv := mumbletest.Start(t)
	ch := srv.AddChannel(0, "Gawk")
	other := srv.AddChannel(0, "Other")
	ctx := context.Background()
	a := mustDial(t, srv, "a")
	l := mustDial(t, srv, "l")
	if err := l.Listen(ctx, ch); err != nil {
		t.Fatal(err)
	}
	if err := l.Listen(ctx, other); err != nil {
		t.Fatal(err)
	}
	listens := func(c *mumble.Client, want ...uint32) func() bool {
		return func() bool {
			u, ok := c.User(l.Session())
			return ok && slices.Equal(u.Listening, want)
		}
	}
	eventually(t, "the other connection to see the listener", listens(a, ch, other))
	if u := l.Self(); !slices.Equal(u.Listening, []uint32{ch, other}) || u.Channel != 0 {
		t.Fatalf("listener's own state %+v", u)
	}
	late := mustDial(t, srv, "late")
	eventually(t, "a later connection to see the listener", listens(late, ch, other))
	// A copy handed out earlier is not changed by what follows.
	before, _ := a.User(l.Session())
	srv.RemoveChannel(ch)
	eventually(t, "the removed channel to leave the listening list", listens(a, other))
	if !slices.Equal(before.Listening, []uint32{ch, other}) {
		t.Fatalf("an earlier copy changed: %v", before.Listening)
	}
	// Listening to a channel that does not exist never succeeds.
	short, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	if err := l.Listen(short, 9999); err == nil {
		t.Fatal("listening to a missing channel succeeded")
	}
}

// docs/95 D12: SetACL, the read-back, who may read, and the snapshot of who
// was there when the restriction was announced.
func TestACLSetQueryAndRestriction(t *testing.T) {
	srv := mumbletest.Start(t)
	parent := srv.AddChannel(0, "Gawk")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	tok := func(c *mumble.Config) { c.Tokens = []string{"tok"} }
	a := mustDial(t, srv, "a", tok)
	b := mustDial(t, srv, "b", tok)
	n := mustDial(t, srv, "native")
	lis := mustDial(t, srv, "listener")
	id, err := a.CreateChannel(ctx, parent, "gawk ABC", true)
	if err != nil {
		t.Fatal(err)
	}
	// The creator reads a fresh channel's ACL; nobody else may.
	st, err := a.QueryACL(ctx, id)
	if err != nil || st.Channel != id || !st.Inherit || len(st.Entries) != 1 || !st.Entries[0].Inherited {
		t.Fatalf("creator's read: %+v %v", st, err)
	}
	// b learns of the channel from its own ChannelState, which can still be
	// on its way when a's CreateChannel returns; until then QueryACL rightly
	// says the channel is not found (a CI flake, 2026-12-07).
	eventually(t, "b to see the channel", func() bool { _, ok := b.Channel(id); return ok })
	var den *mumble.DeniedError
	if _, err := b.QueryACL(ctx, id); !errors.As(err, &den) || den.Type != mumble.DenyPermission {
		t.Fatalf("another user's read: %v", err)
	}
	// Someone inside and someone listening before the ACL.
	if err := n.JoinChannel(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err := lis.Listen(ctx, id); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the creator to see both", func() bool {
		u, _ := a.User(n.Session())
		l, _ := a.User(lis.Session())
		return u.Channel == id && slices.Contains(l.Listening, id)
	})
	if ch, _ := a.Channel(id); ch.EnterRestricted {
		t.Fatalf("before the ACL: %+v", ch)
	}
	const perms = mumble.PermEnter | mumble.PermListen
	acl := []mumble.ACLEntry{
		{Group: "all", ApplyHere: true, ApplySubs: true, Deny: perms},
		{Group: "#tok", ApplyHere: true, ApplySubs: true, Grant: perms | mumble.PermWrite},
	}
	if err := a.SetACL(id, acl); err != nil {
		t.Fatal(err)
	}
	st, err = a.QueryACL(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	var own []mumble.ACLEntry
	for _, e := range st.Entries {
		if !e.Inherited {
			own = append(own, e)
		}
	}
	if !slices.Equal(own, acl) {
		t.Fatalf("own entries read back %+v, want %+v", own, acl)
	}
	// The announcement precedes the reply. Whoever was there stays, and
	// UsersHearing names them: the one inside and the one listening.
	sessions := func(us []mumble.User) []uint32 {
		var out []uint32
		for _, u := range us {
			out = append(out, u.Session)
		}
		return out
	}
	want := []uint32{a.Session(), n.Session(), lis.Session()}
	slices.Sort(want)
	if ch, _ := a.Channel(id); !ch.EnterRestricted {
		t.Fatalf("after the ACL: %+v", ch)
	}
	if got := sessions(a.UsersHearing(id)); !slices.Equal(got, want) {
		t.Fatalf("UsersHearing %v, want %v", got, want)
	}
	if got := sessions(a.UsersIn(id)); slices.Contains(got, lis.Session()) {
		t.Fatalf("UsersIn has the listener: %v", got)
	}
	if err := b.JoinChannel(ctx, id); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the creator to see b", func() bool { u, _ := a.User(b.Session()); return u.Channel == id })
	// The token group now reads the ACL (Write was granted); a tokenless
	// user does not. A connection made later is told of the restriction.
	if st, err := b.QueryACL(ctx, id); err != nil || len(st.Entries) != 3 {
		t.Fatalf("token holder's read: %+v %v", st, err)
	}
	if _, err := n.QueryACL(ctx, id); !errors.As(err, &den) {
		t.Fatalf("tokenless read: %v", err)
	}
	late := mustDial(t, srv, "late", tok)
	if ch, ok := late.Channel(id); !ok || !ch.EnterRestricted {
		t.Fatalf("a later connection's view: %+v", ch)
	}
	if srv.ACLMessages() != 6 {
		t.Fatalf("ACL messages %d, want 6 (one set, five queries)", srv.ACLMessages())
	}
	// A channel removed while a read is pending, or before it: no answer
	// will come, and the read says so instead of waiting for ctx.
	if err := b.RemoveChannel(id); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the channel to go", func() bool { _, ok := a.Channel(id); return !ok })
	if _, err := a.QueryACL(ctx, id); !errors.Is(err, mumble.ErrChannelNotFound) {
		t.Fatalf("read of a removed channel: %v", err)
	}
	if a.Self().Channel != parent {
		t.Fatalf("after the removal the creator is in %d, want the parent %d", a.Self().Channel, parent)
	}
}

// MakeChannel never joins a channel someone else made: the duplicate is
// murmur's ChannelName refusal, and the caller stays where it was.
func TestMakeChannelDoesNotJoinAnExistingOne(t *testing.T) {
	srv := mumbletest.Start(t)
	parent := srv.AddChannel(0, "Gawk")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	a := mustDial(t, srv, "a")
	b := mustDial(t, srv, "b")
	id, err := a.MakeChannel(ctx, parent, "gawk ABC", true)
	if err != nil || a.Self().Channel != id {
		t.Fatalf("make: %d %v", id, err)
	}
	eventually(t, "b to see the channel", func() bool { _, ok := b.FindChild(parent, "gawk ABC"); return ok })
	var den *mumble.DeniedError
	if _, err := b.MakeChannel(ctx, parent, "gawk ABC", true); !errors.As(err, &den) || den.Type != mumble.DenyChannelName {
		t.Fatalf("duplicate: %v, want ChannelName", err)
	}
	if b.Self().Channel == id {
		t.Fatal("MakeChannel joined the existing channel")
	}
	// CreateChannel is the one that joins it.
	if got, err := b.CreateChannel(ctx, parent, "gawk ABC", true); err != nil || got != id || b.Self().Channel != id {
		t.Fatalf("CreateChannel: %d %v", got, err)
	}
	// A new temporary channel takes the removed one's ID, and Instance
	// tells the two apart.
	was, _ := b.Channel(id)
	srv.RemoveChannel(id)
	eventually(t, "the channel to go", func() bool { _, ok := b.Channel(id); return !ok })
	again, err := a.MakeChannel(ctx, parent, "gawk ABC", true)
	if err != nil || again != id {
		t.Fatalf("made again: %d %v, want the old ID %d", again, err, id)
	}
	eventually(t, "b to see the new channel", func() bool { c, ok := b.Channel(id); return ok && c.Instance != was.Instance })
}
