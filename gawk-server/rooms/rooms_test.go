package rooms

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func TestNormalizeCode(t *testing.T) {
	for _, tc := range []struct {
		in, want string
		ok       bool
	}{
		{"TuhisRoom", "tuhisroom", true},
		{"  tuhis-room ", "tuhis-room", true},
		{"5UP4XW", "5up4xw", true},
		{"abc", "abc", true},
		{"ab", "", false},
		{strings.Repeat("a", 33), "", false},
		{strings.Repeat("a", 32), strings.Repeat("a", 32), true},
		{"-abc", "", false},
		{"abc-", "", false},
		{"a b c", "", false},
		{"ab_c", "", false},
		{"tuhis.room", "", false},
		{"", "", false},
	} {
		got, err := NormalizeCode(tc.in)
		if tc.ok && (err != nil || got != tc.want) {
			t.Errorf("NormalizeCode(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
		}
		if !tc.ok && !errors.Is(err, ErrInvalidCode) {
			t.Errorf("NormalizeCode(%q) = %q, %v; want ErrInvalidCode", tc.in, got, err)
		}
	}
}

func TestIsDynamicShape(t *testing.T) {
	if !IsDynamicShape("5up4xw") || !IsDynamicShape("5UP4XW") {
		t.Error("a six-character broadcast-alphabet code is dynamic-shaped")
	}
	// 0, O, 1, I, L are outside the broadcast alphabet: a static slug may
	// contain them, a typed code never can.
	for _, s := range []string{"tuhisroom", "abc", "0oil11", "abcdefg"} {
		if IsDynamicShape(s) {
			t.Errorf("IsDynamicShape(%q) = true", s)
		}
	}
}

func TestDisplayCode(t *testing.T) {
	if got := DisplayCode(&Room{ObjectMeta: metav1.ObjectMeta{Name: "5up4xw"}, Spec: RoomSpec{Kind: KindDynamic}}); got != "5UP4XW" {
		t.Errorf("dynamic display = %q", got)
	}
	if got := DisplayCode(&Room{ObjectMeta: metav1.ObjectMeta{Name: "tuhisroom"}, Spec: RoomSpec{Kind: KindStatic, DisplayCode: "TuhisRoom"}}); got != "TuhisRoom" {
		t.Errorf("static display = %q", got)
	}
	if got := DisplayCode(&Room{ObjectMeta: metav1.ObjectMeta{Name: "tuhisroom"}, Spec: RoomSpec{Kind: KindStatic}}); got != "tuhisroom" {
		t.Errorf("static without displayCode = %q", got)
	}
	if DisplayCode(nil) != "" {
		t.Error("nil room display")
	}
}

func TestFingerprint(t *testing.T) {
	fp := Fingerprint([]byte("token"))
	if len(fp) != FingerprintSize*2 {
		t.Fatalf("fingerprint %q is %d hex chars, want %d", fp, len(fp), FingerprintSize*2)
	}
	if Fingerprint([]byte("other")) == fp {
		t.Error("fingerprints collide")
	}
	if strings.Contains(fp, "token") {
		t.Error("fingerprint leaks the token")
	}
}

// The YAML in docs/44 §4.3, as JSON, must round-trip into Room.
func TestRoomUnmarshalsTheDocumentedShape(t *testing.T) {
	const doc = `{
	  "apiVersion": "gawk.ioio.fi/v1alpha1",
	  "kind": "Room",
	  "metadata": {"name": "tuhisroom", "namespace": "production"},
	  "spec": {
	    "kind": "static",
	    "displayCode": "TuhisRoom",
	    "displayName": "Tuhis' room",
	    "attachSecretRef": {"name": "room-tuhisroom", "key": "attachSecret"},
	    "maxBroadcasts": 4,
	    "integrations": {}
	  },
	  "status": {
	    "creatorTokenFingerprint": "",
	    "createdAt": "2026-09-03T18:00:00Z",
	    "attachments": [{"broadcastID": "5UP4XW", "label": "tuhis", "attachedAt": "2026-09-03T18:01:00Z"}],
	    "lease": {"holder": "gawk-server-7c9f", "addr": "10.42.0.17:4433", "generation": 3, "renewedAt": "2026-09-03T18:05:10Z"},
	    "emptySince": null
	  }
	}`
	var r Room
	if err := json.Unmarshal([]byte(doc), &r); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if r.Kind != "Room" || r.Name != "tuhisroom" || r.Namespace != "production" {
		t.Errorf("meta = %+v / %+v", r.TypeMeta, r.ObjectMeta)
	}
	if r.Spec.Kind != KindStatic || r.Spec.DisplayCode != "TuhisRoom" || r.Spec.DisplayName != "Tuhis' room" {
		t.Errorf("spec = %+v", r.Spec)
	}
	if r.Spec.AttachSecretRef == nil || r.Spec.AttachSecretRef.Name != "room-tuhisroom" || r.Spec.AttachSecretRef.Key != "attachSecret" {
		t.Errorf("attachSecretRef = %+v", r.Spec.AttachSecretRef)
	}
	if r.Spec.MaxBroadcasts != 4 {
		t.Errorf("maxBroadcasts = %d", r.Spec.MaxBroadcasts)
	}
	if len(r.Status.Attachments) != 1 || r.Status.Attachments[0].BroadcastID != "5UP4XW" || r.Status.Attachments[0].Label != "tuhis" {
		t.Errorf("attachments = %+v", r.Status.Attachments)
	}
	if r.Status.Lease == nil || r.Status.Lease.Holder != "gawk-server-7c9f" || r.Status.Lease.Generation != 3 || r.Status.Lease.Addr != "10.42.0.17:4433" {
		t.Errorf("lease = %+v", r.Status.Lease)
	}
	if r.Status.EmptySince != nil {
		t.Errorf("emptySince = %v, want nil", r.Status.EmptySince)
	}
	if r.Status.CreatedAt == nil || !r.Status.CreatedAt.Time.Equal(time.Date(2026, 9, 3, 18, 0, 0, 0, time.UTC)) {
		t.Errorf("createdAt = %v", r.Status.CreatedAt)
	}
	// Re-marshal omits the empties so a status write never carries junk.
	out, err := json.Marshal(r.Status)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "emptySince") || strings.Contains(string(out), "creatorTokenFingerprint") {
		t.Errorf("status marshals empties: %s", out)
	}
}

