// Package roomsrv is the relay's room registry (R42, docs/44 §4.4–4.7,
// RM2): the control-plane state a room is made of — attachments,
// participants, grants, the empty grace, the limits — and the fan-out of
// RoomState / RoomEvent records to every control session.
//
// It knows nothing about QUIC: a control session is a Conn that can write a
// framed record and close with a code, and internal/transport supplies the
// real one. It knows nothing about media either — an attachment is a
// broadcast ID the hub is asked about, never a subscriber. Both keep the
// registry unit-testable with fakes and keep the datagram path untouched
// (docs/44 D1).
//
// Cluster mode (RM3) layers on top through Store; with LocalStore, the
// default, the registry is the single-pod truth, which is exactly the
// -cluster-mode-off shape the hub has.
package roomsrv

import (
	"context"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-server/internal/reports"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Defaults (docs/44 §4.10).
const (
	DefaultEmptyGrace      = 60 * time.Second
	DefaultMaxRooms        = 10
	DefaultMaxBroadcasts   = 4
	DefaultMaxParticipants = 50
	// DefaultRefreshInterval is how often attachment live/viewer state is
	// re-read from the hub and pushed as AttachmentUpdated deltas.
	DefaultRefreshInterval = time.Second
	// minRejoinWindow floors how long after an adoption an arrival still
	// reads as a reconnection (docs/51 D9), so a deployment with a tiny
	// empty-grace does not make the window meaningless.
	minRejoinWindow = 60 * time.Second
	// outboxDepth bounds the per-participant record queue. Control traffic
	// is tiny; a participant that cannot drain 256 records is not reading.
	outboxDepth = 256
)

// Sentinel errors. Each maps to exactly one HTTP status or reject reason at
// the transport boundary (CODE-REVIEW.md, error mapping).
var (
	// ErrNotFound: unknown room, or (on mint/attach) unknown broadcast.
	ErrNotFound = errors.New("roomsrv: not found")
	// ErrMoved is an ErrNotFound for a room this pod homed a moment ago and
	// handed to another (Rehome). The room did not end: a session that was
	// already upgraded when it moved is closed so that it reconnects, where
	// a plain ErrNotFound would tell it the room is gone.
	ErrMoved = fmt.Errorf("%w: the room moved to another pod", ErrNotFound)
	// ErrForbidden: wrong attach secret, wrong creator token, wrong
	// create secret, bad resume proof, or a grant the participant lacks.
	ErrForbidden = errors.New("roomsrv: forbidden")
	// ErrFull: -max-room-participants reached.
	ErrFull = errors.New("roomsrv: room full")
	// ErrMaxRooms: -max-rooms reached.
	ErrMaxRooms = errors.New("roomsrv: room limit reached")
	// ErrMaxCalls: -max-calls-per-ip reached for the minting address.
	ErrMaxCalls = errors.New("roomsrv: call limit reached for this address")
	// ErrCallsDisabled: a call mint on a relay without -room-calls or
	// without -room-cameras.
	ErrCallsDisabled = errors.New("roomsrv: calls disabled")
	// ErrMaxBroadcasts: the room's attachment limit reached.
	ErrMaxBroadcasts = errors.New("roomsrv: attachment limit reached")
	// ErrAlreadyAttached: the broadcast is attached to another room (D1).
	ErrAlreadyAttached = errors.New("roomsrv: broadcast attached elsewhere")
	// ErrUnavailable: the backing store cannot be reached (docs/44 §6).
	ErrUnavailable = errors.New("roomsrv: store unavailable")
	// ErrDisabled: -rooms is off.
	ErrDisabled = errors.New("roomsrv: rooms disabled")
	// errCollision: no free dynamic code after the mint retry budget.
	errCollision = errors.New("roomsrv: collision limit exceeded minting code")
)

// Conn is one control session as the registry sees it. Write blocks until
// the record is on the stream (the registry serializes writes per
// participant on its own goroutine, so a slow peer stalls only itself);
// Close ends the session with a WebTransport close code.
type Conn interface {
	Write(ctx context.Context, record []byte) error
	Close(code uint32, reason string)
}

// BroadcastState is what the registry asks the hub about an attachment.
type BroadcastState struct {
	// Live is true while the publisher session is up; false means "away"
	// (within the broadcast grace).
	Live bool
	// Viewers is the human viewer count (R18).
	Viewers int
}

// BroadcastSource answers "is this broadcast known, live, watched" under one
// lock. The hub implements it; tests fake it.
type BroadcastSource interface {
	BroadcastState(id string) (BroadcastState, bool)
}

// Tokens mints and verifies the two stateless credentials rooms use
// (docs/44 D8, D9): the creator token (relay-minted per dynamic room) and
// the broadcast resume token (attach proof). internal/transport implements
// it over the R17 resume-token key.
type Tokens interface {
	MintCreator(code string) []byte
	VerifyCreator(code string, token []byte) bool
	VerifyResume(broadcastID string, token []byte) bool
	// CameraKey is the key camera tickets are signed with (R89, docs/93
	// D7): derived from an explicit resume-token key, so every pod of a
	// fleet holds the same one and no new secret is configured, and random
	// per process without one. Never the resume-token key itself, and
	// never derived from the publish secret.
	CameraKey() []byte
	// PassKey is the key Ask to join passes are made with (R97, docs/100
	// D4): derived from the creator token's key with its own label, so a
	// pass verifies on every pod that can verify a creator token.
	PassKey() []byte
	// ShareKey is the key desktop share tickets are signed with (R97,
	// docs/100 D19): CameraKey's rules, with its own label.
	ShareKey() []byte
}

// Options configures the registry. Every -room-* knob crosses here from
// cmd/gawk-server (the R2 rule; roomOptions in main.go is the mapping and
// its carry-all test the guard).
type Options struct {
	EmptyGrace      time.Duration
	MaxRooms        int
	MaxBroadcasts   int
	MaxParticipants int
	// CreateSecret gates dynamic-room minting when set (-room-create-secret).
	CreateSecret string
	// Broadcasts is required.
	Broadcasts BroadcastSource
	// Tokens may be installed later with SetTokens (the transport owns the
	// key); Mint and attach fail closed until then.
	Tokens Tokens
	// Obfuscate keys rooms in /statusz and metrics (docs/44 D16). Nil means
	// the raw code is used — tests only; main always passes the hub's HMAC.
	Obfuscate func(string) string
	Log       *slog.Logger
	// Now and AfterFunc are test seams; zero values mean wall clock.
	Now       func() time.Time
	AfterFunc func(time.Duration, func()) *time.Timer
	// RefreshInterval paces RunRefresh; zero means DefaultRefreshInterval.
	RefreshInterval time.Duration
	// Store is where rooms outlive this pod's memory; nil means LocalStore.
	// Cluster mode installs its own later with SetStore, since that store is
	// built over the registry.
	Store Store
	// OnEvent, when set, receives one R50 bus event per transition this pod
	// publishes (docs/51 D4). It MUST NOT block — it is called under the
	// registry lock, and the publisher's contract is a non-blocking send.
	// Only the HOME pod has the room, so each fact is published once.
	OnEvent func(eventbus.Event)

	// Voice is R79's room voice (docs/80); the zero value is the off-path.
	Voice VoiceOptions
	// OnVoiceChanged is told, outside the lock, whenever the set of
	// voice-live rooms or a room's mapping changes: the observer links
	// reconcile on it. Must not block.
	OnVoiceChanged func()

	// Cameras is R89's room cameras (docs/93); the zero value is the
	// off-path.
	Cameras CameraOptions
	// Calls is R91's calls (docs/95): rooms minted with no broadcast. The
	// zero value is the off-path.
	Calls CallOptions
	// Peeks is R91's look at a room without joining it (docs/95 §5.9,
	// peek.go). There is no off-path: a relay that serves rooms serves peeks.
	Peeks PeekOptions
	// Ask is R97's Ask to join (docs/100; ask.go, knock.go, companion.go).
	// There is no off-path: a room asks only when someone set it to.
	Ask AskOptions
	// CameraConfirm asks the pod that consumed a publish ticket's nonce
	// whether it published exactly ref.BroadcastID with it, and marks that
	// camera attached there. ErrNotFound when it did not; any other error
	// when the pod cannot be asked. Called outside the lock, from a
	// participant's command. Nil confirms everything (tests).
	CameraConfirm func(ctx context.Context, ref CameraRef) error
	// OnCameraEnd tells the pod holding a camera to end it with 4014: by
	// broadcast ID once attached, by nonce before. Outside the lock; it
	// must not block for long.
	OnCameraEnd func(CameraRef)
	// OnCameraRevoked has every pod close a participant's camera viewer
	// sessions and refuse their view tickets (or everyone's, participant
	// 0). Outside the lock; it must not block for long.
	OnCameraRevoked func(CameraRevocation)

	// CallTelemetry mints a call session's telemetry identity (R93,
	// docs/97 D8, D9; telemetry.go). Nil means the fleet collects no
	// telemetry and no participant gets a RoomEventTelemetryHello. The
	// transport installs it with SetCallTelemetry, since it owns the key.
	CallTelemetry CallTelemetryFunc

	// Reports is R100's report queue (docs/103 D6, D8); nil means this
	// relay does not take reports and RoomCommandReport is refused
	// Unsupported.
	Reports *reports.Queue
}

// Registry is the single-pod room registry.
type Registry struct {
	opts Options
	log  *slog.Logger

	mu    sync.Mutex
	rooms map[string]*room // by normalized code
	// moved is the rooms this pod re-homed away within MovedHold, by
	// normalized code, with when each entry stops mattering (missingLocked).
	moved map[string]time.Time
	// attached maps a broadcast ID to the room it is attached to (D1).
	// A party wall is not a room for D1 (docs/76 item 34): its tiles are
	// in walls instead, so a party broadcast is on its wall and may be in
	// one ordinary room as well.
	attached map[string]string
	walls    map[string]string
	tokens   Tokens
	// store is Options.Store, or what SetStore replaced it with. Not under
	// mu: it is set before the registry has a session.
	store Store

	// voiceSeq numbers voice states (voiceRoom.id).
	voiceSeq uint64
	// voiceNonces are the accepted ticket nonces, until their expiry (D5).
	voiceNonces map[[voice.NonceSize]byte]time.Time
	// cameraByID maps a camera broadcast on some room's roster to its owner
	// (camera.go), for the hub's hooks.
	cameraByID map[string]cameraOwner
	// peekAddrs counts this pod's open peeks per source address, for
	// -room-max-peeks-per-ip (peek.go).
	peekAddrs map[netip.Addr]int
	// knockAddrs is peekAddrs for -room-max-knocks-per-ip (knock.go).
	knockAddrs map[netip.Addr]int
	// knockOutcomes and removals are R97's counters (the metrics' totals).
	knockOutcomes KnockOutcomes
	removals      uint64
}

// slotsLocked is the map rm's attachments are recorded in: walls for a
// party wall, attached for every other room.
func (r *Registry) slotsLocked(rm *room) map[string]string {
	if rm.pop != "" {
		return r.walls
	}
	return r.attached
}

// roomsOfLocked returns every room id is attached to: its one ordinary
// room and its party wall, either or both.
func (r *Registry) roomsOfLocked(id string) []*room {
	var out []*room
	for _, m := range []map[string]string{r.attached, r.walls} {
		if code, ok := m[id]; ok {
			if rm := r.rooms[code]; rm != nil {
				out = append(out, rm)
			}
		}
	}
	return out
}

type room struct {
	// statusMu orders this room's status writes to the store
	// (notifyAttachments, notifyEmpty, and the keeper's override in ask.go).
	// Each holds it across reading what to write and the write, which is
	// I/O, so the last write is always the newest value. Lock order:
	// statusMu, then Registry.mu; never the other way round.
	statusMu sync.Mutex

	code    string // normalized (CR name)
	display string // as shown
	// lastOwners is the last pushed stream owner list (encoded at seq 0,
	// owners.go). Nil until the first push: an empty room tells nobody.
	lastOwners    []byte
	name          string // display name
	kind          string // rooms.KindStatic / KindDynamic
	attachSecret  string
	maxBroadcasts int
	// maxParticipants overrides Options.MaxParticipants when > 0 (R74).
	maxParticipants int
	// pop is the R74 PoP whose party wall this static room is (spec.pop);
	// carried for the vouched-attach rule (docs/76 item 33).
	pop       string
	creatorFP string
	createdAt time.Time
	// minter is the broadcast a dynamic room was minted from, so a repeat
	// of that mint can be answered with this room (Mint). Not in the CR: an
	// adopted room has none, and a repeat there is refused as before.
	minter string
	// source is the address a call was minted from (R91, docs/95 D3), for
	// -max-calls-per-ip; invalid for a room that is not a call, a call
	// minted from an exempt address, and every adopted room. In memory on
	// this pod only: never logged with the room, never in the CR, a bus
	// event, /statusz or the admin API (docs/95 §6).
	source netip.Addr

	seq          uint32
	nextPID      uint16
	participants map[uint16]*Participant
	attachments  []*attachment // in attach order
	emptyTimer   *time.Timer
	emptySince   time.Time
	// emptyGen counts timer arms: a callback whose generation is stale
	// (a Join stopped it too late, a Leave re-armed) must not fire.
	emptyGen uint64
	ended    bool
	// rejoinUntil marks how long arrivals at a room this pod ADOPTED are
	// reported as reconnections rather than new people (docs/51 D9).
	//
	// A deadline rather than a flag, because it has to end: a sticky "this
	// room was adopted" would report every arrival for the rest of the room's
	// life as a rejoin, including somebody opening the join link an hour
	// later. It is a heuristic and says so — the roster does not travel with
	// the room, participant ids are re-issued by the new home, so no pod can
	// know which of the arriving sessions were there before. The window is
	// the deployment's own statement about how long a reconnect takes: the
	// empty-grace it already keeps a room alive for.
	rejoinUntil time.Time
	// openedPublished records that this room's room.opened has been published,
	// so a static room announces itself once rather than on every attach.
	openedPublished bool
	// releasing marks a room this pod is handing to a new home. The end that
	// follows is a re-home, not a close, and publishes no room.closed.
	releasing bool
	// leaveReason explains, on the R50 bus, why this room's participants are
	// leaving: the room ended under them, or it moved to another pod. Empty
	// means they are leaving on their own. Set before the sessions are closed
	// and read by the leave path, so one funnel emits every departure with
	// the truth attached rather than each caller synthesising its own
	// (docs/51 D9).
	leaveReason string

	// mumble is the room's validated voice mapping (docs/80 D13), kept even
	// with voice unconfigured; voice is non-nil exactly while the room is
	// voice-live (voice.go).
	mumble *rooms.MumbleIntegration
	voice  *voiceRoom
	// voiceOnly marks a static room this pod homes only because it is
	// voice-live (the cluster keeper's adoption, D12) and nobody has joined
	// since: voice-live is not live, so AdminRooms leaves it out.
	voiceOnly bool

	// cam is non-nil exactly while the room has cameras: its own setting
	// (docs/93 D25) and -room-cameras both say so (camera.go).
	cam *cameraRoom

	// peekers are the sessions looking at the room without being in it
	// (peek.go). Nothing that counts, lists or keeps a room alive reads it.
	peekers map[*Peeker]struct{}
	// peekTimer is armed while a RoomPeek is owed to them.
	peekTimer *time.Timer

	// ask is the room's Ask to join state (ask.go, knock.go).
	ask askRoom
	// shares are the desktop apps sharing as one of the participants
	// (companion.go). Not participants. endedShares refuses an ended
	// share's companion key; handoffs are the share tickets minted and not
	// yet used; claims wait for a companion that has not reconnected yet.
	shares      map[companionNonce]*shareBinding
	endedShares map[companionNonce]bool
	handoffs    map[[wire.CameraNonceSize]byte]handoff
	claims      map[[wire.ShareClaimKeySize]byte]claimWait
}

type attachment struct {
	id         string
	label      string
	live       bool
	viewers    int
	attachedAt time.Time
	// ownerPID is the participant that attached (or last re-attached) the
	// broadcast; it is what flags that participant as streaming and lets it
	// detach without the creator token.
	ownerPID uint16
}

// NewRegistry builds a registry. opts.Broadcasts must be set.
func NewRegistry(opts Options) *Registry {
	if opts.EmptyGrace <= 0 {
		opts.EmptyGrace = DefaultEmptyGrace
	}
	if opts.MaxRooms <= 0 {
		opts.MaxRooms = DefaultMaxRooms
	}
	if opts.MaxBroadcasts <= 0 {
		opts.MaxBroadcasts = DefaultMaxBroadcasts
	}
	if opts.MaxParticipants <= 0 {
		opts.MaxParticipants = DefaultMaxParticipants
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.AfterFunc == nil {
		opts.AfterFunc = time.AfterFunc
	}
	if opts.RefreshInterval <= 0 {
		opts.RefreshInterval = DefaultRefreshInterval
	}
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	if opts.Obfuscate == nil {
		opts.Obfuscate = func(s string) string { return s }
	}
	if opts.Voice.MaxRooms <= 0 {
		opts.Voice.MaxRooms = DefaultVoiceMaxRooms
	}
	if opts.Voice.MaxUsersPerRoom <= 0 {
		opts.Voice.MaxUsersPerRoom = DefaultVoiceMaxUsersPerRoom
	}
	if opts.Store == nil {
		opts.Store = NewLocalStore()
	}
	opts.Cameras = withCameraDefaults(opts.Cameras)
	opts.Peeks = withPeekDefaults(opts.Peeks)
	opts.Ask = withAskDefaults(opts.Ask)
	return &Registry{
		opts:        opts,
		log:         opts.Log,
		rooms:       make(map[string]*room),
		attached:    make(map[string]string),
		walls:       make(map[string]string),
		tokens:      opts.Tokens,
		store:       opts.Store,
		voiceNonces: make(map[[voice.NonceSize]byte]time.Time),
		cameraByID:  make(map[string]cameraOwner),
		peekAddrs:   make(map[netip.Addr]int),
		knockAddrs:  make(map[netip.Addr]int),
	}
}

// SetTokens installs the credential implementation (the transport owns the
// resume-token key, so it is wired after construction).
func (r *Registry) SetTokens(t Tokens) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.tokens = t
}

// SetStore installs the cluster's store. Call it before the registry serves
// anything: what a room is made of depends on it.
func (r *Registry) SetStore(s Store) { r.store = s }

// Has reports whether a normalized code names a live room. The hub calls it
// before minting a broadcast ID so /publish never mints an ID that names a
// live room (docs/44 §4.2 mirror check).
func (r *Registry) Has(code string) bool {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.rooms[norm]
	return ok
}

// Info is a read-only view of a room for the transport and /statusz.
type Info struct {
	Code         string
	Kind         string
	HasSecret    bool
	Participants int
	Attachments  int
}

// Lookup returns a room's Info by any spelling of its code.
func (r *Registry) Lookup(code string) (Info, bool) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return Info{}, false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[norm]
	if !ok {
		return Info{}, false
	}
	return Info{Code: rm.code, Kind: rm.kind, HasSecret: rm.attachSecret != "", Participants: len(rm.participants), Attachments: len(rm.attachments)}, true
}

