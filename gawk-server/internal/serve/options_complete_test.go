package serve

import (
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
)

// The R2 lesson, enforced by construction rather than by a hand-kept
// expectation: fill EVERY config field with a non-zero value, map it, and
// require every field of the mapped options to have received something.
//
// The carry-all tests beside this one compare against a literal a person
// wrote, so a field nobody put in the literal is a field nothing checks:
// MaxKeyframeBytes, KeyframeWriteTimeout, the DVR bounds and ParityDefault
// could each be deleted from registryOptions with every test still green,
// and a NEW options field that was never mapped passes them too. Here an
// unmapped field fails by name unless it is listed below with its reason.

// fillNonZero sets every settable field under v to a non-zero value,
// recursing into structs. It reports the kinds it cannot fill, so a new
// field type is a test failure and not a silently skipped field.
func fillNonZero(t *testing.T, v reflect.Value, path string) {
	t.Helper()
	switch v.Kind() {
	case reflect.Bool:
		v.SetBool(true)
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		if v.Type() == reflect.TypeFor[time.Duration]() {
			v.SetInt(int64(7 * time.Second))
			return
		}
		v.SetInt(7)
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		v.SetUint(7)
	case reflect.Float32, reflect.Float64:
		v.SetFloat(1.5)
	case reflect.String:
		v.SetString("x-" + path)
	case reflect.Slice:
		el := reflect.New(v.Type().Elem()).Elem()
		fillNonZero(t, el, path+"[0]")
		v.Set(reflect.Append(reflect.MakeSlice(v.Type(), 0, 1), el))
	case reflect.Pointer:
		p := reflect.New(v.Type().Elem())
		fillNonZero(t, p.Elem(), path)
		v.Set(p)
	case reflect.Struct:
		for i := range v.NumField() {
			f := v.Field(i)
			if !f.CanSet() {
				continue // an unexported field of a foreign struct (net.IPNet has none; time.Time does)
			}
			fillNonZero(t, f, path+"."+v.Type().Field(i).Name)
		}
	case reflect.Map:
		v.Set(reflect.MakeMap(v.Type()))
	default:
		t.Fatalf("fillNonZero: %s has kind %s, which this test cannot fill; teach it", path, v.Kind())
	}
}

func filledConfig(t *testing.T) config.Config {
	t.Helper()
	var cfg config.Config
	fillNonZero(t, reflect.ValueOf(&cfg).Elem(), "Config")
	return cfg
}

// zeroFields lists the dotted paths of every zero-valued field under v.
func zeroFields(v reflect.Value, path string, out *[]string) {
	if v.Kind() == reflect.Struct && v.Type() != reflect.TypeFor[time.Time]() {
		for i := range v.NumField() {
			if !v.Type().Field(i).IsExported() {
				continue
			}
			zeroFields(v.Field(i), strings.TrimPrefix(path+"."+v.Type().Field(i).Name, "."), out)
		}
		return
	}
	if v.IsZero() {
		*out = append(*out, path)
	}
}

func checkMapped(t *testing.T, name string, opts any, notMapped map[string]string) {
	t.Helper()
	var zero []string
	zeroFields(reflect.ValueOf(opts), "", &zero)
	for _, f := range zero {
		if _, ok := notMapped[f]; !ok {
			t.Errorf("%s.%s is not mapped from the config: it is zero with every config field set. "+
				"Map it, or list it here with the reason it has no knob.", name, f)
		}
	}
	// A reason that no longer applies must go: an entry here is an
	// exemption from the rule, not a comment.
	for f := range notMapped {
		if !slices.Contains(zero, f) {
			t.Errorf("%s.%s is listed as not mapped but is: remove it from the list", name, f)
		}
	}
}