func TestSchemeRegistration(t *testing.T) {
	s := runtime.NewScheme()
	if err := AddToScheme(s); err != nil {
		t.Fatalf("AddToScheme: %v", err)
	}
	gvk := schema.GroupVersionKind{Group: GroupName, Version: Version, Kind: Kind}
	obj, err := s.New(gvk)
	if err != nil {
		t.Fatalf("scheme.New(%v): %v", gvk, err)
	}
	if _, ok := obj.(*Room); !ok {
		t.Fatalf("scheme.New(%v) = %T, want *Room", gvk, obj)
	}
	if _, err := s.New(gvk.GroupVersion().WithKind(ListKind)); err != nil {
		t.Fatalf("scheme.New(%v): %v", ListKind, err)
	}
	if GroupVersionResource.Resource != "rooms" || GroupVersionResource.Group != GroupName {
		t.Errorf("GroupVersionResource = %v", GroupVersionResource)
	}
}

// Hand-written deepcopy: mutating the copy must not touch the original
// through any pointer or slice field.
func TestDeepCopyDoesNotAlias(t *testing.T) {
	now := metav1.NewTime(time.Date(2026, 9, 3, 18, 0, 0, 0, time.UTC))
	orig := &Room{
		TypeMeta:   metav1.TypeMeta{APIVersion: "gawk.ioio.fi/v1alpha1", Kind: "Room"},
		ObjectMeta: metav1.ObjectMeta{Name: "tuhisroom", Labels: map[string]string{"a": "b"}},
		Spec: RoomSpec{
			Kind:            KindStatic,
			AttachSecretRef: &SecretKeyRef{Name: "s", Key: "k"},
			Integrations:    Integrations{Mumble: &MumbleIntegration{Channel: "Friends/Gaming"}},
		},
		Status: RoomStatus{
			CreatedAt:   now.DeepCopy(),
			Attachments: []Attachment{{BroadcastID: "ABCDEF", AttachedAt: now.DeepCopy()}},
			Lease:       &Lease{Holder: "h", Generation: 1, RenewedAt: now.DeepCopy()},
			EmptySince:  now.DeepCopy(),
			// R97 (docs/100 D26).
			AskToJoin:     &AskToJoinOverride{On: true, Spec: false},
			LastOccupied:  now.DeepCopy(),
			PassesRevoked: []uint32{7},
		},
	}
	cp, ok := orig.DeepCopyObject().(*Room)
	if !ok {
		t.Fatal("DeepCopyObject did not return a *Room")
	}
	cp.Labels["a"] = "mutated"
	cp.Spec.AttachSecretRef.Name = "mutated"
	cp.Spec.Integrations.Mumble.Channel = "mutated"
	cp.Status.CreatedAt.Time = cp.Status.CreatedAt.Add(time.Hour)
	cp.Status.Attachments[0].BroadcastID = "ZZZZZZ"
	cp.Status.Attachments[0].AttachedAt.Time = cp.Status.Attachments[0].AttachedAt.Add(time.Hour)
	cp.Status.Lease.Holder = "mutated"
	cp.Status.Lease.RenewedAt.Time = cp.Status.Lease.RenewedAt.Add(time.Hour)
	cp.Status.EmptySince.Time = cp.Status.EmptySince.Add(time.Hour)
	cp.Status.AskToJoin.On = false
	cp.Status.LastOccupied.Time = cp.Status.LastOccupied.Add(time.Hour)
	cp.Status.PassesRevoked[0] = 8

	if orig.Labels["a"] != "b" {
		t.Error("labels aliased")
	}
	if orig.Spec.AttachSecretRef.Name != "s" {
		t.Error("attachSecretRef aliased")
	}
	if orig.Spec.Integrations.Mumble.Channel != "Friends/Gaming" {
		t.Error("integrations aliased")
	}
	if !orig.Status.CreatedAt.Time.Equal(now.Time) {
		t.Error("createdAt aliased")
	}
	if orig.Status.Attachments[0].BroadcastID != "ABCDEF" || !orig.Status.Attachments[0].AttachedAt.Time.Equal(now.Time) {
		t.Error("attachments aliased")
	}
	if orig.Status.Lease.Holder != "h" || !orig.Status.Lease.RenewedAt.Time.Equal(now.Time) {
		t.Error("lease aliased")
	}
	if !orig.Status.EmptySince.Time.Equal(now.Time) {
		t.Error("emptySince aliased")
	}
	if !orig.Status.AskToJoin.On || !orig.Status.LastOccupied.Time.Equal(now.Time) || orig.Status.PassesRevoked[0] != 7 {
		t.Error("ask to join status aliased")
	}

	list := &RoomList{Items: []Room{*orig}}
	lcp, ok := list.DeepCopyObject().(*RoomList)
	if !ok {
		t.Fatal("RoomList.DeepCopyObject did not return a *RoomList")
	}
	lcp.Items[0].Spec.DisplayName = "mutated"
	if list.Items[0].Spec.DisplayName != "" {
		t.Error("RoomList items aliased")
	}
	var nilRoom *Room
	if nilRoom.DeepCopy() != nil {
		t.Error("nil Room DeepCopy is not nil")
	}
	var nilList *RoomList
	if nilList.DeepCopy() != nil {
		t.Error("nil RoomList DeepCopy is not nil")
	}
}

