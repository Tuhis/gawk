package bridge

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble"
	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// maxNameAttempts is D9's "up to 10 attempts" per name family, for a
// bridged user: one family per nickname.
const maxNameAttempts = 10

// maxObserverNameAttempts is the observers' ladder. Every voice-live room
// has its own observer and all of them share -mumble-observer-name, so the
// family is as wide as the voice rooms a server holds, not ten (PR #595
// review). Names this pod already sees are skipped without a dial, so the
// long ladder costs a dial only where murmur itself refuses a name.
const maxObserverNameAttempts = 1000

// mumbleFailure is a Mumble-side failure with its D18 reason.
type mumbleFailure struct {
	reason string
	err    error
}

func (f *mumbleFailure) Error() string { return f.reason + ": " + f.err.Error() }
func (f *mumbleFailure) Unwrap() error { return f.err }

func fail(reason string, err error) error { return &mumbleFailure{reason: reason, err: err} }

// failureReason maps an error to its D18 reason.
func failureReason(err error) string {
	var mf *mumbleFailure
	if errors.As(err, &mf) {
		return mf.reason
	}
	return classify(err)
}

// classify maps a mumble package error to a reason.
func classify(err error) string {
	var rej *mumble.RejectError
	var dial *mumble.DialError
	var den *mumble.DeniedError
	var rem *mumble.RemovedError
	switch {
	case errors.As(err, &rej):
		switch rej.Type {
		case mumble.RejectServerFull:
			return ReasonServerFull
		case mumble.RejectWrongServerPW:
			return ReasonWrongPassword
		case mumble.RejectInvalidUsername:
			return ReasonInvalidUsername
		case mumble.RejectUsernameInUse, mumble.RejectWrongUserPW:
			return ReasonNameUnavailable
		case mumble.RejectNoNewConnections:
			return ReasonAutoban
		}
		return ReasonRejected
	case errors.Is(err, mumble.ErrRefused):
		return ReasonAutoban
	case errors.As(err, &dial):
		return ReasonUnreachable
	case errors.Is(err, mumble.ErrChannelNotFound):
		return ReasonChannelNotFound
	case errors.As(err, &den):
		return ReasonPermissionDenied
	case errors.As(err, &rem) && rem.Ghost():
		return ReasonReplaced
	case errors.Is(err, context.DeadlineExceeded):
		return ReasonTimeout
	}
	return ReasonConnectionLost
}

// sanitizeNick makes a gawk nickname safe to put in a Mumble name: no
// control characters, no leading/trailing space, and short enough that the
// full name with a " 10" suffix fits wire.MaxVoiceNameLen, so the name the
// browser and the roster show is the name Mumble shows.
func sanitizeNick(nick string, template string) string {
	nick = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == utf8.RuneError {
			return -1
		}
		return r
	}, nick)
	nick = strings.TrimSpace(nick)
	if nick == "" {
		nick = "guest"
	}
	budget := wire.MaxVoiceNameLen - (len(template) - len("{nick}")) - len(" 10")
	if budget < 1 {
		budget = 1
	}
	for len(nick) > budget {
		_, size := utf8.DecodeLastRuneInString(nick)
		nick = nick[:len(nick)-size]
	}
	return nick
}

// MumbleName expands -mumble-name-template for a nickname (D9).
func MumbleName(template, nick string) string {
	return strings.ReplaceAll(template, "{nick}", sanitizeNick(nick, template))
}

// SanitizeUsername replaces every character outside murmur's default
// username rule, [-=\w\[\]\{\}\(\)\@\|\.]+, with '_' (docs/80 §11.5). \w is
// taken as ASCII: what passes here passes whether the operator's murmur reads
// \w as ASCII or as Unicode.
func SanitizeUsername(name string) string {
	var b strings.Builder
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '_',
			strings.ContainsRune("-=[]{}()@|.", r):
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	return b.String()
}

