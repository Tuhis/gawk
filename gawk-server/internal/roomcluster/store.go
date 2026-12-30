// Package roomcluster is the cluster-mode half of rooms (R42, docs/44 §4.3,
// §4.5, RM3): the Room custom resource as the fleet's shared truth, and the
// home-pod lease on its status with the R17 origin-lease semantics
// (internal/cluster) — claim, generation CAS, renew, release on drain,
// force-take on a stale lease, a leaderless janitor.
//
// It sits between the room registry (internal/roomsrv, which knows nothing
// about Kubernetes) and the Kubernetes API (a dynamic client, the R39 Ban
// pattern: hand-written types, no code generator, no controller-runtime).
// It is the registry's roomsrv.Store; the transport asks it who
// homes a room (Resolve), whether this pod does (Holding), and to take one
// over (Adopt).
//
// Like internal/cluster, the whole package is dormant unless -cluster-mode
// is on: no Kubernetes client is constructed otherwise, so a single-pod relay
// with rooms is byte-identical to RM2 (docs/44 §4.3, "non-cluster mode").
package roomcluster

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/tools/cache"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Defaults. The lease timings mirror internal/cluster (docs/22 Decision 8):
// renew every ~5 s against a 15 s lease, so a dead home is adoptable within
// one lease duration — comfortably inside the client reconnect window. The
// stale window is the janitor's "long window" (docs/44 §4.5): a dynamic
// room whose home has been silent this long AND whose roster emptied
// longer than the empty grace ago is garbage.
const (
	DefaultLeaseDuration   = 15 * time.Second
	DefaultRenewInterval   = 5 * time.Second
	DefaultJanitorInterval = time.Minute
	DefaultStaleWindow     = 5 * time.Minute
	defaultSyncTimeout     = 30 * time.Second
	// claimRetries bounds the CAS loop; a conflict means another claimant
	// is racing and a fresh Get re-evaluates who should win.
	claimRetries = 3
)

// Sentinel errors. Check with errors.Is. roomsrv.ErrUnavailable and
// roomsrv.ErrMaxRooms are reused for the API-unreachable and fleet-limit
// cases so the registry's Reserve contract holds without a second
// vocabulary.
var (
	// ErrHeldElsewhere: the room has a live (renewing) home that is not
	// this pod and the claim was not a force-take — proxy to it.
	ErrHeldElsewhere = errors.New("roomcluster: room lease held by a live home")
	// ErrNotFound: no Room CR for the code.
	ErrNotFound = errors.New("roomcluster: no Room for code")
	errLost     = errors.New("roomcluster: lease lost")
)

// Registry is the store's slice of *roomsrv.Registry.
type Registry interface {
	UpsertStatic(roomsrv.StaticRoom) error
	AdoptDynamic(*rooms.Room) bool
	EndRoom(code string, reason uint8)
}

// Options configures a Store.
type Options struct {
	Client    dynamic.Interface
	Namespace string
	PodName   string
	// AdvertiseAddr is this pod's dialable address ("<podIP>:4433") written
	// into the lease for /internal/room proxying (docs/44 §4.5).
	AdvertiseAddr string
	// MaxRooms caps live dynamic rooms fleet-wide, enforced at CR create
	// (docs/44 §4.10). 0 = unlimited.
	MaxRooms int
	// EmptyGrace is the registry's -room-empty-grace; the janitor requires
	// emptySince to be older than it.
	EmptyGrace time.Duration
	Registry   Registry
	// Obfuscate is the fleet's HMAC (hub.ObfuscateID): status.key is written
	// with it so gawk-admin can name a room without its code (docs/44 D16).
	Obfuscate func(string) string
	Log       *slog.Logger
	// OnLeaseLost fires when a room this pod holds turns out to be held by
	// someone else (force-taken after a stale renew), or when its lease went
	// while the room was being adopted. The transport closes the room's
	// sessions non-terminally and drops the local copy, if there is one.
	OnLeaseLost func(code string)
	// OnStaticVoiceRoom fires when the informer sees a static CR with a
	// Mumble mapping that this pod does not hold (R79, docs/80 D12): the
	// transport's keeper homes it "when its CR appears". Optional; must
	// not block.
	OnStaticVoiceRoom func(code string)
	// OnRoomObserved fires for every Room CR the informer delivers, on
	// every pod, and with deleted set when one goes (R89, docs/93 §5.2):
	// the transport ends the camera sessions a pod holds for a room that
	// ended, moved, turned cameras off or denied a participant. Optional;
	// must not block.
	OnRoomObserved func(r *rooms.Room, deleted bool)
	// Occupied tells the lease renewal whether a room this pod holds has a
	// participant and no due epoch advance, so it stamps
	// status.lastOccupied (R97, docs/100 D26). Nil stamps nothing.
	Occupied func(code string) bool

	// Test seams. Zero values mean production defaults.
	LeaseDuration   time.Duration
	RenewInterval   time.Duration
	JanitorInterval time.Duration
	StaleWindow     time.Duration
	SyncTimeout     time.Duration
	Now             func() time.Time
}

// Store owns this pod's room leases, their renew loops, the Room informer
// and the janitor.
type Store struct {
	opts     Options
	informer cache.SharedIndexInformer

	mu   sync.Mutex
	held map[string]*heldLease
	// adopting is the adoption under way per code: one at a time, and the
	// joins that arrive meanwhile share its result (adopt).
	adopting map[string]*adoption
	// departing is the rooms whose local copy is being dropped, a lease lost
	// or a CR deleted (departLocked). An adoption waits for it.
	departing map[string]*departure
	// drained: ReleaseAll has run, and this pod adopts nothing any more.
	drained bool
}

// adoption is one adoption under way. err and abandoned are set before done
// closes.
type adoption struct {
	done chan struct{}
	err  error
	// abandoned: it failed because the join it ran for went away, which says
	// nothing about the room. Whoever waited tries for itself.
	abandoned bool
}

type departure struct {
	n    int
	done chan struct{}
	// uid is the UID of the CR whose room is departing, the first known
	// one, for RoomEnded: the code may already name a recreated CR, which
	// is not this room's to delete (giveBack). Counted with n, so two
	// overlapping ends of one room keep it until both are done.
	uid types.UID
}

type heldLease struct {
	generation int64
	// uid is the UID of the CR the lease is on: a CR deleted and created
	// again under the same code is another object, and the first one's
	// delete, which the informer may deliver after this pod took the new
	// one, is not about this lease (observeDelete). Empty when unknown.
	uid    types.UID
	cancel context.CancelFunc
	done   chan struct{}

	// Spec refreshes of this holding (refreshStatic). observed counts the
	// spec changes seen, under Store.mu; refreshMu makes "is this still the
	// newest spec, and do we still hold the room" and the registry write
	// one step, and guards applied, the newest change written so far.
	observed  uint64
	refreshMu sync.Mutex
	applied   uint64
}

// Home is what the transport needs to route a join: who holds the room,
// where, at which generation, and whether that holder is still renewing.
type Home struct {
	Kind       string
	Holder     string
	Addr       string
	Generation int64
	// Live is true when Holder is set and RenewedAt is within the lease
	// duration; false means absent, released (drain) or stale (crash) — all
	// three are adoptable without a force.
	Live bool
}

