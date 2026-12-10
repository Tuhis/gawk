package popsrv

import "encoding/hex"

// What the fleet tests (package popsrv_test, which can import the harness
// in popsrvtest) need from inside the package. Test-only: none of this is
// in the binaries.

// Owners is owners.
func (f *BanForwarder) Owners(id string) []string { return f.owners(id) }

// DeliverStaleCSR runs one certificate delivery for pop as a named tier
// whose last-asked CSR on the current link has the given hash.
func DeliverStaleCSR(m *Manager, pop, sha string) {
	n := &namedCerts{m: m, asked: map[string]linkSHA{}, sent: map[string]linkSHA{}}
	n.asked[pop] = linkSHA{m.local(pop), sha}
	n.deliver(pop)
}

// SupersedeLink closes this pod's link for pop as a relink would, and
// returns a check that a NEW link has come up ready in its place.
func SupersedeLink(m *Manager, pop string) (relinked func() bool) {
	old := m.local(pop)
	old.close(closeSuperseded, "test relink")
	return func() bool {
		l := m.local(pop)
		return l != nil && l != old && l.ready.Load()
	}
}

// HashOf decodes an offer's hex certificate hash.
func HashOf(h string) (out [32]byte, ok bool) {
	b, err := hex.DecodeString(h)
	if err != nil || len(b) != len(out) {
		return out, false
	}
	copy(out[:], b)
	return out, true
}
