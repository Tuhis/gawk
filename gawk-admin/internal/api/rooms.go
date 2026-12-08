package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/Tuhis/gawk/gawk-admin/internal/kube"
	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

func metaTime(t time.Time) *metav1.Time {
	m := metav1.NewTime(t)
	return &m
}

// Rooms is the Room CR surface the room routes need (R42, docs/44 D20).
// Implemented by *kube.RoomClient; nil in Options means rooms are OFF and none
// of the routes exist.
//
// Every write goes straight to the API server: unlike bans there is no
// Postgres row ahead of the CR, so a mutation either landed fleet-wide (every
// relay pod's informer sees the CR) or failed outright — there is no 202 here.
type Rooms interface {
	List(ctx context.Context) ([]kube.RoomObject, error)
	CreateStatic(ctx context.Context, req kube.StaticRoom) (secret string, err error)
	RotateSecret(ctx context.Context, name string) (secret string, err error)
	// DeleteExisting deletes the room when check (nil: always) admits the
	// object as read, bound to that object (docs/62 D4).
	DeleteExisting(ctx context.Context, name string, check func(kube.RoomObject) error) (kube.RoomObject, error)
	// SetScreening sets spec.screening ("" or rooms.ScreeningExempt, docs/71
	// D11) when check admits the object as read, bound to that object, and
	// returns the room before and after.
	SetScreening(ctx context.Context, name, value string, check func(kube.RoomObject) error) (before, after kube.RoomObject, err error)
	// SetWall sets a PoP's wall room's broadcast cap and title (R74); it
	// writes only a room whose spec.pop is pop, else ErrRoomNotFound.
	SetWall(ctx context.Context, name, pop string, maxBroadcasts int, displayName string) (kube.RoomObject, error)
	// SetMumble replaces spec.integrations.mumble (nil removes it, R79,
	// docs/80 D13) when check admits the object as read, bound to that
	// object, and returns the room before and after.
	SetMumble(ctx context.Context, name string, m *rooms.MumbleIntegration, check func(kube.RoomObject) error) (before, after kube.RoomObject, err error)
	// SetCameras sets spec.cameras (R89, docs/93 D25) when check admits the
	// object as read, bound to that object, and returns the room before and
	// after.
	SetCameras(ctx context.Context, name string, on bool, check func(kube.RoomObject) error) (before, after kube.RoomObject, err error)
}

// Room error codes, in the {"error":{"code","message"}} envelope.
const (
	// CodeRoomExists: a room with that code already exists (409).
	CodeRoomExists = "room_exists"
	// CodeRoomNotStatic: secret rotation on a dynamic room (409).
	CodeRoomNotStatic = "room_not_static"
	// CodeRoomNotDynamic: "end" on a static room, which never ends (409).
	CodeRoomNotDynamic = "room_not_dynamic"
	// CodeRoomNotOwned: a caller holding rooms-manager but not operator asked
	// to delete a room it did not create (403, docs/62 D3).
	CodeRoomNotOwned = "room_not_owned"
)

// errRoomNotOwned is deleteRoom's refusal from inside the guarded delete.
var errRoomNotOwned = errors.New("api: room not created by this caller")

// maxRoomBroadcastsCap bounds the per-room override: the fleet's own
// -max-room-broadcasts defaults to 4 (docs/44 §4.10) and a room asking for a
// thousand tiles is a typo, not an intent.
const maxRoomBroadcastsCap = 64

type createRoomRequest struct {
	Code          string `json:"code"`
	DisplayName   string `json:"displayName,omitempty"`
	MaxBroadcasts int    `json:"maxBroadcasts,omitempty"`
	// WithAttachSecret mints an attach secret (docs/44 D8), returned ONCE in
	// the 201 body and never readable again.
	WithAttachSecret bool `json:"withAttachSecret,omitempty"`
	// Mumble gives the room voice on an existing Mumble channel (R79,
	// docs/80 D14); absent or null means no voice. A static room never asks
	// for a temporary channel.
	Mumble *rooms.MumbleIntegration `json:"mumble,omitempty"`
	// Cameras creates the room with cameras (R89, docs/93 D25): spec.cameras
	// in its CR. Absent or false is a room without them. A relay that does
	// not run -room-cameras ignores the setting.
	Cameras bool `json:"cameras,omitempty"`
}

