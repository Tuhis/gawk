package admin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/screening"
)

// fakeIdP serves discovery and a client-credentials token endpoint.
type fakeIdP struct {
	srv    *httptest.Server
	issued atomic.Int32
	life   int
}

func newFakeIdP(t *testing.T) *fakeIdP {
	f := &fakeIdP{life: 300}
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]string{"issuer": f.srv.URL, "token_endpoint": f.srv.URL + "/token"})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		if r.PostForm.Get("client_id") != "gawk-sampler" || r.PostForm.Get("client_secret") != "s3cret&=%" ||
			r.PostForm.Get("grant_type") != "client_credentials" {
			w.WriteHeader(http.StatusUnauthorized)
			w.Write([]byte(`{"error":"invalid_client"}`))
			return
		}
		n := f.issued.Add(1)
		json.NewEncoder(w).Encode(map[string]any{"access_token": fmt.Sprintf("tok%d", n), "expires_in": f.life})
	})
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	return f
}

func newTokens(idp *fakeIdP, now *time.Time) *TokenSource {
	return &TokenSource{Issuer: idp.srv.URL, ClientID: "gawk-sampler", ClientSecret: "s3cret&=%", Client: idp.srv.Client(),
		Now: func() time.Time { return *now }}
}

// D18: the token is cached until shortly before it expires.
func TestTokenSourceCaches(t *testing.T) {
	idp := newFakeIdP(t)
	now := time.Unix(1_000_000, 0)
	ts := newTokens(idp, &now)
	ctx := context.Background()
	for i := 0; i < 3; i++ {
		if tok, err := ts.Token(ctx); err != nil || tok != "tok1" {
			t.Fatalf("Token = %q, %v", tok, err)
		}
	}
	now = now.Add(269 * time.Second) // 300 s life, 30 s slack
	if tok, _ := ts.Token(ctx); tok != "tok1" {
		t.Fatalf("renewed early: %s", tok)
	}
	now = now.Add(2 * time.Second)
	if tok, _ := ts.Token(ctx); tok != "tok2" {
		t.Fatalf("not renewed near expiry: %s", tok)
	}
	ts.Invalidate()
	if tok, _ := ts.Token(ctx); tok != "tok3" {
		t.Fatalf("not renewed after Invalidate: %s", tok)
	}
}

func TestTokenSourceRefusals(t *testing.T) {
	idp := newFakeIdP(t)
	now := time.Unix(1_000_000, 0)
	ts := newTokens(idp, &now)
	ts.ClientSecret = "wrong"
	if _, err := ts.Token(context.Background()); err == nil {
		t.Fatal("a wrong secret got a token")
	}
	ts = newTokens(idp, &now)
	ts.Issuer = idp.srv.URL + "/realms/other"
	if _, err := ts.Token(context.Background()); err == nil {
		t.Fatal("discovery under the wrong issuer was accepted")
	}
}

type staticTokens struct {
	tokens      []string
	invalidated int
}

func (s *staticTokens) Token(context.Context) (string, error) {
	return s.tokens[min(s.invalidated, len(s.tokens)-1)], nil
}
func (s *staticTokens) Invalidate() { s.invalidated++ }

