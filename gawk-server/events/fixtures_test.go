package events

import "time"

// The Go side of every golden vector in testdata/vectors (docs/52 D7): one
// fully-populated event per type, written by hand to mirror the JSON file
// property by property. TestContract holds the two byte-identical in both
// directions, so a struct field renamed, reordered or retagged fails here
// before a consumer's parser notices.
//
// Fictional identifiers throughout, shared with the vectors: the broadcast
// ABC234 keyed 3f9a1c2b4d5e, the dynamic room r7k3mx keyed 9c1d2e3f4a5b, the
// static room tuhisroom under the same key. The `subject` of every fixture is
// the CLEARTEXT one (docs/52 D9); the key appears in `data` beside it.
//
// The code and the display code differ on purpose, because that is the shape
// a producer actually emits: `roomCode` is normalised (lower case, the CR
// name and the registry key), `displayCode` is what a person sees and types —
// a dynamic code upper-cased, a static slug with its configured casing.

const (
	fixtureBroadcastKey = "3f9a1c2b4d5e"
	fixtureBroadcastID  = "ABC234"
	fixtureRoomKey      = "9c1d2e3f4a5b"
	fixtureRoomCode     = "r7k3mx"
	fixtureRoomDisplay  = "R7K3MX"
	fixtureStaticCode   = "tuhisroom"
	fixtureStaticDisp   = "TuhisRoom"
	fixtureBusID        = "relay-0:4711"
	fixtureAdminID      = "6c1f1a40-2f7e-5a3b-9a1d-0b7d2c1e4f55"
	fixturePortalB      = "https://admin.example.com/#/broadcasts?key=" + fixtureBroadcastKey
	fixturePortalR      = "https://admin.example.com/#/rooms?key=" + fixtureRoomKey
	// fixtureSampler is a sampler's client-credentials identity (docs/71
	// D18), as Keycloak names a service account.
	fixtureSampler = "service-account-gawk-sampler"
	// fixturePop names the R74 PoP relay a broadcast is published through
	// (docs/76): a DNS label, never an address.
	fixturePop        = "assembly-2026"
	fixturePopDisplay = "Assembly 2026"
	fixturePortalP    = "https://admin.example.com/#/pops/" + fixturePop
	// fixturePortalReport is a report incident's deep link (R100).
	fixturePortalReport = "https://admin.example.com/#/reports/17"
	// fixtureCameraID is the reported person's camera beside their stream.
	fixtureCameraID = "CAM789"
)

// fixtureReportIncident is the incident every report vector is about: a
// person in the room r7k3mx with a stream and a camera, reported twice.
func fixtureReportIncident() ReportIncident {
	return ReportIncident{
		IncidentID: 17, Categories: []string{ReportCategoryHarassment, ReportCategorySpam},
		Count: 2, Reporters: 2, TargetKind: ReportTargetPerson,
		BroadcastIDs: []string{fixtureBroadcastID, fixtureCameraID}, RoomCode: fixtureRoomCode,
		TargetNickname: "Alice", Note: "keeps spamming slurs & threats in voice",
	}
}

var fixtureTime = time.Date(2026, 9, 17, 12, 0, 0, 0, time.UTC)

func fixtureRelaySource() string { return SourceRelay("relay-0") }