// roomCamerasRequest is PUT /api/v1/rooms/{name}/cameras: the room's camera
// setting. Required, so a body that forgot it cannot switch cameras off.
type roomCamerasRequest struct {
	Cameras *bool `json:"cameras"`
}

// roomVoiceRequest is PUT /api/v1/rooms/{name}/voice: the room's whole voice
// mapping. Absent or null removes it — the body replaces, it does not merge.
type roomVoiceRequest struct {
	Mumble *rooms.MumbleIntegration `json:"mumble"`
}

type roomJSON struct {
	// Name is the CR name — the normalized code. Raw and joinable, like a
	// broadcast ID on /broadcasts: portal-only (docs/44 D16, docs/42 D8).
	Name string `json:"name"`
	Kind string `json:"kind"`
	// Code is the display form: the slug as configured, or the upper-cased
	// dynamic code.
	Code          string `json:"code"`
	DisplayName   string `json:"displayName,omitempty"`
	MaxBroadcasts int    `json:"maxBroadcasts,omitempty"`
	// Live is true when a reachable relay pod is home for the room, which is
	// what makes the roster and the attachment state below known (R49,
	// docs/50 D3). False means "unknown", not "empty" — unless
	// HomeUnreachable is absent on a homed row: the holder answered and the
	// room is not live.
	Live bool `json:"live"`
	// Links carries the join link, omitted without -app-base-url.
	Links *roomLinksJSON `json:"links,omitempty"`
	// Counts replaces R42's integer `attachments` (docs/50 D4).
	Counts roomCountsJSON `json:"counts"`
	// Attachments and Participants are the DETAIL projection
	// (GET /rooms/{name}); a list row omits both. Pointers so a detail with
	// nobody in it says `[]` while a list row says nothing.
	Attachments  *[]roomAttachmentJSON  `json:"attachments,omitempty"`
	Participants *[]roomParticipantJSON `json:"participants,omitempty"`
	// HomeHolder is the pod holding the room's lease; empty when no pod has
	// homed the room yet (a static room nobody has joined).
	HomeHolder string `json:"homeHolder,omitempty"`
	// HomeUnreachable is true when the room has a HomeHolder but gawk-admin
	// has no answer from that pod about its rooms (enumeration failed, the
	// pod was not scanned or not reachable, or its rooms scrape failed).
	// Absent with Live false and a HomeHolder, the holder answered and the
	// room is genuinely not live — a voice-only room (docs/80 D12). Absent
	// without a HomeHolder and on live rows (docs/50 D3).
	HomeUnreachable bool `json:"homeUnreachable,omitempty"`
	// Key is the fleet's HMAC'd handle (status.key) — the one form the
	// portal's `?key=` filter and a webhook agree on. Empty until homed.
	Key        string `json:"key,omitempty"`
	CreatedAt  string `json:"createdAt,omitempty"`
	EmptySince string `json:"emptySince,omitempty"`
	// HasAttachSecret says whether a static room is gated. The secret itself
	// has no field here: there is nowhere to put one (§4.7's rule for
	// webhook secrets, applied again).
	HasAttachSecret bool `json:"hasAttachSecret"`
	// Managed is true for a room the portal created; a `kubectl apply`'d one
	// is shown, deletable by an explicit request, but marked as not ours.
	Managed bool `json:"managed"`
	// Screening is the CR's spec.screening (R40, docs/71 D11): "exempt", or
	// absent for a screened room. It reports what the CR says; a value the
	// room's shape does not allow is screened anyway.
	Screening string `json:"screening,omitempty"`
	// Mumble is the CR's spec.integrations.mumble (R79, docs/80 D13): the
	// room's voice channel, absent for a room without voice. Like Screening
	// it reports what the CR says; a relay with no bridge ignores it.
	Mumble *rooms.MumbleIntegration `json:"mumble,omitempty"`
	// Cameras is the CR's spec.cameras (R89, docs/93 D25): true for a room
	// created with cameras, absent otherwise. Like Screening and Mumble it
	// reports what the CR says; a relay without -room-cameras ignores it.
	Cameras bool `json:"cameras,omitempty"`
	// AskToJoin is true while the room asks before people join (R97,
	// docs/100 D1, D26): from the CR's spec and a keeper's override still
	// valid against it, or, on a live row, what the home pod applies. The
	// portal shows it and never switches it (docs/100 §7).
	AskToJoin bool `json:"askToJoin,omitempty"`
}