// docs/71 D11: only a static room with an attach secret may be exempt from
// screening — an open or dynamic room could be joined by anyone, so exempting
// it would hand an abuser an unscreened lane.
func TestValidateScreening(t *testing.T) {
	secret := &SecretKeyRef{Name: "room-x", Key: "attachSecret"}
	for _, tc := range []struct {
		name string
		spec RoomSpec
		ok   bool
	}{
		{"screened static", RoomSpec{Kind: KindStatic}, true},
		{"screened dynamic", RoomSpec{Kind: KindDynamic}, true},
		{"exempt static with a secret", RoomSpec{Kind: KindStatic, AttachSecretRef: secret, Screening: ScreeningExempt}, true},
		{"exempt static without a secret", RoomSpec{Kind: KindStatic, Screening: ScreeningExempt}, false},
		{"exempt static with a half secret", RoomSpec{Kind: KindStatic, AttachSecretRef: &SecretKeyRef{Name: "x"}, Screening: ScreeningExempt}, false},
		{"exempt dynamic", RoomSpec{Kind: KindDynamic, AttachSecretRef: secret, Screening: ScreeningExempt}, false},
		{"unknown value", RoomSpec{Kind: KindStatic, AttachSecretRef: secret, Screening: "off"}, false},
	} {
		err := ValidateScreening(tc.spec)
		if tc.ok != (err == nil) {
			t.Errorf("%s: ValidateScreening = %v, want ok=%v", tc.name, err, tc.ok)
		}
		if !tc.ok && tc.spec.Screening == ScreeningExempt && !errors.Is(err, ErrScreeningNotAllowed) {
			t.Errorf("%s: %v, want ErrScreeningNotAllowed", tc.name, err)
		}
		room := &Room{Spec: tc.spec}
		wantExempt := tc.ok && tc.spec.Screening == ScreeningExempt
		if got := room.ScreeningExempt(); got != wantExempt {
			t.Errorf("%s: ScreeningExempt() = %v, want %v (an invalid exemption fails closed)", tc.name, got, wantExempt)
		}
	}
	var nilRoom *Room
	if nilRoom.ScreeningExempt() {
		t.Error("a nil room is exempt")
	}
}