// New builds a Store. Run must be called for the informer + janitor.
func New(opts Options) (*Store, error) {
	if opts.Client == nil {
		return nil, errors.New("roomcluster: Options.Client is required")
	}
	if opts.Namespace == "" || opts.PodName == "" || opts.AdvertiseAddr == "" {
		return nil, errors.New("roomcluster: Namespace, PodName and AdvertiseAddr are required")
	}
	if opts.Registry == nil {
		return nil, errors.New("roomcluster: Options.Registry is required")
	}
	if opts.LeaseDuration <= 0 {
		opts.LeaseDuration = DefaultLeaseDuration
	}
	if opts.RenewInterval <= 0 {
		opts.RenewInterval = DefaultRenewInterval
	}
	if opts.JanitorInterval <= 0 {
		opts.JanitorInterval = DefaultJanitorInterval
	}
	if opts.StaleWindow <= 0 {
		opts.StaleWindow = DefaultStaleWindow
	}
	if opts.SyncTimeout <= 0 {
		opts.SyncTimeout = defaultSyncTimeout
	}
	if opts.EmptyGrace <= 0 {
		opts.EmptyGrace = roomsrv.DefaultEmptyGrace
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	if opts.Obfuscate == nil {
		opts.Obfuscate = func(s string) string { return s }
	}
	s := &Store{opts: opts, held: make(map[string]*heldLease),
		adopting: make(map[string]*adoption), departing: make(map[string]*departure)}
	s.informer = cache.NewSharedIndexInformer(RoomListerWatcher(opts.Client, opts.Namespace),
		&unstructured.Unstructured{}, 0, cache.Indexers{})
	_, _ = s.informer.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    func(obj any) { s.observe(nil, obj) },
		UpdateFunc: s.observe,
		DeleteFunc: s.observeDelete,
	})
	return s, nil
}

// secretGVR addresses core Secrets through the same dynamic client, so the
// store needs one client and the chart grants `secrets` get only with rooms
// on (rbac.yaml explains).
var secretGVR = schema.GroupVersionResource{Version: "v1", Resource: "secrets"}

// RoomListerWatcher lists and watches every Room in a namespace. No label
// selector, for the reason moderationsrc.BanListerWatcher has none: a
// `kubectl apply` that forgot a label must not produce a room nobody homes.
func RoomListerWatcher(client dynamic.Interface, namespace string) cache.ListerWatcher {
	ri := client.Resource(rooms.GroupVersionResource).Namespace(namespace)
	return &cache.ListWatch{
		ListWithContextFunc: func(ctx context.Context, options metav1.ListOptions) (runtime.Object, error) {
			return ri.List(ctx, options)
		},
		WatchFuncWithContext: func(ctx context.Context, options metav1.ListOptions) (watch.Interface, error) {
			return ri.Watch(ctx, options)
		},
	}
}

func (s *Store) rooms() dynamic.ResourceInterface {
	return s.opts.Client.Resource(rooms.GroupVersionResource).Namespace(s.opts.Namespace)
}

func (s *Store) now() time.Time { return s.opts.Now() }

// roomFrom converts an informer/API object into a typed Room.
func roomFrom(obj any) (*rooms.Room, error) {
	switch o := obj.(type) {
	case *rooms.Room:
		return o, nil
	case *unstructured.Unstructured:
		var r rooms.Room
		if err := runtime.DefaultUnstructuredConverter.FromUnstructured(o.Object, &r); err != nil {
			// No name in the text: the conversion error is logged as-is and
			// the name is the code (docs/44 D16).
			return nil, fmt.Errorf("room CR: %w", err)
		}
		return &r, nil
	default:
		return nil, fmt.Errorf("unexpected object type %T", obj)
	}
}

func toUnstructured(r *rooms.Room) (*unstructured.Unstructured, error) {
	r.TypeMeta = metav1.TypeMeta{APIVersion: rooms.SchemeGroupVersion.String(), Kind: rooms.Kind}
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(r)
	if err != nil {
		return nil, err
	}
	return &unstructured.Unstructured{Object: raw}, nil
}

// describe renders an API error without the object name Kubernetes quotes
// in its message (`rooms "k7xq2m" is forbidden`, `secrets "room-k7xq2m"
// not found`): the name IS the code, and every store error ends up in a
// log line (docs/44 D16). The reason and status code are what an operator
// needs; the name is what they must not see.
func describe(err error) string {
	var st apierrors.APIStatus
	if errors.As(err, &st) {
		status := st.Status()
		reason := string(status.Reason)
		if reason == "" {
			reason = "error"
		}
		return fmt.Sprintf("kubernetes api: %s (%d)", reason, status.Code)
	}
	return err.Error()
}

// apiError is an API error whose text is describe(err) and whose chain is
// the original: errors.Is / apierrors.IsConflict still see through it,
// only the message changes.
type apiError struct{ err error }

func (e apiError) Error() string { return describe(e.err) }
func (e apiError) Unwrap() error { return e.err }

// unavailable wraps an API failure as roomsrv.ErrUnavailable (503) without
// the object name.
func unavailable(err error) error {
	return fmt.Errorf("%w: %w", roomsrv.ErrUnavailable, apiError{err})
}

// get reads the CR from the API (never the cache: every write path needs
// the current resourceVersion).
func (s *Store) get(ctx context.Context, code string) (*rooms.Room, error) {
	u, err := s.rooms().Get(ctx, code, metav1.GetOptions{})
	if err != nil {
		if apierrors.IsNotFound(err) {
			return nil, ErrNotFound
		}
		return nil, unavailable(err)
	}
	return roomFrom(u)
}

// updateStatus writes r.Status through the status subresource with r's
// resourceVersion as the CAS fence.
func (s *Store) updateStatus(ctx context.Context, r *rooms.Room) (*rooms.Room, error) {
	u, err := toUnstructured(r)
	if err != nil {
		return nil, err
	}
	out, err := s.rooms().UpdateStatus(ctx, u, metav1.UpdateOptions{})
	if err != nil {
		return nil, err
	}
	return roomFrom(out)
}

// casStatus reads the CR, has fn change it, and writes its status, again
// from a fresh read for as long as the write conflicts (claimRetries). fn
// holds the caller's fence: it judges the CR just read, every time, and an
// error from it ends the loop with nothing written. what names the write in
// the error of a loop that ran out.
func (s *Store) casStatus(ctx context.Context, norm, what string, fn func(*rooms.Room) error) error {
	var lastErr error
	for range claimRetries {
		r, err := s.get(ctx, norm)
		if err != nil {
			return err
		}
		if err := fn(r); err != nil {
			return err
		}
		if _, err = s.updateStatus(ctx, r); err == nil {
			return nil
		} else if !apierrors.IsConflict(err) {
			return unavailable(err)
		}
		lastErr = err
	}
	return fmt.Errorf("roomcluster: %s retries exhausted: %w", what, apiError{lastErr})
}

// deleteFenced deletes the CR if it is still the version r is. One that
// moved belongs to whoever moved it, and one already gone is fine: neither
// is an error, and deleted says whether this call removed it.
func (s *Store) deleteFenced(ctx context.Context, r *rooms.Room) (deleted bool, err error) {
	err = s.rooms().Delete(ctx, r.Name, metav1.DeleteOptions{
		Preconditions: &metav1.Preconditions{ResourceVersion: &r.ResourceVersion},
	})
	if apierrors.IsNotFound(err) || apierrors.IsConflict(err) {
		return false, nil
	}
	return err == nil, err
}

// stale reports whether a lease's renewedAt is older than window.
func (s *Store) stale(l *rooms.Lease, window time.Duration) bool {
	if l == nil || l.RenewedAt == nil {
		return true
	}
	return s.now().Sub(l.RenewedAt.Time) > window
}

func (s *Store) homeOf(r *rooms.Room) Home {
	h := Home{Kind: r.Spec.Kind}
	if l := r.Status.Lease; l != nil {
		h.Holder, h.Addr, h.Generation = l.Holder, l.Addr, l.Generation
		h.Live = l.Holder != "" && !s.stale(l, s.opts.LeaseDuration)
	}
	return h
}

// --- lookups (informer cache) -----------------------------------------

