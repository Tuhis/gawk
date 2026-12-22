package serve

import (
	"context"
	"log/slog"

	"github.com/Tuhis/gawk/gawk-server/internal/popsrv"
)

// wirePopTelemetry turns on minting for PoP sessions (R77, docs/78) when
// home collects telemetry; without a key nothing changes and PoPs report
// nothing, as before.
func wirePopTelemetry(_ context.Context, w Wired, m *popsrv.Manager, log *slog.Logger) error {
	opts := popsrv.TelemetryOptions{
		Key:              w.Cfg.TelemetryKey,
		ReportIntervalMs: w.Server.TelemetryReportIntervalMs(),
		AdvertiseURL:     w.Cfg.TelemetryAdvertiseURL,
		Reservations:     w.Reservations,
		ServesDownlink:   w.Server.PopServesDownlink,
	}
	if w.Prom != nil { // a nil *Registry in the interface would not be nil
		opts.Prom = w.Prom
	}
	if t := m.StartTelemetry(opts); t != nil {
		log.Debug("pop telemetry wired: home mints PoP sessions' tokens")
	}
	return nil
}
