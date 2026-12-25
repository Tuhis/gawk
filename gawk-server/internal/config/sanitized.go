package config

// The redacted effective-config view served by GET /internal/admin/config
// (docs/42 §4.5). Read-only by construction: GitOps stays the only mutation
// channel.
//
// EVERY FIELD IS ENUMERATED BY HAND, deliberately. A reflective "redact any
// field whose name contains 'secret' or 'key'" walk is one rename away from
// publishing a secret, and mis-classifies both directions (KeyFile is a path,
// StatsKey is a key). A new Config field must be added here too; the
// completeness test in sanitized_test.go enforces it.

import (
	"log/slog"
	"net"
	"reflect"
	"strings"
	"time"
)

// Redaction placeholders. The resume key additionally names its MODE (see
// ResumeTokenKeyMode).
const (
	secretSetPrefix   = "set"
	secretUnsetPrefix = "unset"
	secretSet         = "<" + secretSetPrefix + ">"
	secretUnset       = "<" + secretUnsetPrefix + ">"
)

// SanitizedConfig is the gawk.admin.config.v1 schema's "config" object.
// Field order here is the order an operator reads it in.
type SanitizedConfig struct {
	// Listeners and identity.
	Addr           string   `json:"addr"`
	MetricsAddr    string   `json:"metricsAddr"`
	ServerName     string   `json:"serverName"`
	ReleaseVersion string   `json:"releaseVersion"`
	AllowedOrigins []string `json:"allowedOrigins"`

	// TLS. Paths, not material — the certificate itself is never read here.
	CertFile     string `json:"certFile"`
	KeyFile      string `json:"keyFile"`
	DevCert      bool   `json:"devCert"`
	DevCertHosts string `json:"devCertHosts"`

	// Logging.
	LogLevel       string `json:"logLevel"`
	LogFormat      string `json:"logFormat"`
	QuietProbeLogs bool   `json:"quietProbeLogs"`

	// Limits.
	MaxSubscribers        int     `json:"maxSubscribers"`
	MaxBroadcasts         int     `json:"maxBroadcasts"`
	MaxTotalSubscribers   int     `json:"maxTotalSubscribers"`
	ConnRateLimit         float64 `json:"connRateLimit"`
	ConnBurstLimit        int     `json:"connBurstLimit"`
	MaxBandwidthBytes     int64   `json:"maxBandwidthBytes"`
	MaxKeyframeBytes      int     `json:"maxKeyframeBytes"`
	KeyframeWriteTimeout  string  `json:"keyframeWriteTimeout"`
	MaxIdleTimeout        string  `json:"maxIdleTimeout"`
	KeepAlivePeriod       string  `json:"keepAlivePeriod"`
	BroadcastGrace        string  `json:"broadcastGrace"`
	PublisherStallTimeout string  `json:"publisherStallTimeout"`
	PublisherStallEnds    bool    `json:"publisherStallEnds"`

	// Delivery modes.
	DVRWindow                     string  `json:"dvrWindow"`
	DVRMaxBytes                   int     `json:"dvrMaxBytes"`
	DVRMaxCatchup                 float64 `json:"dvrMaxCatchup"`
	DVRAudio                      bool    `json:"dvrAudio"`
	LiveEdgeAudioOnReliableStream bool    `json:"liveEdgeAudioOnReliableStream"`
	ParityDefault                 int     `json:"parityDefault"`
	StripedDelivery               bool    `json:"stripedDelivery"`
	StripedDVR                    bool    `json:"stripedDvr"`
	UplinkCarriers                bool    `json:"uplinkCarriers"`
	UplinkMaxBitrateBytes         int64   `json:"uplinkMaxBitrateBytes"`

	// Federation.
	ClusterMode        bool     `json:"clusterMode"`
	InternalServerName string   `json:"internalServerName"`
	TrustedCIDRs       []string `json:"trustedCidrs"`

	// PoP relays (R74).
	Pops             bool   `json:"pops"`
	PopsFile         string `json:"popsFile"`
	PopUplinkLinger  string `json:"popUplinkLinger"`
	PopOfferDefer    string `json:"popOfferDefer"`
	PopDemandTimeout string `json:"popDemandTimeout"`

	// Telemetry. The key's PRESENCE is the feature switch, so the redacted
	// form still answers "is this fleet collecting at all?".
	TelemetryReportInterval string `json:"telemetryReportInterval"`
	TelemetryAdvertiseURL   string `json:"telemetryAdvertiseUrl"`

	// Rooms.
	Rooms               bool   `json:"rooms"`
	RoomEmptyGrace      string `json:"roomEmptyGrace"`
	MaxRooms            int    `json:"maxRooms"`
	MaxRoomBroadcasts   int    `json:"maxRoomBroadcasts"`
	MaxRoomParticipants int    `json:"maxRoomParticipants"`
	// R89 room cameras (docs/93).
	RoomCameras             bool  `json:"roomCameras"`
	MaxRoomCameras          int   `json:"maxRoomCameras"`
	CameraMaxBandwidthBytes int64 `json:"cameraMaxBandwidthBytes"`
	// R91 calls (docs/95).
	RoomCalls     bool `json:"roomCalls"`
	MaxCallsPerIP int  `json:"maxCallsPerIP"`
	// R91 CL9 peeks (docs/95 §5.9).
	RoomMaxPeeks      int `json:"roomMaxPeeks"`
	RoomMaxPeeksPerIP int `json:"roomMaxPeeksPerIP"`
	// R97 Ask to join (docs/100 §5.8).
	RoomMaxKnocks      int    `json:"roomMaxKnocks"`
	RoomMaxKnocksPerIP int    `json:"roomMaxKnocksPerIP"`
	RoomKnockTimeout   string `json:"roomKnockTimeout"`
	RoomsFile          string `json:"roomsFile"`

	// Room voice (R79). The PSK and the ticket secret are secrets below.
	VoiceBridgeAddr       string `json:"voiceBridgeAddr"`
	VoiceBridgePublicURL  string `json:"voiceBridgePublicUrl"`
	VoiceBridgeServerName string `json:"voiceBridgeServerName"`
	VoiceBridgeCAFile     string `json:"voiceBridgeCaFile"`
	VoiceMaxRooms         int    `json:"voiceMaxRooms"`
	VoiceMaxUsersPerRoom  int    `json:"voiceMaxUsersPerRoom"`

	// Event bus.
	EventBusURL            string `json:"eventBusUrl"`
	EventBusSubjectPrefix  string `json:"eventBusSubjectPrefix"`
	EventBusViewerInterval string `json:"eventBusViewerInterval"`
	EventBusInsecure       bool   `json:"eventBusInsecure"`
	// The client identity and the CA: paths, not material, rendered as
	// themselves — WHICH file a pod uses is the point when a fleet disagrees
	// about who it authenticates as.
	EventBusTLSCert string `json:"eventBusTlsCert"`
	EventBusTLSKey  string `json:"eventBusTlsKey"`
	EventBusCAFile  string `json:"eventBusCaFile"`

	// Moderation.
	ModerationSource    string `json:"moderationSource"`
	AdminOIDCIssuer     string `json:"adminOidcIssuer"`
	AdminOIDCAudience   string `json:"adminOidcAudience"`
	AdminOIDCRolesClaim string `json:"adminOidcRolesClaim"`
	AdminOIDCRole       string `json:"adminOidcRole"`

	// Screening (R40). The token's presence is the route's switch, so its
	// setness below answers "can a sampler read keyframes here?".
	ScreeningNotice bool `json:"screeningNotice"`

	// Reports (R100).
	Reports           bool   `json:"reports"`
	TermsURL          string `json:"termsUrl"`
	ReportRateSession int    `json:"reportRateSession"`
	ReportRateIP      int    `json:"reportRateIp"`

	// Secret-bearing fields. Every one of these renders as a placeholder and
	// NEVER as its value; a sentinel test proves it. EventBusCredsFile is a
	// path, but shown only as set/unset.
	PublishSecret     string `json:"publishSecret"`
	InternalPSK       string `json:"internalPsk"`
	StatsKey          string `json:"statsKey"`
	StatelessResetKey string `json:"statelessResetKey"`
	TelemetryKey      string `json:"telemetryKey"`
	AdminAPIToken     string `json:"adminApiToken"`
	ScreeningToken    string `json:"screeningToken"`
	RoomCreateSecret  string `json:"roomCreateSecret"`
	VoiceBridgePSK    string `json:"voiceBridgePsk"`
	VoiceTicketSecret string `json:"voiceTicketSecret"`
	EventBusCredsFile string `json:"eventBusCredsFile"`
	// PublishProxyToken (R33): whether a WHIP gateway may name publisher IPs.
	PublishProxyToken string `json:"publishProxyToken"`
	// ResumeTokenKey names the mode as well as the presence.
	ResumeTokenKey string `json:"resumeTokenKey"`
}

