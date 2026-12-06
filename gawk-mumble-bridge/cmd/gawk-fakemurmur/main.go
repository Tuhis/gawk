// Command gawk-fakemurmur runs the bridge's in-process stand-in for murmur
// (internal/mumble/mumbletest) as a process, for the iOS app's CI (R93,
// docs/97 D17): the macOS runners have no Docker, so the real murmur the
// bridge's integration tests and e2e use can't run there. It speaks what
// the bridge and gawk-mumblesim need — login, channels, temporary
// channels, voice relayed within a channel — and nothing more. Never a
// production server: it has no ACLs, no persistence and an hour-scale
// self-signed certificate.
//
//	gawk-fakemurmur -listen 127.0.0.1:64738 -channel ios-call -temp-parent "gawk rooms" -temp-token gawkci
//
// Prints `GAWK_FAKEMURMUR=<addr>` once it listens, and runs until killed.
package main

import (
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble/mumbletest"
)

type channels []string

func (c *channels) String() string     { return strings.Join(*c, ",") }
func (c *channels) Set(v string) error { *c = append(*c, v); return nil }

func main() {
	listen := flag.String("listen", "127.0.0.1:64738", "address to listen on")
	tempParent := flag.String("temp-parent", "", "a channel under which temporary channels may be made (dynamic rooms)")
	tempToken := flag.String("temp-token", "", "the access token temporary channels need (empty: any)")
	validity := flag.Duration("validity", 12*time.Hour, "how long the self-signed certificate is valid")
	var chans channels
	flag.Var(&chans, "channel", "a channel to create under Root (repeatable)")
	flag.Parse()

	s, err := mumbletest.Listen(*listen, *validity)
	if err != nil {
		fmt.Fprintln(os.Stderr, "gawk-fakemurmur:", err)
		os.Exit(1)
	}
	for _, c := range chans {
		s.AddChannel(0, c)
	}
	if *tempParent != "" {
		s.AddChannel(0, *tempParent)
		s.TempToken = *tempToken
	}
	fmt.Printf("GAWK_FAKEMURMUR=%s\n", s.Addr())
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, os.Interrupt)
	<-sig
	s.Close()
}
