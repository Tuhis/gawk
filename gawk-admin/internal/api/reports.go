package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/relayscan"
	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/moderation"
)

// R100 report incidents (docs/103 D8–D16, §5.5): the leader's pull of every
// relay pod's report queue, the re-page sweep, the operator's list and
// actions, and the two room actions — Remove and Remove and ban — that act
// on a person who has no broadcast to kill.
//
// Three rules shape this file.
//
//   - **No address, reporter hash or reporter nickname in a log line or a
//     metric label** (docs/103 §6). The reporter's address is hashed and
//     dropped the moment a record arrives; a participant's address lives in
//     one local between the read and the Ban row. TestReportCodeLogsNoReporter
//     walks this module's source for it.
//   - **Nothing automatic** (D16). Report counts never kill, ban or hide.
//   - **Ban first, then remove** (D15), so a rejoin between the two is
//     refused by the ban.

// ReportTickInterval is how often the leader pulls the queues and sweeps the
// open incidents: the relay scan's cadence, short next to -report-repage.
const ReportTickInterval = 15 * time.Second

// maxReportPagesPerPod bounds one tick's pull from one pod; the rest waits
// for the next tick, so one flooded pod cannot hold the sweep.
const maxReportPagesPerPod = 10

// RelayOps are the R100 relay routes this package calls. Implemented by
// *relayscan.Scanner; nil when no relay is configured (tests), which turns
// the pull off and makes the room actions answer 503.
type RelayOps interface {
	Reports(ctx context.Context, addr string, after uint64, boot string) (relayscan.ReportsResponse, error)
	ParticipantAddress(ctx context.Context, addr, code string, id int, epoch uint64) (relayscan.RoomParticipantAddress, error)
	RemoveParticipant(ctx context.Context, addr, code string, id int, epoch uint64) error
}

// Report outcomes counted by Options.OnReport (gawk_admin_reports_total).
const (
	ReportOutcomeOpened    = "opened"
	ReportOutcomeJoined    = "joined"
	ReportOutcomeDuplicate = "duplicate"
	ReportOutcomeInvalid   = "invalid"
	ReportOutcomeRefused   = "refused"
)

// Error codes of the report routes.
const (
	// CodeReportState: acknowledge on an incident that is not open, or an
	// action on a resolved one.
	CodeReportState = "report_state"
	// CodeReportNotRemovable: Remove on an incident whose target is not a
	// person in a room.
	CodeReportNotRemovable = "report_not_removable"
	// CodeReportTargetGone: the person has left, or the room moved home so
	// their participant ID names nobody (docs/103 D15's 409).
	CodeReportTargetGone = "report_target_gone"
	// CodeReportNoAddress: the relay could not tell the person's address (a
	// PoP guest), so there is nothing to ban.
	CodeReportNoAddress = "report_no_address"
)

// reportState is the pull's in-memory half: what the refusal counter has
// already counted, so a queue left on a relay for want of a hash key is
// counted once per record, not once per tick.
type reportState struct {
	mu          sync.Mutex
	refusedSeen map[string]store.ReportCursor
	refused     atomic.Int64
	warned      atomic.Bool
}

// ------------------------------------------------------------------ wire shapes

type reportIncidentJSON struct {
	ID               int64    `json:"id"`
	State            string   `json:"state"`
	Resolution       string   `json:"resolution,omitempty"`
	ResolutionReason string   `json:"resolutionReason,omitempty"`
	TargetKind       string   `json:"targetKind"`
	BroadcastIDs     []string `json:"broadcastIds"`
	RoomCode         string   `json:"roomCode,omitempty"`
	RoomEpoch        uint64   `json:"roomEpoch,omitempty"`
	ParticipantID    int      `json:"participantId,omitempty"`
	VoiceName        string   `json:"voiceName,omitempty"`
	TargetNickname   string   `json:"targetNickname,omitempty"`
	Categories       []string `json:"categories"`
	Note             string   `json:"note,omitempty"`
	Count            int      `json:"count"`
	Reporters        int      `json:"reporters"`
	FirstReportAt    string   `json:"firstReportAt"`
	LastReportAt     string   `json:"lastReportAt"`
	AcknowledgedAt   string   `json:"acknowledgedAt,omitempty"`
	AcknowledgedBy   string   `json:"acknowledgedBy,omitempty"`
	ResolvedAt       string   `json:"resolvedAt,omitempty"`
	ResolvedBy       string   `json:"resolvedBy,omitempty"`
	Reminders        int      `json:"reminders"`
	// Live is the leader's last verdict on the target (D12): false is the
	// portal's "no longer live", and stops re-paging.
	Live bool `json:"live"`
	// Removable says Remove and Remove and ban apply: a person in a room.
	Removable  bool                    `json:"removable"`
	Broadcasts []reportBroadcastJSON   `json:"broadcasts"`
	Links      *reportLinksJSON        `json:"links,omitempty"`
	Reports    []reportEntryJSON       `json:"reports,omitempty"`
	Room       *reportRoomPresenceJSON `json:"room,omitempty"`
}