func (s *Store) cached(code string) (*rooms.Room, bool) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return nil, false
	}
	obj, ok, err := s.informer.GetStore().GetByKey(s.opts.Namespace + "/" + norm)
	if err != nil || !ok {
		return nil, false
	}
	r, err := roomFrom(obj)
	if err != nil {
		return nil, false
	}
	return r, true
}

// Known reports whether a Room CR exists for the code (any home). Chained
// into hub.Hooks.IDReserved so /publish never mints an ID naming a room
// homed on another pod (docs/44 §4.2 mirror check).
func (s *Store) Known(code string) bool {
	_, ok := s.cached(code)
	return ok
}

// Lookup returns the cached CR for a code.
func (s *Store) Lookup(code string) (*rooms.Room, bool) { return s.cached(code) }

// Resolve returns the room's current home from the informer cache.
func (s *Store) Resolve(code string) (Home, bool) {
	r, ok := s.cached(code)
	if !ok {
		return Home{}, false
	}
	return s.homeOf(r), true
}

// heldLease is the record of the lease this pod holds on the room, nil when
// it holds none. Every claim makes a new record, so two reads returning the
// same one mean the room was not lost or taken again in between.
func (s *Store) heldLease(norm string) *heldLease {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.held[norm]
}

// Holding reports whether this pod holds the room's lease and at which
// generation — the /internal/room 404 (not home) vs 409 (stale generation)
// split, the twin of cluster.OriginGeneration. A room being adopted is not
// held yet: its lease may be claimed, but the registry does not have it, and
// a join served on the lease alone would be told there is no such room.
func (s *Store) Holding(code string) (int64, bool) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return 0, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	h, ok := s.held[norm]
	if !ok || s.adopting[norm] != nil {
		return 0, false
	}
	return h.generation, true
}

// Epoch is roomsrv.Store: the generation of the lease this pod
// holds, known from the claim on, since the registry reads it while it
// inserts an adopted room. Every take advances it, and a CR's first lease
// starts at firstGeneration, so a CR deleted and created again under the
// same code does not repeat the epochs of the one before (docs/103 D15).
func (s *Store) Epoch(code string) (uint64, bool) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return 0, false
	}
	h := s.heldLease(norm)
	if h == nil {
		return 0, false
	}
	return uint64(h.generation), true
}

// Homed and Unhomed are roomsrv.Store: the epoch is the lease's, which the
// claim already set.
func (*Store) Homed(string)   {}
func (*Store) Unhomed(string) {}

// firstGeneration is the generation of a CR's first lease: the time of the
// first take in milliseconds, where it was once 1. Participant IDs start at
// 1 with every home, so a generation the code's earlier CR had would let a
// report from that room name a person in this one (docs/103 D15). A later
// CR starts above every generation an earlier one reached, unless it took
// one lease per millisecond of its life. Below 2^53 until the year 287396,
// so it survives a JavaScript number.
func firstGeneration(now time.Time) int64 { return now.UnixMilli() }

// voiceMapped reports whether a CR carries a valid Mumble mapping.
func voiceMapped(r *rooms.Room) bool {
	m := r.Spec.Integrations.Mumble
	return m != nil && rooms.ValidateMumble(m) == nil
}

// UnhomedVoiceRooms lists the static rooms with a Mumble mapping that no pod
// homes right now (absent, released or stale lease) and this pod does not
// hold: what the voice keeper adopts (R79, docs/80 D12). A party wall is
// left alone — it is its PoP's.
func (s *Store) UnhomedVoiceRooms() []string {
	var out []string
	for _, obj := range s.informer.GetStore().List() {
		r, err := roomFrom(obj)
		if err != nil || r.Spec.Kind == rooms.KindDynamic || r.Spec.Pop != "" || !voiceMapped(r) {
			continue
		}
		if _, held := s.Holding(r.Name); held {
			continue
		}
		if s.homeOf(r).Live {
			continue
		}
		out = append(out, r.Name)
	}
	return out
}

// VoiceRooms is roomsrv.Store: the voice-live dynamic rooms fleet-wide, from
// the CR cache.
func (s *Store) VoiceRooms() int {
	n := 0
	for _, obj := range s.informer.GetStore().List() {
		if r, err := roomFrom(obj); err == nil && r.Spec.Kind == rooms.KindDynamic && voiceMapped(r) {
			n++
		}
	}
	return n
}

func (s *Store) countDynamic() int {
	n := 0
	for _, obj := range s.informer.GetStore().List() {
		if r, err := roomFrom(obj); err == nil && r.Spec.Kind == rooms.KindDynamic {
			n++
		}
	}
	return n
}

// --- roomsrv.Store ----------------------------------------------------

var _ roomsrv.Store = (*Store)(nil)

// Shared is roomsrv.Store: every pod reads the CRs.
func (s *Store) Shared() bool { return true }

// Reserve is roomsrv.Store: the CR create is the atomic
// reservation of a dynamic code (docs/44 §4.2). The fleet-wide -max-rooms
// binds here, counted from the informer cache. AlreadyExists means the code
// is taken (any error other than the two pass-throughs makes Mint re-mint);
// an unreachable API is roomsrv.ErrUnavailable (503).
func (s *Store) Reserve(ctx context.Context, room *rooms.Room) error {
	if s.opts.MaxRooms > 0 && s.countDynamic() >= s.opts.MaxRooms {
		return roomsrv.ErrMaxRooms
	}
	now := metav1.NewTime(s.now())
	cr := room.DeepCopy()
	cr.Namespace = s.opts.Namespace
	cr.Status.Key = s.opts.Obfuscate(cr.Name)
	if cr.Status.CreatedAt == nil {
		cr.Status.CreatedAt = &now
	}
	// Mint starts the empty grace (docs/44 §4.4 step 1), so the janitor's
	// clock starts here too.
	cr.Status.EmptySince = &now
	cr.Status.Lease = &rooms.Lease{Holder: s.opts.PodName, Addr: s.opts.AdvertiseAddr, Generation: firstGeneration(now.Time), RenewedAt: &now}
	u, err := toUnstructured(cr)
	if err != nil {
		return err
	}
	created, err := s.rooms().Create(ctx, u, metav1.CreateOptions{})
	if err != nil {
		if apierrors.IsAlreadyExists(err) {
			return fmt.Errorf("roomcluster: code taken: %w", apiError{err})
		}
		return unavailable(err)
	}
	// The status subresource drops status on create, so the lease is
	// written in a second request against the created object's version.
	cr.ResourceVersion = created.GetResourceVersion()
	if _, err := s.updateStatus(ctx, cr); err != nil {
		_ = s.rooms().Delete(ctx, cr.Name, metav1.DeleteOptions{})
		return unavailable(err)
	}
	s.startRenew(cr.Name, cr.Status.Lease.Generation, created.GetUID())
	s.opts.Log.Info("room reserved", "room_key", cr.Status.Key)
	return nil
}

// RoomEnded is roomsrv.Store: stop renewing and, for a dynamic room this pod
// holds (or whose lease was released), delete the CR so every pod's informer
// sees the end. Holder-gated for the reason cluster.Delete is: a stale home
// reaching its grace expiry must not end a room that lives on under a new
// home.
func (s *Store) RoomEnded(code string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s.giveBack(ctx, code, "room end", true, func(r *rooms.Room) bool {
		l := r.Status.Lease
		return r.Spec.Kind == rooms.KindDynamic && (l == nil || l.Holder == "" || l.Holder == s.opts.PodName)
	})
}

// Unreserve is roomsrv.Store: Reserve created the CR and started renewing
// its lease, then the mint was lost (an adoption or another mint raced it).
// Give both back — the CR would otherwise count against -max-rooms until the
// janitor's long window.
func (s *Store) Unreserve(ctx context.Context, code string) {
	s.giveBack(ctx, code, "room unreserve", false, func(r *rooms.Room) bool {
		l := r.Status.Lease
		return l != nil && l.Holder == s.opts.PodName
	})
}

