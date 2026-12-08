// Package rooms holds the Room custom resource types and the room-code rules
// shared by the relay and gawk-admin (R42, docs/44 §4.3, RM1).
//
// It is public — outside internal/ — for the same reason moderation is
// (docs/42 D13): gawk-admin compiles it in through its repo-root replace and
// must never mirror it. Keep it dependency-light: apimachinery only, no
// client-go, no hub types. Everything that needs a QUIC session or a hub
// registry lives in internal/roomsrv.
package rooms

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
)

// The Room CRD's group/version/kind (docs/44 §4.3). Namespaced: rooms live
// beside the relay pods that home them, like Bans and origin Leases.
const (
	GroupName = "gawk.ioio.fi"
	Version   = "v1alpha1"
	Kind      = "Room"
	ListKind  = "RoomList"
	// Resource is the plural lowercase resource name — what an informer
	// watches and what `kubectl get rooms` resolves to.
	Resource = "rooms"
)

// Room kinds (docs/44 D2).
const (
	KindStatic  = "static"
	KindDynamic = "dynamic"
)

// Code limits (docs/44 §4.1): a static slug is 3–32 characters of
// [A-Za-z0-9-], case-insensitive, stored lower-case. A dynamic code is
// exactly broadcastid.Length characters of the broadcast alphabet and is
// stored lower-cased under the same rule, so one normalizer serves both.
const (
	MinCodeLen = 3
	MaxCodeLen = 32
)

// ErrInvalidCode is returned (possibly wrapped) for a code that fails the
// slug rules.
var ErrInvalidCode = errors.New("rooms: invalid room code")

// SchemeGroupVersion is the group/version this package registers.
var SchemeGroupVersion = schema.GroupVersion{Group: GroupName, Version: Version}

// GroupVersionResource addresses Rooms through a dynamic client.
var GroupVersionResource = SchemeGroupVersion.WithResource(Resource)

// SchemeBuilder / AddToScheme follow the client-go convention so both the
// relay's informer and gawk-admin's client can register the types.
var (
	SchemeBuilder = runtime.NewSchemeBuilder(addKnownTypes)
	AddToScheme   = SchemeBuilder.AddToScheme
)

func addKnownTypes(s *runtime.Scheme) error {
	s.AddKnownTypes(SchemeGroupVersion, &Room{}, &RoomList{})
	metav1.AddToGroupVersion(s, SchemeGroupVersion)
	return nil
}

// NormalizeCode lower-cases a room code and validates it against the slug
// rules. The result is both the CR name (`metadata.name`, which must be a
// DNS-1123 label: lower-case alphanumerics and '-', not starting or ending
// with '-') and the registry key. A dynamic six-character code passes
// unchanged in shape; use IsDynamicShape to tell the two apart when a
// typed code has to be resolved (docs/44 §4.2).
func NormalizeCode(s string) (string, error) {
	code := strings.ToLower(strings.TrimSpace(s))
	if len(code) < MinCodeLen || len(code) > MaxCodeLen {
		return "", fmt.Errorf("%w: %d characters, want %d-%d", ErrInvalidCode, len(code), MinCodeLen, MaxCodeLen)
	}
	for i := 0; i < len(code); i++ {
		c := code[i]
		switch {
		case c >= 'a' && c <= 'z', c >= '0' && c <= '9', c == '-':
		default:
			return "", fmt.Errorf("%w: character %q", ErrInvalidCode, c)
		}
	}
	if code[0] == '-' || code[len(code)-1] == '-' {
		return "", fmt.Errorf("%w: must not start or end with '-'", ErrInvalidCode)
	}
	return code, nil
}

// IsDynamicShape reports whether a normalized code has the shape of a
// dynamic room code (and therefore of a broadcast ID): exactly
// broadcastid.Length characters of the broadcast alphabet. Only codes of
// this shape can be typed into the join box (docs/44 §4.2); a static slug
// that happens to have it is fine — the registry resolves by name and the
// CR spec says which kind it is.
func IsDynamicShape(code string) bool {
	_, err := broadcastid.Normalize(code)
	return err == nil
}

