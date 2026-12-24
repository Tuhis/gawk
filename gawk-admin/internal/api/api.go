// Package api serves gawk-admin's /api/v1 (R39, docs/42 §4.7).
//
// **Authentication is injected, never implemented here.** Options.Authn and
// Options.RequireRole come from internal/auth; this package only READS the
// identity that middleware put on the request context (internal/identity).
// The two packages do not import each other, so the authentication mechanism
// and the routes it protects stay independently buildable and testable — and
// swapping the mechanism later touches one package rather than every handler.
//
// Three rules run through every handler:
//
//   - **No cookies, ever** (D17). There is no session, no CSRF machinery, and
//     a Set-Cookie on any response is a bug.
//   - **Raw broadcast IDs and IP addresses are allowed here** — this is the
//     OIDC-gated admin surface D8 scopes the relaxation to — but they must
//     never reach a webhook payload. Handlers persist events; AP7's dispatcher
//     copies only the named webhook-safe payload keys.
//   - **Postgres is the commitment point.** A mutation that has written its
//     `bans` row has happened; the Ban CR is a projection the reconciler heals.
//     Handlers therefore write the row, project the CR inline, and grade the
//     result on which of the two writes landed — see the status matrix below.
//
// A ban is two writes in two systems that cannot share a transaction, so a
// mutation has three outcomes, not two:
//
//	row written, CR projected → 201 Created (kill, create) · 204 No Content (unban)
//	row written, CR failed    → 202 Accepted, body = the ban with enforcement.inSync:false
//	row not written           → 5xx (503 when Postgres is unreachable, 500 otherwise)
//
// The verdict does not stop at the response. Every handler projects BEFORE it
// records, so the same grade rides into the event's payload and its summary
// (store.EnforcementState) and out to the webhook: an operator whose phone
// says "banned" while the relay is not enforcing would be reading the same lie
// a 201 would have told, only further from the portal that could correct it.
//
// The middle row is a SUCCESS: the record is durable and the reconciler —
// precisely RFC 9110 §15.3.3's "another process or server" — finishes the job
// within a minute. R39 answered 502 there, which was wrong twice over: nothing
// acted as a gateway, and calling a committed ban a failure invites a
// re-submit that now 409s against the row that does exist. The last row is the
// one where nothing happened at all: no CR is written, no event is emitted,
// and no ban comes back.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/config"
	"github.com/Tuhis/gawk/gawk-admin/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-admin/internal/identity"
	"github.com/Tuhis/gawk/gawk-admin/internal/openapi"
	"github.com/Tuhis/gawk/gawk-admin/internal/relayscan"
	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-server/moderation"
)

// Error codes in the {"error":{"code","message"}} envelope. The SPA branches
// on `code`, so these are contract, not log text.
const (
	CodeBadRequest      = "bad_request"
	CodeNotFound        = "not_found"
	CodeDuplicateActive = "duplicate_active"
	CodeDuplicateName   = "duplicate_name"
	CodeSourceImmutable = "source_immutable"
	CodeInternal        = "internal"
	CodeUnavailable     = "unavailable"
	CodeInvalidTarget   = "invalid_target"
	CodeNotActive       = "ban_not_active"

	// R40 (docs/71 §9.4). no_flag_route is the 503 of D12: no enabled
	// webhook would deliver a page, so flag mode refuses to flag.
	// screening_not_allowed is a room that may not be exempt (D11).
	// content_flag_state is an acknowledge or dismiss the flag's state
	// refuses — not open, already resolved, or an observed flag.
	CodeNoFlagRoute         = "no_flag_route"
	CodeScreeningNotAllowed = "screening_not_allowed"
	CodeContentFlagState    = "content_flag_state"
)

// Projector writes one ban row's Ban CR. Implemented by *kube.Reconciler.
//
// It is called INLINE by every mutation, on whichever replica served the
// request: CR names are deterministic, so a non-leader writing its own
// projection is safe, and it is what makes a kill take effect in the time of
// one API call instead of by the next 60 s sweep.
type Projector interface {
	Project(ctx context.Context, b store.Ban) error
}

// Kicker asks the local reconciler for an immediate sweep. Best-effort: on a
// non-leader replica there is no loop to wake, and the leader's next sweep
// heals anything this request could not finish.
type Kicker interface {
	Kick()
}

// BusHealth reports the R50 event bus's health for the relays view.
// Implemented by *eventbus.Consumer; nil when no bus is configured, which is
// how /relays says "not configured" rather than "quiet".
type BusHealth interface {
	Health(ctx context.Context) *eventbus.Health
}

// Fleet is the relay enumeration this package reads. Implemented by
// *relayscan.Scanner.
type Fleet interface {
	Snapshot(ctx context.Context) (relayscan.Snapshot, error)
	Invalidate()
}