func TestClient(t *testing.T) {
	var gotQuery string
	var flagBody screening.ContentFlag
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer good" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case screening.PathTargets:
			gotQuery = r.URL.RawQuery
			json.NewEncoder(w).Encode(screening.TargetsResponse{Schema: screening.SchemaTargets, Shard: 1, Of: 2, FlagRoute: true,
				Targets: []screening.Target{{BroadcastID: "ABC234", BroadcastKey: "0123456789ab", PublisherEpoch: "e1", Relay: "http://10.0.0.1:2112"}}})
		case screening.PathContentFlags:
			json.NewDecoder(r.Body).Decode(&flagBody)
			if flagBody.Mode == screening.ModeFlag && flagBody.BroadcastID == "NOROUT" {
				w.WriteHeader(http.StatusServiceUnavailable)
				w.Write([]byte(`{"error":{"code":"no_flag_route","message":"no webhook delivers content_flag.raised"}}`))
				return
			}
			w.WriteHeader(http.StatusCreated)
			json.NewEncoder(w).Encode(screening.FlagResponse{Status: screening.FlagStatusRaised, FlagID: 7})
		case screening.PathSamples:
			w.Write([]byte(`{"stored":1}`))
		}
	}))
	defer srv.Close()
	tokens := &staticTokens{tokens: []string{"stale", "good"}}
	c := &Client{Base: srv.URL, Tokens: tokens, HTTP: srv.Client()}
	ctx := context.Background()

	// A 401 refreshes the token once and retries.
	tr, err := c.Targets(ctx, 1, 2)
	if err != nil {
		t.Fatal(err)
	}
	if tokens.invalidated != 1 || len(tr.Targets) != 1 || !tr.FlagRoute {
		t.Fatalf("targets %+v, invalidated %d", tr, tokens.invalidated)
	}
	// D22: every poll names its shard.
	if gotQuery != "of=2&shard=1" {
		t.Fatalf("query %q", gotQuery)
	}
	// An answer for another shard is refused.
	if _, err := c.Targets(ctx, 0, 2); err == nil {
		t.Fatal("an answer for shard 1 was accepted for shard 0")
	}

	resp, err := c.PostFlag(ctx, screening.ContentFlag{Schema: screening.SchemaContentFlag, BroadcastID: "ABC234", Mode: screening.ModeFlag})
	if err != nil || resp.Status != screening.FlagStatusRaised || resp.FlagID != 7 {
		t.Fatalf("PostFlag = %+v, %v", resp, err)
	}
	if _, err := c.PostFlag(ctx, screening.ContentFlag{BroadcastID: "NOROUT", Mode: screening.ModeFlag}); !errors.Is(err, ErrNoFlagRoute) {
		t.Fatalf("503 no_flag_route: %v", err)
	}
	if err := c.PostSamples(ctx, screening.SampleBatch{}); err != nil {
		t.Fatal(err)
	}

	// A token gawk-admin keeps refusing is an error, not a loop.
	c.Tokens = &staticTokens{tokens: []string{"bad"}}
	if _, err := c.Targets(ctx, 1, 2); err == nil {
		t.Fatal("401 twice succeeded")
	}
}

// hasKey reports whether a decoded JSON value has key at any depth.
func hasKey(v any, key string) bool {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			if k == key || hasKey(e, key) {
				return true
			}
		}
	case []any:
		for _, e := range x {
			if hasKey(e, key) {
				return true
			}
		}
	}
	return false
}

