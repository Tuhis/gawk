package config

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/oidcroles"
)

// minimal is the smallest environment that boots a serving process. Tests
// mutate a copy rather than restating the whole set, so a new required knob
// shows up as one edit here instead of twenty.
func minimal() map[string]string {
	return map[string]string{
		"GAWK_ADMIN_EXTERNAL_URL":      "https://admin.example.com",
		"GAWK_ADMIN_OIDC_ISSUER":       "https://idp.example.com/realms/gawk",
		"GAWK_ADMIN_OIDC_CLIENT_ID":    "gawk-admin",
		"GAWK_ADMIN_OIDC_AUDIENCE":     "gawk-admin",
		"GAWK_ADMIN_PG_DSN":            "postgres://u:p@db/gawkadmin",
		"GAWK_ADMIN_RELAY_SCAN_TARGET": "gawk-server-metrics-headless",
		"GAWK_ADMIN_RELAY_ADMIN_TOKEN": "s3cret",
		"POD_NAMESPACE":                "production",
	}
}

func envFrom(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestDefaults(t *testing.T) {
	cfg, err := ParseFlags(nil, envFrom(minimal()))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.Mode != ModeServe {
		t.Errorf("Mode = %q, want %q", cfg.Mode, ModeServe)
	}
	if cfg.Addr != ":8090" {
		t.Errorf("Addr = %q, want :8090", cfg.Addr)
	}
	if cfg.MetricsAddr != ":8091" {
		t.Errorf("MetricsAddr = %q, want :8091", cfg.MetricsAddr)
	}
	if cfg.RelayOpsPort != 2112 {
		t.Errorf("RelayOpsPort = %d, want 2112", cfg.RelayOpsPort)
	}
	if cfg.KillCooldown != 10*time.Minute {
		t.Errorf("KillCooldown = %v, want 10m", cfg.KillCooldown)
	}
	if cfg.OperatorRole != "operator" || cfg.FlaggerRole != "flagger" || cfg.RoomsReaderRole != "rooms-reader" {
		t.Errorf("roles = %q/%q/%q, want operator/flagger/rooms-reader", cfg.OperatorRole, cfg.FlaggerRole, cfg.RoomsReaderRole)
	}
	if cfg.Namespace != "production" {
		t.Errorf("Namespace = %q, want production (from POD_NAMESPACE)", cfg.Namespace)
	}
	// R42 rooms are OFF by default: the chart's rooms.enabled=false is also
	// the RBAC posture (docs/44 D20), and the binary must not serve routes its
	// ServiceAccount cannot act on.
	if cfg.Rooms {
		t.Error("Rooms = true by default, want off")
	}
}

// -rooms / GAWK_ADMIN_ROOMS is a boolean knob with the flag beating the env,
// like every other one here; it is what main.go keys the RoomClient on.
func TestRoomsKnob(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_ROOMS"] = "true"
	cfg, err := ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if !cfg.Rooms {
		t.Error("GAWK_ADMIN_ROOMS=true did not enable rooms")
	}
	cfg, err = ParseFlags([]string{"-rooms", "false"}, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.Rooms {
		t.Error("-rooms false did not beat GAWK_ADMIN_ROOMS=true")
	}
	if attrs := strings.Join(asStrings(cfg.LogAttrs()), " "); !strings.Contains(attrs, "rooms") {
		t.Errorf("LogAttrs does not report rooms: %s", attrs)
	}
}

// The default roles claim is the Keycloak client-roles path with the AUDIENCE
// substituted — the substitution is what makes the default work at all, so it
// is asserted rather than assumed (docs/42 §4.8).
//
// The client ID and the audience are given different values here on purpose:
// R39 first substituted the client ID on this side and the audience on the
// relay's, two dialects for one knob against one IdP, and equal values would
// let that come back unnoticed.
func TestRolesClaimSubstitution(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_OIDC_CLIENT_ID"] = "gawk-admin-spa"
	env["GAWK_ADMIN_OIDC_AUDIENCE"] = "gawk-admin-api"

	cfg, err := ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if got, want := cfg.OIDCRolesClaim, oidcroles.DefaultClaim; got != want {
		t.Errorf("default OIDCRolesClaim = %q, want %q (the shared default)", got, want)
	}
	if got, want := cfg.RolesClaimPath(), "resource_access.gawk-admin-api.roles"; got != want {
		t.Errorf("RolesClaimPath() = %q, want %q", got, want)
	}

	cfg, err = ParseFlags([]string{"-oidc-roles-claim", "groups"}, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if got := cfg.RolesClaimPath(); got != "groups" {
		t.Errorf("overridden RolesClaimPath() = %q, want groups", got)
	}
}

// A dotted audience is an ordinary Keycloak or Entra client ID, and the
// rendered log line must not be the thing authorization reads: the parse the
// portal actually uses keeps the audience in one segment (oidcroles).
func TestRolesClaimPathWithADottedAudience(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_OIDC_AUDIENCE"] = "gawk.admin"
	cfg, err := ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	path, err := oidcroles.ParsePath(cfg.OIDCRolesClaim, cfg.OIDCAudience)
	if err != nil {
		t.Fatalf("ParsePath: %v", err)
	}
	if len(path) != 3 || path[1] != "gawk.admin" {
		t.Errorf("parsed path = %v, want the audience in exactly one segment", path)
	}
}

func TestFlagBeatsEnv(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_ADDR"] = ":9999"
	cfg, err := ParseFlags([]string{"-addr", ":1234"}, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.Addr != ":1234" {
		t.Errorf("Addr = %q, want the flag value :1234", cfg.Addr)
	}
}

func TestRequiredKnobs(t *testing.T) {
	for _, key := range []string{
		"GAWK_ADMIN_EXTERNAL_URL",
		"GAWK_ADMIN_OIDC_ISSUER",
		"GAWK_ADMIN_OIDC_CLIENT_ID",
		"GAWK_ADMIN_OIDC_AUDIENCE",
		"GAWK_ADMIN_PG_DSN",
		"GAWK_ADMIN_RELAY_SCAN_TARGET",
		"GAWK_ADMIN_RELAY_ADMIN_TOKEN",
		"POD_NAMESPACE",
	} {
		env := minimal()
		delete(env, key)
		if _, err := ParseFlags(nil, envFrom(env)); err == nil {
			t.Errorf("missing %s: ParseFlags succeeded, want an error", key)
		}
	}
}

// Blanking either authorization knob would authorize every valid token. The
// process must refuse to start instead (docs/42 §9 AP5).
func TestBlankAuthorizationKnobsRefuseToStart(t *testing.T) {
	for _, args := range [][]string{
		{"-oidc-roles-claim", ""},
		{"-operator-role", "  "},
	} {
		if _, err := ParseFlags(args, envFrom(minimal())); err == nil {
			t.Errorf("ParseFlags(%v) succeeded, want a refusal", args)
		}
	}
}

// R40's three sampler routes require only the flagger role, so screening
// with that role off would have no caller — and an empty role list is what
// panicked the portal at start-up (PR #500 review). Refuse the combination;
// the role off with screening off is fine.
func TestScreeningRefusesTheFlaggerRoleOff(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_SCREENING"] = "true"
	if _, err := ParseFlags([]string{"-flagger-role", "off"}, envFrom(env)); err == nil {
		t.Error("-screening with -flagger-role off succeeded, want a refusal")
	}
	if _, err := ParseFlags([]string{"-flagger-role", ""}, envFrom(env)); err == nil {
		t.Error("-screening with an empty -flagger-role succeeded, want a refusal")
	}
	if _, err := ParseFlags([]string{"-flagger-role", "off"}, envFrom(minimal())); err != nil {
		t.Errorf("-flagger-role off without -screening: %v", err)
	}
}

// The migrate subcommand shares the binary but needs only the database: the
// Helm hook Job must not have to carry OIDC configuration it never uses
// (docs/42 §4.15).
func TestMigrateModeNeedsOnlyTheDSN(t *testing.T) {
	cfg, err := ParseFlags([]string{"migrate"}, envFrom(map[string]string{
		"GAWK_ADMIN_PG_DSN": "postgres://u:p@db/gawkadmin",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(migrate): %v", err)
	}
	if cfg.Mode != ModeMigrate {
		t.Errorf("Mode = %q, want %q", cfg.Mode, ModeMigrate)
	}

	if _, err := ParseFlags([]string{"migrate"}, envFrom(map[string]string{})); err == nil {
		t.Error("migrate without -pg-dsn succeeded, want an error")
	}
	if _, err := ParseFlags([]string{"sideways"}, envFrom(minimal())); err == nil {
		t.Error("unknown subcommand succeeded, want an error")
	}
}

func TestStaticWebhooks(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_STATIC_WEBHOOKS"] = `[{"name":"ntfy","url":"https://ntfy.example.com/gawk","secretEnv":"NTFY_SECRET"},
	                                      {"name":"parked","url":"https://x.example.com/h","secretEnv":"X_SECRET","enabled":false}]`
	env["NTFY_SECRET"] = "aHVudGVyMg=="
	env["X_SECRET"] = "aHVudGVyMw=="

	cfg, err := ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if len(cfg.StaticWebhooks) != 2 {
		t.Fatalf("got %d static webhooks, want 2", len(cfg.StaticWebhooks))
	}
	if cfg.StaticWebhooks[0].Secret != "aHVudGVyMg==" {
		t.Errorf("secret not resolved from its env var: %q", cfg.StaticWebhooks[0].Secret)
	}
	if !cfg.StaticWebhooks[0].IsEnabled() {
		t.Error("webhook with no explicit enabled flag should be enabled")
	}
	if cfg.StaticWebhooks[1].IsEnabled() {
		t.Error(`webhook with "enabled":false should be parked`)
	}

	// The signing key must never be reachable through the value that gets
	// logged or rendered; the config carries only the env var's NAME.
	if strings.Contains(strings.Join(asStrings(cfg.LogAttrs()), " "), "aHVudGVyMg==") {
		t.Error("a webhook signing secret reached the startup log")
	}
}

func TestStaticWebhookRejections(t *testing.T) {
	cases := map[string]string{
		"not JSON":          `nope`,
		"missing name":      `[{"url":"https://x/y","secretEnv":"S"}]`,
		"missing secretEnv": `[{"name":"a","url":"https://x/y"}]`,
		"unset secret env":  `[{"name":"a","url":"https://x/y","secretEnv":"NOT_SET_ANYWHERE"}]`,
		"bad url":           `[{"name":"a","url":"not-a-url","secretEnv":"S"}]`,
		"duplicate names":   `[{"name":"a","url":"https://x/y","secretEnv":"S"},{"name":"a","url":"https://x/z","secretEnv":"S"}]`,
		// R49 D8: a typo in the filter would silently never page.
		"unknown event": `[{"name":"a","url":"https://x/y","secretEnv":"S","events":["room.participant_joind"]}]`,
	}
	for name, raw := range cases {
		env := minimal()
		env["GAWK_ADMIN_STATIC_WEBHOOKS"] = raw
		env["S"] = "c2Vrcml0"
		if _, err := ParseFlags(nil, envFrom(env)); err == nil {
			t.Errorf("%s: ParseFlags succeeded, want an error", name)
		}
	}
}

// Every Standard Webhooks library base64-decodes the secret (after an optional
// whsec_ prefix; docs/52 D5), so one that does not decode can never verify
// anywhere: refusing to start is the visible outcome, and a decodable one is
// accepted as-is.
func TestStaticWebhookSecretRule(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_STATIC_WEBHOOKS"] = `[{"name":"a","url":"https://x/y","secretEnv":"S"}]`
	for _, bad := range []string{"whsec_not base64!", "hunter2"} {
		env["S"] = bad
		if _, err := ParseFlags(nil, envFrom(env)); !errors.Is(err, ErrInvalidSecret) {
			t.Fatalf("an undecodable secret %q parsed: %v", bad, err)
		}
	}
	env["S"] = "whsec_AAECAwQFBgcICQoLDA0ODxAREhMUFRYX"
	cfg, err := ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatalf("a valid whsec_ secret was refused: %v", err)
	}
	// Stored as written: the derivation happens at signing time, never here
	// (the secret is a derivation input, not something re-encoded).
	if cfg.StaticWebhooks[0].Secret != env["S"] {
		t.Fatalf("secret was rewritten to %q", cfg.StaticWebhooks[0].Secret)
	}
}

// The startup log is the operator's confirmation surface, so it must be
// complete — and must never carry a secret VALUE (CLAUDE.md, docs/42 §4.5).
func TestLogAttrsRedactSecrets(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_PG_DSN"] = "postgres://u:SUPERSECRETPW@db/gawkadmin"
	env["GAWK_ADMIN_RELAY_ADMIN_TOKEN"] = "TOKENSENTINEL"
	cfg, err := ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	joined := strings.Join(asStrings(cfg.LogAttrs()), " ")
	for _, sentinel := range []string{"SUPERSECRETPW", "TOKENSENTINEL"} {
		if strings.Contains(joined, sentinel) {
			t.Errorf("startup log leaked %q: %s", sentinel, joined)
		}
	}
	for _, want := range []string{"externalUrl", "oidcIssuer", "operatorRole", "killCooldown", "relayScanTarget"} {
		if !strings.Contains(joined, want) {
			t.Errorf("startup log is missing %q: %s", want, joined)
		}
	}
}

func TestInvalidScalars(t *testing.T) {
	for _, args := range [][]string{
		{"-relay-ops-port", "0"},
		{"-relay-ops-port", "banana"},
		{"-kill-cooldown", "-1m"},
		{"-kill-cooldown", "soon"},
		{"-log-level", "loud"},
		{"-log-format", "yaml"},
		{"-external-url", "admin.example.com"},
		{"-rooms", "maybe"},
	} {
		if _, err := ParseFlags(args, envFrom(minimal())); err == nil {
			t.Errorf("ParseFlags(%v) succeeded, want an error", args)
		}
	}
}

func asStrings(attrs []any) []string {
	out := make([]string, 0, len(attrs))
	for _, a := range attrs {
		out = append(out, fmt.Sprint(a))
	}
	return out
}

// R59 (docs/61 D9): the metrics listener takes its address from the env or
// the flag, and "off" turns it off rather than falling back to the default.
func TestMetricsAddr(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_METRICS_ADDR"] = ":9999"
	cfg, err := ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MetricsAddr != ":9999" {
		t.Errorf("env: MetricsAddr = %q, want :9999", cfg.MetricsAddr)
	}
	env["GAWK_ADMIN_METRICS_ADDR"] = "off"
	if cfg, err = ParseFlags(nil, envFrom(env)); err != nil {
		t.Fatal(err)
	}
	if cfg.MetricsAddr != "" {
		t.Errorf("off: MetricsAddr = %q, want disabled", cfg.MetricsAddr)
	}
	if cfg, err = ParseFlags([]string{"-metrics-addr", ":7777"}, envFrom(env)); err != nil {
		t.Fatal(err)
	}
	if cfg.MetricsAddr != ":7777" {
		t.Errorf("flag: MetricsAddr = %q, want :7777 (the flag wins over the env)", cfg.MetricsAddr)
	}
}

// R49 D8: a chart webhook's `events` list is parsed, and only enabled
// webhooks reach the enqueue, each with its own filter.
// R49 D1: the rooms-reader role can be switched OFF. An empty env var cannot
// say so — getenv cannot tell "set to empty" from "unset", and unset means
// the default — so the explicit flag is the way, and the chart renders it
// (review finding, 2026-09-29).
func TestRoomsReaderRoleCanBeTurnedOff(t *testing.T) {
	cfg, err := ParseFlags([]string{"-rooms-reader-role="}, envFrom(minimal()))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.RoomsReaderRole != "" {
		t.Fatalf("RoomsReaderRole = %q with -rooms-reader-role=, want empty (granted nowhere)", cfg.RoomsReaderRole)
	}
	env := minimal()
	env["GAWK_ADMIN_ROOMS_READER_ROLE"] = "mumble-bot"
	if cfg, _ := ParseFlags(nil, envFrom(env)); cfg.RoomsReaderRole != "mumble-bot" {
		t.Fatalf("RoomsReaderRole = %q from the env, want mumble-bot", cfg.RoomsReaderRole)
	}
	// "off" is how the env says it — R59's -metrics-addr convention — and
	// what the chart renders for oidc.roomsReaderRole: "".
	env["GAWK_ADMIN_ROOMS_READER_ROLE"] = "off"
	if cfg, _ := ParseFlags(nil, envFrom(env)); cfg.RoomsReaderRole != "" {
		t.Fatalf("RoomsReaderRole = %q with the env set to off, want empty (granted nowhere)", cfg.RoomsReaderRole)
	}
	if cfg, _ := ParseFlags([]string{"-rooms-reader-role", "off"}, envFrom(minimal())); cfg.RoomsReaderRole != "" {
		t.Fatalf("RoomsReaderRole = %q with -rooms-reader-role off, want empty", cfg.RoomsReaderRole)
	}
}

// R60 D6 (docs/62): the rooms-manager role defaults on, is renamed from the
// flag or the env, and is switched off the same way as rooms-reader.
func TestRoomsManagerRole(t *testing.T) {
	cfg, err := ParseFlags(nil, envFrom(minimal()))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.RoomsManagerRole != "rooms-manager" {
		t.Fatalf("RoomsManagerRole = %q by default, want rooms-manager", cfg.RoomsManagerRole)
	}
	env := minimal()
	env["GAWK_ADMIN_ROOMS_MANAGER_ROLE"] = "mumble-provisioner"
	if cfg, _ := ParseFlags(nil, envFrom(env)); cfg.RoomsManagerRole != "mumble-provisioner" {
		t.Fatalf("RoomsManagerRole = %q from the env, want mumble-provisioner", cfg.RoomsManagerRole)
	}
	env["GAWK_ADMIN_ROOMS_MANAGER_ROLE"] = "off"
	if cfg, _ := ParseFlags(nil, envFrom(env)); cfg.RoomsManagerRole != "" {
		t.Fatalf("RoomsManagerRole = %q with the env set to off, want empty (granted nowhere)", cfg.RoomsManagerRole)
	}
	if cfg, _ := ParseFlags([]string{"-rooms-manager-role", "off"}, envFrom(minimal())); cfg.RoomsManagerRole != "" {
		t.Fatalf("RoomsManagerRole = %q with -rooms-manager-role off, want empty", cfg.RoomsManagerRole)
	}
}

func TestStaticWebhookEventFilter(t *testing.T) {
	env := minimal()
	env["GAWK_ADMIN_STATIC_WEBHOOKS"] = `[{"name":"pager","url":"https://p.example/h","secretEnv":"S"},
	  {"name":"bot","url":"https://b.example/h","secretEnv":"S","events":["room.participant_joined","room.participant_rejoined"]},
	  {"name":"parked","url":"https://x.example/h","secretEnv":"S","enabled":false,"events":["room.attached"]}]`
	env["S"] = "c2Vrcml0"
	cfg, err := ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	hooks := cfg.ConfigWebhooks()
	if len(hooks) != 2 || hooks[0].Name != "pager" || hooks[0].Events != nil ||
		hooks[1].Name != "bot" || len(hooks[1].Events) != 2 {
		t.Fatalf("ConfigWebhooks = %+v", hooks)
	}
}

// R100 (docs/103 D10, D14): the report knobs. The hash key comes from a
// Secret through the env, is never logged, and an empty one is allowed —
// the leader then refuses reports and warns — while a short one is refused
// at start, because it would make the keyed hash guessable.
func TestReportKnobs(t *testing.T) {
	cfg, err := ParseFlags(nil, envFrom(minimal()))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.ReportRepage != time.Hour || cfg.ReportHashKey != nil {
		t.Errorf("defaults: repage %v, key %q; want 1h and none", cfg.ReportRepage, cfg.ReportHashKey)
	}

	env := minimal()
	env["GAWK_ADMIN_REPORT_REPAGE"] = "20m"
	env["GAWK_ADMIN_REPORT_HASH_KEY"] = "HASHKEYSENTINEL-0123456789"
	cfg, err = ParseFlags(nil, envFrom(env))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.ReportRepage != 20*time.Minute || string(cfg.ReportHashKey) != "HASHKEYSENTINEL-0123456789" {
		t.Errorf("from env: repage %v, key %q", cfg.ReportRepage, cfg.ReportHashKey)
	}
	joined := strings.Join(asStrings(cfg.LogAttrs()), " ")
	if strings.Contains(joined, "HASHKEYSENTINEL") || !strings.Contains(joined, "reportHashKey <set>") {
		t.Errorf("startup log must say the key is set and never what it is: %s", joined)
	}
	if !strings.Contains(joined, "reportRepage 20m0s") {
		t.Errorf("startup log is missing the repage: %s", joined)
	}

	for _, args := range [][]string{
		{"-report-repage", "0s"},
		{"-report-repage", "hourly"},
		{"-report-hash-key", "short"},
	} {
		if _, err := ParseFlags(args, envFrom(minimal())); err == nil {
			t.Errorf("ParseFlags(%v) succeeded, want an error", args)
		}
	}
}