// Recorder persists a moderation event together with its webhook fan-out
// (AP7) — one transaction, so a crash cannot record an event whose deliveries
// were never queued (the AppendEvent → EnqueueDeliveries window, PR #280
// round-2 review).
//
// The dispatcher — not this package — decides WHICH webhooks an event fans out
// to: it is the component that knows both the config-sourced and UI-created
// sets and holds the signing secrets. Handlers only guarantee that every event
// they produce is offered exactly once.
type Recorder interface {
	Record(ctx context.Context, ev store.Event) (store.Event, error)
}

// TestResult is the outcome of POST /webhooks/{name}/test.
type TestResult struct {
	OK         bool   `json:"ok"`
	Status     int    `json:"status,omitempty"`
	Error      string `json:"error,omitempty"`
	DeliveryID string `json:"deliveryId,omitempty"`
}

// Tester performs a synthetic signed delivery. Implemented by AP7's
// dispatcher; this package never signs or sends anything itself.
type Tester interface {
	TestWebhook(ctx context.Context, name string) (TestResult, error)
}

// ReadyCheck is one additional readiness gate. main.go folds internal/auth's
// Ready() in through this, so /readyz answers for the whole process while this
// package owns only the Postgres half.
type ReadyCheck struct {
	Name  string
	Check func(ctx context.Context) error
}

// Options configure an API.
type Options struct {
	// Store is the system of record. Required.
	Store *store.Store
	// Projector writes Ban CRs. Required in production; a nil Projector makes
	// mutations record-only, which is useful in tests and useless in a cluster.
	Projector Projector
	// Reconciler, when set, is kicked after every mutation.
	Reconciler Kicker
	// Fleet enumerates relay pods. Required for /broadcasts and /relays.
	Fleet Fleet
	// Bus reports event-bus health on /relays. nil when the bus is off.
	Bus BusHealth
	// Relay calls the R100 relay routes: the report queue the leader pulls
	// and the two room actions (docs/103 D8, D15). Implemented by
	// *relayscan.Scanner; nil turns the pull off and makes Remove answer 503.
	Relay RelayOps
	// OnReport counts each pulled report's outcome
	// (gawk_admin_reports_total); nil counts nothing.
	OnReport func(outcome string)
	// Rooms manages Room CRs (R42). nil means rooms are OFF: no /rooms route
	// is registered (the catch-all answers 404) and /me reports the feature
	// absent, so the SPA shows no rooms view. main.go sets it only under
	// -rooms, the value the chart derives from the same rooms.enabled that
	// grants the Role its Room and Secret verbs.
	Rooms Rooms
	// Pops manages Pop CRs (R74, docs/76 §7.2). nil means PoPs are OFF: no
	// /pops route is registered and /me reports the feature absent. main.go
	// sets it only under -pops, the value the chart derives from the same
	// pops.enabled that grants the Role its Pop verbs.
	Pops Pops
	// Config carries the deep-link bases, the kill cooldown, the operator role
	// and the chart-defined webhooks.
	Config config.Config

	// Authn wraps a handler so it runs only for a request carrying a valid
	// token whose identity has been placed on the context. Supplied by
	// internal/auth; api never validates a token itself.
	Authn func(http.Handler) http.Handler
	// RequireRole wraps a handler so it runs only when the context identity
	// carries at least one of roles (the configured claim values, never the
	// symbolic names). Supplied by internal/auth's RequireAnyRole.
	RequireRole func(roles ...string) func(http.Handler) http.Handler

	// Recorder and Tester are AP7's dispatcher. Both have safe defaults so
	// this package is testable without internal/notify.
	Recorder Recorder
	Tester   Tester

	// ReadyChecks run alongside the Postgres check in /readyz.
	ReadyChecks []ReadyCheck

	// Version is the build string, stamped at link time. It rides out on the
	// served contract as x-gawk-build, so "which binary answered?" has an
	// answer when the repository file and a deployment disagree.
	Version string

	Log *slog.Logger
	// Clock is the time source; nil means time.Now.
	Clock func() time.Time
}

// API serves /api/v1 plus the two probe endpoints.
type API struct {
	opts Options
	log  *slog.Logger

	// contract is the served OpenAPI document, converted and rewritten once.
	contract *openapi.Document
	// catalogue and schemas are the event contract (R51, docs/52 D3): the
	// AsyncAPI document and one JSON Schema per event type, embedded from
	// gawk-server/events and rewritten once to this deployment's URLs.
	catalogue *openapi.Document
	schemas   *openapi.SchemaSet

	// readyMu guards the last readiness verdict, so the "refusing to serve"
	// line is logged on transitions rather than once per probe — a kubelet
	// polls /readyz every few seconds and an unbootable pod must not drown its
	// own explanation.
	readyMu   sync.Mutex
	lastReady *bool

	// reports is the R100 pull's in-memory half (reports.go).
	reports reportState
}

