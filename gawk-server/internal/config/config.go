// Package config holds the server configuration and its flag/env parsing.
//
// Precedence: command-line flag > environment variable > default.
// Every flag has a GAWK_*-prefixed environment fallback so the same binary
// is convenient both on the command line and in a k8s Deployment.
package config

import (
	"encoding/hex"
	"flag"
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

// envLookups returns the two env readers every flag default goes through,
// and the errors the boolean one collected.
//
// envBool reads a boolean env var with a default. The plain
// `env(...) == "true"` idiom cannot express a default-true flag: unset and
// an explicit "false" both read as empty there, so it could never be
// turned off. A value it does not understand is an error, reported by
// envErr once the flags are parsed: falling back to the default turned
// GAWK_DVR_AUDIO=off into "on" without a word.
func envLookups(getenv func(string) string) (env func(key, def string) string, envBool func(key string, def bool) bool, envErr func() error) {
	var bad []string
	envBool = func(key string, def bool) bool {
		raw := getenv(key)
		switch strings.ToLower(strings.TrimSpace(raw)) {
		case "true", "1", "yes":
			return true
		case "false", "0", "no":
			return false
		case "":
			return def
		default:
			bad = append(bad, fmt.Sprintf("%s=%q", key, raw))
			return def
		}
	}
	envErr = func() error {
		if len(bad) == 0 {
			return nil
		}
		return fmt.Errorf("not a boolean (want true/false, 1/0 or yes/no): %s", strings.Join(bad, ", "))
	}
	env = func(key, def string) string {
		if v := getenv(key); v != "" {
			return v
		}
		return def
	}
	return env, envBool, envErr
}

// parse is the one flag list, with the profile's defaults substituted in.
// register, when non-nil, adds a binary's own flags to the same FlagSet and
// returns the validation to run after Parse (gawk-relay's knobs).
func parse(args []string, getenv func(string) string, p Profile, register func(fs *flag.FlagSet, getenv func(string) string) func() error) (Config, error) {
	env, envBool, envErr := envLookups(getenv)

	fs := flag.NewFlagSet(p.Name, flag.ContinueOnError)
	var finish func() error
	if register != nil {
		finish = register(fs, getenv)
	}
	addr := fs.String("addr", env("GAWK_ADDR", p.Addr), "UDP listen address")
	certFile := fs.String("cert-file", env("GAWK_CERT_FILE", ""), "path to PEM certificate")
	keyFile := fs.String("key-file", env("GAWK_KEY_FILE", ""), "path to PEM private key")
	devCert := fs.Bool("dev-cert", envBool("GAWK_DEV_CERT", false),
		"generate an in-memory ephemeral dev certificate")
	devCertHosts := fs.String("dev-cert-hosts", env("GAWK_DEV_CERT_HOSTS", "localhost,127.0.0.1"),
		"comma-separated hosts for the dev certificate")
	logLevel := fs.String("log-level", env("GAWK_LOG_LEVEL", "info"), "log level: debug|info|warn|error")
	logFormat := fs.String("log-format", env("GAWK_LOG_FORMAT", "text"), "log format: text|json")
	maxSubs := fs.String("max-subscribers", env("GAWK_MAX_SUBSCRIBERS", p.MaxSubscribers), "maximum concurrent subscribers")
	origins := fs.String("allowed-origins", env("GAWK_ALLOWED_ORIGINS", ""),
		"comma-separated allowed Origin values; empty allows all")
	maxIdle := fs.String("max-idle-timeout", env("GAWK_MAX_IDLE_TIMEOUT", "30s"),
		"QUIC idle timeout for all sessions")
	keepalive := fs.String("keepalive-period", env("GAWK_KEEPALIVE_PERIOD", "10s"),
		"QUIC keepalive PING interval; keeps idle viewers alive while the broadcaster is away; 0 disables")
	quietProbeLogs := fs.Bool("quiet-probe-logs",
		envBool("GAWK_QUIET_PROBE_LOGS", false),
		"suppress INFO logs for loopback /echo sessions (k8s exec probes)")
	broadcastGrace := fs.String("broadcast-grace", env("GAWK_BROADCAST_GRACE", "5m"),
		"broadcast GC grace period after publisher disconnects")
	publisherStall := fs.String("publisher-stall-timeout", env("GAWK_PUBLISHER_STALL_TIMEOUT", "90s"),
		"a connected publisher that sends no datagram at all (not even TimeSync/ClockMapping) for this long is reported stalled (not live); 0 disables; keep >= 90s, a hidden Chrome tab pings once a minute")
	publisherStallEnds := fs.Bool("publisher-stall-ends", envBool("GAWK_PUBLISHER_STALL_ENDS", false),
		"end a broadcast stalled for broadcast-grace with the terminal 'broadcast ended' and free its slot (default: report only)")
	maxBroadcasts := fs.String("max-broadcasts", env("GAWK_MAX_BROADCASTS", p.MaxBroadcasts),
		"maximum concurrent broadcasts")
	maxTotalSubs := fs.String("max-total-subscribers", env("GAWK_MAX_TOTAL_SUBSCRIBERS", p.MaxTotalSubscribers),
		"maximum total subscribers across all broadcasts")
	pubSecret := fs.String("publish-secret", env("GAWK_PUBLISH_SECRET", ""),
		"shared secret required to publish")
	connRateLimit := fs.String("conn-rate-limit", env("GAWK_CONN_RATE_LIMIT", "3.0"),
		"connection attempts rate limit per client IP per second; 0 disables")
	connBurstLimit := fs.String("conn-burst-limit", env("GAWK_CONN_BURST_LIMIT", "10"),
		"connection attempts burst limit per client IP")
	maxBandwidth := fs.String("max-bandwidth", env("GAWK_MAX_BANDWIDTH", "0"),
		"global egress bandwidth limit; e.g. 10mbps")
	maxKeyframeBytes := fs.String("max-keyframe-bytes", env("GAWK_MAX_KEYFRAME_BYTES", "8388608"),
		"maximum bytes for a single reliable keyframe stream (default 8 MiB)")
	keyframeWriteTimeout := fs.String("keyframe-write-timeout", env("GAWK_KEYFRAME_WRITE_TIMEOUT", "1s"),
		"how long a keyframe write to one subscriber may block before the stream is cancelled")
	dvrWindow := fs.String("dvr-window", env("GAWK_DVR_WINDOW", "3s"),
		"R21 DVR ring depth per broadcast: how long a stall a resilient viewer can ride out")
	dvrMaxBytes := fs.String("dvr-max-bytes", env("GAWK_DVR_MAX_BYTES", "25165824"),
		"maximum bytes one broadcast's DVR ring may retain (default 24 MiB)")
	dvrMaxCatchup := fs.String("dvr-max-catchup", env("GAWK_DVR_MAX_CATCHUP", "4"),
		"how much faster than live a recovering DVR subscriber may send, as a multiple of the broadcast bitrate; negative disables")
	dvrAudio := fs.Bool("dvr-audio", envBool("GAWK_DVR_AUDIO", true),
		"put audio in the DVR ring too, on its own stream (R21 DV5); off leaves audio live-edge")
	liveEdgeAudioOnReliableStream := fs.Bool("live-edge-audio-on-reliable-stream", envBool("GAWK_LIVE_EDGE_AUDIO_ON_RELIABLE_STREAM", false),
		"deliver live-edge viewers' audio on its own reliable stream instead of datagrams; video stays unreliable")
	parityDefault := fs.String("parity-default", env("GAWK_PARITY_DEFAULT", "2"),
		"forward-parity symbols producers emit per delta frame, and the per-subscriber ceiling (R29); 0 disables fleet-wide")
	stripedDelivery := fs.Bool("striped-delivery", envBool("GAWK_STRIPED_DELIVERY", true),
		"accept R30 stripe-leg subscribe sessions (?stripe=N&leg=j) and StripeState suppression; off is byte-identical to pre-R30")
	stripedDVR := fs.Bool("striped-dvr", envBool("GAWK_STRIPED_DVR", true),
		"also stripe R21 DVR delivery across connections, one GOP per connection (R87); needs -striped-delivery; off refuses DVR legs as before")
	uplinkCarriers := fs.Bool("uplink-carriers", envBool("GAWK_UPLINK_CARRIERS", true),
		"accept R73 reliable uplink carriers and R84 keyframe carriers from broadcasters (advertised to publishers); off is byte-identical to pre-R73")
	uplinkMaxBitrate := fs.String("uplink-max-bitrate", env("GAWK_UPLINK_MAX_BITRATE", "50mbps"),
		"highest broadcaster bitrate the initial QUIC receive windows are sized for (R73, docs/75 D10); 0 keeps quic-go's defaults")
	metricsAddr := fs.String("metrics-addr", env("GAWK_METRICS_ADDR", p.MetricsAddr),
		"TCP listen address for the ops endpoint (/metrics, /healthz, /statusz); \"off\" disables")
	statelessResetKey := fs.String("stateless-reset-key", env("GAWK_STATELESS_RESET_KEY", ""),
		"QUIC stateless reset key as 64 hex chars (32 bytes), shared across all relay pods; empty disables")
	resumeTokenKey := fs.String("resume-token-key", env("GAWK_RESUME_TOKEN_KEY", ""),
		"resume-token HMAC key as 64 hex chars (32 bytes), shared across relay pods; wins over the publish-secret derivation when set; empty = derive from the publish secret, else per-process random")
	clusterMode := fs.Bool("cluster-mode",
		envBool("GAWK_CLUSTER_MODE", false),
		"enable multi-pod federation (per-broadcast k8s origin Leases, edge pulls); off = single-pod behavior")
	internalPSK := fs.String("internal-psk", env("GAWK_INTERNAL_PSK", ""),
		"pre-shared key gating the pod-to-pod /internal/subscribe route; required with -cluster-mode")
	internalServerName := fs.String("internal-server-name", env("GAWK_INTERNAL_SERVER_NAME", ""),
		"TLS server name edge pods verify when dialing an origin's pod IP (the public cert hostname); required with -cluster-mode")
	popsFlag := fs.Bool("pops", envBool("GAWK_POPS", false),
		"accept R74 PoP relays (docs/76): serve the /pop/* link and leg routes; requires -cluster-mode or -pops-file")
	popsFile := fs.String("pops-file", env("GAWK_POPS_FILE", ""),
		"Pop definitions for non-Kubernetes deployments (the -rooms-file shape); reloaded on change")
	popUplinkLinger := fs.String("pop-uplink-linger", env("GAWK_POP_UPLINK_LINGER", "30s"),
		"how long a PoP broadcast's uplink leg lingers after its last outside viewer leaves")
	popOfferDefer := fs.String("pop-offer-defer", env("GAWK_POP_OFFER_DEFER", "2s"),
		"how long the home waits before offering a guest the switch to a PoP")
	popDemandTimeout := fs.String("pop-demand-timeout", env("GAWK_POP_DEMAND_TIMEOUT", "5s"),
		"how long an outside viewer's subscribe waits for a PoP to start forwarding a reserved broadcast")
	publishProxyToken := fs.String("publish-proxy-token", env("GAWK_PUBLISH_PROXY_TOKEN", ""),
		"bearer token of a trusted publish proxy (gawk-whip-gateway, docs/83 D4): a CONNECT /publish presenting it names its client in Gawk-Publisher-Ip, which then drives the rate limit, IP ban and publisher-IP fields; requires -resume-token-key; empty trusts no proxy")
	trustedCIDRs := fs.String("trusted-cidrs", env("GAWK_TRUSTED_CIDRS", ""),
		"comma-separated CIDRs that bypass the per-IP connection rate limiter (node/pod CIDRs under SNAT)")
	statsKey := fs.String("stats-key", env("GAWK_STATS_KEY", ""),
		"statusz/metrics obfuscation key (broadcast IDs, stripe owners) as 64 hex chars (32 bytes), shared fleet-wide; empty = per-process random")
	telemetryKey := fs.String("telemetry-key", env("GAWK_TELEMETRY_KEY", ""),
		"R28 telemetry session-token HMAC key as 64 hex chars (32 bytes), shared with the gawk-telemetry service; empty disables telemetry entirely (no hello is sent)")
	telemetryReportInterval := fs.String("telemetry-report-interval", env("GAWK_TELEMETRY_REPORT_INTERVAL", "2s"),
		"sampling cadence the relay asks telemetry clients to use")
	telemetryAdvertiseURL := fs.String("telemetry-advertise-url", env("GAWK_TELEMETRY_ADVERTISE_URL", ""),
		"absolute https URL of this fleet's telemetry ingest, advertised to clients in-band (R37 wire 0x12); empty advertises nothing")
	serverName := fs.String("server-name", env("GAWK_SERVER_NAME", ""),
		"operator display name advertised to server pickers over /echo (R37 wire 0x11); empty leaves the relay unnamed")
	moderationSource := fs.String("moderation-source", env("GAWK_MODERATION_SOURCE", "off"),
		"R39 ban source: off | k8s (Ban CRs in POD_NAMESPACE) | file:<path> (JSON array, reloaded on change and SIGHUP)")
	roomsFlag := fs.Bool("rooms", envBool("GAWK_ROOMS", p.Rooms),
		"enable R42 rooms: the /room/ routes and the room registry; off is byte-identical to pre-R42")
	roomEmptyGrace := fs.String("room-empty-grace", env("GAWK_ROOM_EMPTY_GRACE", "60s"),
		"how long a dynamic room survives with no participant before it ends")
	maxRooms := fs.String("max-rooms", env("GAWK_MAX_ROOMS", "10"),
		"maximum live dynamic rooms (per pod; fleet-wide in cluster mode)")
	maxRoomBroadcasts := fs.String("max-room-broadcasts", env("GAWK_MAX_ROOM_BROADCASTS", "4"),
		"maximum broadcasts attached to one room (a static Room CR may override it)")
	maxRoomParticipants := fs.String("max-room-participants", env("GAWK_MAX_ROOM_PARTICIPANTS", "50"),
		"maximum control sessions in one room")
	roomCameras := fs.Bool("room-cameras", envBool("GAWK_ROOM_CAMERAS", false),
		"allow a room to be created with cameras (R89): participants of such a room may publish a camera without the publish secret and watch each other's with a room ticket; requires -rooms; off is byte-identical to a relay without cameras")
	maxRoomCameras := fs.String("max-room-cameras", env("GAWK_MAX_ROOM_CAMERAS", "8"),
		"maximum cameras in one room, on or starting (1-255)")
	cameraMaxBandwidth := fs.String("camera-max-bandwidth", env("GAWK_CAMERA_MAX_BANDWIDTH", "2mbps"),
		"ingest limit of one room camera, e.g. 2mbps; what a camera sends above it is dropped; 0 disables")
	roomCalls := fs.Bool("room-calls", envBool("GAWK_ROOM_CALLS", false),
		"allow CONNECT /room/new?call=1 (R91): a room with cameras, and voice where a bridge is configured, created with no broadcast; requires -rooms and -room-cameras; with -publish-secret set the secret is required to start one")
	maxCallsPerIP := fs.String("max-calls-per-ip", env("GAWK_MAX_CALLS_PER_IP", "2"),
		"maximum call rooms one source address may have open on this pod (not fleet-wide; -max-rooms is); loopback and -trusted-cidrs are exempt; 0 disables")
	roomMaxPeeks := fs.String("room-max-peeks", env("GAWK_ROOM_MAX_PEEKS", "50"),
		"maximum sessions looking at one room without joining it (CONNECT /room/{code}/peek, R91: the app's lobby and after-call screen), on the room's home pod; a peek over it is refused and the app joins as it did before peeks")
	roomMaxPeeksPerIP := fs.String("room-max-peeks-per-ip", env("GAWK_ROOM_MAX_PEEKS_PER_IP", "8"),
		"maximum peeks one source address may have open through this pod (not fleet-wide); loopback and -trusted-cidrs are exempt; 0 disables")
	roomMaxKnocks := fs.String("room-max-knocks", env("GAWK_ROOM_MAX_KNOCKS", "10"),
		"maximum people waiting to be let into one room that asks before people join (R97 Ask to join, CONNECT /room/{code}/knock), on the room's home pod; at most 32")
	roomMaxKnocksPerIP := fs.String("room-max-knocks-per-ip", env("GAWK_ROOM_MAX_KNOCKS_PER_IP", "4"),
		"maximum knocks one source address may have open through this pod (not fleet-wide); loopback and -trusted-cidrs are exempt; 0 disables")
	roomKnockTimeout := fs.String("room-knock-timeout", env("GAWK_ROOM_KNOCK_TIMEOUT", "10m"),
		"how long a knock waits for someone in the room to answer before it ends as unanswered (R97)")
	roomCreateSecret := fs.String("room-create-secret", env("GAWK_ROOM_CREATE_SECRET", ""),
		"when set, required (as ?create=) to mint a dynamic room; static rooms are unaffected")
	voiceBridgeAddr := fs.String("voice-bridge-addr", env("GAWK_VOICE_BRIDGE_ADDR", ""),
		"R79 room voice: gawk-mumble-bridge's internal QUIC address (host:port) the home pod dials for observer links; voice needs this, -voice-bridge-public-url, -voice-bridge-psk and -voice-ticket-secret, and -rooms")
	voiceBridgePublicURL := fs.String("voice-bridge-public-url", env("GAWK_VOICE_BRIDGE_PUBLIC_URL", ""),
		"R79 room voice: the bridge's https URL browsers open a voice session on, sent in every VoiceTicket")
	voiceBridgePSK := fs.String("voice-bridge-psk", env("GAWK_VOICE_BRIDGE_PSK", ""),
		"R79 room voice: pre-shared key gating the observer link and the bridge's /internal/voice/ session links")
	voiceTicketSecret := fs.String("voice-ticket-secret", env("GAWK_VOICE_TICKET_SECRET", ""),
		"R79 room voice: HMAC key for voice tickets and temporary channel names, shared with the bridge; at least 16 bytes")
	voiceBridgeServerName := fs.String("voice-bridge-server-name", env("GAWK_VOICE_BRIDGE_SERVER_NAME", ""),
		"R79 room voice: TLS server name verified on the observer dial; empty = the host of -voice-bridge-addr")
	voiceBridgeCAFile := fs.String("voice-bridge-ca-file", env("GAWK_VOICE_BRIDGE_CA_FILE", ""),
		"R79 room voice: PEM roots for the observer dial (a self-signed bridge certificate); empty = the system roots")
	voiceMaxRooms := fs.String("voice-max-rooms", env("GAWK_VOICE_MAX_ROOMS", "10"),
		"R79 room voice: maximum voice-live dynamic rooms (per pod; fleet-wide in cluster mode); a mint over it gets a room without voice")
	voiceMaxUsers := fs.String("voice-max-users-per-room", env("GAWK_VOICE_MAX_USERS_PER_ROOM", "25"),
		"R79 room voice: maximum voice sessions in one room")
	eventBusURL := fs.String("eventbus-url", env("GAWK_EVENTBUS_URL", ""),
		"R50 NATS JetStream URL for lifecycle events (e.g. tls://nats:4222); empty disables the bus entirely")
	eventBusCredsFile := fs.String("eventbus-creds-file", env("GAWK_EVENTBUS_CREDS_FILE", ""),
		"path to the NATS .creds file for the relay's publish-only user")
	eventBusTLSCert := fs.String("eventbus-tls-cert", env("GAWK_EVENTBUS_TLS_CERT", ""),
		"client certificate for NATS mTLS; with verify_and_map its subject DN is the NATS user")
	eventBusTLSKey := fs.String("eventbus-tls-key", env("GAWK_EVENTBUS_TLS_KEY", ""),
		"private key for -eventbus-tls-cert")
	eventBusCAFile := fs.String("eventbus-ca-file", env("GAWK_EVENTBUS_CA_FILE", ""),
		"CA bundle verifying the NATS server; empty uses the platform trust store")
	eventBusSubjectPrefix := fs.String("eventbus-subject-prefix", env("GAWK_EVENTBUS_SUBJECT_PREFIX", "gawk"),
		"first token of every event subject (<prefix>.<scope>.<key>.<event>)")
	eventBusViewerInterval := fs.String("eventbus-viewer-interval", env("GAWK_EVENTBUS_VIEWER_INTERVAL", "5s"),
		"coalescing interval for viewer-count and attachment deltas on the event bus")
	eventBusInsecure := fs.Bool("eventbus-insecure", envBool("GAWK_EVENTBUS_INSECURE", false),
		"skip NATS TLS verification (local development only; warns at startup)")
	roomsFile := fs.String("rooms-file", env("GAWK_ROOMS_FILE", ""),
		"JSON array of static room definitions for non-Kubernetes deployments; reloaded on change and SIGHUP")
	adminAPIToken := fs.String("admin-api-token", env("GAWK_ADMIN_API_TOKEN", ""),
		"static bearer token for the R39 admin API on the ops listener (/internal/admin/*); empty and no OIDC issuer leaves those routes unregistered (404)")
	adminOIDCIssuer := fs.String("admin-oidc-issuer", env("GAWK_ADMIN_OIDC_ISSUER", ""),
		"OIDC issuer URL whose JWTs are accepted on /internal/admin/*; must be set together with -admin-oidc-audience")
	adminOIDCAudience := fs.String("admin-oidc-audience", env("GAWK_ADMIN_OIDC_AUDIENCE", ""),
		"OIDC audience (client ID) a JWT must carry on /internal/admin/*; must be set together with -admin-oidc-issuer")
	adminOIDCRolesClaim := fs.String("admin-oidc-roles-claim", env("GAWK_ADMIN_OIDC_ROLES_CLAIM", DefaultAdminOIDCRolesClaim),
		"dot-path to the roles array inside an admin JWT; {audience} is substituted into each segment")
	adminOIDCRole := fs.String("admin-oidc-role", env("GAWK_ADMIN_OIDC_ROLE", DefaultAdminOIDCRole),
		"role an admin JWT must carry in the roles claim")
	screeningToken := fs.String("screening-token", env("GAWK_SCREENING_TOKEN", ""),
		"static bearer token for the R40 keyframe route on the ops listener (/internal/screening/*), held by gawk-sampler; must differ from -admin-api-token; empty leaves the route unregistered (404)")
	screeningNotice := fs.Bool("screening-notice", envBool("GAWK_SCREENING_NOTICE", false),
		"tell every broadcaster this server automatically screens streams for explicit content (R40 RelayIdentity notice on /echo and publish sessions)")

	if err := fs.Parse(args); err != nil {
		return Config{}, err
	}
	if err := envErr(); err != nil {
		return Config{}, err
	}
	if finish != nil {
		if err := finish(); err != nil {
			return Config{}, err
		}
	}

	// The admin-API knobs are trimmed ONCE, here, so the validation below and
	// the Config literal see the same string. If they disagree, a stray
	// whitespace value from a templated Secret passes the pair check and then
	// arrives empty: the admin routes silently never register (a mystery 404).
	// The token is trimmed because AdminAuth.authorize trims the PRESENTED
	// credential; an untrimmed configured token would match nobody (a silent
	// 401 for every caller).
	// The screening token is trimmed for the same reason as the admin one: the
	// route trims the presented credential.
	// The publish-proxy token is trimmed for the same reason: a templated
	// Secret's trailing newline would otherwise match no gateway.
	for _, p := range []*string{
		adminAPIToken, adminOIDCIssuer, adminOIDCAudience, adminOIDCRolesClaim, adminOIDCRole,
		screeningToken, publishProxyToken,
	} {
		*p = strings.TrimSpace(*p)
	}
	// One token for both routes would hand the sampler publisher IPs and the
	// portal a frame tap — the least-privilege split docs/71 D1 exists for.
	if *screeningToken != "" && *screeningToken == *adminAPIToken {
		return Config{}, fmt.Errorf("screening-token must differ from admin-api-token")
	}
	// The publish secret is handed to every broadcaster; as the proxy token it
	// would let any of them claim an arbitrary publisher IP (docs/83 §9).
	if *publishProxyToken != "" && *publishProxyToken == *pubSecret {
		return Config{}, fmt.Errorf("publish-proxy-token must differ from publish-secret")
	}

	level, err := parseLogLevel(*logLevel)
	if err != nil {
		return Config{}, err
	}
	if *logFormat != "text" && *logFormat != "json" {
		return Config{}, fmt.Errorf("invalid log format %q: want text or json", *logFormat)
	}
	n, err := strconv.Atoi(*maxSubs)
	if err != nil || n < 1 {
		return Config{}, fmt.Errorf("invalid max-subscribers %q: want a positive integer", *maxSubs)
	}
	if (*certFile == "") != (*keyFile == "") {
		return Config{}, fmt.Errorf("cert-file and key-file must be set together")
	}
	idleTimeout, err := time.ParseDuration(*maxIdle)
	if err != nil || idleTimeout <= 0 {
		return Config{}, fmt.Errorf("invalid max-idle-timeout %q: want a positive duration", *maxIdle)
	}
	keepalivePeriod, err := time.ParseDuration(*keepalive)
	if err != nil || keepalivePeriod < 0 {
		return Config{}, fmt.Errorf("invalid keepalive-period %q: want a non-negative duration", *keepalive)
	}
	if keepalivePeriod > 0 && keepalivePeriod >= idleTimeout {
		return Config{}, fmt.Errorf("keepalive-period %v must be less than max-idle-timeout %v", keepalivePeriod, idleTimeout)
	}
	graceDuration, err := time.ParseDuration(*broadcastGrace)
	if err != nil || graceDuration <= 0 {
		return Config{}, fmt.Errorf("invalid broadcast-grace %q: want a positive duration", *broadcastGrace)
	}
	stallDuration, err := time.ParseDuration(*publisherStall)
	if err != nil || stallDuration < 0 {
		return Config{}, fmt.Errorf("invalid publisher-stall-timeout %q: want a non-negative duration (0 disables)", *publisherStall)
	}
	if stallDuration > graceDuration {
		return Config{}, fmt.Errorf("publisher-stall-timeout %v must not exceed broadcast-grace %v", stallDuration, graceDuration)
	}
	parityDef, err := strconv.Atoi(*parityDefault)
	if err != nil || parityDef < 0 || parityDef > wire.MaxParitySymbols {
		return Config{}, fmt.Errorf("invalid parity-default %q: want an integer in [0, %d]", *parityDefault, wire.MaxParitySymbols)
	}
	maxB, err := strconv.Atoi(*maxBroadcasts)
	if err != nil || maxB < 1 {
		return Config{}, fmt.Errorf("invalid max-broadcasts %q: want a positive integer", *maxBroadcasts)
	}
	maxTotal, err := strconv.Atoi(*maxTotalSubs)
	if err != nil || maxTotal < 1 {
		return Config{}, fmt.Errorf("invalid max-total-subscribers %q: want a positive integer", *maxTotalSubs)
	}
	rateLimit, err := strconv.ParseFloat(*connRateLimit, 64)
	if err != nil || rateLimit < 0 {
		return Config{}, fmt.Errorf("invalid conn-rate-limit %q: want a non-negative float", *connRateLimit)
	}
	burstLimit, err := strconv.Atoi(*connBurstLimit)
	if err != nil || burstLimit < 1 {
		return Config{}, fmt.Errorf("invalid conn-burst-limit %q: want a positive integer", *connBurstLimit)
	}
	bandwidthBytes, err := parseBandwidth(*maxBandwidth)
	if err != nil {
		return Config{}, err
	}
	uplinkMaxBitrateBytes, err := parseBandwidth(*uplinkMaxBitrate)
	if err != nil {
		return Config{}, fmt.Errorf("invalid uplink-max-bitrate: %w", err)
	}
	kfBytes, err := strconv.Atoi(*maxKeyframeBytes)
	if err != nil || kfBytes < 1 {
		return Config{}, fmt.Errorf("invalid max-keyframe-bytes %q: want a positive integer", *maxKeyframeBytes)
	}
	kfWriteTimeout, err := time.ParseDuration(*keyframeWriteTimeout)
	if err != nil || kfWriteTimeout <= 0 {
		return Config{}, fmt.Errorf("invalid keyframe-write-timeout %q: want a positive duration", *keyframeWriteTimeout)
	}
	dvrWin, err := time.ParseDuration(*dvrWindow)
	if err != nil || dvrWin <= 0 {
		return Config{}, fmt.Errorf("invalid dvr-window %q: want a positive duration", *dvrWindow)
	}
	dvrBytes, err := strconv.Atoi(*dvrMaxBytes)
	if err != nil || dvrBytes < 1 {
		return Config{}, fmt.Errorf("invalid dvr-max-bytes %q: want a positive integer", *dvrMaxBytes)
	}
	dvrCatchup, err := strconv.ParseFloat(*dvrMaxCatchup, 64)
	if err != nil {
		return Config{}, fmt.Errorf("invalid dvr-max-catchup %q: want a number", *dvrMaxCatchup)
	}
	if dvrCatchup >= 0 && dvrCatchup < 1 {
		// Below 1x the ceiling would throttle a subscriber BELOW live and
		// manufacture the backlog it exists to bound — always an operator
		// mistake, never a policy.
		return Config{}, fmt.Errorf("invalid dvr-max-catchup %q: want >= 1 (or negative to disable)", *dvrMaxCatchup)
	}
	// "off" (not "") disables: an empty env var reads as unset and would fall
	// back to the default instead of disabling.
	mAddr := strings.TrimSpace(*metricsAddr)
	if strings.EqualFold(mAddr, "off") {
		mAddr = ""
	}
	resetKey, err := parseHexKey32("stateless-reset-key", *statelessResetKey)
	if err != nil {
		return Config{}, err
	}
	resumeKey, err := parseHexKey32("resume-token-key", *resumeTokenKey)
	if err != nil {
		return Config{}, err
	}
	if *clusterMode && (*internalPSK == "" || *internalServerName == "") {
		return Config{}, fmt.Errorf("cluster-mode requires -internal-psk and -internal-server-name")
	}
	popsFileV := strings.TrimSpace(*popsFile)
	if *popsFlag && !*clusterMode && popsFileV == "" {
		return Config{}, fmt.Errorf("pops requires -cluster-mode or -pops-file")
	}
	positive := func(name, v string) (time.Duration, error) {
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			return 0, fmt.Errorf("invalid %s %q: want a positive duration", name, v)
		}
		return d, nil
	}
	popLinger, err := positive("pop-uplink-linger", *popUplinkLinger)
	if err != nil {
		return Config{}, err
	}
	popDefer, err := positive("pop-offer-defer", *popOfferDefer)
	if err != nil {
		return Config{}, err
	}
	popDemand, err := positive("pop-demand-timeout", *popDemandTimeout)
	if err != nil {
		return Config{}, err
	}
	cidrs, err := parseCIDRs(*trustedCIDRs)
	if err != nil {
		return Config{}, err
	}
	statsKeyBytes, err := parseHexKey32("stats-key", *statsKey)
	if err != nil {
		return Config{}, err
	}
	telemetryKeyBytes, err := parseHexKey32("telemetry-key", *telemetryKey)
	if err != nil {
		return Config{}, err
	}
	telemetryInterval, err := time.ParseDuration(*telemetryReportInterval)
	if err != nil {
		return Config{}, fmt.Errorf("invalid telemetry-report-interval %q: %w", *telemetryReportInterval, err)
	}
	if telemetryInterval < MinTelemetryReportInterval || telemetryInterval > MaxTelemetryReportInterval {
		return Config{}, fmt.Errorf("invalid telemetry-report-interval %q: want %v-%v",
			*telemetryReportInterval, MinTelemetryReportInterval, MaxTelemetryReportInterval)
	}

	if *telemetryAdvertiseURL != "" {
		// The wire package owns the one URL rule (absolute https, bounded).
		if _, err := wire.AppendTelemetryEndpoint(nil, *telemetryAdvertiseURL); err != nil {
			return Config{}, fmt.Errorf("invalid telemetry-advertise-url %q: %w", *telemetryAdvertiseURL, err)
		}
	}
	if _, _, err := moderationsrc.Parse(*moderationSource); err != nil {
		return Config{}, err
	}
	// The OIDC pair is all-or-nothing. An issuer with no audience would
	// accept a token minted for ANY client of that IdP; an audience with no
	// issuer is inert. Both are silent failures, so neither starts.
	if (*adminOIDCIssuer == "") != (*adminOIDCAudience == "") {
		return Config{}, fmt.Errorf("admin-oidc-issuer and admin-oidc-audience must be set together")
	}
	if *adminOIDCIssuer != "" {
		// Blanking either of these would leave signature+issuer+audience
		// checked and AUTHORIZATION off — every token holder an operator.
		// Whitespace counts as blank (trimmed above).
		if *adminOIDCRolesClaim == "" {
			return Config{}, fmt.Errorf("admin-oidc-roles-claim must not be empty when admin OIDC is configured")
		}
		if *adminOIDCRole == "" {
			return Config{}, fmt.Errorf("admin-oidc-role must not be empty when admin OIDC is configured")
		}
	}
	if *serverName != "" {
		// Same source of truth for the name limits ("x" stands in for the
		// version, which main stamps later).
		if _, err := wire.AppendRelayIdentity(nil, wire.RelayIdentity{ServerVersion: "x", Name: *serverName}); err != nil {
			return Config{}, fmt.Errorf("invalid server-name %q: %w", *serverName, err)
		}
	}

	if (strings.TrimSpace(*eventBusTLSCert) == "") != (strings.TrimSpace(*eventBusTLSKey) == "") {
		return Config{}, fmt.Errorf("-eventbus-tls-cert and -eventbus-tls-key must be set together")
	}
	eventBusViewer, err := time.ParseDuration(*eventBusViewerInterval)
	if err != nil || eventBusViewer <= 0 {
		return Config{}, fmt.Errorf("invalid eventbus-viewer-interval %q: want a positive duration", *eventBusViewerInterval)
	}
	if strings.TrimSpace(*eventBusSubjectPrefix) == "" {
		return Config{}, fmt.Errorf("invalid eventbus-subject-prefix: want a non-empty token")
	}

	roomGrace, err := time.ParseDuration(*roomEmptyGrace)
	if err != nil || roomGrace <= 0 {
		return Config{}, fmt.Errorf("invalid room-empty-grace %q: want a positive duration", *roomEmptyGrace)
	}
	maxRoomsN, err := strconv.Atoi(*maxRooms)
	if err != nil || maxRoomsN < 1 {
		return Config{}, fmt.Errorf("invalid max-rooms %q: want a positive integer", *maxRooms)
	}
	maxRoomB, err := strconv.Atoi(*maxRoomBroadcasts)
	if err != nil || maxRoomB < 1 {
		return Config{}, fmt.Errorf("invalid max-room-broadcasts %q: want a positive integer", *maxRoomBroadcasts)
	}
	// The camera caps parse with cameras off too, so a bad value fails at
	// deploy time rather than the day they are turned on.
	maxRoomC, err := strconv.Atoi(*maxRoomCameras)
	if err != nil || maxRoomC < 1 || maxRoomC > wire.MaxRoomCameras {
		return Config{}, fmt.Errorf("invalid max-room-cameras %q: want an integer from 1 to %d", *maxRoomCameras, wire.MaxRoomCameras)
	}
	cameraBandwidthBytes, err := parseBandwidth(*cameraMaxBandwidth)
	if err != nil {
		return Config{}, fmt.Errorf("invalid camera-max-bandwidth: %w", err)
	}
	if *roomCameras && !*roomsFlag {
		return Config{}, fmt.Errorf("room cameras (-room-cameras) require -rooms")
	}
	if *roomCameras && *clusterMode && len(resumeKey) == 0 {
		// Camera tickets are signed with a key derived from an explicit
		// resume-token key, and any pod must verify what another minted
		// (docs/93 D7). A key derived from -publish-secret is not enough:
		// every broadcaster holds the secret, and could forge view tickets.
		return Config{}, fmt.Errorf("-room-cameras in -cluster-mode requires -resume-token-key: every pod must derive the same camera ticket key, and never from -publish-secret, which every broadcaster holds")
	}
	// Parsed with calls off too, for the camera caps' reason.
	maxCalls, err := strconv.Atoi(*maxCallsPerIP)
	if err != nil || maxCalls < 0 {
		return Config{}, fmt.Errorf("invalid max-calls-per-ip %q: want a non-negative integer", *maxCallsPerIP)
	}
	// Parsed with rooms off too: a bad value is a startup error either way.
	maxPeeks, err := strconv.Atoi(*roomMaxPeeks)
	if err != nil || maxPeeks < 1 {
		return Config{}, fmt.Errorf("invalid room-max-peeks %q: want a positive integer", *roomMaxPeeks)
	}
	maxPeeksIP, err := strconv.Atoi(*roomMaxPeeksPerIP)
	if err != nil || maxPeeksIP < 0 {
		return Config{}, fmt.Errorf("invalid room-max-peeks-per-ip %q: want a non-negative integer", *roomMaxPeeksPerIP)
	}
	maxKnocks, err := strconv.Atoi(*roomMaxKnocks)
	if err != nil || maxKnocks < 1 || maxKnocks > 32 {
		return Config{}, fmt.Errorf("invalid room-max-knocks %q: want an integer from 1 to 32", *roomMaxKnocks)
	}
	maxKnocksIP, err := strconv.Atoi(*roomMaxKnocksPerIP)
	if err != nil || maxKnocksIP < 0 {
		return Config{}, fmt.Errorf("invalid room-max-knocks-per-ip %q: want a non-negative integer", *roomMaxKnocksPerIP)
	}
	knockTimeout, err := time.ParseDuration(*roomKnockTimeout)
	if err != nil || knockTimeout <= 0 {
		return Config{}, fmt.Errorf("invalid room-knock-timeout %q: want a positive duration", *roomKnockTimeout)
	}
	if *roomCalls && !*roomsFlag {
		return Config{}, fmt.Errorf("calls (-room-calls) require -rooms")
	}
	if *roomCalls && !*roomCameras {
		// A call is a room with cameras (docs/95 D1): without them the
		// route could only mint a room nobody can do anything in.
		return Config{}, fmt.Errorf("calls (-room-calls) require -room-cameras")
	}
	maxRoomP, err := strconv.Atoi(*maxRoomParticipants)
	if err != nil || maxRoomP < 1 {
		return Config{}, fmt.Errorf("invalid max-room-participants %q: want a positive integer", *maxRoomParticipants)
	}

	voiceCfg, err := parseVoice(*roomsFlag, *voiceBridgeAddr, *voiceBridgePublicURL, *voiceBridgePSK, *voiceTicketSecret,
		*voiceBridgeServerName, *voiceBridgeCAFile, *voiceMaxRooms, *voiceMaxUsers)
	if err != nil {
		return Config{}, err
	}

	return Config{
		VoiceBridgeAddr:       voiceCfg.VoiceBridgeAddr,
		VoiceBridgePublicURL:  voiceCfg.VoiceBridgePublicURL,
		VoiceBridgePSK:        voiceCfg.VoiceBridgePSK,
		VoiceTicketSecret:     voiceCfg.VoiceTicketSecret,
		VoiceBridgeServerName: voiceCfg.VoiceBridgeServerName,
		VoiceBridgeCAFile:     voiceCfg.VoiceBridgeCAFile,
		VoiceMaxRooms:         voiceCfg.VoiceMaxRooms,
		VoiceMaxUsersPerRoom:  voiceCfg.VoiceMaxUsersPerRoom,

		Addr:           *addr,
		CertFile:       *certFile,
		KeyFile:        *keyFile,
		DevCert:        *devCert,
		DevCertHosts:   *devCertHosts,
		LogLevel:       level,
		LogFormat:      *logFormat,
		MaxSubscribers: n,
		AllowedOrigins: splitNonEmpty(*origins),
		QuietProbeLogs: *quietProbeLogs,

		MaxBroadcasts:       maxB,
		MaxTotalSubscribers: maxTotal,
		PublishSecret:       *pubSecret,
		ConnRateLimit:       rateLimit,
		ConnBurstLimit:      burstLimit,
		MaxBandwidthBytes:   bandwidthBytes,

		MaxKeyframeBytes:              kfBytes,
		KeyframeWriteTimeout:          kfWriteTimeout,
		DVRWindow:                     dvrWin,
		DVRMaxBytes:                   dvrBytes,
		DVRMaxCatchup:                 dvrCatchup,
		DVRAudio:                      *dvrAudio,
		LiveEdgeAudioOnReliableStream: *liveEdgeAudioOnReliableStream,
		ParityDefault:                 parityDef,
		StripedDelivery:               *stripedDelivery,
		StripedDVR:                    *stripedDVR,
		UplinkCarriers:                *uplinkCarriers,
		UplinkMaxBitrateBytes:         uplinkMaxBitrateBytes,

		TelemetryAdvertiseURL: *telemetryAdvertiseURL,
		ServerName:            *serverName,
		ModerationSource:      strings.TrimSpace(*moderationSource),

		// Already trimmed right after fs.Parse; never re-trim here.
		AdminAPIToken:       *adminAPIToken,
		AdminOIDCIssuer:     *adminOIDCIssuer,
		AdminOIDCAudience:   *adminOIDCAudience,
		AdminOIDCRolesClaim: *adminOIDCRolesClaim,
		AdminOIDCRole:       *adminOIDCRole,

		ScreeningToken:  *screeningToken,
		ScreeningNotice: *screeningNotice,

		Rooms:               *roomsFlag,
		RoomEmptyGrace:      roomGrace,
		MaxRooms:            maxRoomsN,
		MaxRoomBroadcasts:   maxRoomB,
		MaxRoomParticipants: maxRoomP,
		RoomCreateSecret:    *roomCreateSecret,

		RoomCameras:             *roomCameras,
		MaxRoomCameras:          maxRoomC,
		CameraMaxBandwidthBytes: cameraBandwidthBytes,
		RoomCalls:               *roomCalls,
		MaxCallsPerIP:           maxCalls,
		RoomMaxPeeks:            maxPeeks,
		RoomMaxPeeksPerIP:       maxPeeksIP,
		RoomMaxKnocks:           maxKnocks,
		RoomMaxKnocksPerIP:      maxKnocksIP,
		RoomKnockTimeout:        knockTimeout,

		EventBusURL:            strings.TrimSpace(*eventBusURL),
		EventBusCredsFile:      strings.TrimSpace(*eventBusCredsFile),
		EventBusTLSCert:        strings.TrimSpace(*eventBusTLSCert),
		EventBusTLSKey:         strings.TrimSpace(*eventBusTLSKey),
		EventBusCAFile:         strings.TrimSpace(*eventBusCAFile),
		EventBusSubjectPrefix:  strings.TrimSpace(*eventBusSubjectPrefix),
		EventBusViewerInterval: eventBusViewer,
		EventBusInsecure:       *eventBusInsecure,
		RoomsFile:              strings.TrimSpace(*roomsFile),

		MetricsAddr:        mAddr,
		ClusterMode:        *clusterMode,
		InternalPSK:        *internalPSK,
		InternalServerName: *internalServerName,
		TrustedCIDRs:       cidrs,
		StatsKey:           statsKeyBytes,
		ResumeTokenKey:     resumeKey,
		StatelessResetKey:  resetKey,
		PublishProxyToken:  *publishProxyToken,

		TelemetryKey:            telemetryKeyBytes,
		TelemetryReportInterval: telemetryInterval,

		MaxIdleTimeout:  idleTimeout,
		KeepAlivePeriod: keepalivePeriod,
		BroadcastGrace:  graceDuration,

		PublisherStallTimeout: stallDuration,
		PublisherStallEnds:    *publisherStallEnds,

		Pops:             *popsFlag,
		PopsFile:         popsFileV,
		PopUplinkLinger:  popLinger,
		PopOfferDefer:    popDefer,
		PopDemandTimeout: popDemand,
	}, nil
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
	return 0, fmt.Errorf("invalid log level %q: want debug, info, warn or error", s)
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
			return nil, fmt.Errorf("invalid trusted-cidrs entry %q: %w", part, err)
		}
		out = append(out, ipnet)
	}
	return out, nil
}

// ParseHexKey32 is parseHexKey32 for the relay's state directory, which
// stores its persisted keys in the flag's own format.
func ParseHexKey32(name, s string) ([]byte, error) { return parseHexKey32(name, s) }

// parseHexKey32 decodes a 32-byte hex-encoded key flag: empty (disabled) or
// exactly 64 hex chars. The decoded bytes are never logged.
func parseHexKey32(name, s string) ([]byte, error) {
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
		return 0, fmt.Errorf("invalid bandwidth format %q", s)
	}
	return val * multiplier, nil
}