// nameCandidate is D9's sequence for one family: base, "base 2" … up to
// the caller's attempt budget (sep " " for the pretty form, "_" for the
// sanitized one).
func nameCandidate(base, sep string, i int) string {
	if i == 0 {
		return base
	}
	return base + sep + strconv.Itoa(i+1)
}

// mumbleConfig is the connection config every bridged connection shares
// (D10: server password plus the access token; unregistered).
//
// src is the browser's address for a voice user's connection, or the zero
// value for the observer. In proxy mode (docs/92 D8) a voice user's
// connection dials gawk-mmproxy with src in a PROXY v2 header; TLS keeps
// verifying murmur under -mumble-addr's host.
func (s *Server) mumbleConfig(name string, src netip.AddrPort) mumble.Config {
	var tokens []string
	if s.opts.Mumble.AccessToken != "" {
		tokens = []string{s.opts.Mumble.AccessToken}
	}
	cfg := s.directConfig(name, tokens)
	if s.opts.Mumble.ProxyAddr != "" && src.IsValid() {
		if cfg.TLS.ServerName == "" {
			cfg.TLS.ServerName, _, _ = net.SplitHostPort(s.opts.Mumble.Addr)
		}
		cfg.Addr = s.opts.Mumble.ProxyAddr
		cfg.DialContext = proxyDialer(src)
		cfg.Proxied = true
	}
	return cfg
}

func (s *Server) directConfig(name string, tokens []string) mumble.Config {
	return mumble.Config{
		Addr:         s.opts.Mumble.Addr,
		Username:     name,
		Password:     s.opts.Mumble.Password,
		Tokens:       tokens,
		TLS:          s.opts.Mumble.TLS,
		Version:      s.opts.Mumble.ClientVersion,
		Release:      "gawk-mumble-bridge " + s.opts.Version,
		DialTimeout:  s.timings.MumbleDial,
		PingInterval: s.timings.MumblePing,
	}
}

// connectMumble logs in under base's D9 sequence. On UsernameInUse (or a
// registered name) it tries the next suffix; on InvalidUsername it switches
// once to the sanitized family. Names this pod's own connections hold, or
// any connection of this pod sees on the server, are skipped without a dial:
// murmur does not refuse a second login with the same name from the same
// address, it disconnects the first one as a ghost.
func (s *Server) connectMumble(ctx context.Context, base string, attempts int, mute, deaf bool, audioQueue int, src netip.AddrPort) (*mumble.Client, string, func(), error) {
	families := []struct{ base, sep string }{{base, " "}, {SanitizeUsername(base), "_"}}
	var lastErr error
	for fi, fam := range families {
		if fi == 1 && fam.base == base {
			break // the name was already valid: the rule is not the problem
		}
		invalid := false
		for i := 0; i < attempts && !invalid; i++ {
			name := nameCandidate(fam.base, fam.sep, i)
			release, ok := s.names.claim(name)
			if !ok {
				continue
			}
			cfg := s.mumbleConfig(name, src)
			cfg.SelfMute, cfg.SelfDeaf, cfg.AudioQueue = mute, deaf, audioQueue
			c, err := mumble.Dial(ctx, cfg)
			if err == nil {
				s.names.attach(c)
				return c, name, release, nil
			}
			release()
			lastErr = err
			var rej *mumble.RejectError
			if !errors.As(err, &rej) {
				return nil, "", nil, fail(classify(err), err)
			}
			switch rej.Type {
			case mumble.RejectUsernameInUse, mumble.RejectWrongUserPW:
				// taken or registered: the next suffix
			case mumble.RejectInvalidUsername:
				if fi > 0 {
					return nil, "", nil, fail(ReasonInvalidUsername, err)
				}
				invalid = true
			default:
				return nil, "", nil, fail(classify(err), err)
			}
		}
		if !invalid {
			if lastErr == nil {
				lastErr = errors.New("every candidate name is in use")
			}
			return nil, "", nil, fail(ReasonNameUnavailable, lastErr)
		}
	}
	if lastErr == nil {
		lastErr = errors.New("no valid name")
	}
	return nil, "", nil, fail(ReasonInvalidUsername, lastErr)
}