// reportBroadcastJSON is one of the target's broadcasts, as the fleet sees
// it now: what the Kill and Kill and ban buttons act on.
type reportBroadcastJSON struct {
	ID   string `json:"id"`
	Key  string `json:"key,omitempty"`
	Live bool   `json:"live"`
	// Kind is "camera" for a room camera, absent for a stream.
	Kind  string `json:"kind,omitempty"`
	Watch string `json:"watch,omitempty"`
}

type reportLinksJSON struct {
	// Watch opens the target's stream, as R39's Watch does.
	Watch string `json:"watch,omitempty"`
	// Room joins the target's room.
	Room string `json:"room,omitempty"`
}

// reportRoomPresenceJSON is whether the room and the person are there now.
type reportRoomPresenceJSON struct {
	Live        bool   `json:"live"`
	DisplayCode string `json:"displayCode,omitempty"`
	// Present is true while the room's home lists the participant in the
	// incident's epoch.
	Present bool `json:"present"`
}

// reportEntryJSON is one report: the portal is the ONE place the reporter's
// nickname and hash are shown (OD9, OD16).
type reportEntryJSON struct {
	ID               int64    `json:"id"`
	Category         string   `json:"category"`
	Note             string   `json:"note,omitempty"`
	TargetKind       string   `json:"targetKind"`
	TargetNickname   string   `json:"targetNickname,omitempty"`
	BroadcastIDs     []string `json:"broadcastIds"`
	VoiceLive        bool     `json:"voiceLive"`
	ReporterNickname string   `json:"reporterNickname,omitempty"`
	ReporterHash     string   `json:"reporterHash,omitempty"`
	Pod              string   `json:"pod"`
	ReceivedAt       string   `json:"receivedAt"`
}

// reportsStatusJSON is what the portal's two report banners read: no webhook
// would deliver report.received (docs/103 §6), and reports are refused for
// want of -report-hash-key (D10).
type reportsStatusJSON struct {
	Route     bool  `json:"route"`
	Incidents int   `json:"incidents"`
	HashKey   bool  `json:"hashKey"`
	Refused   int64 `json:"refused"`
}

type reportsPageJSON struct {
	Reports []reportIncidentJSON `json:"reports"`
	Status  reportsStatusJSON    `json:"status"`
}

type reportDismissRequest struct {
	// Reason is not_a_violation, duplicate or other.
	Reason string `json:"reason,omitempty"`
}

// reportRemoveBanRequest is POST …/remove-and-ban: the IP ban's terms, as
// R39's ban form sends them.
type reportRemoveBanRequest struct {
	Reason string `json:"reason"`
	// ExpiresAt is RFC3339, or null/absent for a permanent ban.
	ExpiresAt *string `json:"expiresAt"`
	// PrefixLength widens the address as §4.9's IP ban does: /32 and /64 by
	// default.
	PrefixLength *int `json:"prefixLength,omitempty"`
}

type reportRemoveResultJSON struct {
	Report reportIncidentJSON `json:"report"`
	// Ban is the IP ban Remove and ban wrote, or the active one it found.
	Ban *banJSON `json:"ban,omitempty"`
}

// ---------------------------------------------------------------- rendering