// New builds an API.
func New(opts Options) (*API, error) {
	if opts.Store == nil {
		return nil, errors.New("api: Options.Store is required")
	}
	if opts.Log == nil {
		opts.Log = slog.New(slog.DiscardHandler)
	}
	if opts.Clock == nil {
		opts.Clock = time.Now
	}
	if opts.Recorder == nil {
		opts.Recorder = appendOnlyRecorder{opts.Store}
	}
	if opts.Tester == nil {
		opts.Tester = unavailableTester{}
	}
	// A document that does not parse is a broken build, not a runtime
	// condition — it is compiled in, so no deployment of this binary would
	// ever serve a valid one. Refusing to construct the API is how that
	// becomes a refusal to start rather than a 500 somebody finds later.
	docOpts := openapi.Options{
		ExternalURL: opts.Config.ExternalURL,
		Version:     opts.Version,
		// The served copy names the roles THIS deployment expects, not the
		// symbolic ones the repository file carries (docs/49 D6).
		Roles: map[string]string{
			RoleOperator:     opts.Config.OperatorRole,
			RoleRoomsReader:  opts.Config.RoomsReaderRole,
			RoleRoomsManager: opts.Config.RoomsManagerRole,
			RoleFlagger:      opts.Config.FlaggerRole,
		},
	}
	contract, err := openapi.New(docOpts)
	if err != nil {
		return nil, err
	}
	catalogue, err := openapi.NewAsyncAPI(docOpts)
	if err != nil {
		return nil, err
	}
	schemas, err := openapi.NewSchemas(docOpts)
	if err != nil {
		return nil, err
	}
	return &API{opts: opts, log: opts.Log, contract: contract, catalogue: catalogue, schemas: schemas}, nil
}

// handleGetEventSchema serves one data schema by its file name
// (`<type>.json` or `common.json`), or the documented 404 envelope for a name
// that is no schema. The document itself is served by the same cacheable
// handler the other contract documents use.
func (a *API) handleGetEventSchema(w http.ResponseWriter, r *http.Request) {
	doc, ok := a.schemas.Lookup(r.PathValue("name"))
	if !ok {
		writeError(w, http.StatusNotFound, CodeNotFound, "no such event schema")
		return
	}
	doc.Handler().ServeHTTP(w, r)
}

// RoleOperator is the SYMBOLIC name of the role a route requires, as the
// OpenAPI document's `x-gawk-roles` spells it.
//
// It is not the string the role check compares against: that is
// Config.OperatorRole, which a deployment renames to match its IdP's claim.
// The table names the role the API means; protect resolves it to the role this
// deployment calls it.
const RoleOperator = "operator"

// RoleRoomsReader is the symbolic read-only role for a bot's service identity
// (R49, docs/50 D1): exactly the two room reads and /me, resolved to
// Config.RoomsReaderRole. The model is one role per capability, so the routes
// it reaches name it beside RoleOperator rather than the operator implying it.
const RoleRoomsReader = "rooms-reader"

// RoleRoomsManager is the symbolic provisioning role for a bot's service
// identity (R60, docs/62 D1): static room create, delete of the rooms that
// identity created, and /me, resolved to Config.RoomsManagerRole. The
// ownership half is not a route property — deleteRoom enforces it for a
// caller that holds this role without the operator's.
const RoleRoomsManager = "rooms-manager"

// RoleFlagger is the symbolic flag-only role of R40's sampler (docs/71 D18,
// docs/42 §4.11), resolved to Config.FlaggerRole. It reaches exactly the
// three flagger routes and nothing else — never a kill, never a read of the
// fleet's publisher IPs.
const RoleFlagger = "flagger"

// Features a route may require. A route whose Requires names a feature that is
// off is NOT registered, so the catch-all answers its path with the documented
// 404 envelope.
const (
	// RequiresRooms gates the R42 room routes on -rooms (Options.Rooms).
	RequiresRooms = "rooms"
	// RequiresScreening gates R40's routes on -screening (docs/71 §9.4).
	RequiresScreening = "screening"
	// RequiresPops gates R74's PoP routes on -pops (Options.Pops).
	RequiresPops = "pops"
)

// Route describes one /api/v1 operation, and it is the DECLARED form of what
// used to be a column of inline mux.Handle calls (R48, docs/49 D3).
//
// The point of the table is that a test can walk it in both directions against
// `openapi.yaml`: every route documented, every documented operation
// registered. TestOpenAPIMatchesRoutes walks THE TABLE, never a constructed
// mux, so a test process that runs with rooms off still checks the room
// routes — the contract is not a property of one process's feature flags.
type Route struct {
	// Method and Pattern are the two halves of a Go 1.22 ServeMux pattern.
	// Pattern is absolute and its {placeholders} are spelled exactly as the
	// OpenAPI path templates spell them.
	Method, Pattern string
	// Roles is the symbolic role set a caller needs. EMPTY means the route is
	// unauthenticated — today only the served OpenAPI document — and the
	// document says so with `x-gawk-roles: []`.
	Roles []string
	// Requires names the feature that must be on for this route to be
	// registered; empty means always. It reaches the document as
	// `x-gawk-requires`, so a consumer can tell which routes a given
	// deployment serves.
	Requires string
}