// The field round-trips under the CRD's property name and is omitted when
// empty, so a pre-R40 room's spec marshals byte-identically.
func TestScreeningFieldRoundTrips(t *testing.T) {
	var r Room
	if err := json.Unmarshal([]byte(`{"spec":{"kind":"static","attachSecretRef":{"name":"s","key":"k"},"screening":"exempt"}}`), &r); err != nil {
		t.Fatal(err)
	}
	if r.Spec.Screening != ScreeningExempt || !r.ScreeningExempt() {
		t.Fatalf("spec = %+v", r.Spec)
	}
	out, err := json.Marshal(RoomSpec{Kind: KindStatic})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "screening") {
		t.Fatalf("an unscreened spec marshals the field: %s", out)
	}
}

// R74 (docs/76 item 33): a party wall is a static room with spec.pop and,
// optionally, its own participant cap. Both round-trip under the CRD's
// property names and are omitted when empty, so a pre-R74 spec marshals
// byte-identically.
func TestPopAndMaxParticipantsRoundTrip(t *testing.T) {
	var r Room
	if err := json.Unmarshal([]byte(`{"spec":{"kind":"static","pop":"assembly-2026","maxBroadcasts":40,"maxParticipants":200}}`), &r); err != nil {
		t.Fatal(err)
	}
	if r.Spec.Pop != "assembly-2026" || r.Spec.MaxParticipants != 200 || r.Spec.MaxBroadcasts != 40 {
		t.Fatalf("spec = %+v", r.Spec)
	}
	cp := r.DeepCopy()
	if cp.Spec.Pop != r.Spec.Pop || cp.Spec.MaxParticipants != r.Spec.MaxParticipants {
		t.Errorf("deepcopy lost the fields: %+v", cp.Spec)
	}
	out, err := json.Marshal(RoomSpec{Kind: KindStatic})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "pop") || strings.Contains(string(out), "maxParticipants") {
		t.Fatalf("an ordinary spec marshals the fields: %s", out)
	}
	var fr FileRoom
	if err := json.Unmarshal([]byte(`{"code":"lan-wall","maxParticipants":120}`), &fr); err != nil {
		t.Fatal(err)
	}
	if fr.MaxParticipants != 120 {
		t.Errorf("FileRoom.MaxParticipants = %d", fr.MaxParticipants)
	}
}