// StaticRoom is a static room definition as the file source or the CR
// informer hands it over.
type StaticRoom struct {
	Code          string
	DisplayCode   string
	DisplayName   string
	AttachSecret  string
	MaxBroadcasts int
	// MaxParticipants overrides the fleet participant cap; 0 keeps it.
	MaxParticipants int
	// Pop is the R74 PoP a party-wall room belongs to (spec.pop).
	Pop string
	// Attachments seeds a static room being ADOPTED from its CR
	// (status.attachments, docs/44 §4.3 "rebuilt by the home pod on
	// adoption"); ignored on an update of a room this pod already holds.
	Attachments []rooms.Attachment
	// Mumble is the room's voice mapping (spec.integrations.mumble or the
	// rooms file's mumble, docs/80 D13); nil means no voice. An invalid one
	// is ignored with a warning.
	Mumble *rooms.MumbleIntegration
	// VoiceOnly says this pod is homing the room only because it is
	// voice-live (the cluster keeper, D12); it is not live until a join.
	// Ignored on an update of a room this pod already holds.
	VoiceOnly bool
	// Cameras is the room's camera setting (spec.cameras or the rooms
	// file's cameras, docs/93 D25). A change on a room this pod holds
	// applies at once.
	Cameras bool
	// Ask is the room's Ask to join state (R97, docs/100 D26): its
	// AskToJoin applies at once on a room this pod holds and voids a
	// keeper's override; the status half seeds an adoption only.
	Ask AskState
	// RefreshOnly updates a room this pod holds and never creates one. The
	// cluster store's spec refresh sets it: that refresh runs after a Secret
	// read, and a lease lost meanwhile has already taken the room out of
	// this registry (Rehome, or EndRoom on a deleted CR). Creating it again
	// would leave a copy with no lease behind it.
	RefreshOnly bool
}

// UpsertStatic creates or updates a static room. Participants of an updated
// room see nothing (the attach secret and limits apply to the next action);
// a kind change is impossible — a dynamic room of the same code refuses.
// With def.RefreshOnly it only updates: a room this pod does not hold is
// left absent and nil is returned.
func (r *Registry) UpsertStatic(def StaticRoom) error {
	norm, err := rooms.NormalizeCode(def.Code)
	if err != nil {
		return err
	}
	display := def.DisplayCode
	if display == "" {
		display = strings.TrimSpace(def.Code)
	}
	states := r.prefetchStates(def.Attachments)
	mumble := r.validMumble(norm, def.Mumble)
	var (
		rekinded     *room
		voiceChanged bool
		voiceCloses  []voiceClose
		cameraFx     cameraEffects
	)
	defer func() { // after the unlock below: these take r.mu or do I/O
		r.runCameraEffects(cameraFx)
		runVoiceCloses(voiceCloses)
		if voiceChanged {
			r.notifyVoiceChanged()
		}
		if rekinded != nil {
			r.notifyAttachments(rekinded)
		}
	}()
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[norm]
	if ok {
		if rm.kind != rooms.KindStatic {
			// No code in the text: callers log this error (D16).
			return fmt.Errorf("%w: the code names a live dynamic room", ErrAlreadyAttached)
		}
		rm.display = display
		rm.name = def.DisplayName
		rm.attachSecret = def.AttachSecret
		rm.maxBroadcasts = def.MaxBroadcasts
		rm.maxParticipants = def.MaxParticipants
		if wasWall := rm.pop != ""; wasWall != (def.Pop != "") {
			r.rekindLocked(rm, def.Pop)
			rekinded = rm
		}
		rm.pop = def.Pop
		voiceChanged, voiceCloses = r.applyMumbleLocked(rm, mumble)
		cameraFx = r.applyCamerasLocked(rm, def.Cameras)
		if r.applyAskSpecLocked(rm, def.Ask.AskToJoin) {
			go r.clearOverride(rm)
		}
		return nil
	}
	if def.RefreshOnly {
		return nil
	}
	rm = &room{
		code: norm, display: display, name: def.DisplayName, kind: rooms.KindStatic,
		attachSecret: def.AttachSecret, maxBroadcasts: def.MaxBroadcasts,
		maxParticipants: def.MaxParticipants, pop: def.Pop,
		createdAt: r.opts.Now(),
	}
	voiceChanged = r.homeLocked(rm, roomSeed{ask: def.Ask, mumble: mumble, cameras: def.Cameras, attachments: states})
	rm.voiceOnly = def.VoiceOnly && rm.voice != nil
	return nil
}

// roomSeed is what a room this pod starts homing has from the start: from
// its definition, from its mint or from the CR of its last home.
type roomSeed struct {
	ask     AskState
	mumble  *rooms.MumbleIntegration // validated (validMumble)
	cameras bool
	// attachments are the broadcasts already in it, asked about before the
	// lock was taken (prefetchStates). One that is in another room by now is
	// left out.
	attachments []prefetched
	// announce publishes the room's own bus event ahead of its streams'.
	announce func()
}

// homeLocked makes rm one of this pod's rooms: the one way in for a static
// room, a minted one and an adopted one. Its identity and limits are set by
// the caller. An empty dynamic room starts its grace, so a mint or an
// adoption nobody follows up on still ends. It reports whether the room is
// voice-live: the caller owes notifyVoiceChanged once the lock is free.
func (r *Registry) homeLocked(rm *room, seed roomSeed) (voiceChanged bool) {
	rm.nextPID, rm.participants = 1, make(map[uint16]*Participant)
	r.rooms[rm.code] = rm
	r.store.Homed(rm.code)   // a new epoch with the IDs from 1 (Store.Epoch)
	delete(r.moved, rm.code) // here again: no longer "moved" (Rehome)
	r.seedAskLocked(rm, seed.ask)
	voiceChanged, _ = r.applyMumbleLocked(rm, seed.mumble)
	r.applyCamerasLocked(rm, seed.cameras)
	if seed.announce != nil {
		seed.announce()
	}
	for _, a := range seed.attachments {
		if _, taken := r.slotsLocked(rm)[a.id]; !taken {
			r.attachLocked(rm, a.id, a.label, a.state, 0)
		}
	}
	r.startEmptyGraceLocked(rm)
	return voiceChanged
}