// Sanitized returns the redacted view of this configuration.
func (c Config) Sanitized() SanitizedConfig {
	return SanitizedConfig{
		Addr:           c.Addr,
		MetricsAddr:    c.MetricsAddr,
		ServerName:     c.ServerName,
		ReleaseVersion: c.ReleaseVersion,
		AllowedOrigins: append([]string(nil), c.AllowedOrigins...),

		CertFile:     c.CertFile,
		KeyFile:      c.KeyFile,
		DevCert:      c.DevCert,
		DevCertHosts: c.DevCertHosts,

		LogLevel:       c.LogLevel.String(),
		LogFormat:      c.LogFormat,
		QuietProbeLogs: c.QuietProbeLogs,

		MaxSubscribers:        c.MaxSubscribers,
		MaxBroadcasts:         c.MaxBroadcasts,
		MaxTotalSubscribers:   c.MaxTotalSubscribers,
		ConnRateLimit:         c.ConnRateLimit,
		ConnBurstLimit:        c.ConnBurstLimit,
		MaxBandwidthBytes:     c.MaxBandwidthBytes,
		MaxKeyframeBytes:      c.MaxKeyframeBytes,
		KeyframeWriteTimeout:  dur(c.KeyframeWriteTimeout),
		MaxIdleTimeout:        dur(c.MaxIdleTimeout),
		KeepAlivePeriod:       dur(c.KeepAlivePeriod),
		BroadcastGrace:        dur(c.BroadcastGrace),
		PublisherStallTimeout: dur(c.PublisherStallTimeout),
		PublisherStallEnds:    c.PublisherStallEnds,

		DVRWindow:                     dur(c.DVRWindow),
		DVRMaxBytes:                   c.DVRMaxBytes,
		DVRMaxCatchup:                 c.DVRMaxCatchup,
		DVRAudio:                      c.DVRAudio,
		LiveEdgeAudioOnReliableStream: c.LiveEdgeAudioOnReliableStream,
		ParityDefault:                 c.ParityDefault,
		StripedDelivery:               c.StripedDelivery,
		StripedDVR:                    c.StripedDVR,
		UplinkCarriers:                c.UplinkCarriers,
		UplinkMaxBitrateBytes:         c.UplinkMaxBitrateBytes,

		ClusterMode:        c.ClusterMode,
		InternalServerName: c.InternalServerName,
		TrustedCIDRs:       cidrStrings(c.TrustedCIDRs),

		Pops:             c.Pops,
		PopsFile:         c.PopsFile,
		PopUplinkLinger:  dur(c.PopUplinkLinger),
		PopOfferDefer:    dur(c.PopOfferDefer),
		PopDemandTimeout: dur(c.PopDemandTimeout),

		TelemetryReportInterval: dur(c.TelemetryReportInterval),
		TelemetryAdvertiseURL:   c.TelemetryAdvertiseURL,

		Rooms:               c.Rooms,
		RoomEmptyGrace:      dur(c.RoomEmptyGrace),
		MaxRooms:            c.MaxRooms,
		MaxRoomBroadcasts:   c.MaxRoomBroadcasts,
		MaxRoomParticipants: c.MaxRoomParticipants,

		RoomCameras:             c.RoomCameras,
		MaxRoomCameras:          c.MaxRoomCameras,
		CameraMaxBandwidthBytes: c.CameraMaxBandwidthBytes,
		RoomCalls:               c.RoomCalls,
		MaxCallsPerIP:           c.MaxCallsPerIP,
		RoomMaxPeeks:            c.RoomMaxPeeks,
		RoomMaxPeeksPerIP:       c.RoomMaxPeeksPerIP,
		RoomMaxKnocks:           c.RoomMaxKnocks,
		RoomMaxKnocksPerIP:      c.RoomMaxKnocksPerIP,
		RoomKnockTimeout:        c.RoomKnockTimeout.String(),
		RoomsFile:               c.RoomsFile,

		VoiceBridgeAddr:       c.VoiceBridgeAddr,
		VoiceBridgePublicURL:  c.VoiceBridgePublicURL,
		VoiceBridgeServerName: c.VoiceBridgeServerName,
		VoiceBridgeCAFile:     c.VoiceBridgeCAFile,
		VoiceMaxRooms:         c.VoiceMaxRooms,
		VoiceMaxUsersPerRoom:  c.VoiceMaxUsersPerRoom,

		EventBusURL:            c.EventBusURL,
		EventBusSubjectPrefix:  c.EventBusSubjectPrefix,
		EventBusViewerInterval: dur(c.EventBusViewerInterval),
		EventBusInsecure:       c.EventBusInsecure,
		EventBusTLSCert:        c.EventBusTLSCert,
		EventBusTLSKey:         c.EventBusTLSKey,
		EventBusCAFile:         c.EventBusCAFile,

		ModerationSource:    c.ModerationSource,
		AdminOIDCIssuer:     c.AdminOIDCIssuer,
		AdminOIDCAudience:   c.AdminOIDCAudience,
		AdminOIDCRolesClaim: c.AdminOIDCRolesClaim,
		AdminOIDCRole:       c.AdminOIDCRole,

		ScreeningNotice: c.ScreeningNotice,

		Reports:           c.Reports,
		TermsURL:          c.TermsURL,
		ReportRateSession: c.ReportRateSession,
		ReportRateIP:      c.ReportRateIP,

		PublishSecret:     setness(c.PublishSecret != ""),
		InternalPSK:       setness(c.InternalPSK != ""),
		StatsKey:          setness(len(c.StatsKey) > 0),
		PublishProxyToken: setness(c.PublishProxyToken != ""),
		StatelessResetKey: setness(len(c.StatelessResetKey) > 0),
		TelemetryKey:      setness(len(c.TelemetryKey) > 0),
		AdminAPIToken:     setness(c.AdminAPIToken != ""),
		ScreeningToken:    setness(c.ScreeningToken != ""),
		RoomCreateSecret:  setness(c.RoomCreateSecret != ""),
		VoiceBridgePSK:    setness(c.VoiceBridgePSK != ""),
		VoiceTicketSecret: setness(c.VoiceTicketSecret != ""),
		EventBusCredsFile: setness(c.EventBusCredsFile != ""),
		ResumeTokenKey:    resumeTokenKeyRedaction(c),
	}
}