func (a *API) renderReport(r store.ReportIncident, snap *relayscan.Snapshot, entries []store.Report) reportIncidentJSON {
	out := reportIncidentJSON{
		ID: r.ID, State: r.State, Resolution: r.Resolution, ResolutionReason: r.ResolutionReason,
		TargetKind: r.TargetKind, BroadcastIDs: r.BroadcastIDs, RoomCode: r.RoomCode, RoomEpoch: r.RoomEpoch,
		ParticipantID: r.ParticipantID, VoiceName: r.VoiceName, TargetNickname: r.TargetNickname,
		Categories: r.Categories, Note: r.Note, Count: r.Count, Reporters: r.Reporters,
		FirstReportAt: stamp(r.FirstReportAt), LastReportAt: stamp(r.LastReportAt),
		AcknowledgedBy: r.AcknowledgedBy, ResolvedBy: r.ResolvedBy, Reminders: r.Reminders,
		Live:       r.TargetLive,
		Removable:  removable(r),
		Broadcasts: []reportBroadcastJSON{},
	}
	if r.AcknowledgedAt != nil {
		out.AcknowledgedAt = stamp(*r.AcknowledgedAt)
	}
	if r.ResolvedAt != nil {
		out.ResolvedAt = stamp(*r.ResolvedAt)
	}
	base := a.opts.Config.AppBaseURL
	links := reportLinksJSON{}
	for _, id := range r.BroadcastIDs {
		b := reportBroadcastJSON{ID: id}
		if snap != nil {
			if agg, ok := snap.Broadcast(id); ok {
				b.Live, b.Key, b.Kind = true, agg.Key, agg.Kind
			}
		}
		// A camera plays only inside its room (docs/93): no standalone link.
		if base != "" && b.Kind != "camera" {
			b.Watch = base + "/#/view/" + id
			if links.Watch == "" && (b.Live || snap == nil) {
				links.Watch = b.Watch
			}
		}
		out.Broadcasts = append(out.Broadcasts, b)
	}
	if r.RoomCode != "" && snap != nil {
		presence := &reportRoomPresenceJSON{}
		if room, ok := snap.Room(r.RoomCode); ok {
			presence.Live, presence.DisplayCode = true, room.DisplayCode
			presence.Present = participantPresent(room.Room.Epoch, room.Participants, r)
			if base != "" && room.DisplayCode != "" {
				links.Room = base + "/#/room/" + room.DisplayCode
			}
		}
		out.Room = presence
	}
	if links.Watch != "" || links.Room != "" {
		out.Links = &links
	}
	for _, e := range entries {
		out.Reports = append(out.Reports, reportEntryJSON{
			ID: e.ID, Category: e.Category, Note: e.Note, TargetKind: e.TargetKind, TargetNickname: e.TargetNickname,
			BroadcastIDs: e.BroadcastIDs, VoiceLive: e.VoiceLive,
			ReporterNickname: e.ReporterNickname, ReporterHash: e.ReporterHash,
			Pod: e.Pod, ReceivedAt: stamp(e.ReceivedAt),
		})
	}
	return out
}

// removable reports whether the room actions apply: a person in a room with a
// participant ID (D15). A stream's owner or a native Mumble user is not
// someone gawk can remove.
func removable(r store.ReportIncident) bool {
	return r.TargetKind == events.ReportTargetPerson && r.RoomCode != "" && r.ParticipantID > 0
}

func participantPresent(epoch uint64, roster []relayscan.RoomParticipant, r store.ReportIncident) bool {
	if r.ParticipantID <= 0 || (epoch != 0 && r.RoomEpoch != 0 && epoch != r.RoomEpoch) {
		return false
	}
	for _, p := range roster {
		if p.ID == r.ParticipantID {
			return true
		}
	}
	return false
}

// reportTargetLive is the leader's liveness verdict (D12, D14): any of the
// target's broadcasts is live, or the person is still in the room in the
// incident's home epoch, or — for a native Mumble user, whom the admin API
// does not list — their room is.
func reportTargetLive(r store.ReportIncident, snap relayscan.Snapshot) bool {
	for _, id := range r.BroadcastIDs {
		if _, ok := snap.Broadcast(id); ok {
			return true
		}
	}
	if r.RoomCode == "" {
		return false
	}
	room, ok := snap.Room(r.RoomCode)
	if !ok {
		return false
	}
	if r.TargetKind == events.ReportTargetVoiceUser {
		return true
	}
	return participantPresent(room.Room.Epoch, room.Participants, r)
}

// snapshot reads the fleet, or nil when it cannot be read: the views render
// without live state rather than failing.
func (a *API) snapshot(ctx context.Context) *relayscan.Snapshot {
	if a.opts.Fleet == nil {
		return nil
	}
	snap, err := a.opts.Fleet.Snapshot(ctx)
	if err != nil {
		return nil
	}
	return &snap
}

func (a *API) reportsStatus(ctx context.Context) reportsStatusJSON {
	out := reportsStatusJSON{HashKey: len(a.opts.Config.ReportHashKey) > 0, Refused: a.reports.refused.Load()}
	route, err := a.opts.Store.ReportRoute(ctx, a.opts.Config.ConfigWebhooks())
	if err != nil {
		a.log.Warn("reading the report webhook route failed", "err", err)
		route = true // unknown is not "no pager": no banner on a database blip
	}
	out.Route = route
	if n, err := a.opts.Store.CountReportIncidents(ctx); err == nil {
		out.Incidents = n
	}
	return out
}

// ------------------------------------------------------------------ handlers

func reportIDParam(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusNotFound, CodeNotFound, "no such report")
		return 0, false
	}
	return id, true
}

// handleListReports is GET /api/v1/reports: incidents, open ones first.
func (a *API) handleListReports(w http.ResponseWriter, r *http.Request) {
	state := r.URL.Query().Get("state")
	switch state {
	case "", store.ReportStateOpen, store.ReportStateAcknowledged, store.ReportStateResolved,
		store.ReportFilterUnresolved, store.ReportFilterAll:
	default:
		writeError(w, http.StatusBadRequest, CodeBadRequest, "state must be open, acknowledged, resolved, unresolved or all")
		return
	}
	limit := 0
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			writeError(w, http.StatusBadRequest, CodeBadRequest, "limit must be a positive integer")
			return
		}
		limit = n
	}
	list, err := a.opts.Store.ListReportIncidents(r.Context(), state, limit)
	if err != nil {
		a.fail(w, r, "list reports", err)
		return
	}
	snap := a.snapshot(r.Context())
	out := reportsPageJSON{Reports: make([]reportIncidentJSON, 0, len(list)), Status: a.reportsStatus(r.Context())}
	for _, inc := range list {
		out.Reports = append(out.Reports, a.renderReport(inc, snap, nil))
	}
	writeJSON(w, http.StatusOK, out)
}