// prefetchStates asks the hub about each CR attachment BEFORE the registry
// lock is taken: the hub's mint path calls back into Has under its own
// lock, so querying it under r.mu is the AB/BA deadlock the review found.
type prefetched struct {
	id, label string
	state     BroadcastState
}

func (r *Registry) prefetchStates(list []rooms.Attachment) []prefetched {
	out := make([]prefetched, 0, len(list))
	for _, at := range list {
		id, err := broadcastid.Normalize(at.BroadcastID)
		if err != nil {
			continue
		}
		state, _ := r.opts.Broadcasts.BroadcastState(id)
		out = append(out, prefetched{id: id, label: at.Label, state: state})
	}
	return out
}

// ReplaceStatic makes the set of static rooms exactly defs: new ones are
// created, changed ones updated, and static rooms no longer listed end
// with 4007 (reason operator). Dynamic rooms are untouched. Malformed
// entries are skipped with a warning, never fatal — the file source's
// posture (docs/42 §4.14).
func (r *Registry) ReplaceStatic(defs []rooms.FileRoom) {
	keep := make(map[string]bool, len(defs))
	for _, d := range defs {
		def := StaticRoom{Code: d.Code, DisplayName: d.DisplayName, AttachSecret: d.AttachSecret, MaxBroadcasts: d.MaxBroadcasts, MaxParticipants: d.MaxParticipants, Mumble: d.Mumble, Cameras: d.Cameras,
			Ask: AskState{AskToJoin: d.AskToJoin}}
		if err := r.UpsertStatic(def); err != nil {
			r.log.Warn("static room skipped", "code_len", len(d.Code), "err", err)
			continue
		}
		norm, _ := rooms.NormalizeCode(d.Code)
		keep[norm] = true
	}
	r.mu.Lock()
	var gone []string
	for code, rm := range r.rooms {
		// A party wall (spec.pop) is the PoP link's, never the file's.
		if rm.kind == rooms.KindStatic && rm.pop == "" && !keep[code] {
			gone = append(gone, code)
		}
	}
	r.mu.Unlock()
	for _, code := range gone {
		r.EndRoom(code, wire.RoomEndReasonOperator)
	}
}

// Grants is what a joining participant is allowed to do (RoomState flags).
type Grants struct {
	Creator  bool
	AttachOK bool
	// Keeper: a static room's attach secret was presented and matched
	// (R97, docs/100 D26). A room without a secret has no keepers.
	Keeper bool
	// PassID / HasPass: a valid Ask to join pass was presented (R97), and
	// PassEpoch the open period it was verified against: Join refuses it if
	// the period ended in between.
	PassID    uint32
	HasPass   bool
	PassEpoch uint32
	// Companion binds a desktop companion session (R97, docs/100 D20,
	// companion.go): the session joins as no participant.
	Companion *companionBind
	// VouchedBy, when set, is a second attach proof besides the broadcast's
	// resume token: the session came over an R74 PoP's authenticated link,
	// and the PoP vouches for a broadcast reserved for it (docs/76 item
	// 34). The PoP's own resume token never travels home, and home could
	// not check it. Set by the transport only, never from a request.
	VouchedBy func(broadcastID string) bool
	// RemoteAddr is the participant's address, set by the transport from
	// the session (or, behind a proxying pod, from the PSK-gated forward):
	// a report's reporter address and D15's Remove and ban read it
	// (docs/103 D6, D15). Never logged, never in an event; invalid when
	// the pod cannot tell (a PoP guest).
	RemoteAddr netip.Addr
}

// CheckJoinWith is the pre-upgrade gate for CONNECT /room/{code}: it
// resolves the code, verifies what the join presents and checks the
// participant limit. It returns the grants the session will carry.
// ErrNotFound → 404, ErrForbidden → 403, ErrFull → 429.
//
// A wrong attach secret is refused even though a viewer needs none: a
// broadcaster that typed the key wrong must learn it now, not after its
// first attach command (docs/44 §4.2, §4.9 "wrong attach secret" state).
//
// In a room that asks, the Ask to join gate follows the creator token and
// attach secret checks (R97, docs/100 §5.5), and a desktop companion's share
// ticket or key is checked in place of a participant's (D20).
func (r *Registry) CheckJoinWith(code string, c JoinCreds) (Grants, error) {
	creatorToken, attachSecret, haveAttachSecret := c.CreatorToken, c.AttachSecret, c.HaveAttach
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return Grants{}, ErrNotFound
	}
	if c.ShareTicket != "" || c.CompanionKey != "" {
		return r.checkCompanion(norm, c)
	}
	// A due advance of the open period is written before the join is
	// judged (docs/100 D26), outside the lock: it is a CR write.
	r.settleAdvance(norm)
	// The attach secret is resolved per join (review finding 3), and
	// outside the lock: the resolver may read a Kubernetes Secret.
	var (
		resolved string
		found    bool
	)
	if haveAttachSecret {
		var err error
		resolved, found, err = r.store.AttachSecret(norm)
		if err != nil {
			return Grants{}, fmt.Errorf("%w: attach secret: %v", ErrUnavailable, err)
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		return Grants{}, ErrNotFound
	}
	expected := rm.attachSecret
	if found {
		expected = resolved
	}
	var g Grants
	if rm.pop != "" && haveAttachSecret {
		// A party wall has no attach secret to match: every attach to it is
		// vouched by its PoP's link (docs/76 item 33), so a presented one is
		// refused as a wrong one would be.
		return Grants{}, fmt.Errorf("%w: attach secret", ErrForbidden)
	}
	if creatorToken != "" {
		tok, err := decodeHex(creatorToken)
		if err != nil || r.tokens == nil || !r.tokens.VerifyCreator(norm, tok) {
			return Grants{}, fmt.Errorf("%w: creator token", ErrForbidden)
		}
		g.Creator = true
	}
	switch {
	case rm.pop != "":
		// A wall grants no attach: its tiles arrive vouched (AttachVouched).
	case rm.kind == rooms.KindDynamic:
		g.AttachOK = true
	case expected == "" && !found:
		g.AttachOK = true
	case haveAttachSecret:
		if !secretMatches(attachSecret, expected) {
			return Grants{}, fmt.Errorf("%w: attach secret", ErrForbidden)
		}
		g.AttachOK = true
		g.Keeper = rm.kind == rooms.KindStatic
	}
	if err := r.askGateLocked(rm, &g, c.Pass); err != nil {
		return Grants{}, fmt.Errorf("%w: the room asks to join", err)
	}
	if len(rm.participants) >= r.participantLimit(rm) {
		return Grants{}, ErrFull
	}
	return g, nil
}

// secretMatches: the attach secret presented is the room's, in constant time.
func secretMatches(presented, expected string) bool {
	return expected != "" && subtle.ConstantTimeCompare([]byte(presented), []byte(expected)) == 1
}

// participantLimit is the room's own cap when it has one, else the
// fleet's (R74: a party wall's spec.maxParticipants). Call under r.mu.
func (r *Registry) participantLimit(rm *room) int {
	if rm.maxParticipants > 0 {
		return rm.maxParticipants
	}
	return r.opts.MaxParticipants
}

// MintRequest is a /room/new request after the transport's own gates.
type MintRequest struct {
	// BroadcastID and ResumeToken are the attach proof (docs/44 D9).
	BroadcastID string
	ResumeToken []byte
	Label       string
	// CreateSecret is the presented -room-create-secret.
	CreateSecret string
	// Voice asks for a voice-live room (?voice=1, docs/80 C3): granted when
	// voice is configured and -voice-max-rooms has room, else the room is
	// minted without voice (MintResult.Voice says which).
	Voice bool
	// Cameras asks for a room with cameras (?cameras=1, docs/93 D25):
	// granted with -room-cameras on, ignored without it. Fixed for the
	// room's life.
	Cameras bool
	// Ask asks for a room that asks before people join (?ask=1, R97
	// docs/100 D1); ignored without cameras.
	Ask bool
}

// MintResult is what /room/new returns in its first RoomState.
type MintResult struct {
	Code         string // normalized
	Display      string
	CreatorToken []byte
	// Repeated: the room is one this broadcast minted earlier and is still
	// attached to, answered again because the first answer never arrived.
	Repeated bool
	// Voice: the room is voice-live.
	Voice bool
	// Cameras: the room has cameras.
	Cameras bool
	// Ask: the room asks before people join (R97).
	Ask bool
}

// Mint creates a dynamic room with the requesting broadcast attached
// (docs/44 §4.4 step 1). Gate order: create secret (ErrForbidden),
// broadcast known (ErrNotFound — /subscribe already reveals liveness, so
// answering it before the proof leaks nothing), resume proof
// (ErrForbidden), not attached elsewhere (ErrAlreadyAttached), -max-rooms
// (ErrMaxRooms). The room starts
// its empty grace immediately so a mint whose session never arrives is
// reclaimed; the join that follows the upgrade clears it.
//
// A mint from the broadcast a room was minted from, while it is still
// attached there, answers with that room again (Repeated): a minter whose
// session died before it read the code can only retry the mint, and a 409
// would leave it outside its own room until the room ended. The proof has
// already passed, and a broadcast's resume token is the minter's own
// credential, so handing back the creator token grants nothing new.
func (r *Registry) Mint(ctx context.Context, req MintRequest) (MintResult, error) {
	if err := r.CheckCreateSecret(req.CreateSecret); err != nil {
		return MintResult{}, err
	}
	id, err := broadcastid.Normalize(req.BroadcastID)
	if err != nil {
		return MintResult{}, ErrNotFound
	}
	state, known := r.opts.Broadcasts.BroadcastState(id)
	if !known {
		return MintResult{}, ErrNotFound
	}
	r.mu.Lock()
	tokens := r.tokens
	r.mu.Unlock()
	if tokens == nil || !tokens.VerifyResume(id, req.ResumeToken) {
		return MintResult{}, fmt.Errorf("%w: resume token", ErrForbidden)
	}
	if !utf8.ValidString(req.Label) || len(req.Label) > wire.MaxRoomLabelLen {
		req.Label = ""
	}
	res, rm, err := r.mintDynamic(ctx, mintPlan{
		tokens: tokens,
		// Voice over -voice-max-rooms still mints, without voice: refusing the
		// room would cost the creator their stream room for want of an extra,
		// and the missing capability tells the client voice is not on.
		voice: req.Voice && r.opts.Voice.Enabled,
		// A relay without -room-cameras ignores the request (docs/93 D25): the
		// room is minted without cameras, and nothing is written to its CR.
		cameras: req.Cameras && r.opts.Cameras.Enabled,
		ask:     req.Ask && req.Cameras && r.opts.Cameras.Enabled,
		minter:  id,
		admit: func() (*MintResult, error) {
			// A party wall tile does not count (r.walls): the broadcast stays
			// on its wall and is in the minted room too (docs/76 item 34).
			other, taken := r.attached[id]
			if !taken {
				return nil, nil
			}
			if own := r.rooms[other]; own != nil && own.minter == id {
				return &MintResult{Code: own.code, Display: own.display, CreatorToken: tokens.MintCreator(own.code), Repeated: true, Voice: own.voice != nil, Cameras: own.cam != nil}, nil
			}
			// The other room's code stays out of the error text (D16).
			return nil, fmt.Errorf("%w: broadcast is in another room", ErrAlreadyAttached)
		},
		attachments: []prefetched{{id: id, label: req.Label, state: state}},
	})
	if err != nil {
		return MintResult{}, err
	}
	if res.Repeated {
		r.log.Info("room mint repeated", "room_key", r.opts.Obfuscate(res.Code), "broadcast_key", r.opts.Obfuscate(id))
		return res, nil
	}
	r.log.Info("room minted", "room_key", r.opts.Obfuscate(res.Code), "broadcast_key", r.opts.Obfuscate(id), "voice", res.Voice, "cameras", res.Cameras)
	r.notifyAttachments(rm)
	return res, nil
}

