package bridge

import (
	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble"
)

// A private room's temporary channel (docs/95 D12, §5.2). A room with
// cameras asks for a channel nobody else on the Mumble server can enter or
// listen to. Murmur's default lets everyone do both to a fresh temporary
// channel, so the connection that creates the channel locks it with an ACL
// of its own, checks that nobody got in first, and every connection reports
// to the relay what it could verify.

// lockPerms is what the lock takes from everyone and gives back to the
// holders of the access token: getting in, hearing and being heard.
const lockPerms = mumble.PermEnter | mumble.PermTraverse | mumble.PermSpeak |
	mumble.PermWhisper | mumble.PermTextMessage | mumble.PermListen

// maxBurns is how many times a creator removes a channel that someone was
// in, or listening to, before the lock took effect (D12: at most twice).
const maxBurns = 2

// maxTempAttempts bounds enterTemp's loop for a private room: each burn and
// each lost create race is one turn.
const maxTempAttempts = 12

// lockACL is the ACL of a private room's channel: nobody, then the access
// token's holders. Write lets every bridge connection, on any pod, read the
// ACL back (the creator's own Write, an entry murmur adds for its
// certificate, does not survive SetACL); Move is for the operator's tools
// under the same token.
//
// verifiable false is the ACL of a channel the creator gave up on, after
// maxBurns: the same lock without Write, so that no other connection can
// read it back and none reports the channel private. The creator's own
// answer would otherwise be the only "not private" a room with a stranger
// inside ever gave, and it leaves with the creator.
func lockACL(token string, verifiable bool) []mumble.ACLEntry {
	grant := uint32(lockPerms)
	if verifiable {
		grant |= mumble.PermWrite | mumble.PermMove
	}
	return []mumble.ACLEntry{
		{Group: "all", ApplyHere: true, ApplySubs: true, Deny: lockPerms},
		{Group: "#" + token, ApplyHere: true, ApplySubs: true, Grant: grant},
	}
}

// aclLocked reports whether a channel's ACL, as murmur reported it, is the
// lock: its own (not inherited) entries are exactly lockACL's two, in that
// order. Murmur applies entries in order, the parent's first, so an own
// entry after these could let someone back in, and the reverse order would
// shut the token out. Inherited entries are the operator's and come first.
func aclLocked(st mumble.ACLState, token string) bool {
	var own []mumble.ACLEntry
	for _, e := range st.Entries {
		if !e.Inherited {
			own = append(own, e)
		}
	}
	want := lockACL(token, true)
	if len(own) != len(want) {
		return false
	}
	for i := range want {
		if own[i] != want[i] {
			return false
		}
	}
	return true
}

// strangers is the sessions, other than self, that were in a channel or
// listening to it when it became enter-restricted (mumble.Channel's
// RestrictedWith). The creator cannot tell a native user from a bridged
// user of another pod, so everyone counts: the other pod's user is put
// back by its own retry.
func strangers(restrictedWith []uint32, self uint32) int {
	n := 0
	for _, s := range restrictedWith {
		if s != self {
			n++
		}
	}
	return n
}
