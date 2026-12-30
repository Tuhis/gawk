package config

import (
	"log/slog"
	"reflect"
	"strings"
	"testing"
	"time"
)

func noEnv(string) string { return "" }

func envMap(m map[string]string) func(string) string {
	return func(key string) string { return m[key] }
}

func TestDefaults(t *testing.T) {
	cfg, err := ParseFlags(nil, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	want := Config{
		Addr:                  ":4433",
		DevCertHosts:          "localhost,127.0.0.1",
		LogLevel:              slog.LevelInfo,
		LogFormat:             "text",
		MaxSubscribers:        15,
		MaxIdleTimeout:        30 * time.Second,
		KeepAlivePeriod:       10 * time.Second,
		BroadcastGrace:        5 * time.Minute,
		PublisherStallTimeout: 90 * time.Second,
		MaxBroadcasts:         5,
		MaxTotalSubscribers:   50,
		PublishSecret:         "",
		ConnRateLimit:         3.0,
		ConnBurstLimit:        10,
		MaxBandwidthBytes:     0,
		MaxKeyframeBytes:      8388608,
		KeyframeWriteTimeout:  time.Second,
		RoomEmptyGrace:        time.Minute,
		MaxRooms:              10,
		MaxRoomBroadcasts:     4,
		MaxRoomParticipants:   50,
		// R89 (docs/93 D8): cameras are off, their caps defaulted.
		MaxRoomCameras:          8,
		CameraMaxBandwidthBytes: 2_000_000 / 8,
		// R91 (docs/95 D3): calls are off, their cap defaulted.
		MaxCallsPerIP: 2,
		// R91 CL9 (docs/95 §5.9): the peek caps, defaulted.
		RoomMaxPeeks: 50, RoomMaxPeeksPerIP: 8,
		RoomMaxKnocks: 10, RoomMaxKnocksPerIP: 4, RoomKnockTimeout: 10 * time.Minute,
		ReportRateSession: 5, ReportRateIP: 20,
		// R79 (docs/80 §11.4): voice is off (no bridge), its caps defaulted.
		VoiceMaxRooms:        10,
		VoiceMaxUsersPerRoom: 25,
		DVRWindow:            3 * time.Second,
		DVRMaxBytes:          24 << 20,
		DVRMaxCatchup:        4,
		DVRAudio:             true,
		// R29 (docs/34 §5.2): quality-first default, chart-overridable.
		ParityDefault: 2,
		// R30 (docs/35 §6): on by default — zero relay cost until a viewer
		// engages, and off is the byte-identical escape hatch.
		StripedDelivery: true,
		// R87 (docs/91 D8): on by default beside it, for the same reason.
		StripedDVR: true,
		// R73 (docs/75 D2, D10): carriers accepted by default; windows sized
		// for a 50 Mbps broadcaster.
		UplinkCarriers:        true,
		UplinkMaxBitrateBytes: 50_000_000 / 8,
		MetricsAddr:           ":2112",
		// R28: telemetry is off by default (no key), but the cadence it would
		// ask for still has a default so enabling it is one value, not two.
		TelemetryReportInterval: 2 * time.Second,
		// R39 (docs/42 §4.3): moderation is off unless an operator names a
		// source, so a relay predating R39 and a relay with the flag unset
		// behave identically.
		ModerationSource: "off",
		// R50 (docs/51 D6): the bus is off unless an operator names a NATS
		// URL. The prefix and the coalescing interval still have defaults, so
		// turning it on is one value, not three.
		EventBusSubjectPrefix:  "gawk",
		EventBusViewerInterval: 5 * time.Second,
		// R39 AP3 (docs/42 §4.5): the admin API's AUTHORIZATION policy has
		// defaults; its CREDENTIALS do not. With no token and no issuer the
		// routes are never registered, so these two carry a usable role
		// policy that only matters once an operator supplies a credential.
		AdminOIDCRolesClaim: DefaultAdminOIDCRolesClaim,
		AdminOIDCRole:       DefaultAdminOIDCRole,
		// R74 (docs/76): PoP relays are off by default; the timings still
		// have defaults so turning them on is one value.
		Pops:             false,
		PopsFile:         "",
		PopUplinkLinger:  30 * time.Second,
		PopOfferDefer:    2 * time.Second,
		PopDemandTimeout: 5 * time.Second,
	}
	if !reflect.DeepEqual(cfg, want) {
		t.Errorf("got %+v, want %+v", cfg, want)
	}
}

func TestMetricsAddr(t *testing.T) {
	// Env fallback.
	cfg, err := ParseFlags(nil, envMap(map[string]string{"GAWK_METRICS_ADDR": ":9999"}))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.MetricsAddr != ":9999" {
		t.Errorf("MetricsAddr = %q, want :9999", cfg.MetricsAddr)
	}

	// Flag beats env.
	cfg, err = ParseFlags([]string{"-metrics-addr", ":7000"}, envMap(map[string]string{"GAWK_METRICS_ADDR": ":9999"}))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.MetricsAddr != ":7000" {
		t.Errorf("MetricsAddr = %q, want :7000", cfg.MetricsAddr)
	}

	// "off" disables (empty string can't travel through an env var — it
	// reads as unset and falls back to the default).
	for _, v := range []string{"off", "OFF", " off "} {
		cfg, err = ParseFlags([]string{"-metrics-addr", v}, noEnv)
		if err != nil {
			t.Fatalf("ParseFlags(%q): %v", v, err)
		}
		if cfg.MetricsAddr != "" {
			t.Errorf("MetricsAddr(%q) = %q, want empty (disabled)", v, cfg.MetricsAddr)
		}
	}
}

func TestEnvFallback(t *testing.T) {
	getenv := envMap(map[string]string{
		"GAWK_ADDR":                    ":9999",
		"GAWK_LOG_LEVEL":               "debug",
		"GAWK_LOG_FORMAT":              "json",
		"GAWK_MAX_SUBSCRIBERS":         "3",
		"GAWK_DEV_CERT":                "true",
		"GAWK_ALLOWED_ORIGINS":         "https://a.example, https://b.example",
		"GAWK_MAX_IDLE_TIMEOUT":        "45s",
		"GAWK_KEEPALIVE_PERIOD":        "5s",
		"GAWK_QUIET_PROBE_LOGS":        "true",
		"GAWK_BROADCAST_GRACE":         "2m",
		"GAWK_PUBLISHER_STALL_TIMEOUT": "20s",
		"GAWK_PUBLISHER_STALL_ENDS":    "true",
	})
	cfg, err := ParseFlags(nil, getenv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.Addr != ":9999" {
		t.Errorf("Addr = %q, want :9999", cfg.Addr)
	}
	if cfg.LogLevel != slog.LevelDebug {
		t.Errorf("LogLevel = %v, want debug", cfg.LogLevel)
	}
	if cfg.LogFormat != "json" {
		t.Errorf("LogFormat = %q, want json", cfg.LogFormat)
	}
	if cfg.MaxSubscribers != 3 {
		t.Errorf("MaxSubscribers = %d, want 3", cfg.MaxSubscribers)
	}
	if !cfg.DevCert {
		t.Error("DevCert = false, want true")
	}
	wantOrigins := []string{"https://a.example", "https://b.example"}
	if !reflect.DeepEqual(cfg.AllowedOrigins, wantOrigins) {
		t.Errorf("AllowedOrigins = %v, want %v", cfg.AllowedOrigins, wantOrigins)
	}
	if cfg.MaxIdleTimeout != 45*time.Second {
		t.Errorf("MaxIdleTimeout = %v, want 45s", cfg.MaxIdleTimeout)
	}
	if cfg.KeepAlivePeriod != 5*time.Second {
		t.Errorf("KeepAlivePeriod = %v, want 5s", cfg.KeepAlivePeriod)
	}
	if !cfg.QuietProbeLogs {
		t.Error("QuietProbeLogs = false, want true")
	}
	if cfg.BroadcastGrace != 2*time.Minute {
		t.Errorf("BroadcastGrace = %v, want 2m", cfg.BroadcastGrace)
	}
	if cfg.PublisherStallTimeout != 20*time.Second {
		t.Errorf("PublisherStallTimeout = %v, want 20s", cfg.PublisherStallTimeout)
	}
	if !cfg.PublisherStallEnds {
		t.Error("PublisherStallEnds = false, want true from env")
	}
}

func TestFlagOverridesEnv(t *testing.T) {
	getenv := envMap(map[string]string{
		"GAWK_ADDR":                 ":9999",
		"GAWK_LOG_LEVEL":            "error",
		"GAWK_QUIET_PROBE_LOGS":     "true",
		"GAWK_PUBLISHER_STALL_ENDS": "true",
	})
	cfg, err := ParseFlags([]string{"-addr", ":1234", "-log-level", "warn", "-quiet-probe-logs=false", "-broadcast-grace", "10s", "-publisher-stall-timeout", "5s", "-publisher-stall-ends=false"}, getenv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.Addr != ":1234" {
		t.Errorf("Addr = %q, want flag value :1234", cfg.Addr)
	}
	if cfg.LogLevel != slog.LevelWarn {
		t.Errorf("LogLevel = %v, want warn from flag", cfg.LogLevel)
	}
	if cfg.QuietProbeLogs {
		t.Error("QuietProbeLogs = true, want false from flag override")
	}
	if cfg.BroadcastGrace != 10*time.Second {
		t.Errorf("BroadcastGrace = %v, want 10s from flag override", cfg.BroadcastGrace)
	}
	if cfg.PublisherStallTimeout != 5*time.Second {
		t.Errorf("PublisherStallTimeout = %v, want 5s from flag override", cfg.PublisherStallTimeout)
	}
	if cfg.PublisherStallEnds {
		t.Error("PublisherStallEnds = true, want false from flag override")
	}
}

func TestInvalidLogLevel(t *testing.T) {
	if _, err := ParseFlags([]string{"-log-level", "verbose"}, noEnv); err == nil {
		t.Error("expected error for invalid log level, got nil")
	}
}

func TestInvalidLogFormat(t *testing.T) {
	if _, err := ParseFlags([]string{"-log-format", "xml"}, noEnv); err == nil {
		t.Error("expected error for invalid log format, got nil")
	}
}

func TestInvalidMaxSubscribers(t *testing.T) {
	for _, v := range []string{"0", "-1", "abc"} {
		if _, err := ParseFlags([]string{"-max-subscribers", v}, noEnv); err == nil {
			t.Errorf("expected error for max-subscribers=%q, got nil", v)
		}
	}
}

func TestInvalidTimeouts(t *testing.T) {
	bad := [][]string{
		{"-max-idle-timeout", "soon"},
		{"-max-idle-timeout", "0s"},
		{"-max-idle-timeout", "-5s"},
		{"-keepalive-period", "often"},
		{"-keepalive-period", "-1s"},
		{"-keepalive-period", "30s"},                             // == default idle timeout
		{"-max-idle-timeout", "10s", "-keepalive-period", "15s"}, // keepalive > idle
		{"-broadcast-grace", "later"},
		{"-broadcast-grace", "0s"},
		{"-broadcast-grace", "-5s"},
		{"-publisher-stall-timeout", "soon"},
		{"-publisher-stall-timeout", "-1s"},
		{"-publisher-stall-timeout", "6m"},                            // > default grace
		{"-broadcast-grace", "30s", "-publisher-stall-timeout", "1m"}, // stall > grace
	}
	for _, args := range bad {
		if _, err := ParseFlags(args, noEnv); err == nil {
			t.Errorf("expected error for %v, got nil", args)
		}
	}
	cfg, err := ParseFlags([]string{"-keepalive-period", "0"}, noEnv)
	if err != nil {
		t.Fatalf("keepalive-period 0 should disable keepalive, got error: %v", err)
	}
	if cfg.KeepAlivePeriod != 0 {
		t.Errorf("KeepAlivePeriod = %v, want 0 (disabled)", cfg.KeepAlivePeriod)
	}
}

func TestCertKeyMustBePaired(t *testing.T) {
	if _, err := ParseFlags([]string{"-cert-file", "/tls/tls.crt"}, noEnv); err == nil {
		t.Error("expected error for cert-file without key-file, got nil")
	}
	if _, err := ParseFlags([]string{"-key-file", "/tls/tls.key"}, noEnv); err == nil {
		t.Error("expected error for key-file without cert-file, got nil")
	}
	if _, err := ParseFlags([]string{"-cert-file", "/tls/tls.crt", "-key-file", "/tls/tls.key"}, noEnv); err != nil {
		t.Errorf("expected paired cert/key to parse, got %v", err)
	}
}

func TestHardeningConfig(t *testing.T) {
	t.Run("valid custom values", func(t *testing.T) {
		cfg, err := ParseFlags([]string{
			"-max-broadcasts", "10",
			"-max-total-subscribers", "100",
			"-publish-secret", "supersecret",
			"-conn-rate-limit", "5.5",
			"-conn-burst-limit", "20",
			"-max-bandwidth", "10mbps",
			"-max-keyframe-bytes", "2097152",
			"-keyframe-write-timeout", "2s",
		}, noEnv)
		if err != nil {
			t.Fatalf("ParseFlags failed: %v", err)
		}
		if cfg.MaxKeyframeBytes != 2097152 {
			t.Errorf("MaxKeyframeBytes = %d, want 2097152", cfg.MaxKeyframeBytes)
		}
		if cfg.KeyframeWriteTimeout != 2*time.Second {
			t.Errorf("KeyframeWriteTimeout = %v, want 2s", cfg.KeyframeWriteTimeout)
		}
		if cfg.MaxBroadcasts != 10 {
			t.Errorf("MaxBroadcasts = %d, want 10", cfg.MaxBroadcasts)
		}
		if cfg.MaxTotalSubscribers != 100 {
			t.Errorf("MaxTotalSubscribers = %d, want 100", cfg.MaxTotalSubscribers)
		}
		if cfg.PublishSecret != "supersecret" {
			t.Errorf("PublishSecret = %q, want supersecret", cfg.PublishSecret)
		}
		if cfg.ConnRateLimit != 5.5 {
			t.Errorf("ConnRateLimit = %f, want 5.5", cfg.ConnRateLimit)
		}
		if cfg.ConnBurstLimit != 20 {
			t.Errorf("ConnBurstLimit = %d, want 20", cfg.ConnBurstLimit)
		}
		// 10mbps = 10 * 1,000,000 / 8 = 1,250,000 bytes/sec
		if cfg.MaxBandwidthBytes != 1250000 {
			t.Errorf("MaxBandwidthBytes = %d, want 1250000", cfg.MaxBandwidthBytes)
		}
	})

	t.Run("invalid max-broadcasts", func(t *testing.T) {
		if _, err := ParseFlags([]string{"-max-broadcasts", "0"}, noEnv); err == nil {
			t.Error("expected error for max-broadcasts 0, got nil")
		}
		if _, err := ParseFlags([]string{"-max-broadcasts", "-1"}, noEnv); err == nil {
			t.Error("expected error for max-broadcasts -1, got nil")
		}
	})

	t.Run("invalid max-total-subscribers", func(t *testing.T) {
		if _, err := ParseFlags([]string{"-max-total-subscribers", "0"}, noEnv); err == nil {
			t.Error("expected error for max-total-subscribers 0, got nil")
		}
	})

	t.Run("invalid conn-rate-limit", func(t *testing.T) {
		if _, err := ParseFlags([]string{"-conn-rate-limit", "-0.1"}, noEnv); err == nil {
			t.Error("expected error for conn-rate-limit -0.1, got nil")
		}
	})

	t.Run("invalid conn-burst-limit", func(t *testing.T) {
		if _, err := ParseFlags([]string{"-conn-burst-limit", "0"}, noEnv); err == nil {
			t.Error("expected error for conn-burst-limit 0, got nil")
		}
	})

	t.Run("invalid max-keyframe-bytes", func(t *testing.T) {
		if _, err := ParseFlags([]string{"-max-keyframe-bytes", "0"}, noEnv); err == nil {
			t.Error("expected error for max-keyframe-bytes 0, got nil")
		}
		if _, err := ParseFlags([]string{"-max-keyframe-bytes", "abc"}, noEnv); err == nil {
			t.Error("expected error for non-integer max-keyframe-bytes, got nil")
		}
	})

	t.Run("invalid keyframe-write-timeout", func(t *testing.T) {
		if _, err := ParseFlags([]string{"-keyframe-write-timeout", "0"}, noEnv); err == nil {
			t.Error("expected error for keyframe-write-timeout 0, got nil")
		}
		if _, err := ParseFlags([]string{"-keyframe-write-timeout", "nope"}, noEnv); err == nil {
			t.Error("expected error for invalid keyframe-write-timeout, got nil")
		}
	})

	t.Run("invalid max-bandwidth", func(t *testing.T) {
		if _, err := ParseFlags([]string{"-max-bandwidth", "-5mbps"}, noEnv); err == nil {
			t.Error("expected error for negative bandwidth, got nil")
		}
		if _, err := ParseFlags([]string{"-max-bandwidth", "abc"}, noEnv); err == nil {
			t.Error("expected error for invalid bandwidth unit, got nil")
		}
	})
}

// R17 W1: the shared QUIC stateless reset key — empty disables, anything
// else must be exactly 32 bytes of hex (docs/22 Decision 3).
func TestStatelessResetKey(t *testing.T) {
	key64 := "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

	cfg, err := ParseFlags([]string{"-stateless-reset-key", key64}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if len(cfg.StatelessResetKey) != 32 || cfg.StatelessResetKey[1] != 0x01 {
		t.Errorf("StatelessResetKey = %x, want decoded 32 bytes", cfg.StatelessResetKey)
	}

	cfg, err = ParseFlags(nil, envMap(map[string]string{"GAWK_STATELESS_RESET_KEY": key64}))
	if err != nil {
		t.Fatalf("ParseFlags env: %v", err)
	}
	if len(cfg.StatelessResetKey) != 32 {
		t.Errorf("env StatelessResetKey = %x, want 32 bytes", cfg.StatelessResetKey)
	}

	cfg, err = ParseFlags(nil, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags default: %v", err)
	}
	if cfg.StatelessResetKey != nil {
		t.Errorf("default StatelessResetKey = %x, want nil (disabled)", cfg.StatelessResetKey)
	}

	for _, bad := range []string{"zz", "0102", key64 + "00"} {
		if _, err := ParseFlags([]string{"-stateless-reset-key", bad}, noEnv); err == nil {
			t.Errorf("ParseFlags accepted invalid stateless-reset-key %q", bad)
		}
	}
}

// R17 W3: -cluster-mode (default off ⇒ single-pod behavior byte-identical).
func TestClusterModeFlag(t *testing.T) {
	cfg, err := ParseFlags(nil, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.ClusterMode {
		t.Error("ClusterMode default = true, want false")
	}
	clusterArgs := []string{"-internal-psk", "fleet-secret", "-internal-server-name", "relay.example.com"}
	cfg, err = ParseFlags(append([]string{"-cluster-mode"}, clusterArgs...), noEnv)
	if err != nil {
		t.Fatalf("ParseFlags flag: %v", err)
	}
	if !cfg.ClusterMode || cfg.InternalPSK != "fleet-secret" || cfg.InternalServerName != "relay.example.com" {
		t.Errorf("cluster flags not applied: %+v", cfg)
	}
	cfg, err = ParseFlags(clusterArgs, envMap(map[string]string{"GAWK_CLUSTER_MODE": "true"}))
	if err != nil {
		t.Fatalf("ParseFlags env: %v", err)
	}
	if !cfg.ClusterMode {
		t.Error("GAWK_CLUSTER_MODE=true not applied")
	}

	// Cluster mode without the internal PSK / server name is a startup
	// error, not a silently insecure fleet (W4, docs/22 Decision 9).
	if _, err := ParseFlags([]string{"-cluster-mode"}, noEnv); err == nil {
		t.Error("cluster-mode without internal-psk/server-name accepted")
	}
	if _, err := ParseFlags([]string{"-cluster-mode", "-internal-psk", "x"}, noEnv); err == nil {
		t.Error("cluster-mode without internal-server-name accepted")
	}
}

// R28 TM1: the fleet telemetry key. Its presence IS the feature switch
// (docs/33 D12) — absent, the relay mints no session tokens and sends no
// hello, so every client collects nothing.
func TestTelemetryKey(t *testing.T) {
	key64 := "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a"

	cfg, err := ParseFlags([]string{"-telemetry-key", key64}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if len(cfg.TelemetryKey) != 32 || cfg.TelemetryKey[0] != 0x5a {
		t.Errorf("TelemetryKey = %x, want decoded 32 bytes", cfg.TelemetryKey)
	}

	cfg, err = ParseFlags(nil, envMap(map[string]string{"GAWK_TELEMETRY_KEY": key64}))
	if err != nil {
		t.Fatalf("ParseFlags env: %v", err)
	}
	if len(cfg.TelemetryKey) != 32 {
		t.Errorf("env TelemetryKey = %x, want 32 bytes", cfg.TelemetryKey)
	}

	cfg, err = ParseFlags(nil, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags default: %v", err)
	}
	if cfg.TelemetryKey != nil {
		t.Errorf("default TelemetryKey = %x, want nil (telemetry disabled)", cfg.TelemetryKey)
	}

	// A short key is a misconfiguration, not a weaker mode.
	for _, bad := range []string{"zz", "0102", key64 + "00"} {
		if _, err := ParseFlags([]string{"-telemetry-key", bad}, noEnv); err == nil {
			t.Errorf("ParseFlags accepted invalid telemetry-key %q", bad)
		}
	}
}

// The reporting cadence the relay asks clients to use. Bounded because it
// rides a uint16 of milliseconds and a client cannot report faster than its
// own stats tick.
func TestTelemetryReportInterval(t *testing.T) {
	cfg, err := ParseFlags([]string{"-telemetry-report-interval", "5s"}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.TelemetryReportInterval != 5*time.Second {
		t.Errorf("TelemetryReportInterval = %v, want 5s", cfg.TelemetryReportInterval)
	}

	cfg, err = ParseFlags(nil, envMap(map[string]string{"GAWK_TELEMETRY_REPORT_INTERVAL": "10s"}))
	if err != nil {
		t.Fatalf("ParseFlags env: %v", err)
	}
	if cfg.TelemetryReportInterval != 10*time.Second {
		t.Errorf("env TelemetryReportInterval = %v, want 10s", cfg.TelemetryReportInterval)
	}

	for _, bad := range []string{"nonsense", "100ms", "5m", "0s", "-2s"} {
		if _, err := ParseFlags([]string{"-telemetry-report-interval", bad}, noEnv); err == nil {
			t.Errorf("ParseFlags accepted out-of-range telemetry-report-interval %q", bad)
		}
	}
}

// R39 AP2 (docs/42 §4.3, §9): -moderation-source parses all three forms,
// honours the env fallback and the flag-over-env precedence, and rejects
// anything else at startup rather than silently enforcing nothing.
func TestModerationSource(t *testing.T) {
	valid := []struct {
		args []string
		env  map[string]string
		want string
	}{
		{nil, nil, "off"},
		{[]string{"-moderation-source", "off"}, nil, "off"},
		{[]string{"-moderation-source", "k8s"}, nil, "k8s"},
		{[]string{"-moderation-source", "file:/etc/gawk/bans.json"}, nil, "file:/etc/gawk/bans.json"},
		// Env fallback.
		{nil, map[string]string{"GAWK_MODERATION_SOURCE": "k8s"}, "k8s"},
		{nil, map[string]string{"GAWK_MODERATION_SOURCE": "file:/tmp/bans.json"}, "file:/tmp/bans.json"},
		// Flag wins over env.
		{[]string{"-moderation-source", "off"}, map[string]string{"GAWK_MODERATION_SOURCE": "k8s"}, "off"},
		// Surrounding whitespace is trimmed, not rejected.
		{[]string{"-moderation-source", "  k8s  "}, nil, "k8s"},
	}
	for _, tt := range valid {
		getenv := noEnv
		if tt.env != nil {
			getenv = envMap(tt.env)
		}
		cfg, err := ParseFlags(tt.args, getenv)
		if err != nil {
			t.Errorf("ParseFlags(%v, %v): %v", tt.args, tt.env, err)
			continue
		}
		if cfg.ModerationSource != tt.want {
			t.Errorf("ParseFlags(%v, %v).ModerationSource = %q, want %q",
				tt.args, tt.env, cfg.ModerationSource, tt.want)
		}
	}

	invalid := []string{
		"postgres",    // not a known kind
		"file",        // missing the colon and the path
		"file:",       // missing the path
		"file:   ",    // whitespace-only path
		"k8s:default", // k8s takes no argument
		"off:",
	}
	for _, v := range invalid {
		if _, err := ParseFlags([]string{"-moderation-source", v}, noEnv); err == nil {
			t.Errorf("ParseFlags(-moderation-source %q) succeeded, want an error", v)
		}
	}
}

// R39 AP3 (docs/42 §4.3 table, §9): the admin-API knobs parse from flag and
// env with flag-over-env precedence, carry working defaults for the
// authorization policy, and reject the two shapes that fail SILENTLY.
// R42 (docs/44 §4.10): every room knob parses from flag and env, flag wins,
// -rooms defaults off, and each limit refuses a non-positive value.
func TestRoomKnobs(t *testing.T) {
	cfg, err := ParseFlags([]string{
		"-rooms",
		"-room-empty-grace", "90s",
		"-max-rooms", "3",
		"-max-room-broadcasts", "2",
		"-max-room-participants", "7",
		"-room-create-secret", "invite",
		"-rooms-file", "/etc/gawk/rooms.json",
	}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if !cfg.Rooms || cfg.RoomEmptyGrace != 90*time.Second || cfg.MaxRooms != 3 || cfg.MaxRoomBroadcasts != 2 ||
		cfg.MaxRoomParticipants != 7 || cfg.RoomCreateSecret != "invite" || cfg.RoomsFile != "/etc/gawk/rooms.json" {
		t.Errorf("flags not carried through: %+v", cfg)
	}
	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_ROOMS":                 "true",
		"GAWK_ROOM_EMPTY_GRACE":      "45s",
		"GAWK_MAX_ROOMS":             "4",
		"GAWK_MAX_ROOM_BROADCASTS":   "3",
		"GAWK_MAX_ROOM_PARTICIPANTS": "8",
		"GAWK_ROOM_CREATE_SECRET":    "env-invite",
		"GAWK_ROOMS_FILE":            "/env/rooms.json",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(env): %v", err)
	}
	if !cfg.Rooms || cfg.RoomEmptyGrace != 45*time.Second || cfg.MaxRooms != 4 || cfg.MaxRoomBroadcasts != 3 ||
		cfg.MaxRoomParticipants != 8 || cfg.RoomCreateSecret != "env-invite" || cfg.RoomsFile != "/env/rooms.json" {
		t.Errorf("env fallback not honoured: %+v", cfg)
	}
	cfg, err = ParseFlags([]string{"-max-rooms", "9"}, envMap(map[string]string{"GAWK_MAX_ROOMS": "4"}))
	if err != nil || cfg.MaxRooms != 9 {
		t.Errorf("flag over env: %d, %v", cfg.MaxRooms, err)
	}
	if cfg.Rooms {
		t.Error("-rooms must default off (docs/44 D17)")
	}
	for _, bad := range [][]string{
		{"-room-empty-grace", "0s"}, {"-room-empty-grace", "soon"},
		{"-max-rooms", "0"}, {"-max-room-broadcasts", "-1"}, {"-max-room-participants", "x"},
	} {
		if _, err := ParseFlags(bad, noEnv); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
}

func TestAdminAPIKnobs(t *testing.T) {
	cfg, err := ParseFlags([]string{
		"-admin-api-token", "tok",
		"-admin-oidc-issuer", "https://idp.example/realms/gawk",
		"-admin-oidc-audience", "gawk-admin",
		"-admin-oidc-roles-claim", "realm_access.roles",
		"-admin-oidc-role", "moderator",
	}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.AdminAPIToken != "tok" || cfg.AdminOIDCIssuer != "https://idp.example/realms/gawk" ||
		cfg.AdminOIDCAudience != "gawk-admin" || cfg.AdminOIDCRolesClaim != "realm_access.roles" ||
		cfg.AdminOIDCRole != "moderator" {
		t.Errorf("flags not carried through: %+v", cfg)
	}

	// Env fallback for every one of them.
	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_ADMIN_API_TOKEN":        "env-tok",
		"GAWK_ADMIN_OIDC_ISSUER":      "https://idp.example/env",
		"GAWK_ADMIN_OIDC_AUDIENCE":    "env-aud",
		"GAWK_ADMIN_OIDC_ROLES_CLAIM": "groups",
		"GAWK_ADMIN_OIDC_ROLE":        "env-role",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(env): %v", err)
	}
	if cfg.AdminAPIToken != "env-tok" || cfg.AdminOIDCIssuer != "https://idp.example/env" ||
		cfg.AdminOIDCAudience != "env-aud" || cfg.AdminOIDCRolesClaim != "groups" ||
		cfg.AdminOIDCRole != "env-role" {
		t.Errorf("env fallback not honoured: %+v", cfg)
	}

	// Flag wins over env.
	cfg, err = ParseFlags([]string{"-admin-api-token", "flag-tok"},
		envMap(map[string]string{"GAWK_ADMIN_API_TOKEN": "env-tok"}))
	if err != nil {
		t.Fatalf("ParseFlags(flag over env): %v", err)
	}
	if cfg.AdminAPIToken != "flag-tok" {
		t.Errorf("AdminAPIToken = %q, want the flag to win", cfg.AdminAPIToken)
	}

	// A token alone needs no OIDC configuration at all — that is the machine
	// path gawk-admin uses.
	if _, err := ParseFlags([]string{"-admin-api-token", "tok"}, noEnv); err != nil {
		t.Errorf("a token-only admin API was rejected: %v", err)
	}

	// The two silent failures. A half-configured pair would either accept
	// tokens minted for ANY client of the IdP (issuer without audience) or do
	// nothing at all (audience without issuer); a blanked role policy would
	// leave authentication on and AUTHORIZATION off.
	for _, tc := range []struct {
		name string
		args []string
	}{
		{"issuer without audience", []string{"-admin-oidc-issuer", "https://idp.example"}},
		{"audience without issuer", []string{"-admin-oidc-audience", "gawk-admin"}},
		{"blanked roles claim", []string{
			"-admin-oidc-issuer", "https://idp.example", "-admin-oidc-audience", "a",
			"-admin-oidc-roles-claim", "  "}},
		{"blanked role", []string{
			"-admin-oidc-issuer", "https://idp.example", "-admin-oidc-audience", "a",
			"-admin-oidc-role", ""}},
	} {
		if _, err := ParseFlags(tc.args, noEnv); err == nil {
			t.Errorf("ParseFlags accepted %s", tc.name)
		}
	}
}

// R40 (docs/71 D1, D13): both screening knobs reach the Config from a flag and
// from GAWK_*, default off, and the token can never be the admin token.
func TestScreeningKnobs(t *testing.T) {
	cfg, err := ParseFlags(nil, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.ScreeningToken != "" || cfg.ScreeningNotice {
		t.Fatalf("defaults: token %q notice %v, want both off", cfg.ScreeningToken, cfg.ScreeningNotice)
	}

	cfg, err = ParseFlags([]string{"-screening-token", " scr ", "-screening-notice"}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	// Trimmed like the admin token: the route trims what is presented.
	if cfg.ScreeningToken != "scr" || !cfg.ScreeningNotice {
		t.Errorf("flags not carried through: token %q notice %v", cfg.ScreeningToken, cfg.ScreeningNotice)
	}

	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_SCREENING_TOKEN":  "env-scr",
		"GAWK_SCREENING_NOTICE": "true",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(env): %v", err)
	}
	if cfg.ScreeningToken != "env-scr" || !cfg.ScreeningNotice {
		t.Errorf("env fallback not honoured: token %q notice %v", cfg.ScreeningToken, cfg.ScreeningNotice)
	}
	// An explicit false in the env turns it off, and a flag beats the env.
	cfg, err = ParseFlags([]string{"-screening-token", "flag-scr"}, envMap(map[string]string{
		"GAWK_SCREENING_TOKEN":  "env-scr",
		"GAWK_SCREENING_NOTICE": "false",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(flag over env): %v", err)
	}
	if cfg.ScreeningToken != "flag-scr" || cfg.ScreeningNotice {
		t.Errorf("flag over env: token %q notice %v", cfg.ScreeningToken, cfg.ScreeningNotice)
	}

	// One token for both routes is refused, whitespace or not.
	for _, args := range [][]string{
		{"-admin-api-token", "same", "-screening-token", "same"},
		{"-admin-api-token", "same", "-screening-token", " same "},
	} {
		if _, err := ParseFlags(args, noEnv); err == nil {
			t.Errorf("ParseFlags accepted %v: the sampler would read publisher IPs", args)
		}
	}
}

// WHITESPACE IS EMPTY, to the pair check as well as to the Config. The check
// used to run on the raw flag values while the literal stored trimmed ones, so
// a stray space or newline out of a templated secret — the usual way a k8s
// Secret arrives with one — looked set to the check and arrived empty in the
// Config. The result was not a refusal but SILENCE: no verifier, no static
// token, Configured() false, and /internal/admin/* never registered at all.
// A mystery 404 is the one outcome this validation exists to prevent.
func TestAdminOIDCWhitespaceIsRefusedNotSilentlyDropped(t *testing.T) {
	for _, tc := range []struct {
		name string
		env  map[string]string
	}{
		{"whitespace issuer, real audience", map[string]string{
			"GAWK_ADMIN_OIDC_ISSUER":   " ",
			"GAWK_ADMIN_OIDC_AUDIENCE": "gawk-admin",
		}},
		{"newline issuer, real audience", map[string]string{
			"GAWK_ADMIN_OIDC_ISSUER":   "\n",
			"GAWK_ADMIN_OIDC_AUDIENCE": "gawk-admin",
		}},
		{"real issuer, whitespace audience", map[string]string{
			"GAWK_ADMIN_OIDC_ISSUER":   "https://idp.example/realms/gawk",
			"GAWK_ADMIN_OIDC_AUDIENCE": "  ",
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg, err := ParseFlags(nil, envMap(tc.env))
			if err == nil {
				t.Fatalf("ParseFlags accepted a half-configured pair and produced issuer=%q audience=%q — "+
					"the admin API would be dark with no explanation",
					cfg.AdminOIDCIssuer, cfg.AdminOIDCAudience)
			}
		})
	}

	// The same reading, applied consistently: a whitespace-only static token
	// is not a credential either. authorize() trims the PRESENTED credential
	// before comparing, so an untrimmed configured one could never be matched
	// by anybody — it would register the routes and then refuse every caller.
	cfg, err := ParseFlags([]string{"-admin-api-token", "  "}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.AdminAPIToken != "" {
		t.Errorf("AdminAPIToken = %q, want empty: a token nothing can present is not a token", cfg.AdminAPIToken)
	}

	// And trimming must not eat a legitimate value's interior.
	cfg, err = ParseFlags([]string{"-admin-api-token", "  tok en  "}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.AdminAPIToken != "tok en" {
		t.Errorf("AdminAPIToken = %q, want %q", cfg.AdminAPIToken, "tok en")
	}
}

// R73 (docs/75 D2, D10): both uplink knobs parse from the env and the flag
// wins; a malformed bitrate is a startup error, not a silent default.
func TestUplinkKnobs(t *testing.T) {
	cfg, err := ParseFlags(nil, envMap(map[string]string{
		"GAWK_UPLINK_CARRIERS":    "false",
		"GAWK_UPLINK_MAX_BITRATE": "80mbps",
	}))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.UplinkCarriers || cfg.UplinkMaxBitrateBytes != 10_000_000 {
		t.Errorf("env: UplinkCarriers=%v UplinkMaxBitrateBytes=%d, want false / 10000000", cfg.UplinkCarriers, cfg.UplinkMaxBitrateBytes)
	}

	cfg, err = ParseFlags([]string{"-uplink-carriers=true", "-uplink-max-bitrate", "0"},
		envMap(map[string]string{"GAWK_UPLINK_CARRIERS": "false", "GAWK_UPLINK_MAX_BITRATE": "80mbps"}))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if !cfg.UplinkCarriers || cfg.UplinkMaxBitrateBytes != 0 {
		t.Errorf("flags: UplinkCarriers=%v UplinkMaxBitrateBytes=%d, want true / 0", cfg.UplinkCarriers, cfg.UplinkMaxBitrateBytes)
	}

	if _, err := ParseFlags([]string{"-uplink-max-bitrate", "fast"}, noEnv); err == nil {
		t.Error("-uplink-max-bitrate=fast accepted, want an error")
	}
}

// R87 (docs/91 D8): -striped-dvr parses from the env and the flag wins.
func TestStripedDVRKnob(t *testing.T) {
	cfg, err := ParseFlags(nil, envMap(map[string]string{"GAWK_STRIPED_DVR": "false"}))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.StripedDVR {
		t.Error("env GAWK_STRIPED_DVR=false: StripedDVR = true")
	}
	cfg, err = ParseFlags([]string{"-striped-dvr=true"}, envMap(map[string]string{"GAWK_STRIPED_DVR": "false"}))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if !cfg.StripedDVR {
		t.Error("flag -striped-dvr=true over env false: StripedDVR = false")
	}
}

// R74 (docs/76): the home-side PoP knobs parse from the env, the flag wins,
// -pops needs a Pop source (cluster mode or a file) and every timing must be
// positive.
func TestPopKnobs(t *testing.T) {
	cfg, err := ParseFlags(nil, envMap(map[string]string{
		"GAWK_POPS":               "true",
		"GAWK_POPS_FILE":          "/etc/gawk/pops.yaml",
		"GAWK_POP_UPLINK_LINGER":  "45s",
		"GAWK_POP_OFFER_DEFER":    "3s",
		"GAWK_POP_DEMAND_TIMEOUT": "7s",
	}))
	if err != nil {
		t.Fatalf("ParseFlags env: %v", err)
	}
	if !cfg.Pops || cfg.PopsFile != "/etc/gawk/pops.yaml" || cfg.PopUplinkLinger != 45*time.Second ||
		cfg.PopOfferDefer != 3*time.Second || cfg.PopDemandTimeout != 7*time.Second {
		t.Errorf("env not applied: %+v", cfg)
	}

	cfg, err = ParseFlags([]string{"-pops-file", "/p.json", "-pop-uplink-linger", "1m",
		"-pop-offer-defer", "500ms", "-pop-demand-timeout", "2s"},
		envMap(map[string]string{"GAWK_POPS": "true", "GAWK_POPS_FILE": "/etc/gawk/pops.yaml",
			"GAWK_POP_UPLINK_LINGER": "45s", "GAWK_POP_OFFER_DEFER": "3s", "GAWK_POP_DEMAND_TIMEOUT": "7s"}))
	if err != nil {
		t.Fatalf("ParseFlags flags: %v", err)
	}
	if cfg.PopsFile != "/p.json" || cfg.PopUplinkLinger != time.Minute ||
		cfg.PopOfferDefer != 500*time.Millisecond || cfg.PopDemandTimeout != 2*time.Second {
		t.Errorf("flags did not win: %+v", cfg)
	}

	// -pops with cluster mode is enough; no file required.
	cluster := []string{"-cluster-mode", "-internal-psk", "x", "-internal-server-name", "relay.example.com"}
	if _, err := ParseFlags(append([]string{"-pops"}, cluster...), noEnv); err != nil {
		t.Errorf("-pops with -cluster-mode refused: %v", err)
	}
	// -pops with neither cluster mode nor a file is a startup error.
	if _, err := ParseFlags([]string{"-pops"}, noEnv); err == nil {
		t.Error("-pops without -cluster-mode or -pops-file accepted")
	}
	for _, bad := range [][]string{
		{"-pop-uplink-linger", "0s"}, {"-pop-uplink-linger", "-1s"}, {"-pop-uplink-linger", "soon"},
		{"-pop-offer-defer", "0s"}, {"-pop-offer-defer", "x"},
		{"-pop-demand-timeout", "0s"}, {"-pop-demand-timeout", "-5s"},
	} {
		if _, err := ParseFlags(bad, noEnv); err == nil {
			t.Errorf("%v accepted, want an error", bad)
		}
	}
}

// R33 (docs/83 D4, D12): -publish-proxy-token reaches the Config from the
// flag and the env, trimmed, and refuses to start without an explicit
// -resume-token-key or when it equals the broadcaster-held publish secret.
func TestPublishProxyToken(t *testing.T) {
	key64 := "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

	cfg, err := ParseFlags(nil, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.PublishProxyToken != "" {
		t.Fatalf("default PublishProxyToken = %q, want empty (no proxy trusted)", cfg.PublishProxyToken)
	}

	cfg, err = ParseFlags([]string{"-publish-proxy-token", " gw-token\n", "-resume-token-key", key64}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.PublishProxyToken != "gw-token" {
		t.Errorf("flag PublishProxyToken = %q, want gw-token (trimmed)", cfg.PublishProxyToken)
	}

	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_PUBLISH_PROXY_TOKEN": "env-gw",
		"GAWK_RESUME_TOKEN_KEY":    key64,
	}))
	if err != nil {
		t.Fatalf("ParseFlags(env): %v", err)
	}
	if cfg.PublishProxyToken != "env-gw" {
		t.Errorf("env PublishProxyToken = %q, want env-gw", cfg.PublishProxyToken)
	}

	// D12: the start refusal, with a derived key (publish secret set) and
	// with the per-process random one alike.
	for _, args := range [][]string{
		{"-publish-proxy-token", "gw"},
		{"-publish-proxy-token", "gw", "-publish-secret", "s"},
	} {
		_, err := ParseFlags(args, noEnv)
		if err == nil || !strings.Contains(err.Error(), "resume-token-key") {
			t.Errorf("ParseFlags(%v) = %v, want the D12 refusal naming -resume-token-key", args, err)
		}
	}
	if _, err := ParseFlags([]string{"-publish-proxy-token", "same", "-publish-secret", "same", "-resume-token-key", key64}, noEnv); err == nil {
		t.Error("ParseFlags accepted a publish-proxy-token equal to the publish secret")
	}
	if err := ValidatePublishProxy(Config{PublishProxyToken: "gw", ResumeTokenKey: []byte(key64)}); err != nil {
		t.Errorf("ValidatePublishProxy with an explicit key = %v, want nil", err)
	}
	if err := ValidatePublishProxy(Config{}); err != nil {
		t.Errorf("ValidatePublishProxy with no proxy = %v, want nil", err)
	}
}

// R89 (docs/93 D8): the three camera knobs parse from flag and env, default
// off, and refuse what the relay cannot run: a per-room cap the roster's
// one-byte count cannot carry, cameras without rooms, and cameras in cluster
// mode with no key every pod can derive the ticket key from.
func TestCameraKnobs(t *testing.T) {
	cfg, err := ParseFlags([]string{"-rooms", "-room-cameras", "-max-room-cameras", "12", "-camera-max-bandwidth", "3mbps"}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if !cfg.RoomCameras || cfg.MaxRoomCameras != 12 || cfg.CameraMaxBandwidthBytes != 3_000_000/8 {
		t.Errorf("flags not carried through: %+v", cfg)
	}
	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_ROOMS": "true", "GAWK_ROOM_CAMERAS": "true", "GAWK_MAX_ROOM_CAMERAS": "255", "GAWK_CAMERA_MAX_BANDWIDTH": "0",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(env): %v", err)
	}
	if !cfg.RoomCameras || cfg.MaxRoomCameras != 255 || cfg.CameraMaxBandwidthBytes != 0 {
		t.Errorf("env fallback not honoured: %+v", cfg)
	}
	if cfg, err = ParseFlags([]string{"-rooms"}, noEnv); err != nil || cfg.RoomCameras {
		t.Errorf("cameras are not off by default: %+v, %v", cfg.RoomCameras, err)
	}
	for _, tc := range []struct {
		name string
		args []string
		want string
	}{
		{"a cap the roster cannot carry", []string{"-rooms", "-room-cameras", "-max-room-cameras", "256"}, "max-room-cameras"},
		{"a zero cap", []string{"-max-room-cameras", "0"}, "max-room-cameras"},
		{"a bad bandwidth", []string{"-camera-max-bandwidth", "fast"}, "camera-max-bandwidth"},
		{"cameras without rooms", []string{"-room-cameras"}, "require -rooms"},
		{"cluster mode without a shared key", []string{"-rooms", "-room-cameras", "-cluster-mode", "-internal-psk", "p", "-internal-server-name", "relay"}, "resume-token-key"},
	} {
		if _, err := ParseFlags(tc.args, noEnv); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want one naming %q", tc.name, err, tc.want)
		}
	}
	// Cluster mode needs an explicit -resume-token-key: the publish secret
	// is handed to every broadcaster, so a camera key derived from it would
	// let any of them forge a view ticket the pods that are not the home
	// accept (docs/93 D7). A single pod uses a per-process key instead.
	cluster := []string{"-rooms", "-room-cameras", "-cluster-mode", "-internal-psk", "p", "-internal-server-name", "relay"}
	if _, err := ParseFlags(append(cluster, "-publish-secret", "s3cret"), noEnv); err == nil || !strings.Contains(err.Error(), "resume-token-key") {
		t.Errorf("cluster cameras with only a publish secret: err = %v, want one naming -resume-token-key", err)
	}
	if _, err := ParseFlags(append(cluster, "-resume-token-key", strings.Repeat("ab", 32)), noEnv); err != nil {
		t.Errorf("cluster cameras with an explicit key: %v", err)
	}
	for _, single := range [][]string{{}, {"-publish-secret", "s3cret"}} {
		if _, err := ParseFlags(append([]string{"-rooms", "-room-cameras"}, single...), noEnv); err != nil {
			t.Errorf("single-pod cameras %v: %v", single, err)
		}
	}
}

// R91 CL9 (docs/95 §5.9): the two peek caps parse from flag and env, default
// to 50 a room and 8 an address, 0 means "no cap" for the address only, and
// a value that is no count is a startup error with rooms on or off.
func TestPeekKnobs(t *testing.T) {
	cfg, err := ParseFlags([]string{"-rooms", "-room-max-peeks", "7", "-room-max-peeks-per-ip", "3"}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.RoomMaxPeeks != 7 || cfg.RoomMaxPeeksPerIP != 3 {
		t.Errorf("flags not carried through: %d a room, %d an address", cfg.RoomMaxPeeks, cfg.RoomMaxPeeksPerIP)
	}
	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_ROOMS": "true", "GAWK_ROOM_MAX_PEEKS": "9", "GAWK_ROOM_MAX_PEEKS_PER_IP": "0",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(env): %v", err)
	}
	if cfg.RoomMaxPeeks != 9 || cfg.RoomMaxPeeksPerIP != 0 {
		t.Errorf("env fallback not honoured: %d a room, %d an address", cfg.RoomMaxPeeks, cfg.RoomMaxPeeksPerIP)
	}
	if cfg, err = ParseFlags(nil, noEnv); err != nil || cfg.RoomMaxPeeks != 50 || cfg.RoomMaxPeeksPerIP != 8 {
		t.Errorf("defaults: %d a room, %d an address, err=%v; want 50, 8", cfg.RoomMaxPeeks, cfg.RoomMaxPeeksPerIP, err)
	}
	for _, tc := range []struct {
		name string
		args []string
		want string
	}{
		{"no peeks at all", []string{"-room-max-peeks", "0"}, "room-max-peeks"},
		{"a negative room cap", []string{"-room-max-peeks", "-1"}, "room-max-peeks"},
		{"a room cap that is not a number", []string{"-room-max-peeks", "few"}, "room-max-peeks"},
		{"a negative address cap", []string{"-room-max-peeks-per-ip", "-1"}, "room-max-peeks-per-ip"},
		{"an address cap that is not a number", []string{"-room-max-peeks-per-ip", "few"}, "room-max-peeks-per-ip"},
	} {
		if _, err := ParseFlags(tc.args, noEnv); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want one naming %q", tc.name, err, tc.want)
		}
	}
}

// R91 (docs/95 §5.1): the two call knobs parse from flag and env, calls
// default off with the cap at 2, 0 is "no cap", and the relay refuses to
// start with calls it cannot run: without rooms, or without cameras (a call
// is a room with cameras, D1).
func TestCallKnobs(t *testing.T) {
	cfg, err := ParseFlags([]string{"-rooms", "-room-cameras", "-room-calls", "-max-calls-per-ip", "5"}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if !cfg.RoomCalls || cfg.MaxCallsPerIP != 5 {
		t.Errorf("flags not carried through: calls=%v max=%d", cfg.RoomCalls, cfg.MaxCallsPerIP)
	}
	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_ROOMS": "true", "GAWK_ROOM_CAMERAS": "true", "GAWK_ROOM_CALLS": "true", "GAWK_MAX_CALLS_PER_IP": "0",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(env): %v", err)
	}
	if !cfg.RoomCalls || cfg.MaxCallsPerIP != 0 {
		t.Errorf("env fallback not honoured: calls=%v max=%d", cfg.RoomCalls, cfg.MaxCallsPerIP)
	}
	if cfg, err = ParseFlags([]string{"-rooms", "-room-cameras"}, noEnv); err != nil || cfg.RoomCalls || cfg.MaxCallsPerIP != 2 {
		t.Errorf("defaults: calls=%v max=%d err=%v, want off, 2", cfg.RoomCalls, cfg.MaxCallsPerIP, err)
	}
	for _, tc := range []struct {
		name string
		args []string
		want string
	}{
		{"calls without rooms", []string{"-room-calls"}, "require -rooms"},
		{"calls without rooms, cameras asked", []string{"-room-calls", "-room-cameras"}, "require -rooms"},
		{"calls without cameras", []string{"-rooms", "-room-calls"}, "require -room-cameras"},
		{"a negative cap", []string{"-max-calls-per-ip", "-1"}, "max-calls-per-ip"},
		{"a cap that is not a number", []string{"-max-calls-per-ip", "few"}, "max-calls-per-ip"},
	} {
		if _, err := ParseFlags(tc.args, noEnv); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want one naming %q", tc.name, err, tc.want)
		}
	}
}

// R97 (docs/100 §5.8): the knock knobs parse from flag and env, default to
// 10 a room, 4 an address and ten minutes, the room cap is 1..32, 0 means
// "no cap" for the address only, and a bad value is a startup error.
func TestKnockKnobs(t *testing.T) {
	cfg, err := ParseFlags([]string{"-rooms", "-room-max-knocks", "7", "-room-max-knocks-per-ip", "3", "-room-knock-timeout", "90s"}, noEnv)
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.RoomMaxKnocks != 7 || cfg.RoomMaxKnocksPerIP != 3 || cfg.RoomKnockTimeout != 90*time.Second {
		t.Errorf("flags not carried through: %d, %d, %v", cfg.RoomMaxKnocks, cfg.RoomMaxKnocksPerIP, cfg.RoomKnockTimeout)
	}
	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_ROOMS": "true", "GAWK_ROOM_MAX_KNOCKS": "32", "GAWK_ROOM_MAX_KNOCKS_PER_IP": "0", "GAWK_ROOM_KNOCK_TIMEOUT": "2m",
	}))
	if err != nil {
		t.Fatalf("ParseFlags(env): %v", err)
	}
	if cfg.RoomMaxKnocks != 32 || cfg.RoomMaxKnocksPerIP != 0 || cfg.RoomKnockTimeout != 2*time.Minute {
		t.Errorf("env fallback not honoured: %d, %d, %v", cfg.RoomMaxKnocks, cfg.RoomMaxKnocksPerIP, cfg.RoomKnockTimeout)
	}
	if cfg, err = ParseFlags(nil, noEnv); err != nil || cfg.RoomMaxKnocks != 10 || cfg.RoomMaxKnocksPerIP != 4 || cfg.RoomKnockTimeout != 10*time.Minute {
		t.Errorf("defaults: %d, %d, %v, err=%v; want 10, 4, 10m", cfg.RoomMaxKnocks, cfg.RoomMaxKnocksPerIP, cfg.RoomKnockTimeout, err)
	}
	for _, tc := range []struct {
		name string
		args []string
		want string
	}{
		{"no knocks at all", []string{"-room-max-knocks", "0"}, "room-max-knocks"},
		{"more knocks than the wire carries", []string{"-room-max-knocks", "33"}, "room-max-knocks"},
		{"a room cap that is not a number", []string{"-room-max-knocks", "few"}, "room-max-knocks"},
		{"a negative address cap", []string{"-room-max-knocks-per-ip", "-1"}, "room-max-knocks-per-ip"},
		{"a zero timeout", []string{"-room-knock-timeout", "0s"}, "room-knock-timeout"},
		{"a timeout that is no duration", []string{"-room-knock-timeout", "soon"}, "room-knock-timeout"},
	} {
		if _, err := ParseFlags(tc.args, noEnv); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want one naming %q", tc.name, err, tc.want)
		}
	}
}

// R100 (docs/103 D1, D7): the report knobs parse from flags and GAWK_*
// envs, default off with D7's limits, and a terms URL that the wire would
// not carry is refused at startup rather than silently dropped.
func TestReportKnobs(t *testing.T) {
	cfg, err := ParseFlags(nil, noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Reports || cfg.TermsURL != "" || cfg.ReportRateSession != 5 || cfg.ReportRateIP != 20 {
		t.Fatalf("defaults = %v %q %d %d", cfg.Reports, cfg.TermsURL, cfg.ReportRateSession, cfg.ReportRateIP)
	}
	cfg, err = ParseFlags([]string{"-reports", "-terms-url", " https://gawk.ioio.fi/#/terms ",
		"-report-rate-session", "3", "-report-rate-ip", "7"}, noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Reports || cfg.TermsURL != "https://gawk.ioio.fi/#/terms" || cfg.ReportRateSession != 3 || cfg.ReportRateIP != 7 {
		t.Fatalf("flags = %+v", cfg)
	}
	cfg, err = ParseFlags(nil, envMap(map[string]string{
		"GAWK_REPORTS": "true", "GAWK_TERMS_URL": "https://example.com/terms",
		"GAWK_REPORT_RATE_SESSION": "4", "GAWK_REPORT_RATE_IP": "9",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Reports || cfg.TermsURL != "https://example.com/terms" || cfg.ReportRateSession != 4 || cfg.ReportRateIP != 9 {
		t.Fatalf("env = %+v", cfg)
	}
	for _, u := range []string{"http://example.com", "https://", "https://a b", "https://" + strings.Repeat("a", 200)} {
		if _, err := ParseFlags([]string{"-terms-url", u}, noEnv); err == nil {
			t.Errorf("terms-url %q accepted", u)
		}
	}
	for _, args := range [][]string{{"-report-rate-session", "0"}, {"-report-rate-ip", "0"}} {
		if _, err := ParseFlags(args, noEnv); err == nil {
			t.Errorf("%v accepted", args)
		}
	}
}