// CheckCreateSecret is the -room-create-secret gate of both mints: nil when
// no secret is configured or the presented one matches, ErrForbidden
// otherwise. Compared in constant time.
func (r *Registry) CheckCreateSecret(presented string) error {
	if r.opts.CreateSecret != "" && subtle.ConstantTimeCompare([]byte(presented), []byte(r.opts.CreateSecret)) != 1 {
		return fmt.Errorf("%w: create secret", ErrForbidden)
	}
	return nil
}

// mintPlan is what differs between the two ways a dynamic room is minted:
// from a live broadcast (Mint) and as a call with none (MintCall, call.go).
type mintPlan struct {
	tokens Tokens
	// voice and cameras are what the room gets, already gated on the
	// relay's own switches. Voice is still subject to -voice-max-rooms.
	voice, cameras bool
	// ask is spec.askToJoin (R97): only with cameras.
	ask bool
	// minter is room.minter: the broadcast a repeat is recognised by.
	minter string
	// source is room.source: a call's creating address, for
	// -max-calls-per-ip. Invalid for every other room.
	source netip.Addr
	// admit runs under r.mu before a code is spent on the room, and again
	// once the store has reserved it (the lock was free across that). A
	// result answers the mint with an existing room; an error refuses it. It
	// runs before the -max-rooms check.
	admit func() (*MintResult, error)
	// attachments are in the room from the start: the broadcast it is minted
	// from.
	attachments []prefetched
}

// mintDynamic is the part of minting every dynamic room shares: a free
// code, the store's reservation (undone when the mint is lost after it),
// -max-rooms, voice under -voice-max-rooms, cameras, the empty grace and the
// room-opened event. The room is nil for a repeat.
func (r *Registry) mintDynamic(ctx context.Context, plan mintPlan) (MintResult, *room, error) {
	// The fleet count is read before any lock (it walks the CR cache).
	fleetVoice := 0
	if plan.voice {
		fleetVoice = r.store.VoiceRooms()
	}
	ask := plan.ask && plan.cameras
	// check judges the mint and, when it may go ahead, returns whether the
	// room gets voice. Under r.mu, before the reservation and again after it.
	check := func() (repeat *MintResult, voice bool, err error) {
		if repeat, err = plan.admit(); repeat != nil || err != nil {
			return repeat, false, err
		}
		if r.dynamicCountLocked() >= r.opts.MaxRooms {
			return nil, false, ErrMaxRooms
		}
		return nil, plan.voice && max(fleetVoice, r.voiceDynamicCountLocked()) < r.opts.Voice.MaxRooms, nil
	}

	for range 10 {
		raw := broadcastid.Mint()
		norm := strings.ToLower(raw)
		// A dynamic code must not name a live broadcast either (docs/44
		// §4.2): the join box would otherwise resolve it to the room and
		// hide the broadcast, or vice versa.
		if _, taken := r.opts.Broadcasts.BroadcastState(raw); taken {
			continue
		}
		r.mu.Lock()
		if _, taken := r.rooms[norm]; taken {
			r.mu.Unlock()
			continue
		}
		repeat, voice, err := check()
		r.mu.Unlock()
		if err != nil {
			return MintResult{}, nil, err
		}
		if repeat != nil {
			return *repeat, nil, nil
		}
		if plan.voice && !voice {
			r.log.Info("room minted without voice: voice room limit reached", "limit", r.opts.Voice.MaxRooms)
		}
		now := r.opts.Now()
		token := plan.tokens.MintCreator(norm)
		rm := &room{
			code: norm, display: raw, kind: rooms.KindDynamic,
			creatorFP: rooms.Fingerprint(token), createdAt: now, minter: plan.minter, source: plan.source,
		}
		cr := &rooms.Room{Spec: rooms.RoomSpec{Kind: rooms.KindDynamic, Cameras: plan.cameras, AskToJoin: ask}}
		var mumble *rooms.MumbleIntegration
		if voice {
			mumble = &rooms.MumbleIntegration{Temporary: true}
			// The next home restores the voice from here (AdoptDynamic).
			m := *mumble
			cr.Spec.Integrations.Mumble = &m
		}
		cr.Name = norm
		cr.Status = rooms.RoomStatus{CreatorTokenFingerprint: rm.creatorFP, CreatedAt: metaTime(now)}
		if err := r.store.Reserve(ctx, cr); err != nil {
			if errors.Is(err, ErrUnavailable) || errors.Is(err, ErrMaxRooms) {
				return MintResult{}, nil, err
			}
			r.log.Debug("dynamic code reservation lost, re-minting", "err", err)
			continue
		}
		// Anything may have changed while the lock was free: the code taken by
		// an adoption, or another mint through the same checks. The store has
		// a reservation to give back then, or the slot counts against
		// -max-rooms forever.
		r.mu.Lock()
		_, taken := r.rooms[norm]
		repeat, still, err := check()
		if taken || repeat != nil || err != nil || voice && !still {
			r.mu.Unlock()
			r.store.Unreserve(ctx, norm)
			switch {
			case err != nil:
				return MintResult{}, nil, err
			case repeat != nil:
				return *repeat, nil, nil
			}
			continue
		}
		voiceChanged := r.homeLocked(rm, roomSeed{
			ask: AskState{AskToJoin: ask}, mumble: mumble, cameras: plan.cameras, attachments: plan.attachments,
		})
		rm.openedPublished = true
		r.busRoomOpenedLocked(rm)
		r.mu.Unlock()
		if voiceChanged {
			r.notifyVoiceChanged()
		}
		return MintResult{Code: norm, Display: raw, CreatorToken: token, Voice: voiceChanged, Cameras: plan.cameras, Ask: ask}, rm, nil
	}
	return MintResult{}, nil, errCollision
}

func (r *Registry) dynamicCountLocked() int {
	n := 0
	for _, rm := range r.rooms {
		if rm.kind == rooms.KindDynamic {
			n++
		}
	}
	return n
}

// Participant is one control session inside a room.
type Participant struct {
	reg  *Registry
	room *room
	conn Conn

	id       uint16
	kind     uint8
	nick     string
	identity string
	grants   Grants
	// wantVoice: the RoomHello asked for RoomCapVoice, so this participant
	// gets the voice roster (docs/80 C2).
	wantVoice bool
	// wantCamera: the RoomHello asked for RoomCapCamera, so in a room with
	// cameras this participant gets the bit in caps, the camera roster and
	// the camera commands (docs/93 D3). Never set for a session that came
	// over a PoP's link: its viewers dial the PoP relay, which holds
	// neither this fleet's ticket key nor its rooms.
	wantCamera bool
	// wantAsk: the RoomHello asked for RoomCapAsk (R97, docs/100 D11), so
	// this participant gets the admission events and may answer a knock.
	wantAsk bool
	// passID / hasPass: the participant's pass in a room that asks: the
	// one it joined with, or one minted for it (ask.go). What Remove
	// revokes.
	passID  uint32
	hasPass bool
	// share is set on a desktop companion's session (companion.go): it is
	// not in rm.participants, and its id is its owner's.
	share *shareBinding
	// secretTries counts the wrong attach secrets this session presented
	// (presentSecret). Under the registry lock.
	secretTries int
	// firstState carries the creator token into the very first RoomState
	// after a mint (docs/44 §4.4); nil otherwise.
	firstState []byte
	// reportSess is the participant's R100 report limiter (docs/103 D7),
	// made on their first report.
	reportSess *reports.Session

	outbox    chan []byte
	closed    chan struct{}
	leaveOnce sync.Once
	// leaveReason is this session's own reason, when it is not leaving of its
	// own accord: an eviction. The room's reason outranks it — "the room
	// ended" explains a departure better than "its queue overflowed".
	leaveReason string
	// closeCode / closeReason are what the writer closes with when it
	// reaches the nil sentinel closeAfterDrain queued; set before the
	// sentinel is sent, read after it is received (the channel orders them).
	closeCode   uint32
	closeReason string
}

// ID is the participant's per-room ID.
func (p *Participant) ID() uint16 { return p.id }

// Nickname is the participant's current (possibly suffixed) nickname.
func (p *Participant) Nickname() string {
	p.reg.mu.Lock()
	defer p.reg.mu.Unlock()
	return p.nick
}

// Join adds a control session to a room after the transport has upgraded
// it and read its RoomHello. grants come from CheckJoinWith (or from Mint for
// the minting session, with creatorToken set so the first RoomState
// carries it). It re-checks the participant limit under lock — the
// pre-upgrade check and this one bracket a race window exactly as
// CheckSubscribe / Subscribe do — and sends the initial RoomState before
// returning. The participant's writer goroutine runs until Leave.
func (r *Registry) Join(code string, hello wire.RoomHello, grants Grants, creatorToken []byte, conn Conn) (*Participant, error) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return nil, ErrNotFound
	}
	r.mu.Lock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		err := r.missingLocked(norm)
		r.mu.Unlock()
		return nil, err
	}
	if len(rm.participants) >= r.participantLimit(rm) {
		r.mu.Unlock()
		return nil, ErrFull
	}
	// The open period is judged again under the lock, before the roster
	// add (docs/100 D26): a pass is refused while an advance is due, and a
	// join of any kind that finds one due starts it.
	// A pass the gate verified against an epoch that has since ended (an
	// advance landed between the gate and here) is the old period's: it may
	// not join a room that asks, and is never re-signed under the new one.
	if grants.HasPass && grants.PassEpoch != rm.ask.epoch {
		if r.asksLocked(rm) && !grants.Creator && !grants.Keeper {
			r.mu.Unlock()
			return nil, fmt.Errorf("%w: the pass's open period ended", ErrForbidden)
		}
		grants.HasPass, grants.PassID = false, 0
	}
	if r.dueLocked(rm) {
		if grants.HasPass && r.asksLocked(rm) && !grants.Creator && !grants.Keeper {
			r.mu.Unlock()
			return nil, fmt.Errorf("%w: the pass's open period ended", ErrForbidden)
		}
		if !rm.ask.retrying {
			rm.ask.retrying = true
			go r.retryAdvance(norm, rm)
		}
	}
	// IDs are per-room and wrap after 65535 joins (a long-lived static
	// room gets there); skip any ID a live participant still holds.
	pid := rm.nextPID
	for {
		if _, live := rm.participants[pid]; pid != 0 && !live {
			break
		}
		pid++
	}
	p := &Participant{
		reg: r, room: rm, conn: conn,
		id: pid, kind: hello.ClientKind,
		grants: grants, firstState: creatorToken,
		wantVoice:  hello.WantCaps&wire.RoomCapVoice != 0,
		wantCamera: hello.WantCaps&wire.RoomCapCamera != 0 && grants.VouchedBy == nil,
		wantAsk:    hello.WantCaps&wire.RoomCapAsk != 0 && grants.VouchedBy == nil,
		passID:     grants.PassID, hasPass: grants.HasPass,
		outbox: make(chan []byte, outboxDepth), closed: make(chan struct{}),
	}
	rm.nextPID = pid + 1
	if rm.nextPID == 0 {
		rm.nextPID = 1
	}
	p.nick = rm.uniqueNickLocked(hello.Nickname, p.id)
	firstIn := len(rm.participants) == 0
	rm.participants[p.id] = p
	wasEmpty := r.clearEmptyGraceLocked(rm)
	stampOccupied := r.occupiedLocked(rm, firstIn)
	go p.writeLoop()
	// The joined event is sequenced first so the joiner's snapshot (which
	// already includes it) reports the seq the others are at; both under
	// the lock so no delta can slip between them.
	r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantJoined, Participant: p.recordLocked()}, p.id)
	p.enqueueLocked(r.stateRecordLocked(rm, p))
	r.sendVoiceRosterToLocked(rm, p)
	r.sendCameraRosterToLocked(rm, p)
	r.sendStreamOwnersToLocked(rm, p)
	r.sendTelemetryHelloToLocked(rm, p)
	r.sendAskStateToLocked(rm, p)
	if p.wantAsk {
		// Someone who can answer may have just arrived (D6).
		r.knockersDirtyLocked(rm)
	}
	p.firstState = nil
	rm.voiceOnly = false
	r.mu.Unlock()
	if wasEmpty {
		r.notifyEmpty(rm)
	}
	if stampOccupied {
		go r.store.Occupied(norm)
	}
	return p, nil
}