// routeEntry is a Route plus the handler it binds to. The handler is resolved
// from the API rather than stored, so the table can be a package-level value
// and RouteTable can hand out the description with no instance in hand.
type routeEntry struct {
	Route
	handler func(*API) http.HandlerFunc
}

// routeTable is the whole of /api/v1. Adding a route here and nowhere else is
// the intended workflow: TestOpenAPIMatchesRoutes then fails until the
// document describes it.
var routeTable = []routeEntry{
	// The contract itself, UNAUTHENTICATED — the one table entry with no roles
	// (docs/49 D2). It lives here rather than on the outer mux because
	// /api/v1/* is this package's subtree; registration order is irrelevant,
	// since a Go 1.22 ServeMux picks the most specific pattern and this one
	// beats the catch-all wherever it is added.
	{Route{Method: "GET", Pattern: "/api/v1/openapi.json"},
		func(a *API) http.HandlerFunc { return a.contract.Handler().ServeHTTP }},
	// The event contract (R51, docs/52 D3), unauthenticated on the same
	// argument: the catalogue and the schemas are public files in the
	// repository, and a receiver author's first command is `curl`.
	{Route{Method: "GET", Pattern: "/api/v1/asyncapi.json"},
		func(a *API) http.HandlerFunc { return a.catalogue.Handler().ServeHTTP }},
	{Route{Method: "GET", Pattern: "/api/v1/schemas/events/{name}"},
		func(a *API) http.HandlerFunc { return a.handleGetEventSchema }},

	{Route{Method: "GET", Pattern: "/api/v1/me", Roles: []string{RoleOperator, RoleRoomsReader, RoleRoomsManager}},
		func(a *API) http.HandlerFunc { return a.handleMe }},

	{Route{Method: "GET", Pattern: "/api/v1/broadcasts", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleListBroadcasts }},
	{Route{Method: "POST", Pattern: "/api/v1/broadcasts/{id}/kill", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleKill }},

	{Route{Method: "GET", Pattern: "/api/v1/bans", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleListBans }},
	{Route{Method: "POST", Pattern: "/api/v1/bans", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleCreateBan }},
	{Route{Method: "DELETE", Pattern: "/api/v1/bans/{id}", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleDeleteBan }},

	{Route{Method: "GET", Pattern: "/api/v1/events", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleListEvents }},
	{Route{Method: "GET", Pattern: "/api/v1/relays", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleListRelays }},

	{Route{Method: "GET", Pattern: "/api/v1/webhooks", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleListWebhooks }},
	{Route{Method: "POST", Pattern: "/api/v1/webhooks", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleCreateWebhook }},
	{Route{Method: "PUT", Pattern: "/api/v1/webhooks/{id}", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleUpdateWebhook }},
	{Route{Method: "DELETE", Pattern: "/api/v1/webhooks/{id}", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleDeleteWebhook }},
	{Route{Method: "POST", Pattern: "/api/v1/webhooks/{name}/test", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleTestWebhook }},

	// R42 rooms (docs/44 D20), only with the feature on: with it off the paths
	// fall through to the catch-all's 404, exactly like R40's reserved route,
	// so nothing can be reached that the ServiceAccount could not act on
	// anyway.
	{Route{Method: "GET", Pattern: "/api/v1/rooms", Roles: []string{RoleOperator, RoleRoomsReader}, Requires: RequiresRooms},
		func(a *API) http.HandlerFunc { return a.handleListRooms }},
	{Route{Method: "GET", Pattern: "/api/v1/rooms/{name}", Roles: []string{RoleOperator, RoleRoomsReader}, Requires: RequiresRooms},
		func(a *API) http.HandlerFunc { return a.handleGetRoom }},
	{Route{Method: "POST", Pattern: "/api/v1/rooms", Roles: []string{RoleOperator, RoleRoomsManager}, Requires: RequiresRooms},
		func(a *API) http.HandlerFunc { return a.handleCreateRoom }},
	{Route{Method: "POST", Pattern: "/api/v1/rooms/{name}/rotate-secret", Roles: []string{RoleOperator}, Requires: RequiresRooms},
		func(a *API) http.HandlerFunc { return a.handleRotateRoomSecret }},
	// R79 (docs/80 D14): the operator's voice mapping for a static room.
	{Route{Method: "PUT", Pattern: "/api/v1/rooms/{name}/voice", Roles: []string{RoleOperator}, Requires: RequiresRooms},
		func(a *API) http.HandlerFunc { return a.handleSetRoomVoice }},
	// R89 (docs/93 D25): the operator's camera switch for a static room.
	{Route{Method: "PUT", Pattern: "/api/v1/rooms/{name}/cameras", Roles: []string{RoleOperator}, Requires: RequiresRooms},
		func(a *API) http.HandlerFunc { return a.handleSetRoomCameras }},
	{Route{Method: "POST", Pattern: "/api/v1/rooms/{name}/end", Roles: []string{RoleOperator}, Requires: RequiresRooms},
		func(a *API) http.HandlerFunc { return a.handleEndRoom }},
	{Route{Method: "DELETE", Pattern: "/api/v1/rooms/{name}", Roles: []string{RoleOperator, RoleRoomsManager}, Requires: RequiresRooms},
		func(a *API) http.HandlerFunc { return a.handleDeleteRoom }},

	// R40 content flagging (docs/71 §9.4), only with -screening. The three
	// flagger routes are the sampler's whole surface: flag-only rights
	// (docs/42 D17), with nothing that kills and nothing that reads a
	// publisher IP.
	{Route{Method: "POST", Pattern: "/api/v1/content-flags", Roles: []string{RoleFlagger}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handlePostContentFlag }},
	{Route{Method: "GET", Pattern: "/api/v1/screening/targets", Roles: []string{RoleFlagger}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handleScreeningTargets }},
	{Route{Method: "POST", Pattern: "/api/v1/screening/samples", Roles: []string{RoleFlagger}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handleScreeningSamples }},
	{Route{Method: "POST", Pattern: "/api/v1/screening/replay", Roles: []string{RoleOperator}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handleScreeningReplay }},
	{Route{Method: "GET", Pattern: "/api/v1/screening/timeline", Roles: []string{RoleOperator}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handleScreeningTimeline }},
	{Route{Method: "GET", Pattern: "/api/v1/content-flags", Roles: []string{RoleOperator}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handleListContentFlags }},
	{Route{Method: "POST", Pattern: "/api/v1/content-flags/{id}/acknowledge", Roles: []string{RoleOperator}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handleAcknowledgeContentFlag }},
	{Route{Method: "POST", Pattern: "/api/v1/content-flags/{id}/dismiss", Roles: []string{RoleOperator}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handleDismissContentFlag }},
	// A room's screening is an R40 property of an R42 object: the route needs
	// screening to exist and rooms to have anything to act on, and answers
	// 404 for every room when rooms are off (docs/71 D11).
	{Route{Method: "PATCH", Pattern: "/api/v1/rooms/{name}", Roles: []string{RoleOperator}, Requires: RequiresScreening},
		func(a *API) http.HandlerFunc { return a.handlePatchRoom }},

	// R100 report incidents (docs/103 §5.5). Always served: a deployment
	// whose relays take no reports lists none. Operator-only: the incident
	// view is the one place a reporter's nickname and hash are shown.
	{Route{Method: "GET", Pattern: "/api/v1/reports", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleListReports }},
	{Route{Method: "GET", Pattern: "/api/v1/reports/{id}", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleGetReport }},
	{Route{Method: "POST", Pattern: "/api/v1/reports/{id}/acknowledge", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleAcknowledgeReport }},
	{Route{Method: "POST", Pattern: "/api/v1/reports/{id}/dismiss", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleDismissReport }},
	{Route{Method: "POST", Pattern: "/api/v1/reports/{id}/remove", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleRemoveReported }},
	{Route{Method: "POST", Pattern: "/api/v1/reports/{id}/remove-and-ban", Roles: []string{RoleOperator}},
		func(a *API) http.HandlerFunc { return a.handleRemoveAndBanReported }},

	// R74 PoPs (docs/76 §7.2), only with -pops. Operator-only: a pairing
	// string is a credential until redeemed, and a PoP's live view carries
	// its public and LAN addresses.
	{Route{Method: "GET", Pattern: "/api/v1/pops", Roles: []string{RoleOperator}, Requires: RequiresPops},
		func(a *API) http.HandlerFunc { return a.handleListPops }},
	{Route{Method: "POST", Pattern: "/api/v1/pops", Roles: []string{RoleOperator}, Requires: RequiresPops},
		func(a *API) http.HandlerFunc { return a.handleCreatePop }},
	{Route{Method: "GET", Pattern: "/api/v1/pops/{name}", Roles: []string{RoleOperator}, Requires: RequiresPops},
		func(a *API) http.HandlerFunc { return a.handleGetPop }},
	{Route{Method: "PATCH", Pattern: "/api/v1/pops/{name}", Roles: []string{RoleOperator}, Requires: RequiresPops},
		func(a *API) http.HandlerFunc { return a.handlePatchPop }},
	{Route{Method: "DELETE", Pattern: "/api/v1/pops/{name}", Roles: []string{RoleOperator}, Requires: RequiresPops},
		func(a *API) http.HandlerFunc { return a.handleDeletePop }},
	{Route{Method: "POST", Pattern: "/api/v1/pops/{name}/repair", Roles: []string{RoleOperator}, Requires: RequiresPops},
		func(a *API) http.HandlerFunc { return a.handleRepairPop }},
	{Route{Method: "POST", Pattern: "/api/v1/pops/{name}/revoke", Roles: []string{RoleOperator}, Requires: RequiresPops},
		func(a *API) http.HandlerFunc { return a.handleRevokePop }},
}

