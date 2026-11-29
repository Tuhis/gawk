package main

import (
	"strings"
	"testing"
	"time"
)

func TestParseArgs(t *testing.T) {
	o, err := parseArgs([]string{"-url", "https://relay.example:4433/", "-code", "AB2CD3", "-viewers", "4", "-hold", "2s"})
	if err != nil {
		t.Fatal(err)
	}
	if o.url != "https://relay.example:4433" {
		t.Errorf("url = %q, want the trailing slash trimmed", o.url)
	}
	if o.code != "AB2CD3" || o.viewers != 4 || o.hold != 2*time.Second {
		t.Errorf("parsed %+v", o)
	}
	// The defaults keep the last redial inside a 60 s view ticket.
	if d, err := parseArgs([]string{"-code", "x"}); err != nil || d.hold >= 30*time.Second || d.viewers != 12 {
		t.Errorf("defaults = %+v, %v", d, err)
	}
}

func TestParseArgsRefuses(t *testing.T) {
	for name, tc := range map[string]struct {
		args []string
		want string
	}{
		"no room":           {nil, "-code is required"},
		"no viewers":        {[]string{"-code", "x", "-viewers", "0"}, "-viewers"},
		"a negative hold":   {[]string{"-code", "x", "-hold", "-1s"}, "-hold"},
		"no time to wait":   {[]string{"-code", "x", "-deadline", "0s"}, "-deadline"},
		"an unknown option": {[]string{"-code", "x", "-nope"}, "nope"},
	} {
		if _, err := parseArgs(tc.args); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want one naming %q", name, err, tc.want)
		}
	}
}