// giveBack stops renewing the room's lease and deletes its CR when ours says
// it is this pod's to delete. ended says a room ended: its CR may be one
// whose delete is departing; otherwise (Unreserve) it is the held lease's.
func (s *Store) giveBack(ctx context.Context, code, what string, ended bool, ours func(*rooms.Room) bool) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return
	}
	// The CR this room is on: for a room that ended, the departing one's
	// when its delete or a renew's NotFound is what is ending it, else the
	// held lease's. A CR the code names now under another UID is a
	// recreated room, not this one, and is not deleted. The lease is
	// stopped whatever its UID: EndRoom works by code, so the room that
	// ended may be one an adoption of the new CR had just inserted, and a
	// lease renewing with no room behind it would answer every join with
	// 404. Stopped, the next join on this pod adopts again at once (the
	// lease still names this pod); other pods' joins wait for it to go
	// stale, as on any stop.
	s.mu.Lock()
	var uid types.UID
	if d := s.departing[norm]; ended && d != nil && d.uid != "" {
		uid = d.uid
	} else if h := s.held[norm]; h != nil {
		uid = h.uid
	}
	s.mu.Unlock()
	s.stopRenew(norm)
	r, err := s.get(ctx, norm)
	if err != nil {
		if !errors.Is(err, ErrNotFound) {
			s.opts.Log.Warn(what+": get failed", "room_key", s.opts.Obfuscate(norm), "err", err)
		}
		return
	}
	if anotherUID(uid, r.UID) || !ours(r) {
		return
	}
	if _, err := s.deleteFenced(ctx, r); err != nil {
		s.opts.Log.Warn(what+": delete failed", "room_key", s.opts.Obfuscate(norm), "err", describe(err))
	}
}

// RoomEmpty is roomsrv.Store: stamp or clear
// status.emptySince (docs/44 §4.4 step 3).
func (s *Store) RoomEmpty(code string, empty bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := s.patchStatus(ctx, code, func(st *rooms.RoomStatus) {
		if empty {
			now := metav1.NewTime(s.now())
			st.EmptySince = &now
		} else {
			st.EmptySince = nil
		}
	})
	if err != nil && !errors.Is(err, errLost) && !errors.Is(err, ErrNotFound) {
		s.opts.Log.Warn("room emptySince write failed", "room_key", s.opts.Obfuscate(code), "err", err)
	}
}

// AttachmentsChanged is roomsrv.Store: rewrite
// status.attachments so the next home can rebuild them (docs/44 D5).
func (s *Store) AttachmentsChanged(code string, list []rooms.Attachment) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := s.patchStatus(ctx, code, func(st *rooms.RoomStatus) {
		st.Attachments = append([]rooms.Attachment(nil), list...)
	})
	if err != nil && !errors.Is(err, errLost) && !errors.Is(err, ErrNotFound) {
		s.opts.Log.Warn("room attachments write failed", "room_key", s.opts.Obfuscate(code), "err", err)
	}
}

// Addr is this pod's dialable internal address, as its leases advertise it.
func (s *Store) Addr() string { return s.opts.AdvertiseAddr }

// maxCameraDenials bounds status.cameraDenied (the CRD's maxItems). Entries
// live for one view-ticket lifetime, so a room would need this many
// departures inside a minute to reach it. At the cap the entry that lapses
// soonest goes: it is the one whose loss reopens the least.
const maxCameraDenials = 256

// The first wait between tries of a refused denial write, doubled up to the
// max. A var so tests need not wait.
var cameraDenyBackoff = 250 * time.Millisecond

const cameraDenyBackoffMax = 4 * time.Second

// DenyCameraViewer records that every pod must refuse participant's camera
// view tickets from home generation until until, and close the camera
// viewer sessions they hold (R89, docs/93 D22). The write is the
// instruction: each pod's informer delivers it (OnRoomObserved), and a pod
// that starts later reads it from its informer's first list. Entries whose
// time has passed, or that belong to an earlier generation, are dropped on
// the way. Only the home at that generation writes (patchStatus's fence); a
// home that lost the room has nothing to deny, since the new generation
// refuses every ticket of the old one.
//
// Until is rounded up to the next whole second: the CR stores it at whole
// seconds (metav1.Time), and a truncated entry would lapse up to a second
// before the last ticket it covers. A participant denied twice keeps the
// later of the two times.
func (s *Store) DenyCameraViewer(code string, generation int64, participant uint16, until time.Time) {
	if t := until.Truncate(time.Second); t.Before(until) {
		until = t.Add(time.Second)
	}
	norm, nerr := rooms.NormalizeCode(code)
	if nerr != nil {
		return
	}
	lease := s.heldLease(norm)
	if lease == nil || lease.generation != generation {
		return
	}
	evicted := 0
	write := func() error {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		// The denial belongs to the lease it was made under. A pod that
		// lost the room and took it again holds another one, and this
		// patch, which keeps only its own generation's entries, would
		// wipe the list of the generation that is live now; the newer
		// generation already refuses every ticket of this one. The
		// lease record is compared, not only its number: a CR deleted
		// and created again starts at a generation of its own
		// (firstGeneration), but one written before that started at 1,
		// as its predecessor had.
		if s.heldLease(norm) != lease {
			return errLost
		}
		return s.patchStatus(ctx, code, func(st *rooms.RoomStatus) {
			// The same fence for a conflict retry inside patchStatus,
			// against the lease just read.
			evicted = 0
			if st.Lease == nil || st.Lease.Generation != generation {
				return
			}
			now := s.now()
			entry := rooms.CameraDenial{Generation: generation, Participant: int(participant), Until: metav1.NewTime(until)}
			kept := st.CameraDenied[:0:0]
			for _, d := range st.CameraDenied {
				if d.Generation != generation || !now.Before(d.Until.Time) {
					continue
				}
				if d.Participant == int(participant) {
					if d.Until.After(entry.Until.Time) {
						entry.Until = d.Until
					}
					continue
				}
				kept = append(kept, d)
			}
			kept = append(kept, entry)
			for len(kept) > maxCameraDenials {
				soonest := 0
				for i := range kept {
					if kept[i].Until.Before(&kept[soonest].Until) {
						soonest = i
					}
				}
				kept = append(kept[:soonest], kept[soonest+1:]...)
				evicted++
			}
			st.CameraDenied = kept
		})
	}
	// A denial the API server refuses for a moment is tried again: it is
	// the only thing that closes this participant's sessions on the other
	// pods, and nothing re-checks them later. It stops when the write
	// lands, when this pod is no longer the home or the room is gone (both
	// end the sessions by themselves), or when the denial's time passes.
	var err error
	for wait := cameraDenyBackoff; ; wait = min(2*wait, cameraDenyBackoffMax) {
		err = write()
		if err == nil || errors.Is(err, errLost) || errors.Is(err, ErrNotFound) || !s.now().Before(until) {
			break
		}
		s.opts.Log.Warn("camera denial write failed, retrying", "room_key", s.opts.Obfuscate(code), "err", err)
		time.Sleep(wait)
		if !s.now().Before(until) {
			break
		}
	}
	if err != nil && !errors.Is(err, errLost) && !errors.Is(err, ErrNotFound) {
		s.opts.Log.Warn("camera denial write failed", "room_key", s.opts.Obfuscate(code), "err", err)
		return
	}
	if err == nil && evicted > 0 {
		// Every entry kept was live (expired ones went above), so each
		// eviction reopens a participant's tickets early.
		s.opts.Log.Warn("camera deny-list full: live entries evicted", "room_key", s.opts.Obfuscate(code),
			"evicted", evicted, "cap", maxCameraDenials)
	}
}