// RouteTable is the declared /api/v1 surface, for the tests that hold the
// OpenAPI document and the role check to it. The slice and its role slices are
// copies: the table is a contract, not a place to write.
func RouteTable() []Route {
	out := make([]Route, 0, len(routeTable))
	for _, e := range routeTable {
		r := e.Route
		r.Roles = append([]string(nil), e.Roles...)
		out = append(out, r)
	}
	return out
}

// enabled reports whether this deployment serves a route with that Requires.
func (a *API) enabled(requires string) bool {
	switch requires {
	case "":
		return true
	case RequiresRooms:
		return a.opts.Rooms != nil
	case RequiresScreening:
		return a.opts.Config.Screening
	case RequiresPops:
		return a.opts.Pops != nil
	default:
		// An unknown feature name is a programming error in the table, and
		// refusing to serve the route is the safe half of it.
		return false
	}
}

// Routes returns the /api/v1 subtree with absolute patterns, so main.go can
// mount it on the root mux alongside the portal SPA:
//
//	root.Handle("/api/v1/", api.Routes())
//	root.HandleFunc("/healthz", api.Healthz)
//	root.HandleFunc("/readyz", api.Readyz)
//	root.Handle("/", portal)
func (a *API) Routes() http.Handler {
	mux := http.NewServeMux()

	for _, e := range routeTable {
		if !a.enabled(e.Requires) {
			continue
		}
		// A protected route whose every role is configured off has no
		// caller, so it is not served — the 404 below, like a feature that
		// is off — rather than handed to RequireRole with an empty list,
		// which production refuses by panicking. R40's flagger routes are
		// the first that list one optional role alone (-flagger-role=off).
		if len(e.Roles) > 0 && len(a.resolveRoles(e.Roles)) == 0 {
			continue
		}
		mux.Handle(e.Method+" "+e.Pattern, a.wrap(e.Route, e.handler(a)))
	}

	// The catch-all keeps unknown /api/v1 paths answering the documented error
	// envelope instead of net/http's plain text — and it is how every R40
	// route, POST /api/v1/content-flags included, still returns 404 on a
	// deployment with -screening off, exactly as R39 reserved it (docs/42
	// §4.11, D11).
	//
	// It is unauthenticated on purpose: "this path does not exist" is not a
	// secret, and requiring a token to learn it would only make the reserved
	// route harder to verify. It is not a table entry for the same reason it
	// is not in the document: it is not an operation, it is the absence of one.
	mux.Handle("/api/v1/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, CodeNotFound, "no such endpoint")
	}))
	return mux
}