func TestValidateMumble(t *testing.T) {
	for name, tc := range map[string]struct {
		m  *MumbleIntegration
		ok bool
	}{
		"none":              {nil, true},
		"root":              {&MumbleIntegration{}, true},
		"path":              {&MumbleIntegration{Channel: "Friends/Gaming"}, true},
		"temporary":         {&MumbleIntegration{Temporary: true}, true},
		"temporary w/ path": {&MumbleIntegration{Temporary: true, Channel: "x"}, false},
		"control char":      {&MumbleIntegration{Channel: "a\nb"}, false},
		"too long":          {&MumbleIntegration{Channel: strings.Repeat("x", MaxMumbleChannelLen+1)}, false},
	} {
		if err := ValidateMumble(tc.m); (err == nil) != tc.ok {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// R89 (docs/93 D25): a room's camera setting is spec.cameras, and the rooms
// file's cameras. Both are omitted when false, so a room without cameras
// marshals byte-identically to one from before R89. The deny-list is
// status.cameraDenied, keyed by home generation and participant, and a copy
// of a Room shares none of it.
func TestCamerasFieldAndDenyListRoundTrip(t *testing.T) {
	var r Room
	if err := json.Unmarshal([]byte(`{"spec":{"kind":"dynamic","cameras":true},"status":{"cameraDenied":[{"generation":3,"participant":7,"until":"2026-11-29T12:00:00Z"}]}}`), &r); err != nil {
		t.Fatal(err)
	}
	until := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	if !r.Spec.Cameras || len(r.Status.CameraDenied) != 1 || !r.Status.CameraDenied[0].Until.Time.Equal(until) {
		t.Fatalf("room = %+v", r)
	}
	if !r.Status.Denies(3, 7, until.Add(-time.Second)) {
		t.Fatal("the entry does not deny before its time")
	}
	for _, tc := range []struct {
		gen  int64
		pid  uint16
		when time.Time
	}{
		{3, 7, until},                   // at its time: over
		{4, 7, until.Add(-time.Second)}, // a new home's participant 7 is someone else
		{3, 8, until.Add(-time.Second)}, // another participant
	} {
		if r.Status.Denies(tc.gen, tc.pid, tc.when) {
			t.Fatalf("Denies(%d, %d, %s) = true", tc.gen, tc.pid, tc.when)
		}
	}
	cp := r.DeepCopy()
	cp.Status.CameraDenied[0].Participant = 99
	cp.Status.CameraDenied[0].Until.Time = until.Add(time.Hour)
	if r.Status.CameraDenied[0].Participant != 7 || !r.Status.CameraDenied[0].Until.Time.Equal(until) {
		t.Fatal("DeepCopy aliases the deny-list")
	}

	for name, v := range map[string]any{"spec": RoomSpec{Kind: KindStatic}, "status": RoomStatus{}, "file room": FileRoom{Code: "faces"}} {
		out, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(strings.ToLower(string(out)), "camera") {
			t.Fatalf("a %s without cameras marshals a camera field: %s", name, out)
		}
	}
	var fr FileRoom
	if err := json.Unmarshal([]byte(`{"code":"faces","cameras":true}`), &fr); err != nil || !fr.Cameras {
		t.Fatalf("FileRoom = %+v, %v", fr, err)
	}
}

// docs/100 D26: a keeper's override holds only while spec.askToJoin is what
// it was set against, and nothing asks without cameras.
func TestAskToJoinOn(t *testing.T) {
	for name, tc := range map[string]struct {
		spec RoomSpec
		o    *AskToJoinOverride
		want bool
	}{
		"off":                        {RoomSpec{Cameras: true}, nil, false},
		"spec on":                    {RoomSpec{Cameras: true, AskToJoin: true}, nil, true},
		"no cameras":                 {RoomSpec{AskToJoin: true}, nil, false},
		"override off":               {RoomSpec{Cameras: true, AskToJoin: true}, &AskToJoinOverride{On: false, Spec: true}, false},
		"override on":                {RoomSpec{Cameras: true}, &AskToJoinOverride{On: true, Spec: false}, true},
		"operator edit voids it":     {RoomSpec{Cameras: true, AskToJoin: true}, &AskToJoinOverride{On: false, Spec: false}, true},
		"operator edit voids it off": {RoomSpec{Cameras: true}, &AskToJoinOverride{On: true, Spec: true}, false},
	} {
		r := &Room{Spec: tc.spec, Status: RoomStatus{AskToJoin: tc.o}}
		if got := r.AskToJoinOn(); got != tc.want {
			t.Errorf("%s: AskToJoinOn = %v, want %v", name, got, tc.want)
		}
	}
	var nilRoom *Room
	if nilRoom.AskToJoinOn() {
		t.Error("nil room asks")
	}
}