// docs/93 D23's "upgrade in any order": a gawk-admin older than R89 decodes
// with DisallowUnknownFields and answers a body carrying "kind" with 400.
// The sampler then resends once without it, so the flag and the batch are
// not lost, remembers that this admin wants no kind for a while (no doubled
// requests), and asks again with the kind once that while has passed.
func TestClientDropsTheKindForAnAdminOlderThanR89(t *testing.T) {
	var (
		withKind, without atomic.Int32
		flags             []screening.ContentFlag
		upgraded          atomic.Bool
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var raw any
		body, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(body, &raw); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if hasKey(raw, "kind") {
			withKind.Add(1)
			if !upgraded.Load() {
				// What decodeJSON's DisallowUnknownFields makes of it.
				w.WriteHeader(http.StatusBadRequest)
				w.Write([]byte(`{"error":{"code":"bad_request","message":"invalid JSON body: json: unknown field \"kind\""}}`))
				return
			}
		} else {
			without.Add(1)
		}
		switch r.URL.Path {
		case screening.PathContentFlags:
			var f screening.ContentFlag
			json.Unmarshal(body, &f)
			flags = append(flags, f)
			w.WriteHeader(http.StatusCreated)
			json.NewEncoder(w).Encode(screening.FlagResponse{Status: screening.FlagStatusRaised, FlagID: 7})
		case screening.PathSamples:
			w.Write([]byte(`{"stored":1}`))
		}
	}))
	defer srv.Close()
	now := time.Unix(1_000_000, 0)
	c := &Client{Base: srv.URL, Tokens: &staticTokens{tokens: []string{"good"}}, HTTP: srv.Client(), Now: func() time.Time { return now }}
	ctx := context.Background()
	camera := screening.ContentFlag{Schema: screening.SchemaContentFlag, BroadcastID: "ABC234", Mode: screening.ModeFlag, Kind: screening.KindCamera}

	// The first camera flag: refused with the kind, delivered without it.
	if resp, err := c.PostFlag(ctx, camera); err != nil || resp.FlagID != 7 {
		t.Fatalf("PostFlag to an older admin = %+v, %v", resp, err)
	}
	if withKind.Load() != 1 || without.Load() != 1 || len(flags) != 1 || flags[0].BroadcastID != "ABC234" {
		t.Fatalf("with kind %d, without %d, flags %+v", withKind.Load(), without.Load(), flags)
	}
	// From then on, no doubled request: a batch with a camera session goes
	// without the kind at once, and so does the next flag.
	batch := screening.SampleBatch{Sessions: []screening.SessionSamples{{Kind: screening.KindCamera}, {}}}
	if err := c.PostSamples(ctx, batch); err != nil {
		t.Fatalf("PostSamples to an older admin: %v", err)
	}
	if batch.Sessions[0].Kind != screening.KindCamera {
		t.Fatal("the caller's batch was changed")
	}
	if _, err := c.PostFlag(ctx, camera); err != nil {
		t.Fatal(err)
	}
	if withKind.Load() != 1 || without.Load() != 3 {
		t.Fatalf("after the downgrade: with kind %d, without %d, want 1 and 3", withKind.Load(), without.Load())
	}
	// A stream's flag never carried a kind, and is unaffected either way.
	if _, err := c.PostFlag(ctx, screening.ContentFlag{BroadcastID: "STREAM", Mode: screening.ModeFlag}); err != nil {
		t.Fatal(err)
	}

	// Later, the admin has been upgraded: the next request asks again with
	// the kind, and it sticks.
	upgraded.Store(true)
	now = now.Add(kindReprobe + time.Second)
	if _, err := c.PostFlag(ctx, camera); err != nil {
		t.Fatal(err)
	}
	if err := c.PostSamples(ctx, batch); err != nil {
		t.Fatal(err)
	}
	if withKind.Load() != 3 {
		t.Fatalf("after the re-probe: with kind %d, want 3", withKind.Load())
	}
	if got := flags[len(flags)-1]; got.Kind != screening.KindCamera {
		t.Fatalf("the upgraded admin got %+v, without the kind", got)
	}
}

// A 400 that is not about the kind is not retried forever, nor remembered:
// a body the admin refuses without the kind too is the caller's error.
func TestClientKindRetryIsOnceAndOnlySticksWhenItHelps(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadRequest)
		w.Write([]byte(`{"error":{"code":"bad_request","message":"mode is required"}}`))
	}))
	defer srv.Close()
	c := &Client{Base: srv.URL, Tokens: &staticTokens{tokens: []string{"good"}}, HTTP: srv.Client()}
	ctx := context.Background()
	camera := screening.ContentFlag{BroadcastID: "ABC234", Kind: screening.KindCamera}
	if _, err := c.PostFlag(ctx, camera); err == nil {
		t.Fatal("a refused flag succeeded")
	}
	if calls.Load() != 2 {
		t.Fatalf("calls = %d, want the request and one retry", calls.Load())
	}
	if _, err := c.PostFlag(ctx, camera); err == nil || calls.Load() != 4 {
		t.Fatalf("second flag: err %v, calls %d: a retry that did not help must not be remembered", err, calls.Load())
	}
}