// wrap applies a table entry's authorization. An entry with no roles is served
// bare — deliberately, and only for routes whose whole point is to be readable
// before login; the document records it as `x-gawk-roles: []`.
func (a *API) wrap(r Route, h http.HandlerFunc) http.Handler {
	if len(r.Roles) == 0 {
		return h
	}
	return a.protect(h, r.Roles)
}

// protect wraps a handler in the injected authentication and role check. Both
// are optional so the package is testable standalone; in production main.go
// supplies them and every route below is behind a valid token carrying one of
// its table roles (D17), resolved to this deployment's claim values.
func (a *API) protect(h http.HandlerFunc, symbolic []string) http.Handler {
	var handler http.Handler = h
	if a.opts.RequireRole != nil {
		handler = a.opts.RequireRole(a.resolveRoles(symbolic)...)(handler)
	}
	if a.opts.Authn != nil {
		handler = a.opts.Authn(handler)
	}
	return handler
}

// resolveRoles maps the table's symbolic roles to the configured claim
// values. A role configured empty is granted nowhere and drops out. The
// operator role cannot be empty (config refuses to start), but a route that
// lists only optional roles can resolve to nothing; Routes does not serve
// such a route, so RequireAnyRole never sees an empty list.
func (a *API) resolveRoles(symbolic []string) []string {
	out := make([]string, 0, len(symbolic))
	for _, s := range symbolic {
		var actual string
		switch s {
		case RoleOperator:
			actual = a.opts.Config.OperatorRole
		case RoleRoomsReader:
			actual = a.opts.Config.RoomsReaderRole
		case RoleRoomsManager:
			actual = a.opts.Config.RoomsManagerRole
		case RoleFlagger:
			actual = a.opts.Config.FlaggerRole
		default:
			// An unknown symbolic name is a table bug. Passing it through
			// verbatim fails closed: no IdP issues a claim named after it by
			// accident, and the drift test names every role the document uses.
			actual = s
		}
		if actual != "" {
			out = append(out, actual)
		}
	}
	return out
}

// Healthz is liveness: the process is running. It deliberately does NOT touch
// Postgres — a database outage must not get every replica restarted.
func (a *API) Healthz(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok\n"))
}