// DisplayCode returns the code as shown to people: a dynamic code in the
// broadcast alphabet's upper case, a static slug as configured (or, when
// the CR carries no displayCode, the normalized form).
func DisplayCode(r *Room) string {
	if r == nil {
		return ""
	}
	if r.Spec.DisplayCode != "" {
		return r.Spec.DisplayCode
	}
	if r.Spec.Kind == KindDynamic {
		return strings.ToUpper(r.Name)
	}
	return r.Name
}

// FingerprintSize is the byte length of a creator-token fingerprint: the
// first 8 bytes of SHA-256(token), hex-encoded (docs/44 §4.3). The CR
// stores the fingerprint only, never the token.
const FingerprintSize = 8

// Fingerprint returns the stored fingerprint of a creator token.
func Fingerprint(token []byte) string {
	sum := sha256.Sum256(token)
	return hex.EncodeToString(sum[:FingerprintSize])
}

// Room is one room: a static one written by the admin portal or kubectl, or
// a dynamic one the relay creates at mint (docs/44 D4, D5). spec is written
// by whoever creates the room; status is written only by the home pod.
type Room struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   RoomSpec   `json:"spec"`
	Status RoomStatus `json:"status,omitempty"`
}

// RoomSpec mirrors the YAML in docs/44 §4.3.
type RoomSpec struct {
	// Kind is KindStatic or KindDynamic.
	Kind string `json:"kind"`
	// DisplayCode is the code as configured ("TuhisRoom"); dynamic rooms
	// omit it and display the upper-cased name.
	DisplayCode string `json:"displayCode,omitempty"`
	// DisplayName is an optional human title.
	DisplayName string `json:"displayName,omitempty"`
	// AttachSecretRef names the Secret key holding a static room's attach
	// secret (docs/44 D8). Absent means anyone may attach.
	AttachSecretRef *SecretKeyRef `json:"attachSecretRef,omitempty"`
	// MaxBroadcasts overrides -max-room-broadcasts for this room; 0 means
	// the fleet default.
	MaxBroadcasts int `json:"maxBroadcasts,omitempty"`
	// Integrations holds the room's integration mappings (docs/44 §4.11):
	// since R79 the Mumble voice channel (docs/80 D13).
	Integrations Integrations `json:"integrations,omitempty"`
	// Screening is ScreeningExempt to exempt the room's broadcasts from R40's
	// content screening, or empty (docs/71 D11). Only a static room with an
	// attach secret may be exempt — ValidateScreening and
	// ScreeningExempt both hold that rule, so a CR applied by hand that breaks
	// it is screened anyway.
	Screening string `json:"screening,omitempty"`
	// Pop names the R74 PoP whose party wall this static room is (docs/76
	// item 33). Such a room accepts vouched attaches only, from that PoP's
	// link; empty means an ordinary room.
	Pop string `json:"pop,omitempty"`
	// MaxParticipants overrides -max-room-participants for this room; 0
	// means the fleet default. A party wall needs more than 50.
	MaxParticipants int `json:"maxParticipants,omitempty"`
	// Cameras says the room has cameras (R89, docs/93 D25): its participants
	// may turn a camera on and watch each other's. Off by default. It takes
	// effect only on a relay running with -room-cameras. A dynamic room
	// gets it from `?cameras=1` at creation and keeps it for life; on a
	// static room an operator may change it, and the home pod applies the
	// change at once.
	Cameras bool `json:"cameras,omitempty"`
	// AskToJoin says the room asks before people join (R97, docs/100 D1,
	// D26): the link alone no longer lets anyone in, someone inside lets
	// them in. Only in a room with cameras; ignored without. A call gets it
	// from `?ask=1` at creation. On a static room the operator sets it; its
	// keepers (whoever joined with the attach secret) may override it
	// mid-call (status.askToJoin) until the room's open period ends, and an
	// operator edit of this field clears their override at once.
	AskToJoin bool `json:"askToJoin,omitempty"`
}