// LogValue renders the view as an slog group keyed by the JSON names, so the
// startup line reads config.maxSubscribers=… under the text handler exactly
// as it nests under the JSON one (the text handler would otherwise print a
// Go struct literal). Reflection is safe here, unlike in Sanitized: every
// secret has already been replaced by its placeholder.
func (s SanitizedConfig) LogValue() slog.Value {
	rv := reflect.ValueOf(s)
	rt := rv.Type()
	attrs := make([]slog.Attr, 0, rt.NumField())
	for i := range rt.NumField() {
		name, _, _ := strings.Cut(rt.Field(i).Tag.Get("json"), ",")
		attrs = append(attrs, slog.Any(name, rv.Field(i).Interface()))
	}
	return slog.GroupValue(attrs...)
}

// resumeTokenKeyRedaction renders presence AND mode: "<set:explicit-key>",
// "<set:derived-from-publish-secret>" or "<unset:per-process-random>". The
// mode is the one an operator checks for a fleet misconfiguration, so it is
// spelled out rather than collapsed into "<set>".
func resumeTokenKeyRedaction(c Config) string {
	mode := c.ResumeTokenKeyMode()
	if mode == "per-process-random" {
		return "<" + secretUnsetPrefix + ":" + mode + ">"
	}
	return "<" + secretSetPrefix + ":" + mode + ">"
}