// patchStatus applies fn to the CR's status under the generation fence: a
// pod that no longer holds the lease at the generation it believes writes
// nothing (errLost). Conflicts are retried from a fresh Get.
func (s *Store) patchStatus(ctx context.Context, code string, fn func(*rooms.RoomStatus)) error {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return ErrNotFound
	}
	if s.heldLease(norm) == nil {
		return errLost // without asking the API
	}
	return s.casStatus(ctx, norm, "status write", func(r *rooms.Room) error {
		h := s.heldLease(norm)
		if h == nil {
			return errLost
		}
		if l := r.Status.Lease; l == nil || l.Holder != s.opts.PodName || l.Generation != h.generation {
			return errLost
		}
		fn(&r.Status)
		return nil
	})
}

// --- lease ------------------------------------------------------------

// Claim acquires the room's lease for this pod (docs/44 §4.5): takeable
// when the holder is empty (released on drain), this pod, stale (crash),
// or when force is set. Returns the new generation; a live foreign holder
// is ErrHeldElsewhere.
func (s *Store) Claim(ctx context.Context, code string, force bool) (int64, error) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return 0, ErrNotFound
	}
	var (
		gen int64
		uid types.UID
	)
	err = s.casStatus(ctx, norm, "claim", func(r *rooms.Room) error {
		uid = r.UID
		home := s.homeOf(r)
		if home.Live && home.Holder != s.opts.PodName && !force {
			return fmt.Errorf("%w: %s", ErrHeldElsewhere, home.Holder)
		}
		now := metav1.NewTime(s.now())
		gen = home.Generation + 1
		if r.Status.Lease == nil {
			gen = firstGeneration(now.Time) // the CR's first lease
		}
		// A static room's open period ends in this same write when it is
		// due (docs/100 D26): read against the lease as it was before this
		// claim, since the adopting pod starts with nobody in the room.
		s.advanceOnClaim(r)
		r.Status.Lease = &rooms.Lease{Holder: s.opts.PodName, Addr: s.opts.AdvertiseAddr, Generation: gen, RenewedAt: &now}
		r.Status.Key = s.opts.Obfuscate(norm)
		if r.Status.CreatedAt == nil {
			r.Status.CreatedAt = &now
		}
		if r.Spec.Kind == rooms.KindDynamic {
			// The adopting pod starts with an empty roster (docs/44 §4.5);
			// the first join clears this through RoomEmpty.
			r.Status.EmptySince = &now
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	s.startRenew(norm, gen, uid)
	return gen, nil
}

// advanceOnClaim advances a static camera room's pass epoch in the claim's
// own write when its open period has ended: lastOccupied, or the pre-claim
// lease's renewedAt when it was never set, older than the empty grace plus
// the lease duration. Claim writes lastOccupied only here, as the start of
// the new period.
func (s *Store) advanceOnClaim(r *rooms.Room) {
	if r.Spec.Kind != rooms.KindStatic || !r.Spec.Cameras {
		return
	}
	var last *metav1.Time
	if r.Status.LastOccupied != nil {
		last = r.Status.LastOccupied
	} else if l := r.Status.Lease; l != nil {
		last = l.RenewedAt
	}
	if last != nil && s.now().Sub(last.Time) <= s.opts.EmptyGrace+s.opts.LeaseDuration {
		return
	}
	advanceStatus(&r.Status, s.now())
}

// advanceStatus is the open period's end, as one status change: a new
// epoch, and the revocations and the keeper's override of the old one gone.
func advanceStatus(st *rooms.RoomStatus, now time.Time) {
	st.PassEpoch++
	// The new period starts now (see roomsrv's applyAdvanceLocked): a home
	// that adopts or advances must not find it due again at once.
	stamp := metav1.NewTime(now)
	st.LastOccupied = &stamp
	st.PassesRevoked = nil
	st.AskToJoin = nil
}

// SetOverride is roomsrv.Store: write status.askToJoin (R97).
func (s *Store) SetOverride(ctx context.Context, code string, o *rooms.AskToJoinOverride) error {
	return s.patchStatus(ctx, code, func(st *rooms.RoomStatus) {
		if o == nil {
			st.AskToJoin = nil
			return
		}
		c := *o
		st.AskToJoin = &c
	})
}

// errRevokedFull refuses a removal the revocation list cannot hold.
var errRevokedFull = errors.New("roomcluster: passesRevoked is full")

// Revoke is roomsrv.Store: add a pass ID to status.passesRevoked for
// epoch (R97, docs/100 D13). A revocation for an epoch that has already
// ended is moot and succeeds.
func (s *Store) Revoke(ctx context.Context, code string, epoch uint32, passID uint32) error {
	var full bool
	err := s.patchStatus(ctx, code, func(st *rooms.RoomStatus) {
		full = false
		if st.PassEpoch != epoch {
			return
		}
		for _, id := range st.PassesRevoked {
			if id == passID {
				return
			}
		}
		if len(st.PassesRevoked) >= rooms.MaxPassesRevoked {
			full = true
			return
		}
		st.PassesRevoked = append(st.PassesRevoked, passID)
	})
	if err == nil && full {
		return errRevokedFull
	}
	return err
}

// Advance is roomsrv.Store: end the open period from `from` when due
// holds on the fresh CR (R97, docs/100 D26). patchStatus re-runs the check
// on every attempt, against the lastOccupied it just read.
func (s *Store) Advance(ctx context.Context, code string, from uint32, due func(*time.Time) bool) (uint32, bool, error) {
	var (
		epoch    uint32
		advanced bool
	)
	err := s.patchStatus(ctx, code, func(st *rooms.RoomStatus) {
		epoch, advanced = st.PassEpoch, false
		if st.PassEpoch != from {
			// Already advanced (by a claim, or an earlier attempt that
			// landed): nothing to do, and the epoch is what it is.
			return
		}
		var last *time.Time
		if st.LastOccupied != nil {
			t := st.LastOccupied.Time
			last = &t
		}
		if !due(last) {
			return
		}
		advanceStatus(st, s.now())
		epoch, advanced = st.PassEpoch, true
	})
	if err != nil {
		return from, false, err
	}
	return epoch, advanced, nil
}

// Occupied is roomsrv.Store: the join that filled an empty room stamps
// status.lastOccupied now (R97, docs/100 D26). Best effort: the next lease
// renewal stamps it too.
func (s *Store) Occupied(code string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := s.patchStatus(ctx, code, func(st *rooms.RoomStatus) {
		now := metav1.NewTime(s.now())
		st.LastOccupied = &now
	})
	if err != nil && !errors.Is(err, errLost) && !errors.Is(err, ErrNotFound) {
		s.opts.Log.Warn("room lastOccupied write failed", "room_key", s.opts.Obfuscate(code), "err", err)
	}
}

// Adopt takes the room over (docs/44 §4.5 "Adoption"): claim the lease
// (force only when the current one is stale, never against a live home)
// and rebuild the room locally — a dynamic room from the CR's attachments,
// a static one from its spec (attach secret read from the referenced
// Secret). A live foreign home is ErrHeldElsewhere; the caller proxies. A
// room this pod already homes is nil: there is nothing to take.
func (s *Store) Adopt(ctx context.Context, code string) error {
	return s.adopt(ctx, code, false)
}

// AdoptVoice is Adopt for the voice keeper (R79, docs/80 D12): the same
// lease claim, for a static room whose only reason to be homed is its
// voice, so the registry keeps it out of the live rooms until a join.
func (s *Store) AdoptVoice(ctx context.Context, code string) error {
	return s.adopt(ctx, code, true)
}

// adopt runs one adoption at a time per code. When a home drains, everyone
// it served reconnects at once, and each join asks for the room here: a
// claim may take a lease this pod itself holds (a pod restarted under the
// same name must), so without this every join would bump the generation
// under the ones before it. A join that arrives meanwhile waits and shares
// the result.
func (s *Store) adopt(ctx context.Context, code string, voiceOnly bool) error {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return ErrNotFound
	}
	for {
		s.mu.Lock()
		var wait <-chan struct{}
		a, d := s.adopting[norm], s.departing[norm]
		switch {
		case a != nil:
			wait = a.done
		case s.held[norm] != nil:
			s.mu.Unlock()
			return nil
		case s.drained:
			s.mu.Unlock()
			return fmt.Errorf("%w: this pod is draining", roomsrv.ErrUnavailable)
		case d != nil:
			wait = d.done
		default:
			a = &adoption{done: make(chan struct{})}
			s.adopting[norm] = a
			s.mu.Unlock()
			defer func() {
				s.mu.Lock()
				delete(s.adopting, norm)
				s.mu.Unlock()
				close(a.done)
			}()
			a.err = s.adoptOnce(ctx, norm, voiceOnly)
			a.abandoned = a.err != nil && ctx.Err() != nil
			return a.err
		}
		s.mu.Unlock()
		select {
		case <-wait:
		case <-ctx.Done():
			return ctx.Err()
		}
		if a != nil && !a.abandoned {
			return a.err
		}
	}
}

// adoptOnce is one adoption of a normalized code.
func (s *Store) adoptOnce(ctx context.Context, norm string, voiceOnly bool) error {
	r, err := s.get(ctx, norm)
	if err != nil {
		return err
	}
	home := s.homeOf(r)
	if home.Live && home.Holder != s.opts.PodName {
		return fmt.Errorf("%w: %s", ErrHeldElsewhere, home.Holder)
	}
	def, err := s.staticDef(ctx, r)
	if err != nil {
		return err
	}
	gen, err := s.Claim(ctx, norm, home.Holder != "" && !home.Live)
	if err != nil {
		return err
	}
	h := s.heldLease(norm)
	// Re-read: the CR's attachments may have moved since the first Get.
	if r, err = s.get(ctx, norm); err != nil {
		s.stopRenew(norm)
		return err
	}
	switch r.Spec.Kind {
	case rooms.KindDynamic:
		if !s.opts.Registry.AdoptDynamic(r) {
			s.opts.Log.Debug("room adopted with a local copy already present", "room_key", r.Status.Key)
		}
	default:
		// The re-read CR's attachments seed the rebuilt room (docs/44 §4.3
		// "rebuilt by the home pod on adoption"), as AdoptDynamic's do; the
		// registry ignores them on a plain refresh of a room it holds.
		def.Attachments = append([]rooms.Attachment(nil), r.Status.Attachments...)
		def.VoiceOnly = voiceOnly
		// The admission state as the claim left it: it may have advanced the
		// pass epoch (docs/100 D26).
		def.Ask = roomsrv.AskStateFromCR(r)
		if err := s.opts.Registry.UpsertStatic(def); err != nil {
			s.stopRenew(norm)
			return err
		}
	}
	// The lease or the CR may have gone while the room was being inserted, and
	// whoever noticed found no room here to drop. Drop it now, or this pod
	// keeps a copy with no lease behind it. The caller asks again.
	if h == nil || s.heldLease(norm) != h {
		if s.opts.OnLeaseLost != nil {
			s.opts.OnLeaseLost(norm)
		}
		return fmt.Errorf("%w: the room's lease was lost while adopting it", roomsrv.ErrUnavailable)
	}
	s.opts.Log.Info("room adopted", "room_key", s.opts.Obfuscate(norm), "kind", r.Spec.Kind, "generation", gen, "previous_holder", home.Holder)
	return nil
}

// staticDef resolves a static CR's registry definition, including the
// attach secret. Fails closed: a room whose secret cannot be read is not
// homed here, rather than homed with attach open.
func (s *Store) staticDef(ctx context.Context, r *rooms.Room) (roomsrv.StaticRoom, error) {
	def := roomsrv.StaticRoom{Code: r.Name, DisplayCode: r.Spec.DisplayCode, DisplayName: r.Spec.DisplayName,
		MaxBroadcasts: r.Spec.MaxBroadcasts, MaxParticipants: r.Spec.MaxParticipants, Pop: r.Spec.Pop,
		Mumble: r.Spec.Integrations.Mumble, Cameras: r.Spec.Cameras, Ask: roomsrv.AskStateFromCR(r)}
	if r.Spec.Kind == rooms.KindDynamic || r.Spec.AttachSecretRef == nil {
		return def, nil
	}
	secret, err := s.readAttachSecret(ctx, r.Spec.AttachSecretRef)
	if err != nil {
		return def, err
	}
	def.AttachSecret = secret
	return def, nil
}

// readAttachSecret reads one key of the referenced Secret. Errors name
// neither the Secret (conventionally `room-<code>`) nor the key: they go to
// logs and to the join's 503 (docs/44 D16).
func (s *Store) readAttachSecret(ctx context.Context, ref *rooms.SecretKeyRef) (string, error) {
	u, err := s.opts.Client.Resource(secretGVR).Namespace(s.opts.Namespace).Get(ctx, ref.Name, metav1.GetOptions{})
	if err != nil {
		return "", fmt.Errorf("%w: attach secret: %w", roomsrv.ErrUnavailable, apiError{err})
	}
	data, _, _ := unstructured.NestedMap(u.Object, "data")
	enc, ok := data[ref.Key].(string)
	if !ok {
		return "", fmt.Errorf("%w: attach secret: referenced key missing", roomsrv.ErrUnavailable)
	}
	raw, err := base64.StdEncoding.DecodeString(enc)
	if err != nil {
		return "", fmt.Errorf("%w: attach secret: referenced key is not base64", roomsrv.ErrUnavailable)
	}
	return string(raw), nil
}

// AttachSecret is roomsrv.Store: the attach secret of a
// static room resolved AT JOIN TIME from its Secret (review finding A). The
// portal rotates the Secret in place and never touches the CR, so a copy
// taken at adoption would keep admitting the old value; reading per join
// makes a rotation bind at the next join with no CR bump. A code without a
// CR in the cache (a file-defined room) or a CR without a reference is
// found=false — the registry's inline definition rules; a reference that
// cannot be honoured is an error, and the join fails closed (503).
func (s *Store) AttachSecret(code string) (string, bool, error) {
	r, ok := s.cached(code)
	if !ok || r.Spec.Kind == rooms.KindDynamic || r.Spec.AttachSecretRef == nil {
		return "", false, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	secret, err := s.readAttachSecret(ctx, r.Spec.AttachSecretRef)
	if err != nil {
		return "", false, err
	}
	return secret, true, nil
}

func (s *Store) startRenew(code string, generation int64, uid types.UID) {
	s.mu.Lock()
	if prev, ok := s.held[code]; ok {
		prev.cancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	h := &heldLease{generation: generation, uid: uid, cancel: cancel, done: make(chan struct{})}
	s.held[code] = h
	s.mu.Unlock()
	go s.renewLoop(ctx, code, h)
}

func (s *Store) renewLoop(ctx context.Context, code string, h *heldLease) {
	defer close(h.done)
	ticker := time.NewTicker(s.opts.RenewInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		if err := s.renewOnce(ctx, code, h); err != nil {
			if errors.Is(err, errLost) {
				return
			}
			s.opts.Log.Warn("room lease renew failed", "room_key", s.opts.Obfuscate(code), "err", err)
		}
	}
}

func (s *Store) renewOnce(ctx context.Context, code string, h *heldLease) error {
	opCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	r, err := s.get(opCtx, code)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			// The CR is gone (ended elsewhere): end the room here, as the
			// informer's delete handler would. That handler may never act
			// on it: it ignores a delete that is not about the CR this pod
			// holds, and once the lease is forgotten and the code recreated
			// it cannot tell, and a coalesced relist sends no delete at all.
			// Ending twice is harmless.
			s.endGone(code, h)
			return errLost
		}
		return err
	}
	if l := r.Status.Lease; l == nil || l.Holder != s.opts.PodName || l.Generation != h.generation || anotherUID(h.uid, r.UID) {
		// Force-taken from under us (or the CR replaced by another): the stale home must never fight the
		// new one (docs/44 §4.5 "Fencing").
		s.lose(code, h)
		return errLost
	}
	now := metav1.NewTime(s.now())
	r.Status.Lease.RenewedAt = &now
	// The open period's heartbeat rides the renewal (docs/100 D26): one
	// write, and a renewal that failed heals at the next one.
	if s.opts.Occupied != nil && s.opts.Occupied(code) {
		r.Status.LastOccupied = &now
	}
	if _, err := s.updateStatus(opCtx, r); err != nil {
		return unavailable(err)
	}
	return nil
}

// endGone drops h, whose CR is gone, and ends the room it is for: a
// renew's NotFound. A no-op when h is no longer the held record.
func (s *Store) endGone(code string, h *heldLease) {
	s.mu.Lock()
	if s.held[code] != h {
		s.mu.Unlock()
		h.cancel()
		return
	}
	delete(s.held, code)
	departed := s.departLocked(code, h.uid)
	s.mu.Unlock()
	defer departed()
	h.cancel()
	s.opts.Log.Info("room CR gone on renew: room ended", "room_key", s.opts.Obfuscate(code))
	// The registry tells the store (RoomEnded) from inside EndRoom, while
	// the departure names the CR (giveBack).
	s.opts.Registry.EndRoom(code, wire.RoomEndReasonOperator)
}

// anotherUID reports whether have and got are two known, different UIDs:
// two incarnations of one code. An unknown UID never counts.
func anotherUID(have, got types.UID) bool {
	return have != "" && got != "" && have != got
}

// lose drops h, whose lease another pod took, and has the transport drop the
// room (OnLeaseLost). A no-op when h is no longer the held record.
func (s *Store) lose(code string, h *heldLease) {
	s.mu.Lock()
	if s.held[code] != h {
		s.mu.Unlock()
		h.cancel()
		return
	}
	delete(s.held, code)
	departed := s.departLocked(code, h.uid)
	s.mu.Unlock()
	defer departed()
	h.cancel()
	s.opts.Log.Info("room lease lost", "room_key", s.opts.Obfuscate(code))
	if s.opts.OnLeaseLost != nil {
		s.opts.OnLeaseLost(code)
	}
}

// departLocked notes, under s.mu and with the held record's removal, that
// the registry's copy of the room is about to be dropped; the returned func
// says it has been. An adoption that overtook the drop would find the old
// copy, keep it, and then lose it, leaving this pod with a lease on a room
// it does not have.
func (s *Store) departLocked(code string, uid types.UID) func() {
	d := s.departing[code]
	if d == nil {
		d = &departure{done: make(chan struct{})}
		s.departing[code] = d
	}
	if d.uid == "" {
		d.uid = uid
	}
	d.n++
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if d.n--; d.n == 0 {
			delete(s.departing, code)
			close(d.done)
		}
	}
}