// Readyz is readiness: Postgres reachable, schema version compatible, plus
// every injected check (internal/auth's JWKS resolution, via main.go).
//
// The schema check is the serving process's whole relationship with
// migrations (§4.15/D18): it READS the version and refuses to serve when the
// database is older than this build requires. It never applies DDL.
func (a *API) Readyz(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	type result struct {
		Name  string `json:"name"`
		Error string `json:"error,omitempty"`
	}
	out := struct {
		Ready  bool     `json:"ready"`
		Checks []result `json:"checks"`
	}{Ready: true}

	var firstErr error
	if err := a.opts.Store.Ready(ctx); err != nil {
		out.Ready = false
		firstErr = err
		out.Checks = append(out.Checks, result{Name: "postgres", Error: err.Error()})
	} else {
		out.Checks = append(out.Checks, result{Name: "postgres"})
	}
	for _, c := range a.opts.ReadyChecks {
		if c.Check == nil {
			continue
		}
		if err := c.Check(ctx); err != nil {
			out.Ready = false
			if firstErr == nil {
				firstErr = err
			}
			out.Checks = append(out.Checks, result{Name: c.Name, Error: err.Error()})
			continue
		}
		out.Checks = append(out.Checks, result{Name: c.Name})
	}

	a.noteReadiness(out.Ready, firstErr)

	status := http.StatusOK
	if !out.Ready {
		status = http.StatusServiceUnavailable
	}
	writeJSON(w, status, out)
}

// noteReadiness logs the one clear line the acceptance criteria ask for, on
// each transition rather than on every probe.
func (a *API) noteReadiness(ready bool, err error) {
	a.readyMu.Lock()
	changed := a.lastReady == nil || *a.lastReady != ready
	a.lastReady = &ready
	a.readyMu.Unlock()
	if !changed {
		return
	}
	if ready {
		a.log.Info("readiness restored: serving")
		return
	}
	switch {
	case errors.Is(err, store.ErrSchemaTooOld):
		a.log.Error("refusing to serve: the database schema is older than this build requires; run the gawk-admin migrate step", "err", err)
	case errors.Is(err, store.ErrSchemaDirty):
		a.log.Error("refusing to serve: the database schema is marked dirty by a failed migration", "err", err)
	default:
		a.log.Error("refusing to serve: a readiness check failed", "err", err)
	}
}

// StoreReady exposes the Postgres half of readiness on its own, for a caller
// that composes the whole answer itself.
func (a *API) StoreReady(ctx context.Context) error { return a.opts.Store.Ready(ctx) }

func (a *API) now() time.Time { return a.opts.Clock() }

// caller returns the authenticated identity. Its absence on a protected route
// is a programming error — the middleware refuses the request long before a
// handler runs — so it is a 500, never an anonymous caller.
func (a *API) caller(w http.ResponseWriter, r *http.Request) (identity.Identity, bool) {
	id, ok := identity.FromContext(r.Context())
	if !ok {
		a.log.Error("no identity on an authenticated route: authentication middleware is not wired", "path", r.URL.Path)
		writeError(w, http.StatusInternalServerError, CodeInternal, "authentication is not configured")
		return identity.Identity{}, false
	}
	return id, true
}

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type errorEnvelope struct {
	Error errorBody `json:"error"`
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, errorEnvelope{Error: errorBody{Code: code, Message: message}})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	// The portal must never cache an actuator's answers: a stale broadcast
	// list is a stale kill button.
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if body == nil {
		return
	}
	_ = json.NewEncoder(w).Encode(body)
}

// decodeJSON reads a request body into v, rejecting unknown fields so a
// mistyped field name is an error rather than a silently-ignored intent — on
// an enforcement API, "cooldownSecs" quietly defaulting to 10 minutes is the
// wrong failure.
func decodeJSON(w http.ResponseWriter, r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	return nil
}

// storeStatus maps a store error onto its deliberate HTTP status. Every
// sentinel gets one; the catch-all is 500 and is logged by the caller.
func storeStatus(err error) (int, string, bool) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		return http.StatusNotFound, CodeNotFound, true
	case errors.Is(err, store.ErrDuplicateActive):
		return http.StatusConflict, CodeDuplicateActive, true
	case errors.Is(err, store.ErrDuplicateName):
		return http.StatusConflict, CodeDuplicateName, true
	case errors.Is(err, store.ErrNotActive):
		return http.StatusConflict, CodeNotActive, true
	default:
		return 0, "", false
	}
}

// fail is the single unhandled-error exit: 503 when Postgres is the problem
// (the operator should retry, §6 "portal mutations 503"), 500 otherwise.
func (a *API) fail(w http.ResponseWriter, r *http.Request, what string, err error) {
	if status, code, ok := storeStatus(err); ok {
		writeError(w, status, code, err.Error())
		return
	}
	a.log.Error("request failed", "path", r.URL.Path, "what", what, "err", err)
	if a.opts.Store.Ping(r.Context()) != nil {
		writeError(w, http.StatusServiceUnavailable, CodeUnavailable,
			"the moderation database is unreachable; enforcement of existing bans is unaffected")
		return
	}
	writeError(w, http.StatusInternalServerError, CodeInternal, "internal error")
}

