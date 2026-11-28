package sessions

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/store"
)

// The chain ID rides the session's META line — it is one fact about the
// session, not about each sample — and lands on the permanent rollup row,
// computed from the stored lines through the same ParseTimeline the read API
// replays, so a rollup and a re-read timeline agree on which chain a session
// belongs to.
func TestChainIDIsStoredOnTheMetaLineAndOnTheRollup(t *testing.T) {
	h := newHarness(t)
	const chain = "9f8e7d6c5b4a"

	b := batch(0, false, fpsSamples(0, 60), nil)
	b.ChainID = chain
	if err := h.writer.Accept(b); err != nil {
		t.Fatal(err)
	}
	b = batch(1, true, fpsSamples(4000, 60), nil)
	b.ChainID = chain
	if err := h.writer.Accept(b); err != nil {
		t.Fatal(err)
	}

	ref := store.SessionRef{Date: "2026-07-26", BroadcastKey: testBroadcast, SessionID: testSession}
	lines, err := h.store.ReadSession(ref)
	if err != nil {
		t.Fatal(err)
	}
	metas := 0
	for i, ln := range lines {
		var rec Record
		if err := json.Unmarshal(ln, &rec); err != nil {
			t.Fatalf("line %d: %v", i, err)
		}
		switch {
		case rec.Kind == "meta":
			metas++
			if rec.ChainID != chain {
				t.Errorf("meta chainId = %q, want %q", rec.ChainID, chain)
			}
		case rec.ChainID != "":
			t.Errorf("line %d (%s) carries chainId; only the meta line should", i, rec.Kind)
		}
	}
	if metas != 1 {
		t.Fatalf("meta lines = %d, want 1", metas)
	}
	if len(h.rows) != 1 || h.rows[0].ChainID != chain {
		t.Fatalf("rollup rows = %+v, want one row in chain %s", h.rows, chain)
	}
	if in := ParseTimeline(Live{Ref: ref}, lines); in.ChainID != chain {
		t.Errorf("ParseTimeline from disk: chainId = %q, want %q", in.ChainID, chain)
	}
}

// An unchained session — every one an older client wrote, and every native
// client today — is stored exactly as before: no `chainId` on disk or on the
// row, so "absent means unchained" holds for old and new rows alike.
func TestUnchainedSessionMentionsNoChainID(t *testing.T) {
	h := newHarness(t)
	if err := h.writer.Accept(batch(0, true, fpsSamples(0, 60), nil)); err != nil {
		t.Fatal(err)
	}
	ref := store.SessionRef{Date: "2026-07-26", BroadcastKey: testBroadcast, SessionID: testSession}
	lines, err := h.store.ReadSession(ref)
	if err != nil {
		t.Fatal(err)
	}
	for i, ln := range lines {
		if strings.Contains(string(ln), "chainId") {
			t.Errorf("line %d mentions chainId for an unchained session: %s", i, ln)
		}
	}
	row, _ := json.Marshal(h.rows[0])
	if strings.Contains(string(row), "chainId") {
		t.Errorf("rollup row mentions chainId for an unchained session: %s", row)
	}
}