// stopRenew halts the renew loop for a room (if any).
func (s *Store) stopRenew(code string) *heldLease {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return nil
	}
	s.mu.Lock()
	h := s.held[norm]
	delete(s.held, norm)
	s.mu.Unlock()
	if h != nil {
		h.cancel()
		<-h.done
	}
	return h
}

// errNotOurs ends a Release of a lease this pod does not hold.
var errNotOurs = errors.New("roomcluster: lease not held by this pod")

// Release clears this pod's holdership without touching the generation
// (the drain, docs/44 §4.5): the next join claims without waiting for
// staleness.
func (s *Store) Release(ctx context.Context, code string) error {
	s.stopRenew(code)
	// The retry on a conflict matters here (PR #302): the drain closes this
	// pod's sessions first, and the RoomEmpty stamp their leaving triggers is
	// a status write racing this one. Giving up left the holder in place, so
	// the reconnect had to wait out the staleness window.
	err := s.casStatus(ctx, code, "release", func(r *rooms.Room) error {
		l := r.Status.Lease
		if l == nil || l.Holder != s.opts.PodName {
			return errNotOurs
		}
		l.Holder, l.Addr = "", ""
		return nil
	})
	if errors.Is(err, errNotOurs) || errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

// ReleaseAll releases every room lease this pod holds (drain), and has it
// adopt nothing from here on: a room taken now would be stranded on a pod
// that is going away until its lease went stale. An adoption already under
// way is waited for, so its lease is released with the rest.
func (s *Store) ReleaseAll(ctx context.Context) {
	s.mu.Lock()
	s.drained = true
	var pending []*adoption
	for _, a := range s.adopting {
		pending = append(pending, a)
	}
	s.mu.Unlock()
	for _, a := range pending {
		select {
		case <-a.done:
		case <-ctx.Done():
		}
	}
	s.mu.Lock()
	codes := make([]string, 0, len(s.held))
	for code := range s.held {
		codes = append(codes, code)
	}
	s.mu.Unlock()
	for _, code := range codes {
		if err := s.Release(ctx, code); err != nil {
			s.opts.Log.Warn("room lease release failed during drain", "room_key", s.opts.Obfuscate(code), "err", err)
		}
	}
}

// --- informer ---------------------------------------------------------

// leaseTakenFromUs reports whether an informer view shows this pod's lease
// genuinely taken, as opposed to simply being OLDER than the lease it holds.
//
// The distinction is the whole point. An informer serves what it has: its
// initial list can predate this pod's own Adopt, a watch event can arrive
// late, and a relist after a watch error replays whatever the API server had
// then. Treating any of those as a force-take cancels the renew loop and
// fires OnLeaseLost, so the pod abandons a room it owns and R42's fencing
// hands it to whoever takes it next — for no reason.
//
// Generations order the views: every take writes `home.Generation + 1`
// (docs/44 §4.5), so a lease older than ours is a stale picture, not news. A
// view with no lease at all is likewise ambiguous — it may simply predate the
// first take — and is left to renewOnce, whose read is authoritative and
// which sees a genuine clear on its next tick. Only a generation at or beyond
// ours, held by someone else, is a take: a lease that names this pod is one
// it wrote, whatever its generation.
//
// A CR deleted and recreated under the same name comes back at a generation
// above ours (firstGeneration), so a take of the new CR by another pod counts
// as one here. If it did not (a CR whose life took a lease per millisecond,
// or one written before firstGeneration with a generation counted from 1),
// renewOnce still catches it, within one RenewInterval (5s by default)
// rather than on the event: the right trade against abandoning live rooms on
// every stale replay.
func leaseTakenFromUs(l *rooms.Lease, pod string, generation int64) bool {
	return l != nil && l.Generation >= generation && l.Holder != pod
}

// observe handles an added or updated CR: a held room the lease was taken
// from is lost (the watch usually reports it before the renew loop does —
// leaseTakenFromUs says which views count as a take), and a held static room
// whose SPEC changed is refreshed in the registry (display name, limits, a
// changed Secret reference).
// Secret ROTATION is not a spec change and needs none: the secret is read
// per join (AttachSecret). Status-only updates — every renew is one —
// refresh nothing: a Secret read per renew per room would be the
// informer's hot path.
func (s *Store) observe(oldObj, obj any) {
	r, err := roomFrom(obj)
	if err != nil {
		s.opts.Log.Warn("room CR ignored", "err", err)
		return
	}
	if s.opts.OnRoomObserved != nil {
		s.opts.OnRoomObserved(r, false)
	}
	specChanged := false
	if oldObj != nil {
		if old, err := roomFrom(oldObj); err == nil {
			specChanged = !reflect.DeepEqual(old.Spec, r.Spec)
		}
	}
	s.mu.Lock()
	h, held := s.held[r.Name]
	lost := held && leaseTakenFromUs(r.Status.Lease, s.opts.PodName, h.generation)
	refresh := held && !lost && specChanged && r.Spec.Kind == rooms.KindStatic
	var seq uint64
	if refresh {
		h.observed++
		seq = h.observed
	}
	s.mu.Unlock()
	if lost {
		s.lose(r.Name, h)
		return
	}
	if !held && s.opts.OnStaticVoiceRoom != nil && r.Spec.Kind != rooms.KindDynamic && r.Spec.Pop == "" && voiceMapped(r) && !s.homeOf(r).Live {
		s.opts.OnStaticVoiceRoom(r.Name)
	}
	if refresh {
		go s.refreshStatic(r, h, seq)
	}
}

// refreshStatic applies a held static room's changed spec to the registry.
// It runs off the informer's goroutine because it reads a Secret, so by the
// time it writes, two things may have changed and both are checked under
// h.refreshMu:
//
//   - a newer spec change was already written (each refresh is its own
//     goroutine and the Secret read decides who finishes first): this one
//     is stale and is dropped, or the room would keep the older spec;
//   - the lease is gone (taken, released, or the CR deleted): the room was
//     ended here and upserting it would create it again with no lease
//     behind it. The registry closes what is left of that window, a lease
//     lost between this check and its own lock: RefreshOnly never creates.
func (s *Store) refreshStatic(r *rooms.Room, h *heldLease, seq uint64) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	def, err := s.staticDef(ctx, r)
	if err != nil {
		s.opts.Log.Warn("static room spec refresh failed", "room_key", s.opts.Obfuscate(r.Name), "err", err)
		return
	}
	def.RefreshOnly = true
	h.refreshMu.Lock()
	defer h.refreshMu.Unlock()
	if seq < h.applied || s.heldLease(r.Name) != h {
		return
	}
	h.applied = seq
	if err := s.opts.Registry.UpsertStatic(def); err != nil {
		s.opts.Log.Warn("static room refresh rejected", "room_key", s.opts.Obfuscate(r.Name), "err", err)
	}
}