// handleGetReport is GET /api/v1/reports/{id}: the incident with every
// report.
func (a *API) handleGetReport(w http.ResponseWriter, r *http.Request) {
	id, ok := reportIDParam(w, r)
	if !ok {
		return
	}
	inc, err := a.opts.Store.GetReportIncident(r.Context(), id)
	if a.reportStateError(w, r, "read the report", err) {
		return
	}
	a.writeReport(w, r, http.StatusOK, inc)
}

func (a *API) writeReport(w http.ResponseWriter, r *http.Request, status int, inc store.ReportIncident) {
	writeJSON(w, status, a.reportDetail(r.Context(), inc))
}

func (a *API) reportDetail(ctx context.Context, inc store.ReportIncident) reportIncidentJSON {
	entries, err := a.opts.Store.ReportsForIncident(ctx, inc.ID)
	if err != nil {
		a.log.Warn("reading an incident's reports failed", "incidentId", inc.ID, "err", err)
	}
	out := a.renderReport(inc, a.snapshot(ctx), entries)
	if out.Reports == nil {
		out.Reports = []reportEntryJSON{}
	}
	return out
}

// handleAcknowledgeReport is "I'm looking": re-paging stops (D14).
func (a *API) handleAcknowledgeReport(w http.ResponseWriter, r *http.Request) {
	caller, ok := a.caller(w, r)
	if !ok {
		return
	}
	id, ok := reportIDParam(w, r)
	if !ok || !decodeOptional(w, r, &emptyRequest{}) {
		return
	}
	inc, err := a.opts.Store.AcknowledgeReport(r.Context(), id, caller.Actor(), a.now())
	if a.reportStateError(w, r, "acknowledge the report", err) {
		return
	}
	a.log.Info("report incident acknowledged", "incidentId", inc.ID, "actor", caller.Actor())
	a.writeReport(w, r, http.StatusOK, inc)
}

// handleDismissReport resolves an incident as dismissed (D12).
func (a *API) handleDismissReport(w http.ResponseWriter, r *http.Request) {
	caller, ok := a.caller(w, r)
	if !ok {
		return
	}
	id, ok := reportIDParam(w, r)
	var req reportDismissRequest
	if !ok || !decodeOptional(w, r, &req) {
		return
	}
	inc, err := a.opts.Store.DismissReport(r.Context(), id, req.Reason, caller.Actor(), a.now(), a.opts.Config.ConfigWebhooks())
	if errors.Is(err, store.ErrInvalidReportReason) {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "reason must be not_a_violation, duplicate or other")
		return
	}
	if a.reportStateError(w, r, "dismiss the report", err) {
		return
	}
	a.kickDeliveries()
	a.log.Info("report incident dismissed", "incidentId", inc.ID, "actor", caller.Actor(), "reason", req.Reason)
	a.writeReport(w, r, http.StatusOK, inc)
}

func (a *API) reportStateError(w http.ResponseWriter, r *http.Request, what string, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, CodeNotFound, "no such report")
	case errors.Is(err, store.ErrReportNotOpen):
		writeError(w, http.StatusConflict, CodeReportState, "only an open report can be acknowledged")
	case errors.Is(err, store.ErrReportResolved):
		writeError(w, http.StatusConflict, CodeReportState, "the report is already resolved")
	default:
		a.fail(w, r, what, err)
	}
	return true
}

// roomHome finds the pod that is the room's home now — the one whose
// /internal/admin/rooms lists it — with the room's epoch.
func (a *API) roomHome(ctx context.Context, code string) (addr string, room relayscan.RoomAggregate, ok bool, err error) {
	if a.opts.Fleet == nil {
		return "", relayscan.RoomAggregate{}, false, errors.New("relay enumeration is not configured")
	}
	snap, err := a.opts.Fleet.Snapshot(ctx)
	if err != nil {
		return "", relayscan.RoomAggregate{}, false, err
	}
	room, found := snap.Room(code)
	if !found {
		return "", relayscan.RoomAggregate{}, false, nil
	}
	for _, p := range snap.Pods {
		if p.Name == room.Pod && p.Reachable {
			return p.Addr, room, true, nil
		}
	}
	return "", relayscan.RoomAggregate{}, false, nil
}