// project writes the ban's CR inline and reports whether it succeeded. A
// failure is NOT hidden: the row is committed and the reconciler will heal the
// CR within its sweep, but the operator is told — through a 202 and its
// `enforcement` object — because "the kill worked" when the enforcement object
// was never written is the one lie this surface must not tell.
func (a *API) project(ctx context.Context, b store.Ban) error {
	if a.opts.Projector == nil {
		return nil
	}
	ctx, cancel := postCommit(ctx)
	defer cancel()
	return a.opts.Projector.Project(ctx, b)
}

// postCommitTimeout bounds work that no longer has a client waiting on it.
const postCommitTimeout = 10 * time.Second

// postCommit detaches a request context for the bookkeeping that follows a
// committed row.
//
// The row is the commitment point: once it is written the enforcement has
// happened, and the CR projection and the event write are obligations, not
// parts of the answer. Running them on the request context means an operator's
// browser aborting in that window takes them with it — and losing the event
// loses every webhook page permanently, because deliveries are only ever
// enqueued from the event row. There is no retry for a page that was never
// created; internal/auth's keyset refresh detaches for the same reason.
//
// It keeps a deadline: detached is not unbounded, and a wedged API server must
// not accumulate handler goroutines.
func postCommit(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), postCommitTimeout)
}

// enforcementState grades a projection outcome for the event that records it.
//
// The same verdict that decides 201-vs-202 rides into the event's payload and
// into its summary, so the webhook says what the HTTP response says. A webhook
// is a statement that something happened; "broadcast X was terminated" while
// the relay is not enforcing anything is the same lie a 201 would have been —
// and it is the one the operator reads on a phone, away from the portal that
// would have shown them the 202.
func enforcementState(projErr error) store.EnforcementState {
	if projErr != nil {
		return store.EnforcementPending
	}
	return store.EnforcementInSync
}

// expireLapsed clears a lapsed ban out of the way of a new one on the same
// target, recording the ban.expired the janitor's sweep would have.
//
// The two duplicate gates disagree by construction and this reconciles them:
// ActiveBanForTarget evaluates expiry the way a relay does, but the partial
// unique index behind ErrDuplicateActive can only know `state = 'active'`. So
// a kill whose cooldown has lapsed would 409 against its OWN predecessor —
// until the leader's next 60 s sweep, and indefinitely whenever no replica
// holds the Lease. Doing it inline makes the re-kill independent of the
// janitor entirely.
//
// Best-effort: a failure here just means CreateBan answers the 409 it would
// have anyway, so it is logged rather than failing a mutation that has not
// happened yet. The actor is "system" for the same reason the janitor's is —
// nobody lifted this ban, its clock ran out.
func (a *API) expireLapsed(ctx context.Context, target moderation.Target) {
	lapsed, err := a.opts.Store.ExpireLapsedBansForTarget(ctx, target, a.now())
	if err != nil {
		a.log.Warn("expiring a lapsed ban before re-banning its target failed", "err", err)
		return
	}
	for _, b := range lapsed {
		a.record(ctx, store.Event{
			Type:        store.EventBanExpired,
			OccurredAt:  a.now(),
			Actor:       "system",
			BroadcastID: b.BroadcastID(),
			Payload: banPayload(b, b.Reason,
				store.Summarize(store.EventBanExpired, b.Target.Type, b.BroadcastID(), ""), store.EnforcementInSync),
		})
		a.log.Info("lapsed ban expired inline before re-banning its target", "banId", b.ID,
			"targetType", b.Target.Type)
	}
}

func (a *API) kick() {
	if a.opts.Reconciler != nil {
		a.opts.Reconciler.Kick()
	}
}

// record persists an event and its webhook fan-out — one Recorder call, one
// transaction. A failure is logged, never fatal to the mutation that caused
// it: the enforcement action has already happened, and losing its
// notification must not un-happen it. What can no longer happen is the HALF
// failure — an event recorded whose fan-out silently never queued.
//
// It runs detached from the request (see postCommit): the one caller who must
// never be able to cancel this is the client whose action it records.
func (a *API) record(ctx context.Context, ev store.Event) {
	ctx, cancel := postCommit(ctx)
	defer cancel()
	if _, err := a.opts.Recorder.Record(ctx, ev); err != nil {
		a.log.Error("recording a moderation event failed", "type", ev.Type, "err", err)
	}
}

// appendOnlyRecorder is the no-dispatcher default: the event lands in Postgres
// and the portal feed with no fan-out queued. Deliberately NOT
// AppendEventAndEnqueue — with no dispatcher running, queued rows would sit
// "pending" in the feed forever, claiming a page is on its way that nothing
// will ever send.
type appendOnlyRecorder struct{ store *store.Store }

func (r appendOnlyRecorder) Record(ctx context.Context, ev store.Event) (store.Event, error) {
	return r.store.AppendEvent(ctx, ev)
}

type unavailableTester struct{}

func (unavailableTester) TestWebhook(context.Context, string) (TestResult, error) {
	return TestResult{}, errors.New("the webhook dispatcher is not configured")
}
