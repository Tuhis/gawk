package metrics

import (
	"github.com/prometheus/client_golang/prometheus"

	"github.com/Tuhis/gawk/gawk-server/internal/reports"
)

// ReportMetrics counts R100's reports (docs/103 D7, D8). It satisfies
// reports.Metrics. The only label is a fixed drop reason: never a room,
// a broadcast, a reporter or an address (docs/103 §6).
type ReportMetrics struct {
	queued  prometheus.Counter
	dropped *prometheus.CounterVec
}

// NewReportMetrics builds and registers the report counters, every reason
// pre-registered at zero.
func NewReportMetrics(reg prometheus.Registerer) *ReportMetrics {
	m := &ReportMetrics{
		queued: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "gawk_reports_queued_total",
			Help: "Reports this pod queued for gawk-admin (R100).",
		}),
		dropped: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "gawk_reports_dropped_total",
			Help: "Reports this pod acknowledged and did not keep, or dropped from its queue, by reason (R100).",
		}, []string{"reason"}),
	}
	for _, r := range reports.DropReasons {
		m.dropped.WithLabelValues(r)
	}
	reg.MustRegister(m.queued, m.dropped)
	return m
}

// ReportQueued records one queued report.
func (m *ReportMetrics) ReportQueued() {
	if m != nil {
		m.queued.Inc()
	}
}

// ReportDropped records one report dropped for reason.
func (m *ReportMetrics) ReportDropped(reason string) {
	if m != nil {
		m.dropped.WithLabelValues(reason).Inc()
	}
}
