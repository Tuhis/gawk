package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"

	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// VoiceConfigured reports whether R79 room voice is on (docs/80 §11.4):
// rooms on and all four bridge knobs set. ParseFlags refuses a partial set,
// so for a parsed config "any is set" and "all are set" agree; checking all
// four keeps a hand-built test config honest too.
func (c Config) VoiceConfigured() bool {
	return c.Rooms && c.VoiceBridgeAddr != "" && c.VoiceBridgePublicURL != "" &&
		c.VoiceBridgePSK != "" && c.VoiceTicketSecret != ""
}

// validateVoice checks the voice knobs against each other and defaults the
// TLS server name to the bridge's host. With none of the four bridge knobs
// set, voice is off.
func (c *Config) validateVoice() error {
	set := 0
	for _, v := range []string{c.VoiceBridgeAddr, c.VoiceBridgePublicURL, c.VoiceBridgePSK, c.VoiceTicketSecret} {
		if v != "" {
			set++
		}
	}
	if set == 0 {
		if c.VoiceBridgeServerName != "" || c.VoiceBridgeCAFile != "" {
			return errors.New("voice-bridge-server-name and voice-bridge-ca-file need voice configured (-voice-bridge-addr, -voice-bridge-public-url, -voice-bridge-psk, -voice-ticket-secret)")
		}
		return nil
	}
	if set != 4 {
		return fmt.Errorf("room voice needs all of -voice-bridge-addr, -voice-bridge-public-url, -voice-bridge-psk and -voice-ticket-secret (%d of 4 set)", set)
	}
	if !c.Rooms {
		return errors.New("room voice (-voice-bridge-addr …) requires -rooms")
	}
	host, port, err := net.SplitHostPort(c.VoiceBridgeAddr)
	if err != nil || host == "" || port == "" {
		return fmt.Errorf("invalid voice-bridge-addr %q: want host:port", c.VoiceBridgeAddr)
	}
	u, err := url.Parse(c.VoiceBridgePublicURL)
	if err != nil || u.Scheme != "https" || u.Host == "" || len(c.VoiceBridgePublicURL) > wire.MaxVoiceURLLen {
		return fmt.Errorf("invalid voice-bridge-public-url %q: want an absolute https URL of at most %d bytes", c.VoiceBridgePublicURL, wire.MaxVoiceURLLen)
	}
	if len(c.VoiceTicketSecret) < voice.MinSecretLen {
		return fmt.Errorf("voice-ticket-secret is %d bytes, want at least %d", len(c.VoiceTicketSecret), voice.MinSecretLen)
	}
	if c.VoiceBridgeServerName == "" {
		c.VoiceBridgeServerName = host
	}
	return nil
}