// enterStatic joins a static room's mapped channel.
func enterStatic(ctx context.Context, c *mumble.Client, channel string) (uint32, error) {
	id, ok := c.FindPath(voice.ChannelPath(channel))
	if !ok {
		return 0, fail(ReasonChannelNotFound, mumble.ErrChannelNotFound)
	}
	if c.Self().Channel == id {
		return id, nil
	}
	if err := c.JoinChannel(ctx, id); err != nil {
		return 0, fail(classify(err), err)
	}
	return id, nil
}

// tempChannel names a dynamic room's channel (D11).
func (s *Server) tempChannel(code, displayCode string) string {
	return voice.TempChannelName(s.opts.Mumble.TempChannelTemplate, s.opts.TicketSecret, code, displayCode)
}

// tempEntry is one connection's request to be in a room's temporary channel.
type tempEntry struct {
	// name is the channel's name under -mumble-temp-parent, key the room's
	// RoomKey for the log.
	name, key string
	// wait is how long to wait for the channel to appear before creating
	// it (the observer creates it in observer mode).
	wait time.Duration
	// beforeCreate, when set, may refuse a create (never a join): Ice
	// mode's -max-temp-channels (docs/89 D6).
	beforeCreate func(parent uint32) error
	// private is the room asking for a locked channel (docs/95 D12).
	private bool
}