// Leave removes the participant. Idempotent; the transport calls it when
// the session ends for any reason. Attachments the participant made stay
// (a reload must not detach the broadcast — docs/44 §4.4); only the
// streaming flag on the roster goes with the session.
func (p *Participant) Leave() {
	p.leaveOnce.Do(func() {
		r := p.reg
		rm := p.room
		if p.share != nil {
			r.mu.Lock()
			r.companionLeaveLocked(p)
			close(p.closed)
			r.mu.Unlock()
			return
		}
		var voiceCloses []voiceClose
		var cameraFx cameraEffects
		defer func() {
			runVoiceCloses(voiceCloses)
			r.runCameraEffects(cameraFx)
		}()
		r.mu.Lock()
		if cur, ok := rm.participants[p.id]; ok && cur == p {
			delete(rm.participants, p.id)
			// A camera is bound to this control session too (docs/93 D6):
			// it ends now, whatever ended the session, and what the
			// participant could watch is closed and refused. Before the
			// ParticipantLeft below, so the roster that follows it is right.
			cameraFx = r.cameraParticipantGoneLocked(rm, p.id)
			// A voice session is bound to this participant ID; a reconnected
			// room session is a new participant, so the voice goes now, with
			// the non-terminal 4002 (docs/80 C4). A room ending has already
			// closed it with its own code.
			voiceCloses = r.closeParticipantVoiceLocked(rm, p.id, wire.CloseCodeServerDraining, voiceReasonLeft)
			r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantLeft, Participant: wire.RoomParticipant{ID: p.id}}, 0)
			// The bus event is published here rather than from the fan-out
			// funnel: p is the only thing that still knows the nickname, the
			// client kind and why this session ended.
			r.busParticipantLeftLocked(rm, p)
			if len(rm.participants) == 0 && !rm.ask.due {
				// The room was occupied until now (docs/100 D26).
				rm.ask.lastOccupied = r.opts.Now()
			}
			if p.wantAsk {
				r.knockersDirtyLocked(rm)
			}
			// A desktop share outlives its owner's session for the claim
			// grace (docs/100 D23).
			r.companionOwnerGoneLocked(rm, p.id)
		}
		nowEmpty := !rm.ended && len(rm.participants) == 0
		if nowEmpty {
			r.startEmptyGraceLocked(rm)
		}
		close(p.closed)
		r.mu.Unlock()
		if nowEmpty && rm.kind == rooms.KindDynamic {
			r.notifyEmpty(rm)
		}
	})
}

// writeLoop drains the outbox onto the conn. It ends when the participant
// leaves; a write error ends the session (the transport's read loop then
// calls Leave).
// closeSettle is how long the writer holds a room-ending close after the
// RoomEnding record went out, so the record reaches the client's reader
// before the session close discards it (see writeLoop). Long enough to put
// them in different packets and scheduling slots on any path; short enough
// that "room ended" still lands within one UI frame of the event.
const closeSettle = 250 * time.Millisecond

func (p *Participant) writeLoop() {
	ctx := context.Background()
	for {
		select {
		case <-p.closed:
			return
		case rec := <-p.outbox:
			if rec == nil {
				// closeAfterDrain's sentinel: everything queued before it
				// has been written. Hold closeSettle before the close so
				// the client READS it too — a session close resets every
				// stream (webtransport-go: CancelRead on session close,
				// which discards unread data), so a record and a close
				// that share a packet lose the record. The drain's window
				// before 4002 exists for the same reason (docs/22).
				select {
				case <-time.After(closeSettle):
				case <-p.closed:
				}
				p.conn.Close(p.closeCode, p.closeReason)
				p.Leave()
				return
			}
			if err := p.conn.Write(ctx, rec); err != nil {
				p.conn.Close(uint32(500), "control write failed")
				return
			}
		}
	}
}

// enqueueLocked queues one framed record; on overflow the participant is
// evicted with 4001 (non-terminal: a fresh session restores the credit),
// the R10 rule applied to control records.
func (p *Participant) enqueueLocked(rec []byte) {
	select {
	case p.outbox <- rec:
	default:
		p.reg.log.Warn("room participant unresponsive, evicting", "room_key", p.reg.opts.Obfuscate(p.room.code), "participant", p.id)
		// Called under the registry lock, which is also what the leave path
		// takes — so this is set before any Leave() can read it.
		p.leaveReason = events.ParticipantLeftTimeout
		go p.conn.Close(wire.CloseCodeSubscriberUnresponsive, "control queue overflow")
	}
}

// HandleCommand applies one RoomCommand from the participant's stream.
// Every failure goes back as a CommandRejected event; nothing here closes
// the session.
func (p *Participant) HandleCommand(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	// The wire parser normalizes broadcast IDs; a caller that builds the
	// command by hand (tests, the cluster proxy) may not have.
	if cmd.Kind == wire.RoomCommandAttach || cmd.Kind == wire.RoomCommandDetach {
		id, err := broadcastid.Normalize(cmd.BroadcastID)
		if err != nil {
			p.reject(cmd.Kind, wire.RoomRejectNotFound, "invalid broadcast id")
			return
		}
		cmd.BroadcastID = id
	}
	if p.share != nil {
		// A desktop companion attaches, detaches and resyncs; nothing else
		// (docs/100 D20).
		switch cmd.Kind {
		case wire.RoomCommandAttach, wire.RoomCommandDetach, wire.RoomCommandResync:
		default:
			p.reject(cmd.Kind, wire.RoomRejectForbidden, "not from the desktop app")
			return
		}
		if cmd.Kind == wire.RoomCommandResync {
			r.mu.Lock()
			if !rm.ended {
				r.sendCompanionStateLocked(rm, p)
			}
			r.mu.Unlock()
			return
		}
		r.mu.Lock()
		bound := p.share != nil && p.share.owner != 0 && rm.participants[p.share.owner] != nil
		r.mu.Unlock()
		if !bound {
			p.reject(cmd.Kind, wire.RoomRejectForbidden, "waiting for its owner")
			return
		}
	}
	switch cmd.Kind {
	case wire.RoomCommandAttach:
		p.attach(cmd)
	case wire.RoomCommandDetach:
		p.detach(cmd)
	case wire.RoomCommandSetNickname:
		r.mu.Lock()
		if rm.ended {
			r.mu.Unlock()
			return
		}
		p.nick = rm.uniqueNickLocked(cmd.Nickname, p.id)
		r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantUpdated, Participant: p.recordLocked()}, 0)
		r.mu.Unlock()
	case wire.RoomCommandEndRoom:
		r.mu.Lock()
		creator := p.grants.Creator
		dynamic := rm.kind == rooms.KindDynamic
		r.mu.Unlock()
		if !creator || !dynamic {
			p.reject(cmd.Kind, wire.RoomRejectForbidden, "only the creator can end a dynamic room")
			return
		}
		r.EndRoom(rm.code, wire.RoomEndReasonCreator)
	case wire.RoomCommandResync:
		r.mu.Lock()
		if !rm.ended {
			r.resyncLocked(rm, p)
		}
		r.mu.Unlock()
	case wire.RoomCommandPresentSecret:
		p.presentSecret(cmd.Secret)
	case wire.RoomCommandVoiceJoin:
		p.voiceJoin()
	case wire.RoomCommandCameraStart:
		p.cameraStart()
	case wire.RoomCommandCameraAttach:
		p.cameraAttach(cmd)
	case wire.RoomCommandCameraStop:
		p.cameraStop()
	case wire.RoomCommandCameraWatch:
		p.cameraWatch()
	case wire.RoomCommandAdmit:
		p.admit(cmd)
	case wire.RoomCommandDecline:
		p.decline(cmd)
	case wire.RoomCommandSetAskToJoin:
		p.setAskToJoin(cmd)
	case wire.RoomCommandRemove:
		p.remove(cmd)
	case wire.RoomCommandShareHandoff:
		p.shareHandoff()
	case wire.RoomCommandClaimShare:
		p.claimShare(cmd)
	case wire.RoomCommandReport:
		p.report(cmd)
	default:
		p.reject(cmd.Kind, wire.RoomRejectUnsupported, "unsupported command")
	}
}

// resyncLocked sends p the whole room again: its RoomState and everything
// that follows one.
func (r *Registry) resyncLocked(rm *room, p *Participant) {
	p.enqueueLocked(r.stateRecordLocked(rm, p))
	r.sendVoiceRosterToLocked(rm, p)
	r.sendCameraRosterToLocked(rm, p)
	r.sendStreamOwnersToLocked(rm, p)
	r.sendAskStateToLocked(rm, p)
}

// maxSecretTries is how many wrong secrets one session may present. After
// them the way in is a new join, which the transport's per-IP limiter rates.
// So a guesser gets at most this many tries per rated join, where a join with
// the secret gives one.
const maxSecretTries = 5

// presentSecret is a join's attach secret check (CheckJoinWith) from inside
// the room (docs/44 §4.8): the right one gives the participant the grants a
// join with it would have, and a RoomState that says so. Their session, and a
// call's voice and camera with it, goes on. The secret is never logged.
func (p *Participant) presentSecret(secret string) {
	const kind = wire.RoomCommandPresentSecret
	r := p.reg
	rm := p.room
	r.mu.Lock()
	switch {
	case rm.ended:
		r.mu.Unlock()
		return
	case rm.pop != "":
		r.mu.Unlock()
		p.reject(kind, wire.RoomRejectForbidden, "the party wall takes broadcasts from its PoP only")
		return
	case rm.kind == rooms.KindDynamic:
		// It has no secret, and withholds nothing.
		r.resyncLocked(rm, p)
		r.mu.Unlock()
		return
	case p.secretTries >= maxSecretTries:
		r.mu.Unlock()
		p.reject(kind, wire.RoomRejectLimit, "too many wrong secrets")
		return
	}
	code := rm.code
	r.mu.Unlock()

	// Resolved per try, outside the lock, as a join's is.
	resolved, found, err := r.store.AttachSecret(code)
	if err != nil {
		r.log.Warn("room attach secret unavailable", "room_key", r.opts.Obfuscate(code), "participant", p.id, "err", err)
		p.reject(kind, wire.RoomRejectUnavailable, "the secret could not be checked")
		return
	}

	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	expected := rm.attachSecret
	if found {
		expected = resolved
	}
	switch {
	case expected == "" && !found:
		// The room has no secret (any more): a join would attach freely.
	case secretMatches(secret, expected):
		p.grants.Keeper = true
	default:
		p.secretTries++
		r.mu.Unlock()
		p.reject(kind, wire.RoomRejectBadProof, "wrong secret")
		return
	}
	p.grants.AttachOK = true
	r.resyncLocked(rm, p)
	// A desktop companion's grants are its owner's (docs/100 D20).
	for _, b := range rm.shares {
		if b.session != nil && b.owner == p.id {
			r.sendCompanionStateLocked(rm, b.session)
		}
	}
	r.mu.Unlock()
	r.log.Info("room attach secret accepted", "room_key", r.opts.Obfuscate(code), "participant", p.id)
}

func (p *Participant) attach(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	r.mu.Lock()
	tokens := r.tokens
	attachOK := p.grants.AttachOK
	vouched := p.grants.VouchedBy
	r.mu.Unlock()
	if rm.pop != "" {
		// rm.pop is set at creation and on UpsertStatic under r.mu; a wall
		// never turns into a plain room while it has participants that
		// matter here, and a stale read only refuses once more.
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "the party wall takes broadcasts from its PoP only")
		return
	}
	if !attachOK {
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "attach key required")
		return
	}
	proven := tokens != nil && tokens.VerifyResume(cmd.BroadcastID, cmd.ResumeToken)
	byVouch := false
	if !proven && vouched != nil {
		if id, err := broadcastid.Normalize(cmd.BroadcastID); err == nil && vouched(id) {
			cmd.BroadcastID, proven, byVouch = id, true, true
		}
	}
	if !proven {
		p.reject(cmd.Kind, wire.RoomRejectBadProof, "resume token does not match")
		return
	}
	state, known := r.opts.Broadcasts.BroadcastState(cmd.BroadcastID)
	// A vouched reservation home has not pulled yet may be unknown here:
	// its tile shows away until an outsider's pull makes it live, as on the
	// wall (AttachVouched).
	if !known && !byVouch {
		p.reject(cmd.Kind, wire.RoomRejectNotFound, "broadcast not found")
		return
	}
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	// A party wall tile does not count (r.walls): the broadcast stays on
	// its wall and joins this room too (docs/76 item 34).
	if other, taken := r.attached[cmd.BroadcastID]; taken && other != rm.code {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectAlreadyAttached, "broadcast is in another room")
		return
	}
	owner, label := p.id, cmd.Label
	if p.share != nil {
		// A companion's attachment is its owner's, labelled with the owner's
		// name whatever the desktop app sent (docs/100 D20).
		owner = p.share.owner
		if o := rm.participants[owner]; o != nil {
			label = o.nick
		}
	}
	ownerP := rm.participants[owner]
	if existing := rm.find(cmd.BroadcastID); existing != nil {
		// Idempotent re-attach (a reconnected broadcaster): adopt ownership,
		// refresh the label, and re-flag the participant as streaming.
		existing.ownerPID = owner
		if label != "" {
			existing.label = rm.uniqueLabelLocked(label, existing.id)
		}
		r.companionAttachedLocked(rm, p, existing)
		existing.live, existing.viewers = state.Live, state.Viewers
		r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentUpdated, Attachment: existing.record()}, 0)
		if ownerP != nil {
			r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantUpdated, Participant: ownerP.recordLocked()}, 0)
		}
		r.mu.Unlock()
		r.notifyAttachments(rm)
		return
	}
	limit := rm.maxBroadcasts
	if limit <= 0 {
		limit = r.opts.MaxBroadcasts
	}
	// The shares this attach ends free their slots, or a swap in a full room
	// would be refused (docs/100 D21: the newest wins).
	if len(rm.attachments)-r.supersededByLocked(rm, p, cmd.BroadcastID) >= limit {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectLimit, "room has no free broadcast slot")
		return
	}
	a := r.attachLocked(rm, cmd.BroadcastID, label, state, owner)
	r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentAdded, Attachment: a.record()}, 0)
	// One screen per person (docs/100 D21).
	r.companionAttachedLocked(rm, p, a)
	if ownerP != nil {
		r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantUpdated, Participant: ownerP.recordLocked()}, 0)
	}
	r.mu.Unlock()
	r.log.Info("broadcast attached", "room_key", r.opts.Obfuscate(rm.code), "broadcast_key", r.opts.Obfuscate(cmd.BroadcastID))
	r.notifyAttachments(rm)
}