func TestRegistryOptionsMapEveryField(t *testing.T) {
	const run = "wiring: bound by hubHooks, not the config (TestHubHooksBindEveryHook)"
	const fixed = "no knob by design: the hub's default is the product's"
	checkMapped(t, "hub.Options", registryOptions(filledConfig(t)), map[string]string{
		"QueueDepth":               fixed,
		"StripeLegLease":           fixed,
		"StripeDrainLinger":        fixed,
		"UndeliverableAfter":       fixed,
		"DVRProgressTimeout":       fixed,
		"Hooks.OnPublisherClosed":  run,
		"Hooks.OnBroadcastExpired": run,
		"Hooks.OnPublisherStalled": run,
		"Hooks.OnOriginEnded":      run,
		"Hooks.OnEvent":            run,
		"Hooks.IDReserved":         run,
		"Hooks.PopOf":              run,
	})
}

func TestRoomOptionsMapEveryField(t *testing.T) {
	const run = "wiring: Run installs it, not the config"
	const fixed = "no knob by design: the registry's default is the product's"
	checkMapped(t, "roomsrv.Options", roomOptions(filledConfig(t)), map[string]string{
		"Broadcasts":      run,
		"Tokens":          run,
		"Obfuscate":       run,
		"Log":             run,
		"Now":             "test seam",
		"AfterFunc":       "test seam",
		"RefreshInterval": fixed,
		"Store":           run,
		"OnEvent":         run,
		"OnVoiceChanged":  run,
		"CameraConfirm":   run,
		"OnCameraEnd":     run,
		"OnCameraRevoked": run,
		"CallTelemetry":   run,
		"Reports":         run,
		// Ticket lifetimes and coalescing intervals are protocol constants
		// (docs/93 §5.2, docs/95 §5.9, docs/100 §5.8), not operator knobs.
		"Cameras.PublishTicketTTL": fixed,
		"Cameras.ViewTicketTTL":    fixed,
		"Cameras.PublisherGrace":   fixed,
		"Peeks.Coalesce":           fixed,
		"Peeks.MaxAge":             fixed,
		"Ask.Coalesce":             fixed,
		"Ask.AdvanceBackoff":       fixed,
		// The room lease's duration, which the store owns; the registry's
		// default restates it.
		"Ask.LeaseDuration": fixed,
	})
}

// R100 (docs/103 D7): the report limits reach the queue (the R2 rule).
func TestReportsOptionsMapEveryField(t *testing.T) {
	checkMapped(t, "reports.Options", reportsOptions(filledConfig(t)), map[string]string{
		"MaxRecords": "no knob by design: docs/103 D8's bound",
		"MaxAge":     "no knob by design: docs/103 D8's bound",
		"Now":        "test seam",
		"Metrics":    "wiring: Run installs it, not the config",
	})
}

// The same question from the other side: every config field has to be read
// by something outside the config package's own parsing. This test cannot
// know who reads a field, so it checks the cheap, mechanical half: the
// limits gauge set names every cap it claims to (a cap added to the config
// with no gauge is how an operator ends up alerting on a limit they cannot
// see), for every feature switched on.
func TestLimitsCoverEveryFeatureSwitch(t *testing.T) {
	l := limits(filledConfig(t))
	for _, name := range []string{
		"max_broadcasts", "max_subscribers", "max_total_subscribers", "max_bandwidth_bytes", "dvr_max_bytes",
		"max_rooms", "max_room_broadcasts", "max_room_participants", "conn_rate_limit", "conn_burst_limit",
		"voice_max_rooms", "voice_max_users_per_room", "max_room_cameras", "camera_max_bandwidth_bytes",
		"max_calls_per_ip", "room_max_peeks", "room_max_peeks_per_ip", "room_max_knocks", "room_max_knocks_per_ip",
		"room_knock_timeout_seconds", "report_rate_session", "report_rate_ip",
	} {
		v, ok := l[name]
		if !ok || v == 0 {
			t.Errorf("limits()[%q] = %v, %v with every knob set", name, v, ok)
		}
	}
	if len(l) != 22 {
		t.Errorf("limits() has %d series; this test names 22. A new one needs a line here: %s", len(l), fmt.Sprint(l))
	}
}
