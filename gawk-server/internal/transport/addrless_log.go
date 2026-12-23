package transport

import (
	"context"
	"log/slog"
	"net"
	"net/netip"
	"regexp"
	"strings"
)

// A logger for lines that name a room but must not name an address: a
// knocker's is never written beside the room (docs/100 §6). Leaving the
// "remote" field out is not enough, because errors carry addresses too. When
// a UDP send fails, quic-go ends the connection with the socket's error text
// ("write udp 10.0.0.1:4433->203.0.113.7:51000: sendmsg: ..."), and that
// text is then the reason or error of every line about the session.

// withoutAddresses returns log with every IP address in an attribute's
// value replaced. The addresses are found in the text rather than in the
// error's type, because quic-go keeps only the text. Attributes log already
// carries are kept as they are.
func withoutAddresses(log *slog.Logger) *slog.Logger {
	return slog.New(addrlessHandler{log.Handler()})
}

type addrlessHandler struct{ next slog.Handler }

func (h addrlessHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return h.next.Enabled(ctx, level)
}

func (h addrlessHandler) Handle(ctx context.Context, r slog.Record) error {
	clean := slog.NewRecord(r.Time, r.Level, r.Message, r.PC)
	r.Attrs(func(a slog.Attr) bool {
		clean.AddAttrs(addrlessAttr(a))
		return true
	})
	return h.next.Handle(ctx, clean)
}

func (h addrlessHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return addrlessHandler{h.next.WithAttrs(addrlessAttrs(attrs))}
}

func (h addrlessHandler) WithGroup(name string) slog.Handler {
	return addrlessHandler{h.next.WithGroup(name)}
}

func addrlessAttrs(attrs []slog.Attr) []slog.Attr {
	out := make([]slog.Attr, len(attrs))
	for i, a := range attrs {
		out[i] = addrlessAttr(a)
	}
	return out
}

func addrlessAttr(a slog.Attr) slog.Attr {
	v := a.Value.Resolve()
	switch v.Kind() {
	case slog.KindString:
		v = slog.StringValue(redactAddresses(v.String()))
	case slog.KindGroup:
		v = slog.GroupValue(addrlessAttrs(v.Group())...)
	case slog.KindAny:
		switch x := v.Any().(type) {
		case error, net.Addr, netip.Addr, netip.AddrPort:
			v = slog.StringValue(redactAddresses(slog.AnyValue(x).String()))
		}
	}
	return slog.Attr{Key: a.Key, Value: v}
}

const redactedAddress = "(address)"

// addressToken is a run of characters an address, with a zone, brackets or
// a port, is made of.
var addressToken = regexp.MustCompile(`[0-9A-Za-z:.%\[\]]+`)

// redactAddresses replaces each IP address in s, with its port.
func redactAddresses(s string) string {
	return addressToken.ReplaceAllStringFunc(s, func(tok string) string {
		if isAddress(tok) {
			return redactedAddress
		}
		// "...7:51000: sendmsg" and "to 203.0.113.7." end in punctuation.
		if cut := strings.TrimRight(tok, ":."); isAddress(cut) {
			return redactedAddress + tok[len(cut):]
		}
		return tok
	})
}

func isAddress(tok string) bool {
	if _, err := netip.ParseAddrPort(tok); err == nil {
		return true
	}
	_, err := netip.ParseAddr(strings.Trim(tok, "[]"))
	return err == nil
}