func (p *Participant) detach(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	a := rm.find(cmd.BroadcastID)
	if a == nil {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectNotFound, "broadcast is not attached")
		return
	}
	reason := uint8(wire.RoomDetachReasonPublisher)
	self := p.id
	if p.share != nil {
		self = p.share.owner
	}
	if a.ownerPID != self {
		if !p.grants.Creator || p.share != nil {
			r.mu.Unlock()
			p.reject(cmd.Kind, wire.RoomRejectForbidden, "only the attacher or the creator can detach")
			return
		}
		reason = wire.RoomDetachReasonCreator
	}
	owner := rm.participants[a.ownerPID]
	r.removeAttachmentLocked(rm, a, reason)
	// Stop sharing from the call ends the desktop app's share (D22).
	r.companionDetachedLocked(rm, p, a.id)
	if owner != nil {
		r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantUpdated, Participant: owner.recordLocked()}, 0)
	}
	r.mu.Unlock()
	r.notifyAttachments(rm)
}

// AttachVouched puts a party broadcast on its PoP's wall (docs/76 item 34).
// The home calls it for a wall record that arrived on pop's authenticated
// link, for an ID that PoP reserved, so there is no resume proof to check
// here: the link is the proof, and the caller has checked the reservation.
// The tile has no owner participant. It is the PoP's, and only a vouched
// DetachVouched removes it (Hide).
//
// ErrNotFound: no such room, or the ID does not parse. ErrForbidden: the
// room is not pop's wall. ErrAlreadyAttached: the broadcast is on another
// wall. An ordinary room it is in does not count: a party broadcast is on
// its wall and may be in one room as well. ErrMaxBroadcasts: the wall's
// spec.maxBroadcasts is reached. Re-attaching a tile already on the wall refreshes its label.
func (r *Registry) AttachVouched(code, pop, id, label string) error {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return ErrNotFound
	}
	id, err = broadcastid.Normalize(id)
	if err != nil {
		return ErrNotFound
	}
	if !utf8.ValidString(label) {
		label = ""
	}
	label = truncate(label, wire.MaxRoomLabelLen)
	// Queried before r.mu (prefetchStates explains the lock order). A
	// reservation the fleet has not forwarded yet is unknown or away: the
	// tile shows away until an outsider's pull makes it live.
	state, _ := r.opts.Broadcasts.BroadcastState(id)
	r.mu.Lock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		r.mu.Unlock()
		return ErrNotFound
	}
	if rm.pop == "" || rm.pop != pop {
		r.mu.Unlock()
		return fmt.Errorf("%w: not this PoP's wall", ErrForbidden)
	}
	if other, taken := r.walls[id]; taken && other != rm.code {
		r.mu.Unlock()
		return fmt.Errorf("%w: broadcast is on another wall", ErrAlreadyAttached)
	}
	if existing := rm.find(id); existing != nil {
		relabelled := label != "" && label != existing.label
		if relabelled {
			existing.label = rm.uniqueLabelLocked(label, existing.id)
			r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentUpdated, Attachment: existing.record()}, 0)
		}
		r.mu.Unlock()
		if relabelled {
			r.notifyAttachments(rm)
		}
		return nil
	}
	limit := rm.maxBroadcasts
	if limit <= 0 {
		limit = r.opts.MaxBroadcasts
	}
	if len(rm.attachments) >= limit {
		r.mu.Unlock()
		return ErrMaxBroadcasts
	}
	a := r.attachLocked(rm, id, label, state, 0)
	r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentAdded, Attachment: a.record()}, 0)
	r.mu.Unlock()
	r.log.Info("broadcast attached to the party wall", "room_key", r.opts.Obfuscate(rm.code), "broadcast_key", r.opts.Obfuscate(id), "pop", pop)
	r.notifyAttachments(rm)
	return nil
}

// DetachVouched takes a party broadcast off its PoP's wall (Hide, or the
// broadcast ended at the PoP). ErrNotFound when it is not on the wall;
// ErrForbidden when the room is not pop's wall.
func (r *Registry) DetachVouched(code, pop, id string) error {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return ErrNotFound
	}
	id, err = broadcastid.Normalize(id)
	if err != nil {
		return ErrNotFound
	}
	r.mu.Lock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		r.mu.Unlock()
		return ErrNotFound
	}
	if rm.pop == "" || rm.pop != pop {
		r.mu.Unlock()
		return fmt.Errorf("%w: not this PoP's wall", ErrForbidden)
	}
	a := rm.find(id)
	if a == nil {
		r.mu.Unlock()
		return ErrNotFound
	}
	r.removeAttachmentLocked(rm, a, wire.RoomDetachReasonPublisher)
	r.mu.Unlock()
	r.notifyAttachments(rm)
	return nil
}

func (p *Participant) reject(cmdKind, reason uint8, msg string) {
	r := p.reg
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.room.ended {
		return
	}
	// Addressed to one participant, so it does not advance the room
	// sequence (the others would see a gap); it carries the current one.
	rec, err := wire.AppendRoomEvent(nil, wire.RoomEvent{Seq: p.room.seq, Kind: wire.RoomEventCommandRejected, Command: cmdKind, Reason: reason, Message: msg})
	if err != nil {
		return
	}
	p.enqueueLocked(frame(rec))
}

// --- room helpers (all *Locked) ---------------------------------------

func (rm *room) find(id string) *attachment {
	for _, a := range rm.attachments {
		if a.id == id {
			return a
		}
	}
	return nil
}

func (a *attachment) record() wire.RoomAttachment {
	return wire.RoomAttachment{BroadcastID: a.id, Label: a.label, Live: a.live, ViewerCount: uint32(a.viewers)}
}

func (p *Participant) recordLocked() wire.RoomParticipant {
	var flags uint8
	for _, a := range p.room.attachments {
		if a.ownerPID == p.id {
			flags |= wire.RoomParticipantFlagStreaming
			break
		}
	}
	return wire.RoomParticipant{ID: p.id, Kind: p.kind, Flags: flags, Nickname: p.nick, Identity: p.identity}
}

// uniqueNickLocked returns nick, or nick suffixed " (n)" until it is unique
// in the room (docs/44 D10). An empty or invalid nickname becomes
// "guest-<id>". The result always fits MaxRoomNicknameLen.
func (rm *room) uniqueNickLocked(nick string, self uint16) string {
	nick = strings.TrimSpace(nick)
	if nick == "" || !utf8.ValidString(nick) {
		nick = fmt.Sprintf("guest-%d", self)
	}
	nick = truncate(nick, wire.MaxRoomNicknameLen)
	taken := func(n string) bool {
		for id, p := range rm.participants {
			if id != self && p.nick == n {
				return true
			}
		}
		return false
	}
	if !taken(nick) {
		return nick
	}
	for n := 2; ; n++ {
		suffix := fmt.Sprintf(" (%d)", n)
		cand := truncate(nick, wire.MaxRoomNicknameLen-len(suffix)) + suffix
		if !taken(cand) {
			return cand
		}
	}
}

// uniqueLabelLocked is uniqueNickLocked for tile labels: a label already on
// another attachment in the room is suffixed " (n)". Two broadcasts from one
// person — the broadcaster page feeds one name to both the nickname and the
// label — would otherwise be two identical tiles (2026-09-06). An empty
// label stays empty (the clients show the broadcast ID for it).
func (rm *room) uniqueLabelLocked(label, self string) string {
	label = strings.TrimSpace(label)
	if label == "" {
		return ""
	}
	label = truncate(label, wire.MaxRoomLabelLen)
	taken := func(l string) bool {
		for _, a := range rm.attachments {
			if a.id != self && a.label == l {
				return true
			}
		}
		return false
	}
	if !taken(label) {
		return label
	}
	for n := 2; ; n++ {
		suffix := fmt.Sprintf(" (%d)", n)
		cand := truncate(label, wire.MaxRoomLabelLen-len(suffix)) + suffix
		if !taken(cand) {
			return cand
		}
	}
}

func truncate(s string, max int) string {
	for len(s) > max {
		_, size := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-size]
	}
	return s
}

func (r *Registry) attachLocked(rm *room, id, label string, state BroadcastState, owner uint16) *attachment {
	label = rm.uniqueLabelLocked(label, id)
	a := &attachment{id: id, label: label, live: state.Live, viewers: state.Viewers, attachedAt: r.opts.Now(), ownerPID: owner}
	rm.attachments = append(rm.attachments, a)
	r.slotsLocked(rm)[id] = rm.code
	// A static room has no birth of its own — it is a definition, loaded on
	// every pod at every start — so the contract puts its room.opened at its
	// first attach, which is when it becomes a thing to watch (the schema
	// says exactly that). Once per room here, not per 0→1 transition, or a
	// room whose streams come and go would open again and again without ever
	// closing.
	if rm.kind == rooms.KindStatic && !rm.openedPublished {
		rm.openedPublished = true
		r.busRoomOpenedLocked(rm)
	}
	// Published HERE rather than beside the participant-facing
	// AttachmentAdded event, because this is the funnel every attach goes
	// through: a mint's first broadcast and an adoption's re-attach have no
	// participants to notify yet, and a consumer that learned about streams
	// only from the notify path would never see them.
	r.busAttachedLocked(rm, a)
	return a
}

func (r *Registry) removeAttachmentLocked(rm *room, a *attachment, reason uint8) {
	for i, x := range rm.attachments {
		if x == a {
			rm.attachments = append(rm.attachments[:i], rm.attachments[i+1:]...)
			break
		}
	}
	delete(r.slotsLocked(rm), a.id)
	r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentRemoved, Attachment: wire.RoomAttachment{BroadcastID: a.id}, Reason: reason}, 0)
}

// rekindLocked moves a held room's tiles between r.attached and r.walls
// as it turns into a party wall (pop set) or stops being one. A tile whose
// broadcast the other map already gives to another room goes.
func (r *Registry) rekindLocked(rm *room, pop string) {
	from := r.slotsLocked(rm)
	keep := rm.attachments[:0]
	var gone []*attachment
	rm.pop = pop
	to := r.slotsLocked(rm)
	for _, a := range rm.attachments {
		delete(from, a.id)
		if other, taken := to[a.id]; taken && other != rm.code {
			gone = append(gone, a)
			continue
		}
		to[a.id] = rm.code
		keep = append(keep, a)
	}
	rm.attachments = keep
	for _, a := range gone {
		r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentRemoved, Attachment: wire.RoomAttachment{BroadcastID: a.id}, Reason: wire.RoomDetachReasonPublisher}, 0)
	}
}