// ScreeningExempt is the one non-empty RoomSpec.Screening value.
const ScreeningExempt = "exempt"

// ErrScreeningNotAllowed is returned (wrapped) for an exemption the room's
// shape does not allow.
var ErrScreeningNotAllowed = errors.New("rooms: only a static room with an attach secret can be exempt from screening")

// ValidateScreening checks spec.Screening against the room's shape (docs/71
// D11): empty is always valid, ScreeningExempt only on a static room whose
// attach secret makes "my friends' room" a trust boundary — an open or
// dynamic room could be joined by anyone, so exempting it would hand an
// abuser an unscreened lane. Anything else is an unknown value.
func ValidateScreening(spec RoomSpec) error {
	switch spec.Screening {
	case "":
		return nil
	case ScreeningExempt:
		if spec.Kind != KindStatic || spec.AttachSecretRef == nil ||
			spec.AttachSecretRef.Name == "" || spec.AttachSecretRef.Key == "" {
			return ErrScreeningNotAllowed
		}
		return nil
	default:
		return fmt.Errorf("rooms: unknown screening %q (want %q or empty)", spec.Screening, ScreeningExempt)
	}
}

// ScreeningExempt reports whether broadcasts attached to the room skip
// content screening. It fails closed: a room whose spec does not pass
// ValidateScreening — a dynamic room someone marked exempt with kubectl, a
// static one whose secret reference was removed — is screened.
func (r *Room) ScreeningExempt() bool {
	return r != nil && r.Spec.Screening == ScreeningExempt && ValidateScreening(r.Spec) == nil
}

// SecretKeyRef points at one key of a Kubernetes Secret in the room's
// namespace.
type SecretKeyRef struct {
	Name string `json:"name"`
	Key  string `json:"key"`
}

// Integrations is the hook block docs/44 §4.11 reserved so a milestone adds
// a field instead of a version. Mumble only (docs/80 OD4).
type Integrations struct {
	// Mumble maps the room onto a Mumble channel (R79, docs/80 D13). Nil
	// means the room has no voice. One Mumble server per deployment, set
	// on the bridge (OD9), so the mapping names a channel, never a server.
	Mumble *MumbleIntegration `json:"mumble,omitempty"`
}

// MumbleIntegration is a room's voice channel (docs/80 D11, D13). Reshaped
// in R79 from the reserved {server, channelPrefix}, which nothing ever read.
type MumbleIntegration struct {
	// Channel is a static room's existing channel, as a "/"-separated path
	// below the root ("Friends/Gaming"); empty is the root channel. Ignored
	// with Temporary.
	Channel string `json:"channel,omitempty"`
	// Temporary asks for a temporary channel the bridge creates under the
	// operator's parent channel and murmur removes when it empties: what a
	// dynamic room created with voice gets.
	Temporary bool `json:"temporary,omitempty"`
}

// MaxMumbleChannelLen bounds Integrations.Mumble.Channel.
const MaxMumbleChannelLen = 256

// ValidateMumble checks a voice mapping: a channel path of at most
// MaxMumbleChannelLen bytes with no control characters, and no channel
// together with Temporary.
func ValidateMumble(m *MumbleIntegration) error {
	if m == nil {
		return nil
	}
	if m.Temporary && m.Channel != "" {
		return errors.New("rooms: a temporary voice channel takes no channel path")
	}
	if len(m.Channel) > MaxMumbleChannelLen {
		return fmt.Errorf("rooms: voice channel path %d bytes, max %d", len(m.Channel), MaxMumbleChannelLen)
	}
	for _, r := range m.Channel {
		if r < 0x20 || r == 0x7f {
			return errors.New("rooms: voice channel path has a control character")
		}
	}
	return nil
}

