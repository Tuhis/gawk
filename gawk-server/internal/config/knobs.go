package config

import (
	"errors"
	"flag"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// knobs binds flags to config fields. Each method registers one flag with
// its env fallback (flag > env > default) and what makes a value valid, so a
// knob is declared once instead of as a flag, a parse step and an
// assignment.
//
// Values other than booleans are registered as strings and converted once
// the command line has been read, so only the value that won is judged: a
// valid flag overrides an env value that would not parse.
type knobs struct {
	fs     *flag.FlagSet
	getenv func(string) string
	// convert holds the deferred conversions, in registration order.
	convert []func() error
	badEnv  []string
}

func newKnobs(name string, getenv func(string) string) *knobs {
	return &knobs{fs: flag.NewFlagSet(name, flag.ContinueOnError), getenv: getenv}
}

// envName is a flag's environment fallback: -max-rooms reads GAWK_MAX_ROOMS.
func envName(flagName string) string {
	return "GAWK_" + strings.ToUpper(strings.ReplaceAll(flagName, "-", "_"))
}

// parse reads the command line and runs every conversion.
func (k *knobs) parse(args []string) error {
	if err := k.fs.Parse(args); err != nil {
		return err
	}
	if len(k.badEnv) > 0 {
		return fmt.Errorf("not a boolean (want true/false, 1/0 or yes/no): %s", strings.Join(k.badEnv, ", "))
	}
	for _, convert := range k.convert {
		if err := convert(); err != nil {
			return err
		}
	}
	return nil
}

// def is the flag's default: its env value when set, else def.
func (k *knobs) def(name, def string) string {
	if v := k.getenv(envName(name)); v != "" {
		return v
	}
	return def
}

// str binds a string taken verbatim.
func (k *knobs) str(dst *string, name, def, usage string) {
	k.fs.StringVar(dst, name, k.def(name, def), usage)
}

// parsed registers a flag whose value parse converts and stores.
func (k *knobs) parsed(name, def, usage string, parse func(v string) error) {
	raw := k.fs.String(name, k.def(name, def), usage)
	k.convert = append(k.convert, func() error {
		if err := parse(*raw); err != nil {
			return fmt.Errorf("invalid %s %q: %w", name, *raw, err)
		}
		return nil
	})
}

// trimmed binds a string without its surrounding white space.
func (k *knobs) trimmed(dst *string, name, def, usage string) {
	k.parsed(name, def, usage, func(v string) error {
		*dst = strings.TrimSpace(v)
		return nil
	})
}

// boolean binds a boolean. An env value it does not understand is an error:
// falling back to the default turned GAWK_DVR_AUDIO=off into "on" without a
// word.
func (k *knobs) boolean(dst *bool, name string, def bool, usage string) {
	raw := k.getenv(envName(name))
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "true", "1", "yes":
		def = true
	case "false", "0", "no":
		def = false
	case "":
	default:
		k.badEnv = append(k.badEnv, fmt.Sprintf("%s=%q", envName(name), raw))
	}
	k.fs.BoolVar(dst, name, def, usage)
}

// intRange is an inclusive range; max 0 is unbounded.
type intRange struct{ min, max int }

func atLeast(min int) intRange      { return intRange{min: min} }
func between(min, max int) intRange { return intRange{min: min, max: max} }

func (r intRange) String() string {
	switch {
	case r.max > 0:
		return fmt.Sprintf("an integer from %d to %d", r.min, r.max)
	case r.min == 0:
		return "a non-negative integer"
	case r.min == 1:
		return "a positive integer"
	}
	return fmt.Sprintf("an integer of at least %d", r.min)
}

func (k *knobs) integer(dst *int, name, def string, r intRange, usage string) {
	k.parsed(name, def, usage, func(v string) (err error) {
		*dst, err = strconv.Atoi(v)
		return want(err == nil && *dst >= r.min && (r.max == 0 || *dst <= r.max), r.String())
	})
}

// durationRule is which durations a knob takes.
type durationRule string

const (
	positive    durationRule = "a positive duration"
	nonNegative durationRule = "a non-negative duration (0 disables)"
)

func (k *knobs) duration(dst *time.Duration, name, def string, rule durationRule, usage string) {
	k.parsed(name, def, usage, func(v string) (err error) {
		*dst, err = time.ParseDuration(v)
		return want(err == nil && (*dst > 0 || rule == nonNegative && *dst == 0), string(rule))
	})
}

// bandwidth binds a rate such as "10mbps", in bytes per second; 0 is none.
func (k *knobs) bandwidth(dst *int64, name, def, usage string) {
	k.parsed(name, def, usage, func(v string) (err error) {
		*dst, err = parseBandwidth(v)
		return err
	})
}

// key32 binds a 32-byte key given as 64 hex characters; empty is none.
func (k *knobs) key32(dst *[]byte, name, def, usage string) {
	raw := k.fs.String(name, k.def(name, def), usage)
	k.convert = append(k.convert, func() (err error) {
		// Not through parsed: its error quotes the value, and this is a secret.
		*dst, err = ParseHexKey32(name, *raw)
		return err
	})
}

// want is nil when ok, else an error saying what a valid value is.
func want(ok bool, what string) error {
	if ok {
		return nil
	}
	return errors.New("want " + what)
}