// removalTarget loads an incident a room action may act on and finds its
// person's home pod. It answers the request itself when it cannot.
func (a *API) removalTarget(w http.ResponseWriter, r *http.Request) (store.ReportIncident, string, bool) {
	id, ok := reportIDParam(w, r)
	if !ok {
		return store.ReportIncident{}, "", false
	}
	inc, err := a.opts.Store.GetReportIncident(r.Context(), id)
	if a.reportStateError(w, r, "read the report", err) {
		return store.ReportIncident{}, "", false
	}
	if !inc.Unresolved() {
		writeError(w, http.StatusConflict, CodeReportState, "the report is already resolved")
		return store.ReportIncident{}, "", false
	}
	if !removable(inc) {
		writeError(w, http.StatusConflict, CodeReportNotRemovable,
			"only a person in a room can be removed; kill or ban their broadcast instead")
		return store.ReportIncident{}, "", false
	}
	if a.opts.Relay == nil {
		writeError(w, http.StatusServiceUnavailable, CodeUnavailable, "the relay fleet is not configured")
		return store.ReportIncident{}, "", false
	}
	addr, room, found, err := a.roomHome(r.Context(), inc.RoomCode)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, CodeUnavailable, "the relay fleet could not be enumerated")
		return store.ReportIncident{}, "", false
	}
	if !found || (room.Room.Epoch != 0 && inc.RoomEpoch != 0 && room.Room.Epoch != inc.RoomEpoch) {
		writeError(w, http.StatusConflict, CodeReportTargetGone,
			"the room has ended or moved to another relay pod since the report, so the person can no longer be named; ban their address another way if they return")
		return store.ReportIncident{}, "", false
	}
	return inc, addr, true
}

// confirmPerson reads the incident's participant from the room's home and
// refuses (409 report_target_gone) unless they still carry the nickname the
// incident recorded. On a relay from before 2026-12-30, a static room
// deleted and created again restarted at home epoch 1 with participant IDs
// from 1, so (code, epoch, ID) alone could name someone else (docs/103
// §10); newer relays give every room start a new epoch, and this stays as
// the second check. Nicknames are unique within a room, so a match is the
// same person. A reported person who renamed is refused too: the safe side,
// and the message says what to do.
func (a *API) confirmPerson(w http.ResponseWriter, r *http.Request, inc store.ReportIncident, podAddr string) (relayscan.RoomParticipantAddress, bool) {
	participant, err := a.opts.Relay.ParticipantAddress(r.Context(), podAddr, inc.RoomCode, inc.ParticipantID, inc.RoomEpoch)
	if err != nil {
		a.relayActionError(w, r, "read the person's address", err)
		return relayscan.RoomParticipantAddress{}, false
	}
	if inc.TargetNickname != "" && store.ReportedNickname(participant.Nickname) != inc.TargetNickname {
		writeError(w, http.StatusConflict, CodeReportTargetGone,
			"someone else now has this person's place in the room, or they changed their nickname; act from the room's current roster instead")
		return relayscan.RoomParticipantAddress{}, false
	}
	return participant, true
}

// relayActionError maps a participant route's answer onto this route's.
func (a *API) relayActionError(w http.ResponseWriter, r *http.Request, what string, err error) {
	switch {
	case errors.Is(err, relayscan.ErrNotFound), errors.Is(err, relayscan.ErrStaleEpoch):
		writeError(w, http.StatusConflict, CodeReportTargetGone,
			"the person has left the room, or it moved to another relay pod since the report")
	default:
		a.log.Warn("a relay room action failed", "what", what, "err", err)
		writeError(w, http.StatusBadGateway, CodeUnavailable, "the room's relay pod did not answer: "+what)
	}
}

// handleRemoveReported removes the reported person from their room, as R97's
// Remove does, and resolves the incident `removed` (D15).
func (a *API) handleRemoveReported(w http.ResponseWriter, r *http.Request) {
	caller, ok := a.caller(w, r)
	if !ok {
		return
	}
	if !decodeOptional(w, r, &emptyRequest{}) {
		return
	}
	inc, podAddr, ok := a.removalTarget(w, r)
	if !ok {
		return
	}
	if _, ok := a.confirmPerson(w, r, inc, podAddr); !ok {
		return
	}
	if err := a.opts.Relay.RemoveParticipant(r.Context(), podAddr, inc.RoomCode, inc.ParticipantID, inc.RoomEpoch); err != nil {
		a.relayActionError(w, r, "remove the person", err)
		return
	}
	a.afterMutation()
	out, err := a.resolveRemoved(r.Context(), inc.ID, events.ReportResolutionRemoved, caller.Actor())
	if err != nil {
		a.log.Error("the person was removed but resolving the report failed", "incidentId", inc.ID, "err", err)
	}
	a.log.Info("reported person removed from their room", "incidentId", inc.ID, "actor", caller.Actor())
	writeJSON(w, http.StatusOK, reportRemoveResultJSON{Report: a.reportDetail(r.Context(), out)})
}