// RoomStatus is written only by the home pod (docs/44 §4.3).
type RoomStatus struct {
	// CreatorTokenFingerprint is Fingerprint(creator token) for a dynamic
	// room; never the token.
	CreatorTokenFingerprint string `json:"creatorTokenFingerprint,omitempty"`
	// Key is the fleet's HMAC'd handle for the code — the same
	// -stats-key digest /statusz, metrics and telemetry use (docs/44 D16).
	// Written by the home pod so gawk-admin, which never holds the stats
	// key, can name the room in webhooks and deep links without the code.
	Key string `json:"key,omitempty"`
	// CreatedAt is when the room was minted (dynamic) or first adopted.
	CreatedAt *metav1.Time `json:"createdAt,omitempty"`
	// Attachments is rebuilt by the home pod on adoption. It carries raw
	// broadcast IDs: the Kubernetes API is internal (docs/44 §4.3).
	Attachments []Attachment `json:"attachments,omitempty"`
	// Lease is the home-pod lease with the R17 generation-CAS semantics.
	Lease *Lease `json:"lease,omitempty"`
	// EmptySince is set by the home pod when the roster empties (dynamic
	// rooms only) and cleared by the next join.
	EmptySince *metav1.Time `json:"emptySince,omitempty"`
	// CameraDenied lists the participants whose camera view tickets every
	// pod must refuse, and whose open camera viewer sessions every pod must
	// close (R89, docs/93 D22): people who left the room or were removed
	// from it while a ticket of theirs could still be valid. The home pod
	// writes an entry when such a participant goes and drops it once its
	// Until has passed. A camera never appears here, only who may no longer
	// watch one.
	CameraDenied []CameraDenial `json:"cameraDenied,omitempty"`
	// AskToJoin is a keeper's mid-call override of spec.askToJoin (R97,
	// docs/100 D26), written by the home pod on SetAskToJoin. It holds
	// while Spec matches spec.askToJoin: an operator edit of the spec
	// field voids it. A static room's epoch advance clears it.
	AskToJoin *AskToJoinOverride `json:"askToJoin,omitempty"`
	// PassEpoch is the room's open period (docs/100 D26): every pass is
	// bound to it, and the home pod increments it when the room has been
	// empty for longer than the empty grace plus the lease duration. A
	// call never advances it (0 for a call's life).
	PassEpoch uint32 `json:"passEpoch,omitempty"`
	// LastOccupied is the home pod's heartbeat (docs/100 D26): written in
	// every lease renewal while the room has a participant, and by the join
	// that fills an empty room. When it is older than the empty grace plus
	// the lease duration and the room is empty, the epoch is due to
	// advance. An advance stamps it too (the new period starts then); Claim
	// writes it only for an advance it makes.
	LastOccupied *metav1.Time `json:"lastOccupied,omitempty"`
	// PassesRevoked lists the pass IDs a keeper removed from the room in
	// the current epoch (docs/100 D13): every pod refuses them. Cleared
	// when the epoch advances. A pass is a credential: only its ID is
	// here, never the pass.
	PassesRevoked []uint32 `json:"passesRevoked,omitempty"`
}

// AskToJoinOverride is RoomStatus.AskToJoin.
type AskToJoinOverride struct {
	// On is the keeper's setting.
	On bool `json:"on"`
	// Spec is spec.askToJoin as it was when the keeper set On; the override
	// is void once the spec field differs (an operator edit wins).
	Spec bool `json:"spec"`
}

// MaxPassesRevoked bounds RoomStatus.PassesRevoked (the CRD's maxItems): a
// removal that would exceed it is refused rather than forgetting an
// earlier one.
const MaxPassesRevoked = 256

// AskToJoinOn reports whether a room asks: its cameras are on and its
// spec, or a keeper's override still valid against it, says so.
func (r *Room) AskToJoinOn() bool {
	if r == nil || !r.Spec.Cameras {
		return false
	}
	if o := r.Status.AskToJoin; o != nil && o.Spec == r.Spec.AskToJoin {
		return o.On
	}
	return r.Spec.AskToJoin
}