// enterTemp joins the room's temporary channel under the parent, waiting up
// to e.wait for it to appear and creating it itself when it does not (D11: a
// redialled observer, or a user's pod that got there first, finds the
// existing channel by name). It is the one place both modes create or join a
// temporary channel.
//
// For a private room (docs/95 D12, §5.2) it also reports whether this
// connection verified the channel's lock:
//
//   - A connection that creates the channel sets lockACL on it, reads it
//     back and asks who was in the channel, or listening to it, when murmur
//     announced the restriction. Anyone was: the channel is removed (the
//     only way to be rid of a listener) and the loop starts again, at most
//     maxBurns times; after that the channel is created once more, locked
//     with an ACL nobody else can read back, and reported not private.
//   - A connection that finds the channel waits LockWait for its creator to
//     lock it (entering sooner would get the channel removed with us in
//     it), enters, and reads the ACL back. A channel that was never locked,
//     or whose ACL it may not read, is not private, and not an error.
//
// A room that did not ask sends no ACL message at all and enters as before.
func (s *Server) enterTemp(ctx context.Context, c *mumble.Client, e tempEntry) (uint32, bool, error) {
	parent, ok := c.FindPath(voice.ChannelPath(s.opts.Mumble.TempParent))
	if !ok {
		return 0, false, fail(ReasonChannelNotFound, fmt.Errorf("%w: temporary-channel parent", mumble.ErrChannelNotFound))
	}
	token := s.opts.Mumble.AccessToken
	lock := e.private && token != ""
	if e.private && !lock {
		s.warnNoLock(e.key)
	}
	if e.wait > 0 {
		wctx, cancel := context.WithTimeout(ctx, e.wait)
		_ = waitState(wctx, c, func() bool { _, ok := c.FindChild(parent, e.name); return ok })
		cancel()
	}
	attempts := 3
	if lock {
		attempts = maxTempAttempts
	}
	self := c.Session()
	burnt := 0
	for attempt := 0; attempt < attempts; attempt++ {
		if id, ok := c.FindChild(parent, e.name); ok {
			if c.Self().Channel != id {
				if lock && !s.awaitLock(ctx, c, id) {
					continue // it went away under us: create it
				}
				if err := c.JoinChannel(ctx, id); err != nil {
					if _, still := c.FindChild(parent, e.name); still || !isDenied(err) {
						return 0, false, fail(classify(err), err)
					}
					continue // it went away under us: create it
				}
			}
			if !lock {
				return id, false, nil
			}
			private, err := s.readLock(ctx, c, id)
			switch {
			case errors.Is(err, mumble.ErrChannelNotFound):
				continue // removed under us (burnt by its creator)
			case err != nil:
				return 0, false, fail(classify(err), err)
			}
			return id, private, nil
		}
		if e.beforeCreate != nil {
			if err := e.beforeCreate(parent); err != nil {
				return 0, false, err
			}
		}
		// A private room must know the channel is its own: CreateChannel
		// would join one that appeared since the look above, before its
		// creator locked it.
		create := c.CreateChannel
		if lock {
			create = c.MakeChannel
		}
		id, err := create(ctx, parent, e.name, true)
		if err != nil {
			var den *mumble.DeniedError
			if errors.As(err, &den) && den.Type == mumble.DenyChannelName {
				continue // someone created it first: join theirs
			}
			return 0, false, fail(classify(err), err)
		}
		if !lock {
			return id, false, nil
		}
		if hook := s.testHookTempCreated.Load(); hook != nil {
			(*hook)(id)
		}
		if burnt >= maxBurns {
			// Still locked against whoever comes next, but nobody may
			// call it private: see lockACL.
			if err := c.SetACL(id, lockACL(token, false)); err != nil {
				return 0, false, fail(classify(err), err)
			}
			s.log.Warn("a private room's channel had someone in it before the lock every time; going ahead not private", "room", e.key, "removed", burnt)
			return id, false, nil
		}
		if err := c.SetACL(id, lockACL(token, true)); err != nil {
			return 0, false, fail(classify(err), err)
		}
		st, err := c.QueryACL(ctx, id)
		var den *mumble.DeniedError
		switch {
		case errors.Is(err, mumble.ErrChannelNotFound):
			continue
		case errors.As(err, &den):
			s.log.Warn("a private room's channel could not be read back by its creator; not private", "room", e.key)
			return id, false, nil
		case err != nil:
			return 0, false, fail(classify(err), err)
		}
		// The reply follows murmur's announcement of the restriction, so
		// the channel's RestrictedWith is settled by now.
		ch, _ := c.Channel(id)
		if !aclLocked(st, token) || !ch.EnterRestricted {
			s.log.Warn("a private room's channel did not take the lock; not private", "room", e.key, "restricted", ch.EnterRestricted)
			return id, false, nil
		}
		if n := strangers(ch.RestrictedWith, self); n > 0 {
			burnt++
			s.metrics.privateBurns.Inc()
			s.log.Info("someone was in a private room's channel, or listening, before the lock; removing the channel", "room", e.key, "users", n, "removed", burnt)
			if err := c.RemoveChannel(id); err != nil {
				return 0, false, fail(classify(err), err)
			}
			if err := waitState(ctx, c, func() bool { now, ok := c.Channel(id); return !ok || now.Instance != ch.Instance }); err != nil {
				return 0, false, fail(classify(err), err)
			}
			continue
		}
		return id, true, nil
	}
	return 0, false, fail(ReasonPermissionDenied, errors.New("the temporary channel kept changing"))
}

// awaitLock waits, up to LockWait, for an existing channel of a private room
// to become enter-restricted, and reports whether the channel is still
// there. A channel nobody locks (made by a bridge without the lock) is
// entered after the wait and read as not private.
func (s *Server) awaitLock(ctx context.Context, c *mumble.Client, id uint32) bool {
	wctx, cancel := context.WithTimeout(ctx, s.timings.LockWait)
	defer cancel()
	_ = waitState(wctx, c, func() bool { ch, ok := c.Channel(id); return !ok || ch.EnterRestricted })
	_, ok := c.Channel(id)
	return ok
}