type roomLinksJSON struct {
	// Join is <appBaseUrl>/#/room/<displayCode>.
	Join string `json:"join"`
}

// roomCountsJSON sums a room. Participants, Streaming and Watching are 0 when
// the room is not live: nobody is known to be there.
type roomCountsJSON struct {
	Participants int `json:"participants"`
	// Streaming counts participants with a broadcast attached; Watching the
	// rest. They sum to Participants.
	Streaming   int `json:"streaming"`
	Watching    int `json:"watching"`
	Attachments int `json:"attachments"`
	// Knocks counts the people waiting to be let into a room that asks
	// (R97); 0 when the room is not live. Never who they are.
	Knocks int `json:"knocks,omitempty"`
}

// roomAttachmentJSON is one attached broadcast. Live and Viewers are absent
// when the room is not live: the CR says what is attached, never whether it
// is streaming.
type roomAttachmentJSON struct {
	// BroadcastID is raw and joinable (docs/50 D5).
	BroadcastID string               `json:"broadcastId"`
	Label       string               `json:"label,omitempty"`
	Live        *bool                `json:"live,omitempty"`
	Viewers     *int                 `json:"viewers,omitempty"`
	AttachedAt  string               `json:"attachedAt,omitempty"`
	Links       *attachmentLinksJSON `json:"links,omitempty"`
}

type attachmentLinksJSON struct {
	// Watch is <appBaseUrl>/#/view/<broadcastId>.
	Watch string `json:"watch"`
}

// roomParticipantJSON is one person in a live room, as its home pod sees it.
type roomParticipantJSON struct {
	ID       int    `json:"id"`
	Nickname string `json:"nickname"`
	// ClientKind is web-viewer, web-broadcaster or native — the R51 events'
	// vocabulary.
	ClientKind string `json:"clientKind"`
	Streaming  bool   `json:"streaming"`
	// Speaking is reserved for a voice bridge; false today.
	Speaking bool `json:"speaking"`
	// Identity is reserved for an authenticated identity; empty today.
	Identity string `json:"identity,omitempty"`
}

// roomWithSecretJSON is the 201 (create) and 200 (rotate) body: the room plus
// the ONE-TIME secret. This is the only shape that ever carries it.
type roomWithSecretJSON struct {
	Room         roomJSON `json:"room"`
	AttachSecret string   `json:"attachSecret,omitempty"`
}

func renderRoom(obj kube.RoomObject) roomJSON {
	r := obj.Room
	out := roomJSON{
		Name:            obj.Name,
		Kind:            r.Spec.Kind,
		Code:            rooms.DisplayCode(&r),
		DisplayName:     r.Spec.DisplayName,
		MaxBroadcasts:   r.Spec.MaxBroadcasts,
		Counts:          roomCountsJSON{Attachments: len(r.Status.Attachments)},
		Key:             r.Status.Key,
		HasAttachSecret: r.Spec.AttachSecretRef != nil,
		Managed:         obj.Managed,
		Screening:       r.Spec.Screening,
		Cameras:         r.Spec.Cameras,
		AskToJoin:       r.AskToJoinOn(),
	}
	if m := r.Spec.Integrations.Mumble; m != nil {
		cp := *m
		out.Mumble = &cp
	}
	if r.Status.Lease != nil {
		out.HomeHolder = r.Status.Lease.Holder
	}
	if r.Status.CreatedAt != nil {
		out.CreatedAt = r.Status.CreatedAt.UTC().Format(time.RFC3339)
	} else if !r.CreationTimestamp.IsZero() {
		out.CreatedAt = r.CreationTimestamp.UTC().Format(time.RFC3339)
	}
	if r.Status.EmptySince != nil {
		out.EmptySince = r.Status.EmptySince.UTC().Format(time.RFC3339)
	}
	return out
}

// handleListRooms lists both kinds — the CR list merged with the fleet scan
// (roomview.go) — static first, then newest first, as summaries with counts.
//
// A CR that could not be decoded is reported by name with its kind blank
// rather than dropped: an operator who cannot see a stuck object cannot fix
// it, and the delete route works by name alone.
func (a *API) handleListRooms(w http.ResponseWriter, r *http.Request) {
	list, err := a.opts.Rooms.List(r.Context())
	if err != nil {
		a.failRoom(w, r, "list rooms", err)
		return
	}
	writeJSON(w, http.StatusOK, roomsPageJSON{Rooms: a.mergeRooms(list, a.liveRooms(r.Context()), false)})
}