// broadcastLocked assigns the next seq and enqueues one event to every
// participant except skip (0 = nobody).
func (r *Registry) broadcastLocked(rm *room, ev wire.RoomEvent, skip uint16) {
	rm.seq++
	ev.Seq = rm.seq
	rec, err := wire.AppendRoomEvent(nil, ev)
	if err != nil {
		r.log.Error("room event encode failed", "err", err)
		return
	}
	framed := frame(rec)
	for id, p := range rm.participants {
		if id == skip {
			continue
		}
		p.enqueueLocked(framed)
	}
	// A bound desktop companion follows the room as its owner does.
	for _, b := range rm.shares {
		if b.session != nil && b.owner != 0 {
			b.session.enqueueLocked(framed)
		}
	}
	// The same transition, onto the R50 bus. One funnel for both audiences:
	// a second list of transitions would be a second list to keep in step.
	r.busEventLocked(rm, ev)
	// The camera roster carries the stream owners (docs/93 D4), which any
	// of these events may have changed; unchanged, nothing is sent.
	r.pushCameraRosterLocked(rm)
	r.pushStreamOwnersLocked(rm)
	// Someone came, went or changed their name: what a peeker is shown may
	// have changed too (peek.go). Unchanged, nothing is sent there either.
	r.peekDirtyLocked(rm)
}

func (r *Registry) stateRecordLocked(rm *room, p *Participant) []byte {
	var flags uint8
	if rm.kind == rooms.KindDynamic {
		flags |= wire.RoomStateFlagDynamic
	}
	if p.grants.Creator {
		flags |= wire.RoomStateFlagCreator
	}
	if p.grants.AttachOK {
		flags |= wire.RoomStateFlagAttachOK
	}
	var caps uint8
	if rm.voice != nil {
		caps |= wire.RoomCapVoice
	}
	// Per participant, unlike voice's bit (docs/93 D3 rule a): every parser
	// shipped before R89 rejects 0x04, so only a session that asked for it
	// may see it.
	if rm.cam != nil && p.wantCamera {
		caps |= wire.RoomCapCamera
	}
	// R97's bit follows the same rule (docs/100 D11): only to a session
	// that asked, in a room with cameras.
	if rm.cam != nil && p.wantAsk {
		caps |= wire.RoomCapAsk
	}
	st := wire.RoomState{Flags: flags, Caps: caps, Seq: rm.seq, YourID: p.id, Code: rm.display, DisplayName: rm.name, CreatorToken: p.firstState, Key: r.roomKey(rm.code)}
	for _, a := range rm.attachments {
		st.Attachments = append(st.Attachments, a.record())
	}
	ids := make([]int, 0, len(rm.participants))
	for id := range rm.participants {
		ids = append(ids, int(id))
	}
	sort.Ints(ids)
	for _, id := range ids {
		st.Participants = append(st.Participants, rm.participants[uint16(id)].recordLocked())
	}
	rec, err := wire.AppendRoomState(nil, st)
	if err != nil {
		r.log.Error("room state encode failed", "err", err)
		return nil
	}
	return frame(rec)
}

// roomKey is the room's HMAC'd handle as raw bytes for RoomState (docs/44
// D16): the obfuscator yields the same 12-hex digest /statusz is keyed by;
// decoded here so the client can report it to telemetry. Nil when the
// obfuscator is not the fleet HMAC (tests with the identity obfuscator).
func (r *Registry) roomKey(code string) []byte {
	key, err := hex.DecodeString(r.opts.Obfuscate(code))
	if err != nil || len(key) != wire.RoomKeySize {
		return nil
	}
	return key
}

func frame(msg []byte) []byte {
	rec, err := wire.AppendRoomRecord(nil, msg)
	if err != nil {
		return nil
	}
	return rec
}

// startEmptyGraceLocked arms the empty timer for a dynamic room; static
// rooms never end on their own (docs/44 D7).
func (r *Registry) startEmptyGraceLocked(rm *room) {
	if rm.kind != rooms.KindDynamic || rm.ended || rm.emptyTimer != nil {
		return
	}
	rm.emptySince = r.opts.Now()
	code := rm.code
	rm.emptyGen++
	gen := rm.emptyGen
	rm.emptyTimer = r.opts.AfterFunc(r.opts.EmptyGrace, func() {
		// Only THIS arm may end the room: a callback that lost the lock
		// race to a Join+Leave pair sees a newer generation and yields to
		// the fresh grace (the reload-at-expiry case, docs/44 D7).
		r.mu.Lock()
		cur, ok := r.rooms[code]
		expired := ok && cur == rm && len(rm.participants) == 0 && rm.emptyTimer != nil && rm.emptyGen == gen
		r.mu.Unlock()
		if expired {
			r.EndRoom(code, wire.RoomEndReasonEmpty)
		}
	})
}

// clearEmptyGraceLocked disarms the empty timer; reports whether one was
// armed (so the caller can tell the store the room is populated again).
func (r *Registry) clearEmptyGraceLocked(rm *room) bool {
	if rm.emptyTimer == nil {
		return false
	}
	rm.emptyTimer.Stop()
	rm.emptyTimer = nil
	rm.emptySince = time.Time{}
	return true
}

// EndRoom ends a room (docs/44 §4.4 step 4): every participant gets a
// RoomEnding event and then 4007, attachments are released (the broadcasts
// themselves are untouched, D1), and the room is forgotten. Idempotent.
func (r *Registry) EndRoom(code string, reason uint8) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return
	}
	r.mu.Lock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		r.mu.Unlock()
		return
	}
	rm.ended = true
	// The participants are about to be closed; they are not leaving, the room
	// is ending under them. A re-home has already said its own piece and is
	// not overwritten.
	if rm.leaveReason == "" {
		rm.leaveReason = events.ParticipantLeftRoomEnded
	}
	r.clearEmptyGraceLocked(rm)
	delete(r.rooms, norm)
	r.store.Unhomed(norm)
	for _, a := range rm.attachments {
		delete(r.slotsLocked(rm), a.id)
	}
	releasing := rm.releasing
	// A room that is only moving ends for nobody: RoomEnding is what a
	// client shows as "the room ended" (and all Chrome acts on, since it
	// never reads the close code), so a re-home sends none and its sessions
	// just close, which every client answers by reconnecting.
	if !releasing {
		r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventRoomEnding, Reason: reason}, 0)
	}
	r.busRoomClosedLocked(rm, reason)
	parts := make([]*Participant, 0, len(rm.participants))
	for _, p := range rm.participants {
		parts = append(parts, p)
	}
	// Voice goes with the room (docs/80 D17): terminally when it ended, and
	// with the non-terminal 4002 when it is only moving to another home —
	// the browser rejoins voice with a fresh ticket from the new one.
	voiceCode, voiceReason := uint32(wire.CloseCodeVoiceRemoved), voiceReasonRoomEnded
	if releasing {
		voiceCode, voiceReason = wire.CloseCodeServerDraining, voiceReasonRoomMoved
	}
	voiceCloses := r.closeVoiceSessionsLocked(rm, voiceCode, voiceReason)
	hadVoice := rm.voice != nil
	// Cameras go with the room, ended or moved (docs/93 D6): a new home has
	// neither the roster nor the nonces, so nothing carries over.
	cameraFx := r.closeCamerasLocked(rm)
	peekCloses := r.endPeeksLocked(rm)
	r.endKnocksLocked(rm)
	peekCloses = append(peekCloses, r.endCompanionsLocked(rm)...)
	r.mu.Unlock()
	runVoiceCloses(voiceCloses)
	r.runCameraEffects(cameraFx)
	for _, c := range peekCloses {
		c()
	}
	if hadVoice {
		r.notifyVoiceChanged()
	}
	r.log.Info("room ended", "room_key", r.opts.Obfuscate(norm), "kind", rm.kind, "reason", reason)
	// Terminal 4007 when the room ended; the non-terminal 4002 when it is
	// moving, as its voice, peek and knock sessions above already get, so
	// every session reconnects wherever the room now lives.
	partCode, partReason := uint32(wire.CloseCodeRoomEnded), "room ended"
	if releasing {
		partCode, partReason = wire.CloseCodeServerDraining, "room re-homed"
	}
	for _, p := range parts {
		// Let the writer flush the RoomEnding record, then close: the
		// close is what the client acts on, the event is what it shows.
		p.closeAfterDrain(partCode, partReason)
	}
	// A room that only moved did not end: the store would delete the CR it
	// lives on in at its next home.
	if !releasing {
		r.store.RoomEnded(norm)
	}
}

// closeAfterDrain closes the conn once queued records are written (or after
// a short bound), then marks the participant gone.
func (p *Participant) closeAfterDrain(code uint32, reason string) {
	// In-order, through the writer: a nil record is the sentinel the
	// writeLoop turns into the close once every record queued ahead of it
	// is on the wire. Polling "outbox empty" was not the same thing — the
	// outbox empties the instant the writer DEQUEUES the last record,
	// before its Write returns, and a client whose session closed mid-write
	// never sees the RoomEnding the close was supposed to follow.
	p.closeCode, p.closeReason = code, reason
	select {
	case p.outbox <- nil:
	default:
		// The outbox is full: this participant is not draining, and the
		// eviction rule (enqueueLocked) already applies. Close now rather
		// than wait on a writer that may be stuck behind it.
		go func() {
			p.conn.Close(code, reason)
			p.Leave()
		}()
	}
}

// PublisherClosed is the hub's OnPublisherClosed hook: the broadcast's
// publisher went away (grace started). Its attachment flips to away.
func (r *Registry) PublisherClosed(id string) {
	r.setLive(id, false)
	if norm, err := broadcastid.Normalize(id); err == nil {
		r.setCameraLive(norm, false)
	}
}

// BroadcastExpired is the hub's OnBroadcastExpired hook: grace GC deleted
// the broadcast, so its attachments are removed (docs/44 §4.4
// "Attachment"): its room's and its party wall's.
func (r *Registry) BroadcastExpired(id string) {
	norm, err := broadcastid.Normalize(id)
	if err != nil {
		return
	}
	r.cameraGone(norm, false)
	r.mu.Lock()
	rms := r.roomsOfLocked(norm)
	for _, rm := range rms {
		a := rm.find(norm)
		if a == nil {
			continue
		}
		owner := rm.participants[a.ownerPID]
		r.removeAttachmentLocked(rm, a, wire.RoomDetachReasonExpired)
		if owner != nil {
			r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantUpdated, Participant: owner.recordLocked()}, 0)
		}
	}
	r.mu.Unlock()
	for _, rm := range rms {
		r.notifyAttachments(rm)
	}
}

func (r *Registry) setLive(id string, live bool) {
	norm, err := broadcastid.Normalize(id)
	if err != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, rm := range r.roomsOfLocked(norm) {
		if a := rm.find(norm); a != nil && a.live != live {
			a.live = live
			r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentUpdated, Attachment: a.record()}, 0)
		}
	}
}

// Refresh re-reads every attachment's state from the hub and pushes an
// AttachmentUpdated for each change (viewer counts, and the live flag in
// case a hook was missed). RunRefresh calls it on a ticker. With a shared
// store (cluster mode) it is also the expiry path for an
// attachment homed away from its origin: no local hub and no lease means
// the broadcast is gone fleet-wide, and the attachment goes the way
// BroadcastExpired takes it.
//
// The hub is queried with r.mu RELEASED: hub.StartPublish holds the hub
// lock while it asks IDReserved → Has, which takes r.mu, so asking the hub
// under r.mu is an AB/BA deadlock (review finding 1). Snapshot, query,
// re-lock, re-find — an attachment may have gone in between.
func (r *Registry) Refresh() {
	r.refreshCameras()
	type probe struct {
		rm *room
		id string
	}
	r.mu.Lock()
	var probes []probe
	for _, rm := range r.rooms {
		for _, a := range rm.attachments {
			probes = append(probes, probe{rm: rm, id: a.id})
		}
	}
	r.mu.Unlock()
	for _, p := range probes {
		state, known := r.opts.Broadcasts.BroadcastState(p.id)
		if !known {
			if r.store.Shared() {
				// Cluster mode: the origin's expiry hook landed on the
				// origin pod's registry, not here. The fleet-wide source
				// saying "unknown" is the same fact, so take the same
				// path (participants told, the CR's list rewritten).
				r.BroadcastExpired(p.id)
				continue
			}
			// Single-pod mode: the expiry hook handles removal; a missed
			// one is caught by the next hook delivery, never by a poll.
			continue
		}
		r.mu.Lock()
		if !p.rm.ended {
			if a := p.rm.find(p.id); a != nil && (state.Live != a.live || state.Viewers != a.viewers) {
				a.live, a.viewers = state.Live, state.Viewers
				r.broadcastLocked(p.rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentUpdated, Attachment: a.record()}, 0)
			}
		}
		r.mu.Unlock()
	}
}