// handleRemoveAndBanReported is Remove and ban (D15): read the person's
// address from the room's home, write the IP Ban — an active one already
// covering it stands — and only then remove them, so a rejoin in between is
// refused. The address goes into the Ban row and nowhere else: its event
// names the target type, never the value.
func (a *API) handleRemoveAndBanReported(w http.ResponseWriter, r *http.Request) {
	caller, ok := a.caller(w, r)
	if !ok {
		return
	}
	var req reportRemoveBanRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "invalid JSON body: "+err.Error())
		return
	}
	reason, ok := requireReason(w, req.Reason)
	if !ok {
		return
	}
	expiresAt, err := parseExpiry(req.ExpiresAt)
	if err != nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest, err.Error())
		return
	}
	inc, podAddr, ok := a.removalTarget(w, r)
	if !ok {
		return
	}
	participant, ok := a.confirmPerson(w, r, inc, podAddr)
	if !ok {
		return
	}
	participantAddr, ok := parsePeerAddr(participant.RemoteIP)
	if !ok {
		writeError(w, http.StatusConflict, CodeReportNoAddress,
			"the relay could not tell this person's address, so there is nothing to ban; Remove them instead")
		return
	}
	banPrefix, err := applyPrefixLength(participantAddr.String(), req.PrefixLength)
	if err != nil {
		writeError(w, http.StatusBadRequest, CodeInvalidTarget, err.Error())
		return
	}
	banRecord, err := moderation.Normalize(moderation.Record{Target: moderation.Target{Type: moderation.TargetIP, Value: banPrefix}})
	if err != nil {
		writeError(w, http.StatusBadRequest, CodeInvalidTarget, "the person's address is not a bannable target")
		return
	}
	ban, err := a.banParticipant(r.Context(), banRecord.Target, reason, expiresAt, caller.Actor(), inc)
	if err != nil {
		a.fail(w, r, "create the ban", err)
		return
	}
	// The ban is in force (or recorded and being projected): now remove.
	// A person who already left is not a failure — the ban stands, and
	// refuses their rejoin (an IP ban refuses room joins with 451).
	if err := a.opts.Relay.RemoveParticipant(r.Context(), podAddr, inc.RoomCode, inc.ParticipantID, inc.RoomEpoch); err != nil &&
		!errors.Is(err, relayscan.ErrNotFound) && !errors.Is(err, relayscan.ErrStaleEpoch) {
		a.relayActionError(w, r, "remove the person (their address is banned)", err)
		return
	}
	a.afterMutation()
	out, err := a.resolveRemoved(r.Context(), inc.ID, events.ReportResolutionRemovedBanned, caller.Actor())
	if err != nil {
		a.log.Error("the person was banned and removed but resolving the report failed", "incidentId", inc.ID, "err", err)
	}
	a.log.Info("reported person banned and removed from their room", "incidentId", inc.ID, "banId", ban.ID, "actor", caller.Actor())
	rendered := renderBan(ban)
	writeJSON(w, http.StatusOK, reportRemoveResultJSON{Report: a.reportDetail(r.Context(), out), Ban: &rendered})
}

// banParticipant writes Remove and ban's IP ban, tolerating an active ban
// that already covers the target (docs/42 §4.7's 409 duplicate_active), and
// records ban.created for a new one. The event's payload names the target's
// TYPE only, so the address is in the bans row and nowhere else (D15).
func (a *API) banParticipant(ctx context.Context, target moderation.Target, reason string, expiresAt *time.Time, actor string, inc store.ReportIncident) (store.Ban, error) {
	if existing, err := a.opts.Store.ActiveBanForTarget(ctx, target); err == nil {
		return existing, nil
	} else if !errors.Is(err, store.ErrNotFound) {
		return store.Ban{}, err
	}
	a.expireLapsed(ctx, target)
	source := ""
	if len(inc.BroadcastIDs) > 0 {
		source = inc.BroadcastIDs[0]
	}
	created, err := a.opts.Store.CreateBan(ctx, store.Ban{
		Target: target, Reason: reason, CreatedAt: a.now(), CreatedBy: actor, ExpiresAt: expiresAt,
		SourceBroadcastID: source,
	})
	if errors.Is(err, store.ErrDuplicateActive) {
		return a.opts.Store.ActiveBanForTarget(ctx, target)
	}
	if err != nil {
		return store.Ban{}, err
	}
	projErr := a.project(ctx, created)
	if projErr != nil {
		a.log.Error("projecting a Remove and ban IP ban to a Ban CR failed; the reconciler retries", "banId", created.ID, "err", projErr)
	}
	enforcement := enforcementState(projErr)
	typeOnly := created
	typeOnly.Target = moderation.Target{Type: moderation.TargetIP}
	a.record(ctx, store.Event{
		Type:        store.EventBanCreated,
		OccurredAt:  a.now(),
		Actor:       actor,
		BroadcastID: created.BroadcastID(),
		Payload: store.BanPayload(typeOnly, reason,
			store.SummarizeWithEnforcement(store.EventBanCreated, moderation.TargetIP, created.BroadcastID(), actor, enforcement),
			enforcement),
	})
	return created, nil
}