// readLock reports whether a channel this connection did not create is
// locked: murmur says it is enter-restricted and its ACL reads back as
// lockACL. A refused read is "no": the channel was made without the lock,
// or by a creator that gave up on it.
func (s *Server) readLock(ctx context.Context, c *mumble.Client, id uint32) (bool, error) {
	ch, ok := c.Channel(id)
	if !ok {
		return false, mumble.ErrChannelNotFound
	}
	if !ch.EnterRestricted {
		return false, nil
	}
	st, err := c.QueryACL(ctx, id)
	if isDenied(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return aclLocked(st, s.opts.Mumble.AccessToken), nil
}

// warnNoLock says, once per room, that a private room cannot be locked
// without -mumble-access-token: there is no group to let back in.
func (s *Server) warnNoLock(key string) {
	s.mu.Lock()
	_, seen := s.noLockWarned[key]
	if !seen {
		if len(s.noLockWarned) >= maxNoLockWarned {
			clear(s.noLockWarned)
		}
		s.noLockWarned[key] = struct{}{}
	}
	s.mu.Unlock()
	if !seen {
		s.log.Warn("a room asked for a private Mumble channel, but -mumble-access-token is unset: its channel is open to the Mumble server", "room", key)
	}
}

// maxNoLockWarned bounds warnNoLock's memory; past it the set starts over.
const maxNoLockWarned = 4096

func isDenied(err error) bool {
	var den *mumble.DeniedError
	return errors.As(err, &den)
}

// waitState waits until cond holds on c's state, ctx ends or c closes.
func waitState(ctx context.Context, c *mumble.Client, cond func() bool) error {
	for {
		ch := c.Changed()
		if cond() {
			return nil
		}
		select {
		case <-ch:
		case <-ctx.Done():
			return ctx.Err()
		case <-c.Done():
			return c.Err()
		}
	}
}

// roomFlags is a Mumble user's wire.RoomVoiceUser* bitmap.
func roomFlags(u mumble.User) uint8 {
	var f uint8
	if u.SelfMute {
		f |= wire.RoomVoiceUserSelfMute
	}
	if u.SelfDeaf {
		f |= wire.RoomVoiceUserSelfDeaf
	}
	if u.Mute {
		f |= wire.RoomVoiceUserMute
	}
	if u.Deaf {
		f |= wire.RoomVoiceUserDeaf
	}
	if u.Suppress {
		f |= wire.RoomVoiceUserSuppressed
	}
	return f
}

// stateFlags is the browser's wire.VoiceStateFlag* bitmap.
func stateFlags(u mumble.User, connected bool) uint8 {
	var f uint8
	if u.Mute {
		f |= wire.VoiceStateFlagServerMute
	}
	if u.Deaf {
		f |= wire.VoiceStateFlagServerDeaf
	}
	if u.Suppress {
		f |= wire.VoiceStateFlagSuppressed
	}
	if u.SelfMute {
		f |= wire.VoiceStateFlagSelfMute
	}
	if u.SelfDeaf {
		f |= wire.VoiceStateFlagSelfDeaf
	}
	if connected {
		f |= wire.VoiceStateFlagConnected
	}
	return f
}

// iceTempCap is Ice mode's -max-temp-channels (docs/89 D6): the temporary
// channels under the parent, counted in the pod's Ice mirror just before a
// create. Not in the voice user's own connection's tree: murmur's login tree
// leaves `temporary` out, so a connection made after a temporary channel
// was created cannot tell it is one (F18). Every Ice-mode pod keeps the
// mirror, observer link or not (D2). It covers the whole server, and two
// pods can race past it by one each: an abuse guard, not a quota.
func (s *Server) iceTempCap(name string) func(parent uint32) error {
	return func(parent uint32) error {
		// Another pod may have just made it: the voice user's own tree
		// does not show it yet, but the mirror does, and the "create"
		// will end as a join (enterTemp's ChannelName race), which the
		// cap never refuses (review round 1).
		n, exists := s.ice.tempChannels(parent, name)
		if exists {
			return nil
		}
		if n >= s.opts.MaxTempChannels {
			return fail(ReasonTempChannelCap, fmt.Errorf("-max-temp-channels reached: %d temporary channels", n))
		}
		return nil
	}
}