// handleGetRoom is one room in full: the summary plus its attachments and
// roster (R49, docs/50 D4). {name} accepts any spelling of the code.
func (a *API) handleGetRoom(w http.ResponseWriter, r *http.Request) {
	name, ok := roomName(w, r)
	if !ok {
		return
	}
	list, err := a.opts.Rooms.List(r.Context())
	if err != nil {
		a.failRoom(w, r, "look up the room", err)
		return
	}
	// The merge runs over the one CR it needs, not the whole list; the scan
	// is filtered the same way, so a scan-only room is still found.
	var mine []kube.RoomObject
	for _, obj := range list {
		if obj.Name == name {
			mine = append(mine, obj)
		}
	}
	live := a.liveRooms(r.Context()).only(name)
	rows := a.mergeRooms(mine, live, true)
	if len(rows) == 0 {
		writeError(w, http.StatusNotFound, CodeNotFound, "no such room")
		return
	}
	writeJSON(w, http.StatusOK, rows[0])
}

// handleCreateRoom creates a static room (docs/44 D2, D4).
//
// A slug with the DYNAMIC-code shape — exactly six characters of the broadcast
// alphabet — is refused even though the relay would resolve it by name: the
// join box accepts six characters and resolves rooms first, so such a slug
// would be reachable by a typed code, which is precisely what "static rooms
// are link-only" (D2) rules out. It is a 400 the operator can fix by adding a
// character.
func (a *API) handleCreateRoom(w http.ResponseWriter, r *http.Request) {
	id, ok := a.caller(w, r)
	if !ok {
		return
	}
	var req createRoomRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "invalid JSON body: "+err.Error())
		return
	}
	code, err := rooms.NormalizeCode(req.Code)
	if err != nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest,
			fmt.Sprintf("code must be %d-%d characters of [A-Za-z0-9-], not starting or ending with '-'",
				rooms.MinCodeLen, rooms.MaxCodeLen))
		return
	}
	if rooms.IsDynamicShape(code) {
		writeError(w, http.StatusBadRequest, CodeBadRequest,
			"a static room code must not look like a six-character dynamic code: the join box would resolve it as one (docs/44 D2)")
		return
	}
	if req.MaxBroadcasts < 0 || req.MaxBroadcasts > maxRoomBroadcastsCap {
		writeError(w, http.StatusBadRequest, CodeBadRequest,
			fmt.Sprintf("maxBroadcasts must be 0 (the fleet default) or 1..%d", maxRoomBroadcastsCap))
		return
	}
	displayName := strings.TrimSpace(req.DisplayName)
	if len(displayName) > 128 {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "displayName must be at most 128 characters")
		return
	}
	if msg := staticMumbleError(req.Mumble); msg != "" {
		writeError(w, http.StatusBadRequest, CodeBadRequest, msg)
		return
	}

	secret, err := a.opts.Rooms.CreateStatic(r.Context(), kube.StaticRoom{
		Code:             strings.TrimSpace(req.Code),
		DisplayName:      displayName,
		MaxBroadcasts:    req.MaxBroadcasts,
		WithAttachSecret: req.WithAttachSecret,
		Mumble:           req.Mumble,
		Cameras:          req.Cameras,
		// Every portal room records its creator (docs/62 D2); a
		// rooms-manager caller may later delete exactly these.
		CreatedBy: id.Subject,
	})
	if err != nil {
		a.failRoom(w, r, "create the room", err)
		return
	}
	created := kube.RoomObject{Name: code, Managed: true, CreatedBy: id.Subject}
	created.Room.Spec = rooms.RoomSpec{
		Kind: rooms.KindStatic, DisplayCode: strings.TrimSpace(req.Code),
		DisplayName: displayName, MaxBroadcasts: req.MaxBroadcasts,
		Integrations: rooms.Integrations{Mumble: req.Mumble},
		Cameras:      req.Cameras,
	}
	if secret != "" {
		created.Room.Spec.AttachSecretRef = &rooms.SecretKeyRef{Name: kube.RoomSecretName(code), Key: kube.RoomSecretKey}
	}
	created.Room.Status.CreatedAt = metaTime(a.now())

	a.recordRoom(r.Context(), store.EventRoomCreated, id.Actor(), created)
	a.kick()
	// The code is a joinable secret (docs/44 D16); no key exists until a pod
	// homes the room, so the log names nothing but the kind.
	a.log.Info("static room created", "actor", id.Actor(), "withAttachSecret", secret != "", "voice", req.Mumble != nil,
		"cameras", req.Cameras)
	room := renderRoom(created)
	room.Links = a.roomLinks(room.Code)
	writeJSON(w, http.StatusCreated, roomWithSecretJSON{Room: room, AttachSecret: secret})
}