func (a *API) resolveRemoved(ctx context.Context, id int64, resolution, actor string) (store.ReportIncident, error) {
	ctx, cancel := postCommit(ctx)
	defer cancel()
	out, err := a.opts.Store.ResolveReport(ctx, id, resolution, "", actor, a.now(), a.opts.Config.ConfigWebhooks())
	if err != nil {
		if cur, gerr := a.opts.Store.GetReportIncident(ctx, id); gerr == nil {
			return cur, err
		}
		return store.ReportIncident{}, err
	}
	a.kickDeliveries()
	return out, nil
}

// resolveReportsForBroadcast resolves every unresolved incident naming the
// broadcast after an operator's kill or ban of it, from anywhere in the
// portal (D12). Post-commit work, like resolveFlagsForKill.
func (a *API) resolveReportsForBroadcast(ctx context.Context, broadcastID, resolution, actor string) {
	ctx, cancel := postCommit(ctx)
	defer cancel()
	done, err := a.opts.Store.ResolveReportsForBroadcast(ctx, broadcastID, resolution, actor, a.now(), a.opts.Config.ConfigWebhooks())
	if err != nil {
		a.log.Warn("resolving report incidents after a kill or ban failed", "err", err)
		return
	}
	if len(done) > 0 {
		a.kickDeliveries()
	}
}

// ------------------------------------------------------------- leader work