// fixtures returns the Go form of every vector, keyed by type.
func fixtures() map[string]Event {
	admin := func(typ, subject string, data any) Event {
		return New(typ, fixtureAdminID, SourceAdmin, subject, fixtureTime, data)
	}
	bus := func(typ, subject string, data any) Event {
		return New(typ, fixtureBusID, fixtureRelaySource(), subject, fixtureTime, data)
	}
	return map[string]Event{
		TypeBroadcastKilled: admin(TypeBroadcastKilled, fixtureBroadcastID, BroadcastKilledData{
			Actor: "juho@example.com", BroadcastKey: fixtureBroadcastKey, BroadcastID: fixtureBroadcastID,
			Reason: "terms violation", Enforcement: EnforcementPending,
			Delivery: Delivery{
				Summary:   "a kill of broadcast ABC234 was recorded by juho@example.com — NOT enforced yet, the broadcast is still live",
				PortalURL: fixturePortalB,
			},
		}),
		TypeBanCreated: admin(TypeBanCreated, fixtureBroadcastID, BanCreatedData{
			Actor: "juho@example.com", BroadcastKey: fixtureBroadcastKey, BroadcastID: fixtureBroadcastID,
			Reason: "spam & abuse", Enforcement: EnforcementPending,
			Delivery: Delivery{
				Summary:   "a ban on broadcast ABC234 was recorded by juho@example.com — NOT enforced yet",
				PortalURL: fixturePortalB,
			},
		}),
		TypeBanExpired: admin(TypeBanExpired, fixtureBroadcastID, BanExpiredData{
			Actor: "system", BroadcastKey: fixtureBroadcastKey, BroadcastID: fixtureBroadcastID,
			Reason: "terms violation", Enforcement: EnforcementPending,
			Delivery: Delivery{
				Summary:   "a ban on broadcast ABC234 expired in the record — the target is STILL banned",
				PortalURL: fixturePortalB,
			},
		}),
		TypeBanRemoved: admin(TypeBanRemoved, fixtureBroadcastID, BanRemovedData{
			Actor: "juho@example.com", BroadcastKey: fixtureBroadcastKey, BroadcastID: fixtureBroadcastID,
			Reason: "terms violation", Enforcement: EnforcementPending,
			Delivery: Delivery{
				Summary:   "a ban on broadcast ABC234 was lifted in the record by juho@example.com — the target is STILL banned",
				PortalURL: fixturePortalB,
			},
		}),
		TypeContentFlagRaised: admin(TypeContentFlagRaised, fixtureBroadcastID, ContentFlagRaisedData{
			Actor: fixtureSampler, BroadcastKey: fixtureBroadcastKey, BroadcastID: fixtureBroadcastID,
			Reason: "sustained explicit signal", FlagID: 42, SamplerID: "gawk-sampler-1",
			Window:              &ContentFlagWindow{Start: "2026-09-17T11:59:35Z", End: "2026-09-17T12:00:00Z", Samples: 6, FlaggedSamples: 4},
			Scores:              &ContentFlagScores{Max: 0.97, Mean: 0.81},
			Labels:              []string{"FEMALE_GENITALIA_EXPOSED"},
			ReturnedAfterReview: true,
			Kind:                BroadcastKindCamera,
			Delivery: Delivery{
				Summary:   "content flag raised on camera ABC234, which returned after review: 4 of 6 samples flagged (FEMALE_GENITALIA_EXPOSED), peak score 0.97 — join and judge it",
				PortalURL: fixturePortalB,
			},
		}),
		TypeContentFlagObserved: admin(TypeContentFlagObserved, fixtureBroadcastID, ContentFlagRaisedData{
			Actor: fixtureSampler, BroadcastKey: fixtureBroadcastKey, BroadcastID: fixtureBroadcastID,
			Reason: "sustained explicit signal", FlagID: 43, SamplerID: "gawk-sampler-0",
			Window: &ContentFlagWindow{Start: "2026-09-17T11:59:35Z", End: "2026-09-17T12:00:00Z", Samples: 6, FlaggedSamples: 5},
			Scores: &ContentFlagScores{Max: 0.91, Mean: 0.77},
			Labels: []string{"ANUS_EXPOSED", "MALE_GENITALIA_EXPOSED"},
			Kind:   BroadcastKindCamera,
			Delivery: Delivery{
				Summary:   "observe mode would have flagged camera ABC234: 5 of 6 samples (ANUS_EXPOSED, MALE_GENITALIA_EXPOSED), peak score 0.91",
				PortalURL: fixturePortalB,
			},
		}),
		TypeContentFlagReminded: admin(TypeContentFlagReminded, fixtureBroadcastID, ContentFlagRemindedData{
			Actor: "system", BroadcastKey: fixtureBroadcastKey, BroadcastID: fixtureBroadcastID,
			FlagID: 42, RaisedAt: "2026-09-17T11:40:00Z", Reminder: 2, Signal: ContentFlagSignalUnknown,
			Delivery: Delivery{
				Summary:   "content flag on broadcast ABC234 is still unacknowledged after 20 minutes (reminder 2; the sampler has gone quiet)",
				PortalURL: fixturePortalB,
			},
		}),
		TypeContentFlagResolved: admin(TypeContentFlagResolved, fixtureBroadcastID, ContentFlagResolvedData{
			Actor: "system:content-flag", BroadcastKey: fixtureBroadcastKey, BroadcastID: fixtureBroadcastID,
			FlagID: 42, Resolution: ContentFlagResolutionAutoKilled, Reason: "deadline",
			Delivery: Delivery{
				Summary:   "content flag on broadcast ABC234 resolved: killed automatically (deadline)",
				PortalURL: fixturePortalB,
			},
		}),
		TypeReportReceived: admin(TypeReportReceived, fixtureRoomCode, ReportReceivedData{
			Actor: "system", ReportIncident: fixtureReportIncident(),
			Delivery: Delivery{
				Summary:   "report about Alice in room R7K3MX (harassment): 2 reports from 2 reporters — \"keeps spamming slurs & threats in voice\"",
				PortalURL: fixturePortalReport,
			},
		}),
		TypeReportReminded: admin(TypeReportReminded, fixtureRoomCode, ReportRemindedData{
			Actor: "system", ReportIncident: fixtureReportIncident(),
			FirstReportAt: "2026-09-17T10:00:00Z", Reminder: 2,
			Delivery: Delivery{
				Summary:   "report about Alice in room R7K3MX is still unacknowledged after 2 hours (reminder 2; 2 reports)",
				PortalURL: fixturePortalReport,
			},
		}),
		TypeReportResolved: admin(TypeReportResolved, fixtureRoomCode, ReportResolvedData{
			Actor: "juho@example.com", ReportIncident: fixtureReportIncident(),
			Resolution: ReportResolutionDismissed, Reason: "not_a_violation",
			Delivery: Delivery{
				Summary:   "report about Alice in room R7K3MX resolved by juho@example.com: dismissed (not_a_violation)",
				PortalURL: fixturePortalReport,
			},
		}),
		TypeRoomCreated: admin(TypeRoomCreated, fixtureStaticCode, RoomCreatedData{
			Actor: "juho@example.com", RoomKey: fixtureRoomKey, RoomCode: fixtureStaticCode, DisplayCode: fixtureStaticDisp, Kind: RoomKindStatic,
			Delivery: Delivery{
				Summary:   "static room TuhisRoom was created by juho@example.com",
				PortalURL: fixturePortalR,
			},
		}),
		TypeRoomEnded: admin(TypeRoomEnded, fixtureRoomCode, RoomEndedData{
			Actor: "system", RoomKey: fixtureRoomKey, RoomCode: fixtureRoomCode, DisplayCode: fixtureRoomDisplay, Kind: RoomKindDynamic, Reason: RoomClosedGrace,
			Delivery: Delivery{
				Summary:   "dynamic room R7K3MX ended",
				PortalURL: fixturePortalR,
			},
		}),
		TypeRoomSecretRotated: admin(TypeRoomSecretRotated, fixtureStaticCode, RoomSecretRotatedData{
			Actor: "juho@example.com", RoomKey: fixtureRoomKey, RoomCode: fixtureStaticCode, DisplayCode: fixtureStaticDisp, Kind: RoomKindStatic,
			Delivery: Delivery{
				Summary:   "the attach secret of static room TuhisRoom was rotated by juho@example.com",
				PortalURL: fixturePortalR,
			},
		}),
		TypeRoomScreeningChanged: admin(TypeRoomScreeningChanged, fixtureStaticCode, RoomScreeningChangedData{
			Actor: "juho@example.com", RoomKey: fixtureRoomKey, RoomCode: fixtureStaticCode, DisplayCode: fixtureStaticDisp, Kind: RoomKindStatic,
			Screening: RoomScreeningExempt,
			Delivery: Delivery{
				Summary:   "static room TuhisRoom was exempted from content screening by juho@example.com",
				PortalURL: fixturePortalR,
			},
		}),
		TypePopCreated: admin(TypePopCreated, fixturePop, PopCreatedData{
			Actor: "juho@example.com", Pop: fixturePop, DisplayName: fixturePopDisplay,
			Delivery: Delivery{Summary: "PoP assembly-2026 was created by juho@example.com", PortalURL: fixturePortalP},
		}),
		TypePopUpdated: admin(TypePopUpdated, fixturePop, PopUpdatedData{
			Actor: "juho@example.com", Pop: fixturePop, DisplayName: fixturePopDisplay,
			Delivery: Delivery{Summary: "PoP assembly-2026 was edited by juho@example.com", PortalURL: fixturePortalP},
		}),
		TypePopRepaired: admin(TypePopRepaired, fixturePop, PopRepairedData{
			Actor: "juho@example.com", Pop: fixturePop, DisplayName: fixturePopDisplay,
			Delivery: Delivery{Summary: "PoP assembly-2026 was given a new pairing string by juho@example.com", PortalURL: fixturePortalP},
		}),
		TypePopRevoked: admin(TypePopRevoked, fixturePop, PopRevokedData{
			Actor: "juho@example.com", Pop: fixturePop, DisplayName: fixturePopDisplay,
			Delivery: Delivery{Summary: "PoP assembly-2026 was revoked by juho@example.com", PortalURL: fixturePortalP},
		}),
		TypePopDeleted: admin(TypePopDeleted, fixturePop, PopDeletedData{
			Actor: "juho@example.com", Pop: fixturePop, DisplayName: fixturePopDisplay,
			Delivery: Delivery{Summary: "PoP assembly-2026 was deleted by juho@example.com", PortalURL: fixturePortalP},
		}),

		TypeBroadcastStarted: bus(TypeBroadcastStarted, fixtureBroadcastID, BroadcastStartedData{
			BroadcastID: fixtureBroadcastID, BroadcastKey: fixtureBroadcastKey, Role: RoleOrigin,
			StartedAt: "2026-09-17T12:00:00Z", Pop: fixturePop, Kind: BroadcastKindCamera,
		}),
		TypeBroadcastPublisherAway: bus(TypeBroadcastPublisherAway, fixtureBroadcastID, BroadcastPublisherAwayData{
			BroadcastID: fixtureBroadcastID, BroadcastKey: fixtureBroadcastKey, Pop: fixturePop, Kind: BroadcastKindCamera,
		}),
		TypeBroadcastPublisherBack: bus(TypeBroadcastPublisherBack, fixtureBroadcastID, BroadcastPublisherBackData{
			BroadcastID: fixtureBroadcastID, BroadcastKey: fixtureBroadcastKey, Pop: fixturePop, Kind: BroadcastKindCamera,
		}),
		TypeBroadcastEnded: bus(TypeBroadcastEnded, fixtureBroadcastID, BroadcastEndedData{
			BroadcastID: fixtureBroadcastID, BroadcastKey: fixtureBroadcastKey, Reason: BroadcastEndedKilled,
			Pop: fixturePop, Kind: BroadcastKindCamera,
		}),
		TypeBroadcastViewers: bus(TypeBroadcastViewers, fixtureBroadcastID, BroadcastViewersData{
			BroadcastID: fixtureBroadcastID, BroadcastKey: fixtureBroadcastKey, Role: RoleEdge,
			ViewersLocal: 12, ViewersGlobal: 340, Pop: fixturePop, Kind: BroadcastKindCamera,
		}),
		TypeRoomOpened: bus(TypeRoomOpened, fixtureRoomCode, RoomOpenedData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay, Kind: RoomKindDynamic,
			CreatedAt: "2026-09-17T12:00:00Z",
		}),
		TypeRoomClosed: bus(TypeRoomClosed, fixtureRoomCode, RoomClosedData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay, Kind: RoomKindDynamic,
			Reason: RoomClosedCreator,
		}),
		TypeRoomAttached: bus(TypeRoomAttached, fixtureRoomCode, RoomAttachedData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay,
			BroadcastID: fixtureBroadcastID, BroadcastKey: fixtureBroadcastKey, Label: "main stage & lobby",
		}),
		TypeRoomDetached: bus(TypeRoomDetached, fixtureRoomCode, RoomDetachedData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay,
			BroadcastID: fixtureBroadcastID, BroadcastKey: fixtureBroadcastKey, Label: "main stage & lobby",
		}),
		TypeRoomAttachmentUpdated: bus(TypeRoomAttachmentUpdated, fixtureRoomCode, RoomAttachmentUpdatedData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay,
			BroadcastID: fixtureBroadcastID, BroadcastKey: fixtureBroadcastKey, Live: true, Viewers: 7,
		}),
		TypeRoomHomeChanged: bus(TypeRoomHomeChanged, fixtureRoomCode, RoomHomeChangedData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay, Kind: RoomKindDynamic,
			PreviousPod: "relay-1",
		}),
		TypeRoomParticipantJoined: bus(TypeRoomParticipantJoined, fixtureRoomCode, RoomParticipantJoinedData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay, ParticipantID: 3, Nickname: "tuhis",
			ClientKind: ClientKindWebBroadcaster, Streaming: true, Speaking: false, Rejoin: true,
		}),
		TypeRoomParticipantLeft: bus(TypeRoomParticipantLeft, fixtureRoomCode, RoomParticipantLeftData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay, ParticipantID: 3, Nickname: "tuhis",
			ClientKind: ClientKindWebBroadcaster, Reason: ParticipantLeftHomeMoved,
		}),
		TypeRoomParticipantUpdated: bus(TypeRoomParticipantUpdated, fixtureRoomCode, RoomParticipantUpdatedData{
			RoomCode: fixtureRoomCode, RoomKey: fixtureRoomKey, DisplayCode: fixtureRoomDisplay, ParticipantID: 3, Nickname: "tuhis <3",
			ClientKind: ClientKindNative, Streaming: false, Speaking: true,
		}),

		TypeWebhookTest: New(TypeWebhookTest, "0f2c6a3e-8d41-4b9a-b7c2-5e1d3f4a6b8c", SourceAdmin, "", fixtureTime,
			WebhookTestData{Delivery: Delivery{
				Summary:   "test notification from the gawk-admin portal: this webhook is configured correctly",
				PortalURL: "https://admin.example.com/#/broadcasts",
			}}),
	}
}