// staticMumbleError validates a static room's voice mapping (docs/80 D13,
// D14) and returns the 400's message, or "" when it is acceptable. Nil is no
// voice. A static room names an existing channel: a temporary one is what a
// dynamic room's creator gets, and the relay would never create it here.
func staticMumbleError(m *rooms.MumbleIntegration) string {
	if m == nil {
		return ""
	}
	if m.Temporary {
		return "a static room's voice uses an existing Mumble channel: temporary channels are for dynamic rooms (docs/80 D13)"
	}
	if err := rooms.ValidateMumble(m); err != nil {
		return fmt.Sprintf("mumble.channel must be a \"/\"-separated channel path of at most %d bytes with no control characters (empty is the root channel)",
			rooms.MaxMumbleChannelLen)
	}
	return ""
}

// errVoiceNotStatic is handleSetRoomVoice's refusal from inside the write.
var errVoiceNotStatic = errors.New("api: voice is set here on a static room only")

// handleSetRoomVoice replaces a static room's voice mapping (R79, docs/80
// D14: the operator's room form). A dynamic room is refused: its voice is a
// temporary channel its creator asked for, and the room ends with it.
//
// No event is recorded: the R51 catalogue has no type for a voice change yet,
// and an event type is a gawk-server/events change. The log line is the trail.
func (a *API) handleSetRoomVoice(w http.ResponseWriter, r *http.Request) {
	id, ok := a.caller(w, r)
	if !ok {
		return
	}
	name, ok := roomName(w, r)
	if !ok {
		return
	}
	var req roomVoiceRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "invalid JSON body: "+err.Error())
		return
	}
	if msg := staticMumbleError(req.Mumble); msg != "" {
		writeError(w, http.StatusBadRequest, CodeBadRequest, msg)
		return
	}
	// The kind is checked inside the write, on the object it changes.
	check := func(obj kube.RoomObject) error {
		if obj.Err != nil || obj.Room.Spec.Kind != rooms.KindStatic {
			return errVoiceNotStatic
		}
		return nil
	}
	_, after, err := a.opts.Rooms.SetMumble(r.Context(), name, req.Mumble, check)
	if errors.Is(err, errVoiceNotStatic) {
		writeError(w, http.StatusConflict, CodeRoomNotStatic,
			"only a static room's voice channel is set here; a dynamic room's is the temporary one its creator asked for (docs/80 D14)")
		return
	}
	if err != nil {
		a.failRoom(w, r, "set the room's voice channel", err)
		return
	}
	a.log.Info("room voice set", "actor", id.Actor(), "roomKey", after.Room.Status.Key, "voice", req.Mumble != nil)
	live := a.liveRooms(r.Context()).only(name)
	rows := a.mergeRooms([]kube.RoomObject{after}, live, false)
	writeJSON(w, http.StatusOK, rows[0])
}

// Refusals of handleSetRoomCameras from inside the write.
var (
	errCamerasNotStatic = errors.New("api: cameras are set here on a static room only")
	errCamerasOnWall    = errors.New("api: a party wall has no cameras")
)