// observeDelete ends the room locally on CR deletion (docs/44 D20: a room
// ends fleet-wide by CR deletion, which every pod's informer sees). For a
// room this pod ended itself the registry entry is already gone and
// EndRoom is a no-op.
func (s *Store) observeDelete(obj any) {
	if tomb, ok := obj.(cache.DeletedFinalStateUnknown); ok {
		obj = tomb.Obj
	}
	r, err := roomFrom(obj)
	if err != nil {
		s.opts.Log.Warn("room CR delete ignored", "err", err)
		return
	}
	s.mu.Lock()
	h := s.held[r.Name]
	if s.anotherIncarnationLocked(r, h) {
		s.mu.Unlock()
		s.opts.Log.Info("delete of an earlier room CR ignored: the code has a new one", "room_key", s.opts.Obfuscate(r.Name))
		return
	}
	delete(s.held, r.Name)
	departed := s.departLocked(r.Name, r.UID)
	s.mu.Unlock()
	defer departed()
	if h != nil {
		h.cancel()
	}
	if s.opts.OnRoomObserved != nil {
		s.opts.OnRoomObserved(r, true)
	}
	s.opts.Registry.EndRoom(r.Name, wire.RoomEndReasonOperator)
}

// anotherIncarnationLocked reports whether deleted, a CR the informer says
// is gone, is an earlier object under a code that has a newer one: this
// pod's lease is on another UID (taken from the API, perhaps before the
// informer saw the new CR), or the informer's cache already holds another.
// The informer updates its cache before the handlers run, so a delete can
// reach observeDelete after the CR that replaced it was added and taken;
// acting on it would end the new room by name. A UID that is not known
// (empty) never counts as another. Called under s.mu.
func (s *Store) anotherIncarnationLocked(deleted *rooms.Room, h *heldLease) bool {
	if h != nil && h.uid != "" {
		return anotherUID(h.uid, deleted.UID)
	}
	cur, ok := s.cached(deleted.Name)
	return ok && anotherUID(cur.UID, deleted.UID)
}

