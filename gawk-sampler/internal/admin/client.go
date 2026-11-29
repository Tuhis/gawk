package admin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/screening"
)

// ErrNoFlagRoute is gawk-admin's `503 no_flag_route` (D12): no enabled
// webhook would deliver content_flag.raised. A flag-mode sampler pauses on
// it until the target list says the route is back.
var ErrNoFlagRoute = errors.New("admin: no flag route")

// Tokens is what the client needs of a token source.
type Tokens interface {
	Token(ctx context.Context) (string, error)
	Invalidate()
}

// Client calls gawk-admin.
type Client struct {
	// Base is -admin-url, without a trailing slash.
	Base   string
	Tokens Tokens
	HTTP   *http.Client
	// Log and Now default to slog.Default and time.Now.
	Log *slog.Logger
	Now func() time.Time

	// noKindUntil is set while this admin is taken to predate R89's kind
	// field (sendKind). Guarded by mu.
	mu          sync.Mutex
	noKindUntil time.Time
	warned      bool
}

// kindReprobe is how long the client sends no kind after an admin refused
// one, before it offers the kind again: an admin upgraded meanwhile then
// gets its labels back without a sampler restart, and an old one costs one
// doubled request per window.
const kindReprobe = 10 * time.Minute

// A gawk-admin older than R89 decodes request bodies with
// DisallowUnknownFields, so a content flag or a sample batch carrying the
// optional "kind" (docs/93 D23) is answered 400 there, and the flag or the
// whole batch would be lost. For a request that carried a kind, a 400 is
// answered by sending it once more without the kind; when that succeeds the
// client remembers it for kindReprobe and sends without the kind meanwhile,
// so the labels are lost against an old admin and nothing else. A retry
// that does not help is not remembered: the body was refused for something
// else. This is what makes D23's "upgrade in any order" true for a new
// sampler and an old portal.

func (c *Client) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// sendKind reports whether a request may carry its kind now.
func (c *Client) sendKind() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return !c.now().Before(c.noKindUntil)
}

// kindRefused records that this admin refused a kind and took the request
// without it. Logged once at Warn; later windows at Debug.
func (c *Client) kindRefused(what string) {
	c.mu.Lock()
	c.noKindUntil = c.now().Add(kindReprobe)
	first := !c.warned
	c.warned = true
	c.mu.Unlock()
	log := c.Log
	if log == nil {
		log = slog.Default()
	}
	if first {
		log.Warn("gawk-admin refused the kind field: it predates R89; sending flags and samples without it, so cameras are not labelled there",
			"request", what, "reprobe_after", kindReprobe)
		return
	}
	log.Debug("gawk-admin still refuses the kind field", "request", what)
}

// postWithKind sends a body that carries a kind, with the fallback above.
// plain is the same body without the kind.
func (c *Client) postWithKind(ctx context.Context, what, path string, withKind, plain any) (int, []byte, error) {
	if !c.sendKind() {
		return c.do(ctx, http.MethodPost, path, plain)
	}
	status, body, err := c.do(ctx, http.MethodPost, path, withKind)
	if err != nil || status != http.StatusBadRequest {
		return status, body, err
	}
	status2, body2, err := c.do(ctx, http.MethodPost, path, plain)
	if err == nil && status2 >= 200 && status2 < 300 {
		c.kindRefused(what)
	}
	return status2, body2, err
}

// Targets reads one shard's target list (D2, D22).
func (c *Client) Targets(ctx context.Context, shard, of int) (screening.TargetsResponse, error) {
	q := url.Values{"shard": {strconv.Itoa(shard)}, "of": {strconv.Itoa(of)}}
	var out screening.TargetsResponse
	status, body, err := c.do(ctx, http.MethodGet, screening.PathTargets+"?"+q.Encode(), nil)
	if err != nil {
		return out, err
	}
	if status != http.StatusOK {
		return out, statusError("targets", status, body)
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return out, fmt.Errorf("admin: targets: %w", err)
	}
	if out.Schema != screening.SchemaTargets || out.Shard != shard || out.Of != of {
		return out, fmt.Errorf("admin: targets: got %s shard %d of %d, asked for %s shard %d of %d",
			out.Schema, out.Shard, out.Of, screening.SchemaTargets, shard, of)
	}
	return out, nil
}