// ResumeTokenKeyMode names where the resume-token key comes from. Sanitized
// reports it, so it shows in both the startup log and GET
// /internal/admin/config, where a fleet misconfiguration (per-process keys on
// multiple pods, which silently breaks cross-pod resume) is visible.
//
// Order mirrors newResumeTokens: the explicit key wins over the publish-secret
// derivation, because a secret-derived key is computable by every broadcaster
// holding the secret (see Config.ResumeTokenKey).
func (c Config) ResumeTokenKeyMode() string {
	switch {
	case len(c.ResumeTokenKey) > 0:
		return "explicit-key"
	case c.PublishSecret != "":
		return "derived-from-publish-secret"
	default:
		return "per-process-random"
	}
}

func setness(set bool) string {
	if set {
		return secretSet
	}
	return secretUnset
}

// dur renders a duration the way an operator wrote it in a flag. The zero
// value stays "0s" rather than becoming empty: "keepalive off" is a real,
// deliberate configuration and must not read as "unset".
func dur(d time.Duration) string { return d.String() }

func cidrStrings(nets []*net.IPNet) []string {
	out := make([]string, 0, len(nets))
	for _, n := range nets {
		if n != nil {
			out = append(out, n.String())
		}
	}
	return out
}

// Compile-time check that LogLevel is an slog.Level, whose String method
// Sanitized renders.
var _ slog.Level = Config{}.LogLevel