// RunRefresh runs Refresh on the configured interval until ctx ends.
func (r *Registry) RunRefresh(ctx context.Context) {
	t := time.NewTicker(r.opts.RefreshInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r.Refresh()
		}
	}
}

// notifyEmpty tells the store whether the room is empty: as it is when
// the write starts, not as it was when the caller changed it, so a last
// departure and a first arrival cannot land the wrong way round.
func (r *Registry) notifyEmpty(rm *room) {
	rm.statusMu.Lock()
	defer rm.statusMu.Unlock()
	r.mu.Lock()
	ended, empty := rm.ended, len(rm.participants) == 0
	r.mu.Unlock()
	if !ended {
		r.store.RoomEmpty(rm.code, empty)
	}
}

// notifyAttachments hands the store the current attachment list.
func (r *Registry) notifyAttachments(rm *room) {
	rm.statusMu.Lock()
	defer rm.statusMu.Unlock()
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	list := rm.attachmentList()
	r.mu.Unlock()
	r.store.AttachmentsChanged(rm.code, list)
}

// attachmentList is the room's attachments as the store keeps them. Under
// Registry.mu.
func (rm *room) attachmentList() []rooms.Attachment {
	list := make([]rooms.Attachment, 0, len(rm.attachments))
	for _, a := range rm.attachments {
		list = append(list, rooms.Attachment{BroadcastID: a.id, Label: a.label, AttachedAt: metaTime(a.attachedAt)})
	}
	return list
}

// Attachments returns the current attachments of a room.
func (r *Registry) Attachments(code string) []rooms.Attachment {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[norm]
	if !ok {
		return nil
	}
	return rm.attachmentList()
}

// AdoptDynamic recreates a dynamic room from its CR on this pod (cluster
// adoption, docs/44 §4.5): attachments are rebuilt from the CR, the roster
// starts empty, and the empty grace is armed so an adopted room nobody
// rejoins still ends. Returns false when the code is already live here.
func (r *Registry) AdoptDynamic(cr *rooms.Room) bool {
	norm, err := rooms.NormalizeCode(cr.Name)
	if err != nil {
		return false
	}
	states := r.prefetchStates(cr.Status.Attachments)
	mumble := r.validMumble(norm, cr.Spec.Integrations.Mumble)
	voiceChanged := false
	defer func() {
		if voiceChanged {
			r.notifyVoiceChanged()
		}
	}()
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.rooms[norm]; exists {
		return false
	}
	rm := &room{
		code: norm, display: rooms.DisplayCode(cr), kind: rooms.KindDynamic,
		creatorFP: cr.Status.CreatorTokenFingerprint, createdAt: r.opts.Now(),
	}
	// This room is not being born here; the participants that dial this pod
	// within the window are rejoining, and their bus events say so
	// (docs/51 D9). No room.opened is published for an adoption: the room did
	// not open, it moved.
	rm.rejoinUntil = r.opts.Now().Add(r.rejoinWindow())
	if cr.Status.CreatedAt != nil {
		rm.createdAt = cr.Status.CreatedAt.Time
	}
	// The room arrived here from somewhere else. Say so BEFORE the streams
	// that came with it: room.home_changed, then a room.attached per stream,
	// then the rejoining participants — the order is how a consumer tells a
	// re-home from an ordinary attach (docs/51 D9). This is also the one
	// event in a re-home a consumer can rely on, because the pod that LOST
	// the room may have been deleted without publishing anything;
	// status.lease.holder still names it, when the record has it.
	var previousPod string
	if cr.Status.Lease != nil {
		previousPod = cr.Status.Lease.Holder
	}
	// A room minted with voice keeps it across a re-home: the CR carries the
	// mapping and -voice-max-rooms was paid at mint. So does its camera
	// setting (docs/93 D25). The cameras themselves do not: the roster and
	// the nonces stayed with the old home.
	voiceChanged = r.homeLocked(rm, roomSeed{
		ask: AskStateFromCR(cr), mumble: mumble, cameras: camerasWanted(cr), attachments: states,
		announce: func() { r.busHomeChangedLocked(rm, previousPod) },
	})
	return true
}

// rejoinWindow is how long after an adoption an arrival still reads as a
// reconnection. The empty-grace is the deployment's own answer to "how long
// does a client take to come back" (docs/44 D7 says to keep it longer than a
// reconnect interval), with a floor so a zero or tiny grace does not make the
// window meaningless.
func (r *Registry) rejoinWindow() time.Duration {
	if g := r.opts.EmptyGrace; g > minRejoinWindow {
		return g
	}
	return minRejoinWindow
}

// RoomStats is one row of the /statusz rooms section, keyed by the HMAC'd
// code (docs/44 §4.10).
type RoomStats struct {
	Kind         string `json:"kind"`
	Participants int    `json:"participants"`
	Attachments  int    `json:"attachments"`
	// Role is "home" on the pod holding the room; "proxy" rows are added
	// by the transport for sessions it forwards elsewhere (RM3).
	Role       string `json:"role"`
	EmptySince string `json:"emptySince,omitempty"`
	// Voice (R79, docs/80): set only on a voice-live room's home row, so a
	// relay without voice serves exactly the pre-R79 rows.
	VoiceLive     bool   `json:"voiceLive,omitempty"`
	VoiceSessions int    `json:"voiceSessions,omitempty"`
	VoiceObserver string `json:"voiceObserver,omitempty"`
	// VoicePrivateRequested and VoicePrivate are R91's (docs/95 D13): the
	// room asked the bridge for a locked channel, and what participants
	// are told right now. Both absent in every other room.
	VoicePrivateRequested bool `json:"voicePrivateRequested,omitempty"`
	VoicePrivate          bool `json:"voicePrivate,omitempty"`
	// Cameras (R89, docs/93): set only on the home row of a room that has
	// cameras, so a relay without them serves exactly the earlier rows.
	// Counts only: a camera's broadcast is a row of its own under
	// broadcasts, labelled kind camera, and the two are not linked here.
	CamerasOn       bool `json:"camerasOn,omitempty"`
	Cameras         int  `json:"cameras,omitempty"`
	CamerasStarting int  `json:"camerasStarting,omitempty"`
	// Peeks (R91 CL9, docs/95 §5.9): sessions looking at the room without
	// being in it, on its home row. A count and nothing else; they are not
	// in Participants.
	Peeks int `json:"peeks,omitempty"`
	// AskToJoin, Knocks and Companions are R97's (docs/100 §5.9, §5.11):
	// the room asks, how many wait to be let in, and how many desktop apps
	// share as someone in it. Counts only: no name, address or pass.
	AskToJoin  bool `json:"askToJoin,omitempty"`
	Knocks     int  `json:"knocks,omitempty"`
	Companions int  `json:"companions,omitempty"`
}

// Stats snapshots every room this pod holds.
func (r *Registry) Stats() map[string]RoomStats {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]RoomStats, len(r.rooms))
	for code, rm := range r.rooms {
		row := RoomStats{Kind: rm.kind, Participants: len(rm.participants), Attachments: len(rm.attachments), Role: "home"}
		if rm.voice != nil {
			row.VoiceLive, row.VoiceSessions, row.VoiceObserver = true, len(rm.voice.sessions), voiceObserverState(rm.voice)
			row.VoicePrivateRequested, row.VoicePrivate = voicePrivateAskedLocked(rm), voicePrivateLocked(rm)
		}
		if !rm.emptySince.IsZero() {
			row.EmptySince = rm.emptySince.UTC().Format(time.RFC3339)
		}
		if rm.cam != nil {
			row.CamerasOn = true
			row.Cameras, row.CamerasStarting = cameraCountsLocked(rm)
		}
		row.Peeks = len(rm.peekers)
		row.AskToJoin = r.asksLocked(rm)
		row.Knocks = len(rm.ask.knocks)
		row.Companions = len(rm.shares)
		out[r.opts.Obfuscate(code)] = row
	}
	return out
}

// AdminRooms snapshots every room this pod is HOME for, with raw codes, the
// roster and live attachment state, for the ops listener's
// GET /internal/admin/rooms (R49, docs/50 D2). It walks the rooms under the
// lock the way the hub's AdminStats walks hubs.
//
// Proxy sessions are not rooms here — a proxy pod has nothing in r.rooms —
// so a consumer that merges every pod's answer sees each room once. Rows are
// sorted by code and participants by ID, so the response is stable.
func (r *Registry) AdminRooms() []adminapi.Room {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]adminapi.Room, 0, len(r.rooms))
	for code, rm := range r.rooms {
		// A room homed only for its voice is not live (docs/80 D12).
		if rm.ended || rm.voiceOnly {
			continue
		}
		row := adminapi.Room{
			Code: code, Key: r.opts.Obfuscate(code), Kind: rm.kind,
			DisplayCode: rm.display, DisplayName: rm.name, CreatedAt: rm.createdAt.UTC(),
			Attachments:  make([]adminapi.RoomAttachment, 0, len(rm.attachments)),
			Participants: make([]adminapi.RoomParticipant, 0, len(rm.participants)),
			AskToJoin:    r.asksLocked(rm), Knocks: len(rm.ask.knocks),
		}
		if !rm.emptySince.IsZero() {
			t := rm.emptySince.UTC()
			row.EmptySince = &t
		}
		for _, a := range rm.attachments {
			row.Attachments = append(row.Attachments, adminapi.RoomAttachment{
				BroadcastID: a.id, Label: a.label, Live: a.live, Viewers: a.viewers,
				AttachedAt: a.attachedAt.UTC(),
			})
		}
		for _, p := range rm.participants {
			rec := p.recordLocked()
			row.Participants = append(row.Participants, adminapi.RoomParticipant{
				ID: int(rec.ID), Nickname: rec.Nickname, ClientKind: clientKind(rec.Kind),
				Streaming: rec.Flags&wire.RoomParticipantFlagStreaming != 0,
				Speaking:  rec.Flags&wire.RoomParticipantFlagSpeaking != 0,
				Identity:  rec.Identity,
			})
		}
		sort.Slice(row.Participants, func(i, j int) bool { return row.Participants[i].ID < row.Participants[j].ID })
		out = append(out, row)
	}
	r.mu.Unlock()
	// The store is read outside r.mu, as everywhere else (docs/103 D15:
	// the participant routes take the epoch this row shows).
	for i := range out {
		if e, ok := r.store.Epoch(out[i].Code); ok {
			out[i].Epoch = e
		}
	}
	r.mu.Lock()
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out
}

// Totals are the fleet-facing gauges (metrics).
type Totals struct {
	Static, Dynamic, Participants, Attachments int
	// VoiceLive and VoiceSessions are R79's (docs/80); zero without voice.
	VoiceLive, VoiceSessions int
	// CameraRooms and Cameras are R89's (docs/93); zero without cameras.
	CameraRooms, Cameras int
	// AskRooms, Knocks and Companions are R97's gauges; KnockOutcomes and
	// Removals its counters, cumulative since the process started.
	AskRooms, Knocks, Companions int
	KnockOutcomes                KnockOutcomes
	Removals                     uint64
}

// KnockOutcomes counts how knocks ended (gawk_room_knocks_total{outcome}).
type KnockOutcomes struct {
	LetIn, Declined, Cancelled, Expired, Ended, Refused uint64
}

// TotalStats sums across rooms.
func (r *Registry) TotalStats() Totals {
	r.mu.Lock()
	defer r.mu.Unlock()
	var t Totals
	for _, rm := range r.rooms {
		if rm.kind == rooms.KindDynamic {
			t.Dynamic++
		} else {
			t.Static++
		}
		t.Participants += len(rm.participants)
		t.Attachments += len(rm.attachments)
		if rm.voice != nil {
			t.VoiceLive++
			t.VoiceSessions += len(rm.voice.sessions)
		}
		if rm.cam != nil {
			t.CameraRooms++
			t.Cameras += len(rm.cam.entries)
		}
		if r.asksLocked(rm) {
			t.AskRooms++
		}
		t.Knocks += len(rm.ask.knocks)
		t.Companions += len(rm.shares)
	}
	t.KnockOutcomes = r.knockOutcomes
	t.Removals = r.removals
	return t
}

func decodeHex(s string) ([]byte, error) {
	if len(s) != wire.RoomCreatorTokenSize*2 {
		return nil, fmt.Errorf("token length %d", len(s))
	}
	return hex.DecodeString(s)
}