// Run starts the informer and the janitor, blocking until ctx ends. Start
// it LAST in the process wiring, like the ban informer: its first events
// reach the registry and the transport within milliseconds.
func (s *Store) Run(ctx context.Context) {
	go s.janitorLoop(ctx)
	go func() {
		syncCtx, cancel := context.WithTimeout(ctx, s.opts.SyncTimeout)
		defer cancel()
		if cache.WaitForCacheSync(syncCtx.Done(), s.informer.HasSynced) {
			s.opts.Log.Info("room informer synced", "rooms", len(s.informer.GetStore().List()))
		} else if ctx.Err() == nil {
			s.opts.Log.Warn("room informer has not synced: rooms homed elsewhere are not yet resolvable", "timeout", s.opts.SyncTimeout)
		}
	}()
	s.informer.RunWithContext(ctx)
}

// HasSynced reports whether the informer's first list has landed (tests).
func (s *Store) HasSynced() bool { return s.informer.HasSynced() }

// --- janitor ----------------------------------------------------------

func (s *Store) janitorLoop(ctx context.Context) {
	ticker := time.NewTicker(s.opts.JanitorInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.JanitorSweep(ctx)
		}
	}
}

// JanitorSweep runs one pass (docs/44 §4.5 "Janitor") over dynamic Room
// CRs whose lease is stale past the long window; static CRs are never
// janitored. One whose emptySince is older than the empty grace is
// deleted. One with NO emptySince — its home crashed while the room was
// populated, so nobody stamped it — is stamped now (review finding C):
// without the stamp it would never qualify while still counting against
// -max-rooms. The stale lease alone is the evidence; a later pass deletes
// it once the stamp has aged past the grace, unless an adoption revives it
// first (Claim rewrites emptySince, the first join clears it). Both writes
// are fenced on resourceVersion so a concurrent adoption wins. Exported for
// tests.
func (s *Store) JanitorSweep(ctx context.Context) {
	now := s.now()
	for _, obj := range s.informer.GetStore().List() {
		r, err := roomFrom(obj)
		if err != nil || r.Spec.Kind != rooms.KindDynamic {
			continue
		}
		if !s.stale(r.Status.Lease, s.opts.StaleWindow) {
			continue
		}
		if r.Status.EmptySince == nil {
			s.stampOrphan(ctx, r, now)
			continue
		}
		if now.Sub(r.Status.EmptySince.Time) <= s.opts.EmptyGrace {
			continue
		}
		deleted, err := s.deleteFenced(ctx, r)
		if err != nil {
			s.opts.Log.Warn("room janitor delete failed", "room_key", r.Status.Key, "err", describe(err))
			continue
		}
		if deleted {
			s.opts.Log.Info("room janitor deleted a stale empty room", "room_key", r.Status.Key)
		}
	}
}

// stampOrphan writes emptySince=now on a stale, unstamped dynamic CR from
// the cached copy, so the fence is the version the janitor saw.
func (s *Store) stampOrphan(ctx context.Context, r *rooms.Room, now time.Time) {
	cr := r.DeepCopy()
	stamp := metav1.NewTime(now)
	cr.Status.EmptySince = &stamp
	if _, err := s.updateStatus(ctx, cr); err != nil {
		if !apierrors.IsNotFound(err) && !apierrors.IsConflict(err) {
			s.opts.Log.Warn("room janitor stamp failed", "room_key", r.Status.Key, "err", describe(err))
		}
		return
	}
	s.opts.Log.Info("room janitor stamped an orphaned room", "room_key", r.Status.Key)
}