// PostFlag sends one content flag and returns gawk-admin's verdict.
func (c *Client) PostFlag(ctx context.Context, f screening.ContentFlag) (screening.FlagResponse, error) {
	var out screening.FlagResponse
	var (
		status int
		body   []byte
		err    error
	)
	if f.Kind != "" {
		plain := f
		plain.Kind = ""
		status, body, err = c.postWithKind(ctx, "content flag", screening.PathContentFlags, f, plain)
	} else {
		status, body, err = c.do(ctx, http.MethodPost, screening.PathContentFlags, f)
	}
	if err != nil {
		return out, err
	}
	switch status {
	case http.StatusOK, http.StatusCreated, http.StatusAccepted:
		if err := json.Unmarshal(body, &out); err != nil {
			return out, fmt.Errorf("admin: content flag: %w", err)
		}
		return out, nil
	case http.StatusServiceUnavailable:
		if errorCode(body) == "no_flag_route" {
			return out, ErrNoFlagRoute
		}
	}
	return out, statusError("content flag", status, body)
}

// PostSamples sends one sample batch (D20).
func (c *Client) PostSamples(ctx context.Context, b screening.SampleBatch) error {
	var (
		status int
		body   []byte
		err    error
	)
	if plain, carried := withoutKinds(b); carried {
		status, body, err = c.postWithKind(ctx, "samples", screening.PathSamples, b, plain)
	} else {
		status, body, err = c.do(ctx, http.MethodPost, screening.PathSamples, b)
	}
	if err != nil {
		return err
	}
	if status != http.StatusOK {
		return statusError("samples", status, body)
	}
	return nil
}

// withoutKinds is b with no session's kind, on a copy of the sessions, and
// whether any session had one.
func withoutKinds(b screening.SampleBatch) (screening.SampleBatch, bool) {
	carried := false
	for _, s := range b.Sessions {
		if s.Kind != "" {
			carried = true
			break
		}
	}
	if !carried {
		return b, false
	}
	plain := b
	plain.Sessions = make([]screening.SessionSamples, len(b.Sessions))
	copy(plain.Sessions, b.Sessions)
	for i := range plain.Sessions {
		plain.Sessions[i].Kind = ""
	}
	return plain, true
}

// do sends one request with a bearer token, retrying once with a fresh token
// when gawk-admin answers 401 — a token the IdP rotated keys under, or one
// that expired early.
func (c *Client) do(ctx context.Context, method, path string, payload any) (int, []byte, error) {
	var raw []byte
	if payload != nil {
		var err error
		if raw, err = json.Marshal(payload); err != nil {
			return 0, nil, err
		}
	}
	for attempt := 0; ; attempt++ {
		tok, err := c.Tokens.Token(ctx)
		if err != nil {
			return 0, nil, err
		}
		req, err := http.NewRequestWithContext(ctx, method, c.Base+path, bytes.NewReader(raw))
		if err != nil {
			return 0, nil, err
		}
		req.Header.Set("Authorization", "Bearer "+tok)
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := c.HTTP.Do(req)
		if err != nil {
			return 0, nil, fmt.Errorf("admin: %s %s: %w", method, path, err)
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		if err != nil {
			return 0, nil, fmt.Errorf("admin: %s %s: %w", method, path, err)
		}
		if resp.StatusCode == http.StatusUnauthorized && attempt == 0 {
			c.Tokens.Invalidate()
			continue
		}
		return resp.StatusCode, body, nil
	}
}

// errorCode reads gawk-admin's {"error":{"code":…}} envelope.
func errorCode(body []byte) string {
	var env struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &env)
	return env.Error.Code
}

func statusError(what string, status int, body []byte) error {
	if code := errorCode(body); code != "" {
		return fmt.Errorf("admin: %s: status %d (%s)", what, status, code)
	}
	return fmt.Errorf("admin: %s: status %d", what, status)
}