// CameraDenial is one RoomStatus.CameraDenied entry. It is keyed by the home
// lease generation as well as the participant ID, because a new home issues
// participant IDs from 1 again.
type CameraDenial struct {
	// Generation is the home lease generation the participant ID belongs to.
	Generation int64 `json:"generation"`
	// Participant is the participant ID inside that generation.
	Participant int `json:"participant"`
	// Until is when the participant's last view ticket expires; the entry
	// means nothing after it.
	Until metav1.Time `json:"until"`
}

// Denies reports whether status refuses participant's camera view tickets
// from home generation at now.
func (s *RoomStatus) Denies(generation int64, participant uint16, now time.Time) bool {
	for i := range s.CameraDenied {
		d := &s.CameraDenied[i]
		if d.Generation == generation && d.Participant == int(participant) && now.Before(d.Until.Time) {
			return true
		}
	}
	return false
}

// Attachment is one broadcast bound to the room.
type Attachment struct {
	BroadcastID string       `json:"broadcastID"`
	Label       string       `json:"label,omitempty"`
	AttachedAt  *metav1.Time `json:"attachedAt,omitempty"`
}

// Lease is the home-pod ownership record (docs/44 D6). Holder empty with a
// non-zero Generation is a released lease: the next join claims it without
// waiting for staleness.
type Lease struct {
	Holder     string       `json:"holder,omitempty"`
	Addr       string       `json:"addr,omitempty"`
	Generation int64        `json:"generation"`
	RenewedAt  *metav1.Time `json:"renewedAt,omitempty"`
}