// handleSetRoomCameras switches a static room's cameras on or off (R89,
// docs/93 D25, OD22: the operator's room form, beside the voice mapping). A
// dynamic room is refused: its setting was its creator's choice and is fixed
// for the room's life. So is a party wall: nobody holds its attach grant, so
// nobody could send a camera there (D24).
//
// The relay acts on the CR change at once. Switching cameras off ends every
// camera in the room and every camera viewer session (§5.2 step 0); switching
// them on starts nobody's camera.
//
// No event is recorded, for the reason handleSetRoomVoice gives: the
// catalogue has no type for it. The log line is the trail.
func (a *API) handleSetRoomCameras(w http.ResponseWriter, r *http.Request) {
	id, ok := a.caller(w, r)
	if !ok {
		return
	}
	name, ok := roomName(w, r)
	if !ok {
		return
	}
	var req roomCamerasRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "invalid JSON body: "+err.Error())
		return
	}
	if req.Cameras == nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "cameras is required: true or false")
		return
	}
	// The kind is checked inside the write, on the object it changes.
	check := func(obj kube.RoomObject) error {
		switch {
		case obj.Err != nil || obj.Room.Spec.Kind != rooms.KindStatic:
			return errCamerasNotStatic
		case obj.Room.Spec.Pop != "" && *req.Cameras:
			return errCamerasOnWall
		}
		return nil
	}
	before, after, err := a.opts.Rooms.SetCameras(r.Context(), name, *req.Cameras, check)
	switch {
	case errors.Is(err, errCamerasNotStatic):
		writeError(w, http.StatusConflict, CodeRoomNotStatic,
			"only a static room's cameras are switched here; a dynamic room's setting is fixed when it is created (docs/93 D25)")
		return
	case errors.Is(err, errCamerasOnWall):
		writeError(w, http.StatusBadRequest, CodeBadRequest,
			"a party wall cannot have cameras: a camera needs the room's attach grant, and a wall gives none (docs/93 D24)")
		return
	case err != nil:
		a.failRoom(w, r, "set the room's cameras", err)
		return
	}
	a.log.Info("room cameras set", "actor", id.Actor(), "roomKey", after.Room.Status.Key,
		"cameras", after.Room.Spec.Cameras, "was", before.Room.Spec.Cameras)
	live := a.liveRooms(r.Context()).only(name)
	rows := a.mergeRooms([]kube.RoomObject{after}, live, false)
	writeJSON(w, http.StatusOK, rows[0])
}

// handleRotateRoomSecret mints a fresh attach secret for a static room and
// returns it once.
func (a *API) handleRotateRoomSecret(w http.ResponseWriter, r *http.Request) {
	id, ok := a.caller(w, r)
	if !ok {
		return
	}
	name, ok := roomName(w, r)
	if !ok {
		return
	}
	secret, err := a.opts.Rooms.RotateSecret(r.Context(), name)
	if err != nil {
		a.failRoom(w, r, "rotate the attach secret", err)
		return
	}
	obj, err := a.lookupRoom(r.Context(), name)
	if err != nil {
		// Rotated, but the read-back failed: the secret is still the answer.
		a.log.Warn("re-reading a room after rotating its secret failed", "err", err)
		obj = kube.RoomObject{Name: name, Managed: true}
		obj.Room.Spec = rooms.RoomSpec{Kind: rooms.KindStatic,
			AttachSecretRef: &rooms.SecretKeyRef{Name: kube.RoomSecretName(name), Key: kube.RoomSecretKey}}
	}
	a.recordRoom(r.Context(), store.EventRoomSecretRotated, id.Actor(), obj)
	a.log.Info("room attach secret rotated", "actor", id.Actor(), "roomKey", obj.Room.Status.Key)
	room := renderRoom(obj)
	room.Links = a.roomLinks(room.Code)
	writeJSON(w, http.StatusOK, roomWithSecretJSON{Room: room, AttachSecret: secret})
}

// handleDeleteRoom deletes a room of either kind. For a dynamic room this is
// "end room" (docs/44 D20): the CR deletion is what every relay pod's informer
// acts on, closing the sessions with 4007. handleEndRoom is the same action
// restricted to dynamic rooms, for a client that means "end" and would rather
// be told than delete a static room by mistake.
func (a *API) handleDeleteRoom(w http.ResponseWriter, r *http.Request) {
	a.deleteRoom(w, r, false)
}

func (a *API) handleEndRoom(w http.ResponseWriter, r *http.Request) {
	a.deleteRoom(w, r, true)
}

