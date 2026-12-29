package api

// reportFixtures are the R100 schemas' fully populated Go values, merged into
// schemaFixtures so the drift test holds every report schema to its struct.
func reportFixtures(ban banJSON) map[string]any {
	ts := "2026-12-24T10:00:00Z"
	bcast := reportBroadcastJSON{ID: "ABC234", Key: "9f2c41ab77de", Live: true, Kind: "camera", Watch: "https://gawk.example/#/view/ABC234"}
	links := reportLinksJSON{Watch: "https://gawk.example/#/view/ABC234", Room: "https://gawk.example/#/room/R7K3MX"}
	room := reportRoomPresenceJSON{Live: true, DisplayCode: "R7K3MX", Present: true}
	entry := reportEntryJSON{ID: 41, Category: "harassment", Note: "n", TargetKind: "person", TargetNickname: "Alice",
		BroadcastIDs: []string{"ABC234"}, VoiceLive: true, ReporterNickname: "Bob", ReporterHash: "3a7f09c2d41e88b0",
		Pod: "gawk-server-0", ReceivedAt: ts}
	inc := reportIncidentJSON{
		ID: 17, State: "resolved", Resolution: "dismissed", ResolutionReason: "not_a_violation", TargetKind: "person",
		BroadcastIDs: []string{"ABC234"}, RoomCode: "r7k3mx", RoomEpoch: 3, ParticipantID: 4, VoiceName: "alice",
		TargetNickname: "Alice", Categories: []string{"harassment"}, Note: "n", Count: 2, Reporters: 2,
		FirstReportAt: ts, LastReportAt: ts, AcknowledgedAt: ts, AcknowledgedBy: "op", ResolvedAt: ts, ResolvedBy: "op",
		Reminders: 1, Live: true, Removable: true, Broadcasts: []reportBroadcastJSON{bcast}, Links: &links, Room: &room,
		Reports: []reportEntryJSON{entry},
	}
	status := reportsStatusJSON{Route: true, Incidents: 1, HashKey: true, Refused: 0}
	expires := ts
	prefix := 32
	return map[string]any{
		"ReportIncident":            inc,
		"ReportBroadcast":           bcast,
		"ReportLinks":               links,
		"ReportRoomPresence":        room,
		"ReportEntry":               entry,
		"ReportsStatus":             status,
		"ReportsPage":               reportsPageJSON{Reports: []reportIncidentJSON{inc}, Status: status},
		"DismissReportRequest":      reportDismissRequest{Reason: "duplicate"},
		"RemoveAndBanReportRequest": reportRemoveBanRequest{Reason: "x", ExpiresAt: &expires, PrefixLength: &prefix},
		"RemoveReportResult":        reportRemoveResultJSON{Report: inc, Ban: &ban},
	}
}