// RunReports is the leader's R100 work: every ReportTickInterval, pull every
// pod's report queue and sweep the open incidents. Started only from the
// leadership callback; every write is conditional in SQL or keyed by the
// record's (pod, boot, seq), so an overlapping handover stores each report
// once and sends one reminder, not two (D9).
func (a *API) RunReports(ctx context.Context) {
	t := time.NewTicker(ReportTickInterval)
	defer t.Stop()
	for {
		a.ReportsTick(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// ReportsTick is one pull and one sweep. Exported as the seam the lifecycle
// tests drive with a fake clock.
func (a *API) ReportsTick(ctx context.Context) {
	var snap *relayscan.Snapshot
	if a.opts.Fleet != nil {
		if s, err := a.opts.Fleet.Snapshot(ctx); err == nil {
			snap = &s
		} else if ctx.Err() == nil {
			a.log.Warn("report pull: the relay fleet could not be enumerated", "err", err)
		}
	}
	paged := false
	if snap != nil {
		paged = a.pullReports(ctx, *snap)
	}
	if a.sweepReports(ctx, snap) || paged {
		a.kickDeliveries()
	}
}

func (a *API) countReport(outcome string) {
	if a.opts.OnReport != nil {
		a.opts.OnReport(outcome)
	}
}

// pullReports reads every reachable pod's queue from its cursor (D8, D9). A
// pod without the route (no -reports, or older) answers 404, which is "no
// reports here". It reports whether any incident opened.
func (a *API) pullReports(ctx context.Context, snap relayscan.Snapshot) bool {
	if a.opts.Relay == nil {
		return false
	}
	cursors, err := a.opts.Store.ReportCursors(ctx)
	if err != nil {
		if ctx.Err() == nil {
			a.log.Warn("report pull: reading the cursors failed", "err", err)
		}
		return false
	}
	opened := false
	for _, pod := range snap.Pods {
		if !pod.Reachable || pod.Name == "" {
			continue
		}
		if a.pullPod(ctx, pod, cursors[pod.Name]) {
			opened = true
		}
	}
	return opened
}

func (a *API) pullPod(ctx context.Context, pod relayscan.Pod, cur store.ReportCursor) bool {
	opened := false
	key := a.opts.Config.ReportHashKey
	for range maxReportPagesPerPod {
		page, err := a.opts.Relay.Reports(ctx, pod.Addr, cur.Seq, cur.Boot)
		if errors.Is(err, relayscan.ErrNotFound) {
			return opened
		}
		if err != nil {
			if ctx.Err() == nil {
				a.log.Debug("report pull: a pod's queue could not be read", "pod", pod.Name, "err", err)
			}
			return opened
		}
		if page.Pod != "" && page.Pod != pod.Name {
			a.log.Debug("report pull: a pod answered under another name; skipped this tick", "pod", pod.Name)
			return opened
		}
		if len(key) == 0 {
			a.refuseReports(pod.Name, page)
			return opened
		}
		if page.Boot != cur.Boot {
			// A new boot restarts the pod's sequence (D9): from here on,
			// the cursor is the new boot's.
			cur = store.ReportCursor{Boot: page.Boot}
		}
		for _, rec := range page.Reports {
			// The address is hashed and dropped HERE, before anything else
			// sees the record (D10).
			hashed := store.HashReporter(key, rec.ReporterAddr)
			rec.ReporterAddr = ""
			in, err := store.NewReportIngest(pod.Name, page.Boot, rec, hashed)
			if err != nil {
				a.countReport(ReportOutcomeInvalid)
				a.log.Warn("report pull: skipped a record this build cannot store", "pod", pod.Name, "seq", rec.Seq, "err", err)
				if err := a.opts.Store.SetReportCursor(ctx, pod.Name, page.Boot, rec.Seq, a.now()); err != nil {
					a.log.Warn("report pull: moving the cursor failed", "pod", pod.Name, "err", err)
					return opened
				}
				cur.Seq = rec.Seq
				continue
			}
			inc, status, err := a.opts.Store.IngestReport(ctx, in, a.now(), a.opts.Config.ConfigWebhooks())
			if err != nil {
				if ctx.Err() == nil {
					a.log.Warn("report pull: storing a report failed; retried next tick", "pod", pod.Name, "seq", rec.Seq, "err", err)
				}
				return opened
			}
			cur.Seq = rec.Seq
			switch status {
			case store.IngestOpened:
				opened = true
				a.countReport(ReportOutcomeOpened)
				a.log.Info("report incident opened", "incidentId", inc.ID, "targetKind", inc.TargetKind, "category", in.Category)
			case store.IngestJoined:
				a.countReport(ReportOutcomeJoined)
				a.log.Info("report joined an incident", "incidentId", inc.ID, "count", inc.Count, "category", in.Category)
			case store.IngestDuplicate:
				a.countReport(ReportOutcomeDuplicate)
			}
		}
		if len(page.Reports) == 0 && page.Boot != "" {
			// Nothing queued, but the boot may be new: remember it.
			if err := a.opts.Store.SetReportCursor(ctx, pod.Name, page.Boot, cur.Seq, a.now()); err != nil {
				a.log.Warn("report pull: moving the cursor failed", "pod", pod.Name, "err", err)
			}
		}
		if !page.More {
			return opened
		}
	}
	return opened
}

// refuseReports counts what a queue holds that this portal cannot store for
// want of a hash key (D10), once per record: the records stay on the relay,
// and a key set later picks them up within the queue's 24 h.
func (a *API) refuseReports(pod string, page relayscan.ReportsResponse) {
	a.reports.mu.Lock()
	defer a.reports.mu.Unlock()
	if a.reports.refusedSeen == nil {
		a.reports.refusedSeen = map[string]store.ReportCursor{}
	}
	seen := a.reports.refusedSeen[pod]
	if seen.Boot != page.Boot {
		seen = store.ReportCursor{Boot: page.Boot}
	}
	n := 0
	for _, rec := range page.Reports {
		if rec.Seq > seen.Seq {
			n++
			seen.Seq = rec.Seq
			a.countReport(ReportOutcomeRefused)
		}
	}
	a.reports.refusedSeen[pod] = seen
	if n > 0 {
		a.reports.refused.Add(int64(n))
		if a.reports.warned.CompareAndSwap(false, true) {
			a.log.Warn("reports are arriving and are refused: set -report-hash-key (docs/103 D10)", "pod", pod, "refused", n)
		}
	}
}

// sweepReports updates each open incident's liveness and re-pages the ones
// due (D12, D14). Liveness is judged only on a COMPLETE scan: a target on a
// pod that did not answer is unknown, not gone, and calling it gone would
// silence a page. It reports whether anything paged.
func (a *API) sweepReports(ctx context.Context, snap *relayscan.Snapshot) bool {
	list, err := a.opts.Store.UnresolvedReportIncidents(ctx)
	if err != nil {
		if ctx.Err() == nil {
			a.log.Warn("report sweep: listing incidents failed", "err", err)
		}
		return false
	}
	complete := snap != nil && snap.PodsResolved > 0 && snap.PodsAnswered == snap.PodsResolved
	now := a.now()
	paged := false
	for _, inc := range list {
		if complete {
			live := reportTargetLive(inc, *snap)
			if live != inc.TargetLive {
				if err := a.opts.Store.SetReportLiveness(ctx, inc.ID, live, now); err != nil {
					a.log.Warn("report sweep: recording liveness failed", "incidentId", inc.ID, "err", err)
					continue
				}
				inc.TargetLive = live
			}
		}
		if inc.State != store.ReportStateOpen || !inc.TargetLive {
			continue
		}
		if _, ok, err := a.opts.Store.RemindReport(ctx, inc.ID, a.opts.Config.ReportRepage, now, a.opts.Config.ConfigWebhooks()); err != nil {
			a.log.Warn("report sweep: a reminder failed", "incidentId", inc.ID, "err", err)
		} else if ok {
			paged = true
			a.log.Info("report incident re-paged", "incidentId", inc.ID)
		}
	}
	return paged
}