func (a *API) deleteRoom(w http.ResponseWriter, r *http.Request, dynamicOnly bool) {
	id, ok := a.caller(w, r)
	if !ok {
		return
	}
	name, ok := roomName(w, r)
	if !ok {
		return
	}
	// A caller admitted by rooms-manager alone deletes only the static rooms
	// it created (docs/62 D3); an operator deletes anything.
	ownOnly := !id.HasRole(a.opts.Config.OperatorRole)
	// Both rules run inside the delete, on the object it removes (D4).
	check := func(obj kube.RoomObject) error {
		if ownOnly && (obj.Err != nil || obj.Room.Spec.Kind != rooms.KindStatic || obj.CreatedBy == "" || obj.CreatedBy != id.Subject) {
			return errRoomNotOwned
		}
		if dynamicOnly && obj.Err == nil && obj.Room.Spec.Kind != rooms.KindDynamic {
			return kube.ErrRoomNotDynamic
		}
		return nil
	}
	// The event is recorded BEFORE the CR goes, so the reconciler's room
	// sweep — which sees the deletion on its next pass — finds the operator's
	// record and does not add a "system" one (store.RoomEndedSince).
	obj, err := a.opts.Rooms.DeleteExisting(r.Context(), name, check)
	if errors.Is(err, errRoomNotOwned) {
		writeError(w, http.StatusForbidden, CodeRoomNotOwned,
			"this account may delete only the static rooms it created (docs/62 D3)")
		return
	}
	if err != nil {
		a.failRoom(w, r, "delete the room", err)
		return
	}
	a.recordRoom(r.Context(), store.EventRoomEnded, id.Actor(), obj)
	a.kick()
	a.log.Info("room ended", "actor", id.Actor(), "kind", obj.Room.Spec.Kind, "roomKey", obj.Room.Status.Key)
	w.WriteHeader(http.StatusNoContent)
}

// lookupRoom finds one room in the list. The Rooms seam has no Get on purpose:
// one read path, and the list is small.
func (a *API) lookupRoom(ctx context.Context, name string) (kube.RoomObject, error) {
	list, err := a.opts.Rooms.List(ctx)
	if err != nil {
		return kube.RoomObject{}, err
	}
	for _, obj := range list {
		if obj.Name == name {
			return obj, nil
		}
	}
	return kube.RoomObject{}, kube.ErrRoomNotFound
}

// roomName reads and normalizes the path's room code; a malformed one is a
// 404, since no such CR can exist.
func roomName(w http.ResponseWriter, r *http.Request) (string, bool) {
	name, err := rooms.NormalizeCode(r.PathValue("name"))
	if err != nil {
		writeError(w, http.StatusNotFound, CodeNotFound, "no such room")
		return "", false
	}
	return name, true
}

// failRoom maps the kube sentinels onto their statuses; anything else is the
// generic exit (503 only when Postgres is the problem, which here it never is
// — a Kubernetes API failure is a 500 with the log line).
func (a *API) failRoom(w http.ResponseWriter, r *http.Request, what string, err error) {
	switch {
	case errors.Is(err, kube.ErrRoomNotFound):
		writeError(w, http.StatusNotFound, CodeNotFound, "no such room")
	case errors.Is(err, kube.ErrRoomExists):
		writeError(w, http.StatusConflict, CodeRoomExists, "a room with that code already exists")
	case errors.Is(err, kube.ErrRoomNotStatic):
		writeError(w, http.StatusConflict, CodeRoomNotStatic,
			"only a static room has an attach secret; a dynamic room is gated by its creator token (docs/44 D8)")
	case errors.Is(err, kube.ErrRoomNotDynamic):
		writeError(w, http.StatusConflict, CodeRoomNotDynamic, "a static room never ends; delete it instead (docs/44 D7)")
	case errors.Is(err, rooms.ErrInvalidCode):
		writeError(w, http.StatusBadRequest, CodeBadRequest, err.Error())
	default:
		a.fail(w, r, what, err)
	}
}

// recordRoom persists a room event: the raw code, the display code, the
// HMAC'd key (when a pod has homed the room) and the kind-only summary. All
// four reach a webhook delivery since docs/52 D9, and the summary names the
// room by its display code.
func (a *API) recordRoom(ctx context.Context, eventType, actor string, obj kube.RoomObject) {
	kind := obj.Room.Spec.Kind
	display := rooms.DisplayCode(&obj.Room)
	payload := map[string]any{
		store.PayloadSummary:     store.SummarizeRoom(eventType, kind, display, actor),
		store.PayloadRoom:        obj.Name,
		store.PayloadRoomKind:    kind,
		store.PayloadDisplayCode: display,
	}
	if key := obj.Room.Status.Key; key != "" {
		payload[store.PayloadRoomKey] = key
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		raw = []byte(`{}`)
	}
	a.record(ctx, store.Event{
		Type:       eventType,
		OccurredAt: a.now(),
		Actor:      actor,
		Payload:    raw,
	})
}
