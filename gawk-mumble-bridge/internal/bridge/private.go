package bridge

import (
	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble"
)

// A private room's temporary channel (docs/95 D12, §5.2). A room with
// cameras asks for a channel nobody else on the Mumble server can enter or
// listen to. Murmur's default lets everyone do both to a fresh temporary
// channel, so the connection that creates the channel locks it with an ACL
// of its own and every connection reports to the relay what it could verify.
//
// The lock is not retroactive: someone who entered the channel, or started
// listening to it, between its creation and the ACL keeps hearing (measured,
// docs/95 §10). The bridge does not remove the channel over it (owner
// decision 2026-12-06, docs/95 OD14): they are in the room's voice roster
// like any Mumble user, so the people list shows them.

// lockPerms is what the lock takes from everyone and gives back to the
// holders of the access token: getting in, hearing and being heard.
const lockPerms = mumble.PermEnter | mumble.PermTraverse | mumble.PermSpeak |
	mumble.PermWhisper | mumble.PermTextMessage | mumble.PermListen

// maxTempAttempts bounds enterTemp's loop for a private room: each lost
// create race, or channel that went away under it, is one turn.
const maxTempAttempts = 12

// lockACL is the ACL of a private room's channel: nobody, then the access
// token's holders. Write lets every bridge connection, on any pod, read the
// ACL back (the creator's own Write, an entry murmur adds for its
// certificate, does not survive SetACL); Move is for the operator's tools
// under the same token.
func lockACL(token string) []mumble.ACLEntry {
	grant := uint32(lockPerms) | mumble.PermWrite | mumble.PermMove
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
	want := lockACL(token)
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
