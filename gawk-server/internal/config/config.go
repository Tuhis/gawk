// Package config holds the server configuration and its flag/env parsing.
//
// Precedence: command-line flag > environment variable > default.
// Every flag has a GAWK_*-prefixed environment fallback so the same binary
// is convenient both on the command line and in a k8s Deployment.
package config

import (
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/moderationsrc"
	"github.com/Tuhis/gawk/gawk-server/oidcroles"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Telemetry reporting-cadence bounds (docs/33). The floor is the client stats
// tick — reporting faster only resends the same numbers; the ceiling is what a
// uint16 of milliseconds can carry, and past it a session's shape is lost
// between samples anyway.
const (
	MinTelemetryReportInterval = 500 * time.Millisecond
	MaxTelemetryReportInterval = 60 * time.Second
)

// Admin-API authorization defaults (docs/42 §4.5). The roles-claim default is
// Keycloak's client-roles path, "{audience}" substituted at use time — the
// portal's role model, so one IdP role grants both. The string lives in
// oidcroles so it cannot drift from gawk-admin's copy.
const (
	DefaultAdminOIDCRolesClaim = oidcroles.DefaultClaim
	DefaultAdminOIDCRole       = "operator"
)

// Config is the fully-resolved server configuration.
type Config struct {
	Addr           string // UDP listen address, e.g. ":4433"
	CertFile       string // path to PEM cert; empty in dev-cert mode
	KeyFile        string // path to PEM key; empty in dev-cert mode
	DevCert        bool   // generate an in-memory ephemeral cert at startup
	DevCertHosts   string // comma-separated SANs for the dev cert
	LogLevel       slog.Level
	LogFormat      string // "text" or "json"
	MaxSubscribers int
	AllowedOrigins []string // empty = allow all (dev); checked on CONNECT

	MaxBroadcasts       int
	MaxTotalSubscribers int
	PublishSecret       string
	ConnRateLimit       float64
	ConnBurstLimit      int
	MaxBandwidthBytes   int64

	// MaxKeyframeBytes caps a single keyframe stream; a publisher stream
	// exceeding it is reset and not cached.
	MaxKeyframeBytes int
	// KeyframeWriteTimeout bounds a keyframe write to one subscriber before the
	// stream is cancelled and the subscriber recovers at the next keyframe.
	KeyframeWriteTimeout time.Duration

	// Rooms enables the room routes and registry (docs/44). Off — the
	// default — registers no /room/ route and constructs no registry.
	Rooms bool
	// RoomEmptyGrace is how long a dynamic room survives with no participant
	// before it ends. Must exceed a client reconnect interval, or a pod drain
	// would end every room it hosted.
	RoomEmptyGrace time.Duration
	// MaxRooms caps live dynamic rooms (per pod; fleet-wide in cluster mode,
	// enforced at CR create).
	MaxRooms int
	// MaxRoomBroadcasts caps attachments per room; a static Room CR may
	// override it in its spec.
	MaxRoomBroadcasts int
	// MaxRoomParticipants caps control sessions per room.
	MaxRoomParticipants int
	// RoomCameras allows a room to be created with cameras (R89, docs/93
	// D8, D25). Off, the default, is byte-identical to a relay before R89:
	// no capability, no camera record, `?camera=` and `?cameras=1` ignored.
	// It gives no room cameras by itself.
	RoomCameras bool
	// MaxRoomCameras caps the cameras in one room, on or starting. At most
	// wire.MaxRoomCameras: the roster's count is one byte.
	MaxRoomCameras int
	// CameraMaxBandwidthBytes caps one camera's publisher ingress, in bytes
	// per second with a one-second burst; 0 is no cap.
	CameraMaxBandwidthBytes int64
	// RoomCalls allows CONNECT /room/new?call=1 (R91, docs/95 D2): a room
	// with cameras minted with no broadcast. Needs Rooms and RoomCameras.
	RoomCalls bool
	// MaxCallsPerIP caps the call rooms one source address has open on a
	// pod (docs/95 D3); 0 is unlimited.
	MaxCallsPerIP int
	// RoomMaxPeeks caps the sessions looking at one room without being in
	// it (R91 CL9, docs/95 §5.9), on the room's home pod.
	RoomMaxPeeks int
	// RoomMaxPeeksPerIP caps the peeks one source address has open through
	// a pod; 0 is unlimited.
	RoomMaxPeeksPerIP int
	// RoomMaxKnocks caps the knocks waiting at one room (R97, docs/100
	// §5.8), on its home pod; at most 32 (wire.MaxRoomKnocks).
	RoomMaxKnocks int
	// RoomMaxKnocksPerIP caps the knocks one source address has open
	// through a pod; 0 is unlimited.
	RoomMaxKnocksPerIP int
	// RoomKnockTimeout ends a knock nobody answered (docs/100 D8).
	RoomKnockTimeout time.Duration
	// RoomCreateSecret, when set, is required to mint a dynamic room — the
	// hosted "paid / invited" gate. It rations creation, it is not identity,
	// exactly like PublishSecret.
	RoomCreateSecret string

	// Room voice through gawk-mumble-bridge (R79, docs/80 §11.4). Voice is
	// configured only when VoiceBridgeAddr, VoiceBridgePublicURL,
	// VoiceBridgePSK and VoiceTicketSecret are ALL set (a partial set, or
	// voice without Rooms, refuses to start); VoiceConfigured says so.
	// Unconfigured, nothing about the relay changes (the off-path).
	//
	// VoiceBridgeAddr is the bridge's internal QUIC host:port the home pod
	// dials for observer links; VoiceBridgePublicURL the https URL browsers
	// open voice sessions on, sent in every VoiceTicket.
	VoiceBridgeAddr      string
	VoiceBridgePublicURL string
	// VoiceBridgePSK gates both internal links (never logged).
	VoiceBridgePSK string
	// VoiceTicketSecret is the ticket HMAC key the bridge shares, at least
	// voice.MinSecretLen bytes (never logged).
	VoiceTicketSecret string
	// VoiceBridgeServerName is the TLS name verified on the observer dial;
	// defaults to VoiceBridgeAddr's host. VoiceBridgeCAFile adds roots for
	// it (the dev stack's self-signed certificate); empty uses the system's.
	VoiceBridgeServerName string
	VoiceBridgeCAFile     string
	// VoiceMaxRooms caps voice-live dynamic rooms (per pod; fleet-wide in
	// cluster mode); VoiceMaxUsersPerRoom caps voice sessions per room.
	VoiceMaxRooms        int
	VoiceMaxUsersPerRoom int

	// EventBusURL is the NATS server of the event bus (docs/51), e.g.
	// tls://nats.gawk.svc:4222. Empty (the default) means no client, no
	// goroutine and no event.
	EventBusURL string
	// EventBusCredsFile is an NKey/JWT .creds file. The relay's NATS user
	// needs publish permission on <prefix>.> and nothing else.
	EventBusCredsFile string
	// EventBusTLSCert / EventBusTLSKey are a client certificate. With
	// `verify_and_map` the certificate's subject DN IS the NATS username, so
	// there is no secret to distribute and rotation changes nothing.
	EventBusTLSCert string
	EventBusTLSKey  string
	// EventBusCAFile verifies the SERVER; empty uses the platform trust store.
	EventBusCAFile string
	// EventBusSubjectPrefix is the first subject token (default "gawk"), so
	// two fleets can share one NATS account without sharing a stream.
	EventBusSubjectPrefix string
	// EventBusViewerInterval coalesces the viewer-count and attachment deltas
	// to at most one per key per interval.
	EventBusViewerInterval time.Duration
	// EventBusInsecure skips NATS TLS verification: the local compose lane
	// only. Deliberately NOT a chart value, and it warns at every start.
	EventBusInsecure bool
	// RoomsFile points at a JSON array of static room definitions
	// (rooms.FileRoom) for deployments without a Kubernetes API. Reloaded on
	// change and SIGHUP like -moderation-source=file.
	RoomsFile string

	// MetricsAddr is the TCP listen address of the plain-HTTP ops endpoint
	// (/metrics, /healthz, /readyz, /statusz). Empty disables it. Separate
	// from Addr because the WebTransport server is HTTP/3-over-UDP only —
	// Prometheus (and curl) need TCP. Never expose this port publicly.
	MetricsAddr string

	// ClusterMode enables federation (docs/22): per-broadcast origin Leases
	// in Kubernetes, edge pulls, drain lease release. Off (the default)
	// constructs no Kubernetes client at all. Requires POD_NAME, POD_IP and
	// POD_NAMESPACE (downward API), plus InternalPSK and InternalServerName.
	ClusterMode bool

	// InternalPSK gates the pod-to-pod /internal/subscribe route. The route
	// rides the same public UDP port as viewers (there is only one
	// listener), so the PSK is what keeps non-fleet clients out. Required
	// when ClusterMode is on.
	InternalPSK string

	// InternalServerName is the TLS server name edge pods verify when
	// dialing an origin's pod IP: the public cert hostname — no per-pod
	// certs, no InsecureSkipVerify. Required when ClusterMode is on.
	InternalServerName string

	// TrustedCIDRs bypass the per-IP connection rate limiter: under MetalLB
	// L2 + externalTrafficPolicy: Cluster, cross-node traffic is SNAT'd to
	// node IPs — at a rollout an entire pod's audience reconnects within
	// ~1 s through a handful of those, and the 3/s bucket would fail fresh
	// joiners fatally. List the node/pod CIDRs here; per-IP limiting is only
	// best-effort under etp=Cluster.
	TrustedCIDRs []*net.IPNet

	// StatsKey keys the /statusz + metrics broadcast-ID obfuscation, and
	// since R36 the /statusz stripeOwner: 32 bytes from 64 hex chars, shared
	// fleet-wide so one broadcast (or one striped viewer) keeps one
	// obfuscated identity across pods. Empty = per-process random.
	StatsKey []byte

	// ResumeTokenKey keys the resume-token HMAC (docs/22 Decision 7): 32
	// bytes from 64 hex chars, shared across relay pods. When set it WINS
	// over the publish-secret derivation: a key derived from the publish
	// secret is computable by every broadcaster, so only this server-side key
	// makes the token a real per-broadcast ownership proof. Rotating it
	// revokes all tokens. Empty: HKDF from the publish secret when one is
	// set, else a per-process random key.
	ResumeTokenKey []byte

	// PublishProxyToken makes a CONNECT /publish… that presents it as
	// `Authorization: Bearer <token>` a trusted publish proxy (R33, docs/83
	// D4): gawk-whip-gateway, which publishes for OBS users. Such a request
	// names its client in Gawk-Publisher-Ip, and every per-IP decision —
	// rate limit (and its loopback/trusted-CIDR exemptions), IP ban, the
	// admin portal's publisher IP, log fields — uses that address instead of
	// the gateway's; it is also exempt from the Origin allow-list. Accepted
	// on publish routes only. Empty (the default) trusts no proxy. Requires
	// an explicit ResumeTokenKey (D12, ValidatePublishProxy). Compared in
	// constant time; never logged.
	PublishProxyToken string

	// TelemetryKey keys the telemetry session token (docs/33 §4.2): 32 bytes
	// from 64 hex chars, shared by every relay pod AND the gawk-telemetry
	// service, which verifies tokens statelessly with it. Its presence IS the
	// feature switch — with no key the relay sends no TelemetryHello and
	// every client collects nothing. Never logged. Rotating it revokes every
	// outstanding token.
	TelemetryKey []byte

	// TelemetryReportInterval is the sampling cadence the relay asks clients
	// to use, carried in the hello so a fleet can turn the volume down
	// without shipping a new frontend. Bounded by MinTelemetryReportInterval
	// and MaxTelemetryReportInterval.
	TelemetryReportInterval time.Duration

	// TelemetryAdvertiseURL is the fleet's telemetry ingest URL a
	// TelemetryEndpoint (wire 0x12) advertises to clients (docs/40 §4.10).
	// Ingest rides the operator's frontend Ingress, not the relay, so it can
	// only be configured, never derived. An invalid URL fails startup; empty
	// advertises nothing. Only meaningful while TelemetryKey is set.
	TelemetryAdvertiseURL string

	// ServerName is the operator display name a RelayIdentity (wire 0x11)
	// carries on /echo sessions so server pickers can label this relay.
	// Validated at parse against the wire limits; empty means unset.
	ServerName string

	// ReleaseVersion is the build version stamped by main (-ldflags), not a
	// flag — carried here so the transport can put it in RelayIdentity
	// without importing main.
	ReleaseVersion string

	// StatelessResetKey is the 32-byte QUIC stateless reset key (64 hex
	// chars), shared across every relay pod so ANY pod can answer a packet
	// for an unknown connection with a reset the client accepts — an abrupt
	// pod death (or a conntrack re-DNAT) is detected in ~1 RTT instead of the
	// ~30 s idle timeout. Empty disables. Never logged.
	StatelessResetKey []byte

	// QuietProbeLogs suppresses the INFO session start/end logs for loopback
	// /echo sessions (the k8s exec probe, which would otherwise log on every
	// probe forever). Off by default; the Helm chart turns it on.
	QuietProbeLogs bool

	// DVR ring (docs/26). DVRWindow is how much history a broadcast retains
	// for resilient subscribers and is also the ceiling a viewer's requested
	// buffer is clamped to; DVRMaxBytes is the bound that actually protects
	// the pod, since 3 s of a 50 Mbps broadcaster is 18 MB.
	DVRWindow   time.Duration
	DVRMaxBytes int
	// DVRMaxCatchup caps a recovering DVR subscriber's send rate as a multiple
	// of the broadcast's own bitrate. Negative disables the ceiling.
	DVRMaxCatchup float64
	// DVRAudio puts audio in the ring too. On by default: a video-only DVR
	// fixes the picture and leaves the sound full of holes, which is the half
	// users notice. Off leaves audio live-edge.
	DVRAudio bool
	// LiveEdgeAudioOnReliableStream extends the audio carrier to plain live-edge viewers.
	// Off by default: reliable and DVR viewers buffer enough that a retransmit
	// is free, a live-edge viewer may not, and which way that lands depends on
	// its RTT. Measure before flipping it fleet-wide.
	LiveEdgeAudioOnReliableStream bool

	// ParityDefault is the fleet's forward-parity level (docs/34 §5.3): how
	// many parity symbols producers emit per delta frame, and the ceiling on
	// what any subscriber can be served. Default 2 — quality-first: a viewer
	// gets full protection without finding a menu, at ~22% egress, and the
	// menu offers only opt-DOWN because a viewer cannot conjure symbols the
	// producer never emitted. 0 disables the feature fleet-wide: no
	// capability is advertised, so producers emit nothing.
	ParityDefault int

	// StripedDelivery enables stripe legs (docs/35): ?stripe=N&leg=j
	// subscribe sessions and the StripeState suppression signal. On by
	// default — the relay cost is zero until a viewer actually engages.
	// Off: the capability bit is never advertised (so a well-behaved viewer
	// never dials a leg), leg dials get 400 and StripeState is ignored. The
	// stripe width cap and burst target are constants, not knobs.
	StripedDelivery bool
	// StripedDVR extends striping to DVR delivery (R87, docs/91): DVR stripe
	// legs, each serving its residue of the ring's GOPs, and StripeState on a
	// DVR primary. On by default, at zero relay cost until a viewer engages.
	// Effective only beside StripedDelivery: CapStripedDVR is advertised only
	// when both are on. Off: DVR leg dials get 400 as before R87, and a DVR
	// primary ignores StripeState.
	StripedDVR bool

	// UplinkCarriers accepts reliable carrier streams from publishers (R73,
	// docs/75 D2): the relay advertises CapUplinkCarriers on publish sessions
	// and routes a publisher's 0x0A uni stream to the carrier reader. Since
	// R84 (docs/88 D2) it also advertises CapKeyframeCarriers beside it and
	// reads a publisher's 0x1F keyframe carrier (the GOP's keyframe at the
	// head of its carrier). On by default. Off: neither bit is sent, a 0x0A
	// or 0x1F stream is rejected as bad input as before, and /statusz,
	// /metrics and the wire are byte-identical to the pre-R73 relay.
	UplinkCarriers bool

	// UplinkMaxBitrateBytes is the highest broadcaster bitrate the relay
	// sizes its initial QUIC receive windows for (docs/75 D10), in bytes/s.
	// 0 leaves quic-go's defaults.
	UplinkMaxBitrateBytes int64

	// ModerationSource selects the ban source (docs/42 §4.3), validated by
	// moderationsrc.Parse and kept verbatim for the startup log. One of:
	//
	//	off            (default) nothing is constructed; the ban set stays
	//	               empty and every publish-path check is a cheap miss.
	//	k8s            informer on Ban CRs in POD_NAMESPACE. Independent of
	//	               ClusterMode: enforcement is not a federation feature.
	//	file:<path>    JSON array of moderation.Records, reloaded on change
	//	               and on SIGHUP — the dev/compose lane.
	ModerationSource string

	// AdminAPIToken is the static bearer credential for the relay admin API
	// on the ops listener (docs/42 §4.5) — the machine path gawk-admin uses.
	// Deliberately NOT InternalPSK: different trust domain (admin service vs.
	// peer pods), independent rotation, and the PSK travels in URLs on the
	// media path where this token travels in a header. Compared in constant
	// time. Never logged.
	AdminAPIToken string

	// AdminOIDCIssuer / AdminOIDCAudience are the alternative credential for
	// the same routes: an OIDC JWT with this issuer and audience, verified
	// offline against a background-refreshed JWKS. Both set or both empty
	// (enforced in ParseFlags). When both this and AdminAPIToken are empty
	// the admin routes are not registered at all (404, not merely locked).
	AdminOIDCIssuer   string
	AdminOIDCAudience string

	// AdminOIDCRolesClaim is the dot-path to the token's roles array
	// ("{audience}" is substituted with AdminOIDCAudience); AdminOIDCRole is
	// the role a token must carry. Neither may be empty while OIDC is
	// configured (enforced in ParseFlags).
	AdminOIDCRolesClaim string
	AdminOIDCRole       string

	// ScreeningToken is the bearer credential for R40's keyframe route on the
	// ops listener, GET /internal/screening/broadcasts/{id}/keyframe (docs/71
	// D1) — held by gawk-sampler. Deliberately NOT the admin token: the admin
	// token also reads publisher IPs, which the sampler never needs (least
	// privilege), so the two must differ (enforced in ParseFlags). Empty
	// leaves the route unregistered (404). Compared in constant time. Never
	// logged.
	ScreeningToken string

	// ScreeningNotice advertises "this server screens streams for explicit
	// content" to every broadcaster (docs/71 D13): the RelayIdentity notices
	// bit, on /echo and — only while this is on — on its own uni stream on
	// every publish session. A separate knob rather than "a token is set",
	// because the relay cannot see whether a sampler actually runs; the chart
	// docs pair the two. A notice, never a gate.
	ScreeningNotice bool

	// Reports turns on R100's reports (docs/103 D1): the RelayIdentity
	// notice bit, the report messages on room and /subscribe sessions, the
	// queue and GET /internal/admin/reports. The relay cannot see whether a
	// gawk-admin pulls the queue; the chart docs pair the two (docs/103 §6).
	Reports bool
	// TermsURL is the operator's terms page, advertised in RelayIdentity
	// (docs/103 D1, D22): https only, at most wire.MaxTermsURLLen bytes.
	TermsURL string
	// ReportRateSession and ReportRateIP are D7's limits: reports a minute
	// per reporter session, and an hour per reporter address.
	ReportRateSession int
	ReportRateIP      int

	// MaxIdleTimeout: the effective QUIC idle timeout is the minimum of both
	// endpoints' advertised values (browsers advertise ~30s), so raising this
	// alone does not keep idle viewers alive — KeepAlivePeriod is the
	// mechanism.
	MaxIdleTimeout  time.Duration // QUIC idle timeout for all sessions
	KeepAlivePeriod time.Duration // server-sent QUIC PING interval; 0 disables
	BroadcastGrace  time.Duration // broadcast GC grace period after publisher disconnects
	// PublisherStallTimeout: a connected publisher from which no datagram
	// at all arrives for this long (TimeSync and ClockMapping count — a
	// paused game keeps pinging, a frozen page does not) is reported
	// stalled (not live). 0 disables (docs/06). Must be >= ~90s to ride out
	// Chrome's once-a-minute hidden-tab throttling.
	PublisherStallTimeout time.Duration
	// PublisherStallEnds: stalled for BroadcastGrace, the broadcast is ended
	// with the terminal 4000 and its slot freed. Default off — the relay
	// only reports the stall unless the operator opts in.
	PublisherStallEnds bool

	// Pops turns on the home side of R74 PoP relays (docs/76): the /pop/*
	// routes a paired LAN relay links and pulls through. Needs a Pop source:
	// the Pop CRs (ClusterMode) or PopsFile.
	Pops bool
	// PopsFile is a list of Pop definitions (pops.FilePop) for deployments
	// without a Kubernetes API, the -rooms-file shape.
	PopsFile string
	// PopUplinkLinger: how long a PoP's forwarded broadcast keeps its uplink
	// leg after the last outside viewer leaves.
	PopUplinkLinger time.Duration
	// PopOfferDefer: how long the home waits before offering a guest the
	// switch to a PoP.
	PopOfferDefer time.Duration
	// PopDemandTimeout: how long an outside viewer's subscribe waits for a
	// PoP to start forwarding a reserved broadcast.
	PopDemandTimeout time.Duration
}

// ParseFlags parses args (without the program name) into a Config.
// getenv supplies environment lookups, injectable for tests. It is the
// gawk-server profile; gawk-relay parses with ParseRelayFlags.
func ParseFlags(args []string, getenv func(string) string) (Config, error) {
	cfg, err := parse(args, getenv, ServerProfile, nil)
	if err != nil {
		return Config{}, err
	}
	// gawk-server has no key store, so an empty ResumeTokenKey here means no
	// explicit -resume-token-key. gawk-relay fills its key from the state
	// directory after parsing (relaystate.ApplyPersistedKeys), a durable
	// server-side key that already meets D12; serve.Run re-checks the
	// resolved config for both binaries.
	if err := ValidatePublishProxy(cfg); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// ValidatePublishProxy is docs/83 D12: a relay that trusts a publish proxy
// must key resume tokens with an explicit, server-side key. The gateway's
// stream keys are resume tokens; with the per-process random key they die on
// every restart, and with the key derived from the publish secret — which
// the gateway holds — anything holding that secret could compute every
// broadcast's key.
func ValidatePublishProxy(c Config) error {
	if c.PublishProxyToken != "" && len(c.ResumeTokenKey) == 0 {
		return fmt.Errorf("-publish-proxy-token requires an explicit -resume-token-key (docs/83 D12): " +
			"with a derived key the publish secret computes every stream key, with none every key dies on restart")
	}
	return nil
}

// parse is the one flag list, with the profile's defaults substituted in.
// register, when non-nil, adds a binary's own knobs (gawk-relay's) to the
// same set.
func parse(args []string, getenv func(string) string, p Profile, register func(*knobs)) (Config, error) {
	k := newKnobs(p.Name, getenv)
	var c Config
	c.register(k, p)
	if register != nil {
		register(k)
	}
	if err := k.parse(args); err != nil {
		return Config{}, err
	}
	if err := c.validate(); err != nil {
		return Config{}, err
	}
	return c, nil
}

// register binds every shared flag to its field: name, default, what a valid
// value is, and usage, in one place. The env name follows from the flag name
// (envName). A rule about one knob alone goes here; a rule relating several
// goes in validate.
//
// Every knob is parsed whether or not its feature is on, so a bad value fails
// at deploy time rather than the day the feature is turned on.
//
// Credentials an HTTP route compares against a presented one are trimmed,
// because the route trims what is presented: a templated Secret's trailing
// newline would otherwise match nobody.
func (c *Config) register(k *knobs, p Profile) {
	k.str(&c.Addr, "addr", p.Addr,
		"UDP listen address")
	k.str(&c.CertFile, "cert-file", "",
		"path to PEM certificate")
	k.str(&c.KeyFile, "key-file", "",
		"path to PEM private key")
	k.boolean(&c.DevCert, "dev-cert", false,
		"generate an in-memory ephemeral dev certificate")
	k.str(&c.DevCertHosts, "dev-cert-hosts", "localhost,127.0.0.1",
		"comma-separated hosts for the dev certificate")
	k.parsed("log-level", "info", "log level: debug|info|warn|error",
		func(v string) (err error) {
			c.LogLevel, err = parseLogLevel(v)
			return err
		})
	k.parsed("log-format", "text", "log format: text|json",
		func(v string) error {
			c.LogFormat = v
			return want(v == "text" || v == "json", "text or json")
		})
	k.integer(&c.MaxSubscribers, "max-subscribers", p.MaxSubscribers, atLeast(1),
		"maximum concurrent subscribers")
	k.parsed("allowed-origins", "", "comma-separated allowed Origin values; empty allows all",
		func(v string) error {
			c.AllowedOrigins = splitNonEmpty(v)
			return nil
		})
	k.duration(&c.MaxIdleTimeout, "max-idle-timeout", "30s", positive,
		"QUIC idle timeout for all sessions")
	k.duration(&c.KeepAlivePeriod, "keepalive-period", "10s", nonNegative,
		"QUIC keepalive PING interval; keeps idle viewers alive while the broadcaster is away; 0 disables")
	k.boolean(&c.QuietProbeLogs, "quiet-probe-logs", false,
		"suppress INFO logs for loopback /echo sessions (k8s exec probes)")
	k.duration(&c.BroadcastGrace, "broadcast-grace", "5m", positive,
		"broadcast GC grace period after publisher disconnects")
	k.duration(&c.PublisherStallTimeout, "publisher-stall-timeout", "90s", nonNegative,
		"a connected publisher that sends no datagram at all (not even TimeSync/ClockMapping) for this long is reported stalled (not live); 0 disables; keep >= 90s, a hidden Chrome tab pings once a minute")
	k.boolean(&c.PublisherStallEnds, "publisher-stall-ends", false,
		"end a broadcast stalled for broadcast-grace with the terminal 'broadcast ended' and free its slot (default: report only)")
	k.integer(&c.MaxBroadcasts, "max-broadcasts", p.MaxBroadcasts, atLeast(1),
		"maximum concurrent broadcasts")
	k.integer(&c.MaxTotalSubscribers, "max-total-subscribers", p.MaxTotalSubscribers, atLeast(1),
		"maximum total subscribers across all broadcasts")
	k.str(&c.PublishSecret, "publish-secret", "",
		"shared secret required to publish")
	k.parsed("conn-rate-limit", "3.0", "connection attempts rate limit per client IP per second; 0 disables",
		func(v string) (err error) {
			c.ConnRateLimit, err = strconv.ParseFloat(v, 64)
			return want(err == nil && !(c.ConnRateLimit < 0), "a non-negative float")
		})
	k.integer(&c.ConnBurstLimit, "conn-burst-limit", "10", atLeast(1),
		"connection attempts burst limit per client IP")
	k.bandwidth(&c.MaxBandwidthBytes, "max-bandwidth", "0",
		"global egress bandwidth limit; e.g. 10mbps")
	k.integer(&c.MaxKeyframeBytes, "max-keyframe-bytes", "8388608", atLeast(1),
		"maximum bytes for a single reliable keyframe stream (default 8 MiB)")
	k.duration(&c.KeyframeWriteTimeout, "keyframe-write-timeout", "1s", positive,
		"how long a keyframe write to one subscriber may block before the stream is cancelled")
	k.duration(&c.DVRWindow, "dvr-window", "3s", positive,
		"R21 DVR ring depth per broadcast: how long a stall a resilient viewer can ride out")
	k.integer(&c.DVRMaxBytes, "dvr-max-bytes", "25165824", atLeast(1),
		"maximum bytes one broadcast's DVR ring may retain (default 24 MiB)")
	k.parsed("dvr-max-catchup", "4", "how much faster than live a recovering DVR subscriber may send, as a multiple of the broadcast bitrate; negative disables",
		func(v string) (err error) {
			// Below 1x the ceiling would throttle a subscriber BELOW live and
			// manufacture the backlog it exists to bound: always an operator
			// mistake, never a policy.
			c.DVRMaxCatchup, err = strconv.ParseFloat(v, 64)
			return want(err == nil && !(c.DVRMaxCatchup >= 0 && c.DVRMaxCatchup < 1), "a number >= 1 (or negative to disable)")
		})
	k.boolean(&c.DVRAudio, "dvr-audio", true,
		"put audio in the DVR ring too, on its own stream (R21 DV5); off leaves audio live-edge")
	k.boolean(&c.LiveEdgeAudioOnReliableStream, "live-edge-audio-on-reliable-stream", false,
		"deliver live-edge viewers' audio on its own reliable stream instead of datagrams; video stays unreliable")
	k.integer(&c.ParityDefault, "parity-default", "2", between(0, wire.MaxParitySymbols),
		"forward-parity symbols producers emit per delta frame, and the per-subscriber ceiling (R29); 0 disables fleet-wide")
	k.boolean(&c.StripedDelivery, "striped-delivery", true,
		"accept R30 stripe-leg subscribe sessions (?stripe=N&leg=j) and StripeState suppression; off is byte-identical to pre-R30")
	k.boolean(&c.StripedDVR, "striped-dvr", true,
		"also stripe R21 DVR delivery across connections, one GOP per connection (R87); needs -striped-delivery; off refuses DVR legs as before")
	k.boolean(&c.UplinkCarriers, "uplink-carriers", true,
		"accept R73 reliable uplink carriers and R84 keyframe carriers from broadcasters (advertised to publishers); off is byte-identical to pre-R73")
	k.bandwidth(&c.UplinkMaxBitrateBytes, "uplink-max-bitrate", "50mbps",
		"highest broadcaster bitrate the initial QUIC receive windows are sized for (R73, docs/75 D10); 0 keeps quic-go's defaults")
	k.parsed("metrics-addr", p.MetricsAddr, "TCP listen address for the ops endpoint (/metrics, /healthz, /statusz); \"off\" disables",
		func(v string) error {
			// "off" (not "") disables: an empty env var reads as unset and
			// would fall back to the default instead of disabling.
			if v = strings.TrimSpace(v); strings.EqualFold(v, "off") {
				v = ""
			}
			c.MetricsAddr = v
			return nil
		})
	k.key32(&c.StatelessResetKey, "stateless-reset-key", "",
		"QUIC stateless reset key as 64 hex chars (32 bytes), shared across all relay pods; empty disables")
	k.key32(&c.ResumeTokenKey, "resume-token-key", "",
		"resume-token HMAC key as 64 hex chars (32 bytes), shared across relay pods; wins over the publish-secret derivation when set; empty = derive from the publish secret, else per-process random")
	k.boolean(&c.ClusterMode, "cluster-mode", false,
		"enable multi-pod federation (per-broadcast k8s origin Leases, edge pulls); off = single-pod behavior")
	k.str(&c.InternalPSK, "internal-psk", "",
		"pre-shared key gating the pod-to-pod /internal/subscribe route; required with -cluster-mode")
	k.str(&c.InternalServerName, "internal-server-name", "",
		"TLS server name edge pods verify when dialing an origin's pod IP (the public cert hostname); required with -cluster-mode")
	k.boolean(&c.Pops, "pops", false,
		"accept R74 PoP relays (docs/76): serve the /pop/* link and leg routes; requires -cluster-mode or -pops-file")
	k.trimmed(&c.PopsFile, "pops-file", "",
		"Pop definitions for non-Kubernetes deployments (the -rooms-file shape); reloaded on change")
	k.duration(&c.PopUplinkLinger, "pop-uplink-linger", "30s", positive,
		"how long a PoP broadcast's uplink leg lingers after its last outside viewer leaves")
	k.duration(&c.PopOfferDefer, "pop-offer-defer", "2s", positive,
		"how long the home waits before offering a guest the switch to a PoP")
	k.duration(&c.PopDemandTimeout, "pop-demand-timeout", "5s", positive,
		"how long an outside viewer's subscribe waits for a PoP to start forwarding a reserved broadcast")
	k.trimmed(&c.PublishProxyToken, "publish-proxy-token", "",
		"bearer token of a trusted publish proxy (gawk-whip-gateway, docs/83 D4): a CONNECT /publish presenting it names its client in Gawk-Publisher-Ip, which then drives the rate limit, IP ban and publisher-IP fields; requires -resume-token-key; empty trusts no proxy")
	k.parsed("trusted-cidrs", "", "comma-separated CIDRs that bypass the per-IP connection rate limiter (node/pod CIDRs under SNAT)",
		func(v string) (err error) {
			c.TrustedCIDRs, err = parseCIDRs(v)
			return err
		})
	k.key32(&c.StatsKey, "stats-key", "",
		"statusz/metrics obfuscation key (broadcast IDs, stripe owners) as 64 hex chars (32 bytes), shared fleet-wide; empty = per-process random")
	k.key32(&c.TelemetryKey, "telemetry-key", "",
		"R28 telemetry session-token HMAC key as 64 hex chars (32 bytes), shared with the gawk-telemetry service; empty disables telemetry entirely (no hello is sent)")
	k.parsed("telemetry-report-interval", "2s", "sampling cadence the relay asks telemetry clients to use",
		func(v string) (err error) {
			c.TelemetryReportInterval, err = time.ParseDuration(v)
			return want(err == nil && c.TelemetryReportInterval >= MinTelemetryReportInterval && c.TelemetryReportInterval <= MaxTelemetryReportInterval,
				fmt.Sprintf("a duration from %v to %v", MinTelemetryReportInterval, MaxTelemetryReportInterval))
		})
	k.str(&c.TelemetryAdvertiseURL, "telemetry-advertise-url", "",
		"absolute https URL of this fleet's telemetry ingest, advertised to clients in-band (R37 wire 0x12); empty advertises nothing")
	k.str(&c.ServerName, "server-name", "",
		"operator display name advertised to server pickers over /echo (R37 wire 0x11); empty leaves the relay unnamed")
	k.trimmed(&c.ModerationSource, "moderation-source", "off",
		"R39 ban source: off | k8s (Ban CRs in POD_NAMESPACE) | file:<path> (JSON array, reloaded on change and SIGHUP)")
	k.boolean(&c.Rooms, "rooms", p.Rooms,
		"enable R42 rooms: the /room/ routes and the room registry; off is byte-identical to pre-R42")
	k.duration(&c.RoomEmptyGrace, "room-empty-grace", "60s", positive,
		"how long a dynamic room survives with no participant before it ends")
	k.integer(&c.MaxRooms, "max-rooms", "10", atLeast(1),
		"maximum live dynamic rooms (per pod; fleet-wide in cluster mode)")
	k.integer(&c.MaxRoomBroadcasts, "max-room-broadcasts", "4", atLeast(1),
		"maximum broadcasts attached to one room (a static Room CR may override it)")
	k.integer(&c.MaxRoomParticipants, "max-room-participants", "50", atLeast(1),
		"maximum control sessions in one room")
	k.boolean(&c.RoomCameras, "room-cameras", false,
		"allow a room to be created with cameras (R89): participants of such a room may publish a camera without the publish secret and watch each other's with a room ticket; requires -rooms; off is byte-identical to a relay without cameras")
	k.integer(&c.MaxRoomCameras, "max-room-cameras", "8", between(1, wire.MaxRoomCameras),
		"maximum cameras in one room, on or starting (1-255)")
	k.bandwidth(&c.CameraMaxBandwidthBytes, "camera-max-bandwidth", "2mbps",
		"ingest limit of one room camera, e.g. 2mbps; what a camera sends above it is dropped; 0 disables")
	k.boolean(&c.RoomCalls, "room-calls", false,
		"allow CONNECT /room/new?call=1 (R91): a room with cameras, and voice where a bridge is configured, created with no broadcast; requires -rooms and -room-cameras; with -publish-secret set the secret is required to start one")
	k.integer(&c.MaxCallsPerIP, "max-calls-per-ip", "2", atLeast(0),
		"maximum call rooms one source address may have open on this pod (not fleet-wide; -max-rooms is); loopback and -trusted-cidrs are exempt; 0 disables")
	k.integer(&c.RoomMaxPeeks, "room-max-peeks", "50", atLeast(1),
		"maximum sessions looking at one room without joining it (CONNECT /room/{code}/peek, R91: the app's lobby and after-call screen), on the room's home pod; a peek over it is refused and the app joins as it did before peeks")
	k.integer(&c.RoomMaxPeeksPerIP, "room-max-peeks-per-ip", "8", atLeast(0),
		"maximum peeks one source address may have open through this pod (not fleet-wide); loopback and -trusted-cidrs are exempt; 0 disables")
	k.integer(&c.RoomMaxKnocks, "room-max-knocks", "10", between(1, wire.MaxRoomKnocks),
		"maximum people waiting to be let into one room that asks before people join (R97 Ask to join, CONNECT /room/{code}/knock), on the room's home pod; at most 32")
	k.integer(&c.RoomMaxKnocksPerIP, "room-max-knocks-per-ip", "4", atLeast(0),
		"maximum knocks one source address may have open through this pod (not fleet-wide); loopback and -trusted-cidrs are exempt; 0 disables")
	k.duration(&c.RoomKnockTimeout, "room-knock-timeout", "10m", positive,
		"how long a knock waits for someone in the room to answer before it ends as unanswered (R97)")
	k.str(&c.RoomCreateSecret, "room-create-secret", "",
		"when set, required (as ?create=) to mint a dynamic room; static rooms are unaffected")
	k.trimmed(&c.VoiceBridgeAddr, "voice-bridge-addr", "",
		"R79 room voice: gawk-mumble-bridge's internal QUIC address (host:port) the home pod dials for observer links; voice needs this, -voice-bridge-public-url, -voice-bridge-psk and -voice-ticket-secret, and -rooms")
	k.trimmed(&c.VoiceBridgePublicURL, "voice-bridge-public-url", "",
		"R79 room voice: the bridge's https URL browsers open a voice session on, sent in every VoiceTicket")
	k.str(&c.VoiceBridgePSK, "voice-bridge-psk", "",
		"R79 room voice: pre-shared key gating the observer link and the bridge's /internal/voice/ session links")
	k.str(&c.VoiceTicketSecret, "voice-ticket-secret", "",
		"R79 room voice: HMAC key for voice tickets and temporary channel names, shared with the bridge; at least 16 bytes")
	k.trimmed(&c.VoiceBridgeServerName, "voice-bridge-server-name", "",
		"R79 room voice: TLS server name verified on the observer dial; empty = the host of -voice-bridge-addr")
	k.trimmed(&c.VoiceBridgeCAFile, "voice-bridge-ca-file", "",
		"R79 room voice: PEM roots for the observer dial (a self-signed bridge certificate); empty = the system roots")
	k.integer(&c.VoiceMaxRooms, "voice-max-rooms", "10", atLeast(1),
		"R79 room voice: maximum voice-live dynamic rooms (per pod; fleet-wide in cluster mode); a mint over it gets a room without voice")
	k.integer(&c.VoiceMaxUsersPerRoom, "voice-max-users-per-room", "25", atLeast(1),
		"R79 room voice: maximum voice sessions in one room")
	k.trimmed(&c.EventBusURL, "eventbus-url", "",
		"R50 NATS JetStream URL for lifecycle events (e.g. tls://nats:4222); empty disables the bus entirely")
	k.trimmed(&c.EventBusCredsFile, "eventbus-creds-file", "",
		"path to the NATS .creds file for the relay's publish-only user")
	k.trimmed(&c.EventBusTLSCert, "eventbus-tls-cert", "",
		"client certificate for NATS mTLS; with verify_and_map its subject DN is the NATS user")
	k.trimmed(&c.EventBusTLSKey, "eventbus-tls-key", "",
		"private key for -eventbus-tls-cert")
	k.trimmed(&c.EventBusCAFile, "eventbus-ca-file", "",
		"CA bundle verifying the NATS server; empty uses the platform trust store")
	k.trimmed(&c.EventBusSubjectPrefix, "eventbus-subject-prefix", "gawk",
		"first token of every event subject (<prefix>.<scope>.<key>.<event>)")
	k.duration(&c.EventBusViewerInterval, "eventbus-viewer-interval", "5s", positive,
		"coalescing interval for viewer-count and attachment deltas on the event bus")
	k.boolean(&c.EventBusInsecure, "eventbus-insecure", false,
		"skip NATS TLS verification (local development only; warns at startup)")
	k.trimmed(&c.RoomsFile, "rooms-file", "",
		"JSON array of static room definitions for non-Kubernetes deployments; reloaded on change and SIGHUP")
	k.trimmed(&c.AdminAPIToken, "admin-api-token", "",
		"static bearer token for the R39 admin API on the ops listener (/internal/admin/*); empty and no OIDC issuer leaves those routes unregistered (404)")
	k.trimmed(&c.AdminOIDCIssuer, "admin-oidc-issuer", "",
		"OIDC issuer URL whose JWTs are accepted on /internal/admin/*; must be set together with -admin-oidc-audience")
	k.trimmed(&c.AdminOIDCAudience, "admin-oidc-audience", "",
		"OIDC audience (client ID) a JWT must carry on /internal/admin/*; must be set together with -admin-oidc-issuer")
	k.trimmed(&c.AdminOIDCRolesClaim, "admin-oidc-roles-claim", DefaultAdminOIDCRolesClaim,
		"dot-path to the roles array inside an admin JWT; {audience} is substituted into each segment")
	k.trimmed(&c.AdminOIDCRole, "admin-oidc-role", DefaultAdminOIDCRole,
		"role an admin JWT must carry in the roles claim")
	k.trimmed(&c.ScreeningToken, "screening-token", "",
		"static bearer token for the R40 keyframe route on the ops listener (/internal/screening/*), held by gawk-sampler; must differ from -admin-api-token; empty leaves the route unregistered (404)")
	k.boolean(&c.ScreeningNotice, "screening-notice", false,
		"tell every broadcaster this server automatically screens streams for explicit content (R40 RelayIdentity notice on /echo and publish sessions)")
	k.boolean(&c.Reports, "reports", false,
		"take viewers' reports (R100): advertise them in RelayIdentity and queue them for gawk-admin on GET /internal/admin/reports")
	k.trimmed(&c.TermsURL, "terms-url", "",
		"https URL of this server's terms, advertised to every app in RelayIdentity (R100); empty advertises none")
	k.integer(&c.ReportRateSession, "report-rate-session", "5", atLeast(1),
		"reports a minute one reporter session may make; the rest are dropped and counted (R100)")
	k.integer(&c.ReportRateIP, "report-rate-ip", "20", atLeast(1),
		"reports an hour one reporter address may make; the rest are dropped and counted (R100)")
}

// validate checks the rules that relate several knobs.
func (c *Config) validate() error {
	if (c.CertFile == "") != (c.KeyFile == "") {
		return errors.New("cert-file and key-file must be set together")
	}
	if c.KeepAlivePeriod > 0 && c.KeepAlivePeriod >= c.MaxIdleTimeout {
		return fmt.Errorf("keepalive-period %v must be less than max-idle-timeout %v", c.KeepAlivePeriod, c.MaxIdleTimeout)
	}
	if c.PublisherStallTimeout > c.BroadcastGrace {
		return fmt.Errorf("publisher-stall-timeout %v must not exceed broadcast-grace %v", c.PublisherStallTimeout, c.BroadcastGrace)
	}
	// One token for both routes would hand the sampler publisher IPs and the
	// portal a frame tap: the least-privilege split docs/71 D1 exists for.
	if c.ScreeningToken != "" && c.ScreeningToken == c.AdminAPIToken {
		return errors.New("screening-token must differ from admin-api-token")
	}
	// The publish secret is handed to every broadcaster; as the proxy token it
	// would let any of them claim an arbitrary publisher IP (docs/83 §9).
	if c.PublishProxyToken != "" && c.PublishProxyToken == c.PublishSecret {
		return errors.New("publish-proxy-token must differ from publish-secret")
	}
	if c.ClusterMode && (c.InternalPSK == "" || c.InternalServerName == "") {
		return errors.New("cluster-mode requires -internal-psk and -internal-server-name")
	}
	if c.Pops && !c.ClusterMode && c.PopsFile == "" {
		return errors.New("pops requires -cluster-mode or -pops-file")
	}
	if c.TelemetryAdvertiseURL != "" {
		// The wire package owns the one URL rule (absolute https, bounded).
		if _, err := wire.AppendTelemetryEndpoint(nil, c.TelemetryAdvertiseURL); err != nil {
			return fmt.Errorf("invalid telemetry-advertise-url %q: %w", c.TelemetryAdvertiseURL, err)
		}
	}
	if c.TermsURL != "" && !wire.ValidTermsURL(c.TermsURL) {
		return fmt.Errorf("invalid terms-url %q: want an https URL of printable ASCII, at most %d bytes", c.TermsURL, wire.MaxTermsURLLen)
	}
	if c.ServerName != "" {
		// The same source of truth for the name limits ("x" stands in for the
		// version, which main stamps later).
		if _, err := wire.AppendRelayIdentity(nil, wire.RelayIdentity{ServerVersion: "x", Name: c.ServerName}); err != nil {
			return fmt.Errorf("invalid server-name %q: %w", c.ServerName, err)
		}
	}
	if _, _, err := moderationsrc.Parse(c.ModerationSource); err != nil {
		return err
	}
	if err := c.validateAdminOIDC(); err != nil {
		return err
	}
	if (c.EventBusTLSCert == "") != (c.EventBusTLSKey == "") {
		return errors.New("-eventbus-tls-cert and -eventbus-tls-key must be set together")
	}
	if c.EventBusSubjectPrefix == "" {
		return errors.New("invalid eventbus-subject-prefix: want a non-empty token")
	}
	if err := c.validateRooms(); err != nil {
		return err
	}
	return c.validateVoice()
}

func (c *Config) validateAdminOIDC() error {
	// The pair is all-or-nothing. An issuer with no audience would accept a
	// token minted for ANY client of that IdP; an audience with no issuer is
	// inert. Both are silent failures, so neither starts.
	if (c.AdminOIDCIssuer == "") != (c.AdminOIDCAudience == "") {
		return errors.New("admin-oidc-issuer and admin-oidc-audience must be set together")
	}
	if c.AdminOIDCIssuer == "" {
		return nil
	}
	// Blanking either of these would leave signature+issuer+audience checked
	// and AUTHORIZATION off: every token holder an operator. Whitespace counts
	// as blank (both are trimmed).
	if c.AdminOIDCRolesClaim == "" {
		return errors.New("admin-oidc-roles-claim must not be empty when admin OIDC is configured")
	}
	if c.AdminOIDCRole == "" {
		return errors.New("admin-oidc-role must not be empty when admin OIDC is configured")
	}
	return nil
}

func (c *Config) validateRooms() error {
	if c.RoomCameras && !c.Rooms {
		return errors.New("room cameras (-room-cameras) require -rooms")
	}
	if c.RoomCameras && c.ClusterMode && len(c.ResumeTokenKey) == 0 {
		// Camera tickets are signed with a key derived from an explicit
		// resume-token key, and any pod must verify what another minted
		// (docs/93 D7). A key derived from -publish-secret is not enough:
		// every broadcaster holds the secret, and could forge view tickets.
		return errors.New("-room-cameras in -cluster-mode requires -resume-token-key: every pod must derive the same camera ticket key, and never from -publish-secret, which every broadcaster holds")
	}
	if c.RoomCalls && !c.Rooms {
		return errors.New("calls (-room-calls) require -rooms")
	}
	if c.RoomCalls && !c.RoomCameras {
		// A call is a room with cameras (docs/95 D1): without them the route
		// could only mint a room nobody can do anything in.
		return errors.New("calls (-room-calls) require -room-cameras")
	}
	return nil
}

func parseLogLevel(s string) (slog.Level, error) {
	switch strings.ToLower(s) {
	case "debug":
		return slog.LevelDebug, nil
	case "info":
		return slog.LevelInfo, nil
	case "warn":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	}
	return 0, errors.New("want debug, info, warn or error")
}

func splitNonEmpty(s string) []string {
	var out []string
	for _, part := range strings.Split(s, ",") {
		if p := strings.TrimSpace(part); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// parseCIDRs parses a comma-separated CIDR list ("" = none).
func parseCIDRs(s string) ([]*net.IPNet, error) {
	var out []*net.IPNet
	for _, part := range splitNonEmpty(s) {
		_, ipnet, err := net.ParseCIDR(part)
		if err != nil {
			return nil, err // names the entry
		}
		out = append(out, ipnet)
	}
	return out, nil
}

// ParseHexKey32 decodes a 32-byte hex-encoded key flag: empty (disabled) or
// exactly 64 hex chars. The decoded bytes are never logged. Exported for
// gawk-relay's state directory, which stores its keys in the flag's format.
func ParseHexKey32(name, s string) ([]byte, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, nil
	}
	key, err := hex.DecodeString(s)
	if err != nil {
		return nil, fmt.Errorf("invalid %s: want 64 hex chars: %w", name, err)
	}
	if len(key) != 32 {
		return nil, fmt.Errorf("invalid %s: got %d bytes, want exactly 32", name, len(key))
	}
	return key, nil
}

func parseBandwidth(s string) (int64, error) {
	s = strings.TrimSpace(strings.ToLower(s))
	if s == "" || s == "0" || s == "unlimited" {
		return 0, nil
	}
	var multiplier int64 = 1
	if strings.HasSuffix(s, "mbps") {
		multiplier = 1000 * 1000 / 8
		s = strings.TrimSuffix(s, "mbps")
	} else if strings.HasSuffix(s, "kbps") {
		multiplier = 1000 / 8
		s = strings.TrimSuffix(s, "kbps")
	} else if strings.HasSuffix(s, "m") {
		multiplier = 1000 * 1000 / 8
		s = strings.TrimSuffix(s, "m")
	} else if strings.HasSuffix(s, "k") {
		multiplier = 1000 / 8
		s = strings.TrimSuffix(s, "k")
	}
	val, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil || val < 0 {
		return 0, errors.New("want a rate such as 10mbps or 500kbps")
	}
	return val * multiplier, nil
}