// RoomList is the list type for the Room kind.
type RoomList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`

	Items []Room `json:"items"`
}

// FileRoom is one static room definition in the -rooms-file source
// (docs/44 §4.3, "non-cluster mode"): the JSON shape an operator writes by
// hand where there is no Kubernetes API. The attach secret is inline here
// because there is no Secret object to point at; the file's own mode is the
// protection, exactly as -publish-secret's is.
type FileRoom struct {
	Code          string `json:"code"`
	DisplayName   string `json:"displayName,omitempty"`
	AttachSecret  string `json:"attachSecret,omitempty"`
	MaxBroadcasts int    `json:"maxBroadcasts,omitempty"`
	// MaxParticipants overrides -max-room-participants for this room.
	MaxParticipants int `json:"maxParticipants,omitempty"`
	// Mumble maps the room onto a Mumble channel (R79, docs/80 D13), the
	// CR's integrations.mumble.
	Mumble *MumbleIntegration `json:"mumble,omitempty"`
	// Cameras gives the room cameras (R89, docs/93 D25), the CR's
	// spec.cameras. Inert on a relay without -room-cameras.
	Cameras bool `json:"cameras,omitempty"`
	// AskToJoin makes the room ask before people join (R97, docs/100
	// D26), the CR's spec.askToJoin. Ignored without cameras.
	AskToJoin bool `json:"askToJoin,omitempty"`
}

// --- deepcopy ---------------------------------------------------------
//
// Hand-written, as in gawk-server/moderation: this repository runs no
// Kubernetes code generator. The round-trip test in rooms_test.go fails if a
// new pointer or slice field is left aliased.

// DeepCopyInto copies the receiver into out.
func (in *SecretKeyRef) DeepCopyInto(out *SecretKeyRef) { *out = *in }

// DeepCopyInto copies the receiver into out.
func (in *MumbleIntegration) DeepCopyInto(out *MumbleIntegration) { *out = *in }

// DeepCopyInto copies the receiver into out.
func (in *Integrations) DeepCopyInto(out *Integrations) {
	*out = *in
	if in.Mumble != nil {
		out.Mumble = new(MumbleIntegration)
		in.Mumble.DeepCopyInto(out.Mumble)
	}
}

// DeepCopyInto copies the receiver into out.
func (in *RoomSpec) DeepCopyInto(out *RoomSpec) {
	*out = *in
	if in.AttachSecretRef != nil {
		out.AttachSecretRef = new(SecretKeyRef)
		in.AttachSecretRef.DeepCopyInto(out.AttachSecretRef)
	}
	in.Integrations.DeepCopyInto(&out.Integrations)
}

// DeepCopyInto copies the receiver into out.
func (in *Attachment) DeepCopyInto(out *Attachment) {
	*out = *in
	if in.AttachedAt != nil {
		out.AttachedAt = in.AttachedAt.DeepCopy()
	}
}

// DeepCopyInto copies the receiver into out.
func (in *Lease) DeepCopyInto(out *Lease) {
	*out = *in
	if in.RenewedAt != nil {
		out.RenewedAt = in.RenewedAt.DeepCopy()
	}
}

// DeepCopyInto copies the receiver into out.
func (in *RoomStatus) DeepCopyInto(out *RoomStatus) {
	*out = *in
	if in.CreatedAt != nil {
		out.CreatedAt = in.CreatedAt.DeepCopy()
	}
	if in.Attachments != nil {
		out.Attachments = make([]Attachment, len(in.Attachments))
		for i := range in.Attachments {
			in.Attachments[i].DeepCopyInto(&out.Attachments[i])
		}
	}
	if in.Lease != nil {
		out.Lease = new(Lease)
		in.Lease.DeepCopyInto(out.Lease)
	}
	if in.EmptySince != nil {
		out.EmptySince = in.EmptySince.DeepCopy()
	}
	if in.CameraDenied != nil {
		out.CameraDenied = make([]CameraDenial, len(in.CameraDenied))
		for i := range in.CameraDenied {
			out.CameraDenied[i] = in.CameraDenied[i]
			out.CameraDenied[i].Until = *in.CameraDenied[i].Until.DeepCopy()
		}
	}
	if in.AskToJoin != nil {
		o := *in.AskToJoin
		out.AskToJoin = &o
	}
	if in.LastOccupied != nil {
		out.LastOccupied = in.LastOccupied.DeepCopy()
	}
	if in.PassesRevoked != nil {
		out.PassesRevoked = append([]uint32(nil), in.PassesRevoked...)
	}
}

// DeepCopyInto copies the receiver into out.
func (in *Room) DeepCopyInto(out *Room) {
	*out = *in
	out.TypeMeta = in.TypeMeta
	in.ObjectMeta.DeepCopyInto(&out.ObjectMeta)
	in.Spec.DeepCopyInto(&out.Spec)
	in.Status.DeepCopyInto(&out.Status)
}

// DeepCopy returns a deep copy.
func (in *Room) DeepCopy() *Room {
	if in == nil {
		return nil
	}
	out := new(Room)
	in.DeepCopyInto(out)
	return out
}

// DeepCopyObject satisfies runtime.Object.
func (in *Room) DeepCopyObject() runtime.Object {
	if c := in.DeepCopy(); c != nil {
		return c
	}
	return nil
}

// DeepCopyInto copies the receiver into out.
func (in *RoomList) DeepCopyInto(out *RoomList) {
	*out = *in
	out.TypeMeta = in.TypeMeta
	in.ListMeta.DeepCopyInto(&out.ListMeta)
	if in.Items != nil {
		out.Items = make([]Room, len(in.Items))
		for i := range in.Items {
			in.Items[i].DeepCopyInto(&out.Items[i])
		}
	}
}

// DeepCopy returns a deep copy.
func (in *RoomList) DeepCopy() *RoomList {
	if in == nil {
		return nil
	}
	out := new(RoomList)
	in.DeepCopyInto(out)
	return out
}

// DeepCopyObject satisfies runtime.Object.
func (in *RoomList) DeepCopyObject() runtime.Object {
	if c := in.DeepCopy(); c != nil {
		return c
	}
	return nil
}
