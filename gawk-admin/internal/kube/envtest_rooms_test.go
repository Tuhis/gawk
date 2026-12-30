package kube_test

import (
	"errors"
	"os"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"

	"github.com/Tuhis/gawk/gawk-admin/internal/kube"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// TestEnvtestRoomCRDAcceptsTheRoomClientsPayload is RM7's schema check: the
// RoomClient's real static-room payload — annotation, displayCode, the
// attachSecretRef, the merge patch a rotation applies — against the relay
// chart's Room CRD schema on a real API server, the gap the Ban twin in
// envtest_test.go closed for bans. A payload the schema pruned or rejected
// would make every portal-created room silently un-joinable while the portal
// reported success.
//
// Skips if the relay chart's crd-room.yaml is absent (a checkout predating
// RM3), and without KUBEBUILDER_ASSETS like every envtest.
func TestEnvtestRoomCRDAcceptsTheRoomClientsPayload(t *testing.T) {
	if _, err := os.Stat(roomCRDTemplate); err != nil {
		t.Skipf("the relay chart's Room CRD template (%s) is absent; skipping", roomCRDTemplate)
	}
	cfg, ns := startEnv(t, roomCRDTemplate)
	ctx := t.Context()

	rc, err := kube.NewRoomClient(cfg, ns)
	if err != nil {
		t.Fatalf("NewRoomClient: %v", err)
	}
	secret, err := rc.CreateStatic(ctx, kube.StaticRoom{
		Code: "TuhisRoom", DisplayName: "Tuhis' room", MaxBroadcasts: 4, WithAttachSecret: true,
	})
	if err != nil {
		t.Fatalf("the real API server rejected the room client's create payload: %v", err)
	}
	if secret == "" {
		t.Fatal("no attach secret returned")
	}
	// The rotation path patches the CR: the merge patch must survive the
	// schema too, and the annotation must not be pruned as unknown metadata.
	if _, err := rc.RotateSecret(ctx, "tuhisroom"); err != nil {
		t.Fatalf("the rotation path was rejected: %v", err)
	}
	obj, err := rc.Get(ctx, "tuhisroom")
	if err != nil || obj.Err != nil {
		t.Fatalf("Get: %v / %v", err, obj.Err)
	}
	if !obj.Managed {
		t.Fatal("the managed annotation did not round-trip")
	}
	if obj.Room.Spec.DisplayCode != "TuhisRoom" || obj.Room.Spec.AttachSecretRef == nil || obj.Room.Spec.MaxBroadcasts != 4 {
		t.Fatalf("the schema pruned part of the spec: %+v", obj.Room.Spec)
	}
	// R79 (docs/80 D13): the voice mapping survives the schema on create
	// and through SetMumble's merge patch — a channel, the root channel (an
	// empty object the schema must not prune away) and removal.
	if _, err := rc.CreateStatic(ctx, kube.StaticRoom{Code: "friends", Mumble: &rooms.MumbleIntegration{Channel: "Friends/Gaming"}}); err != nil {
		t.Fatalf("create with a voice mapping rejected: %v", err)
	}
	if got, err := rc.Get(ctx, "friends"); err != nil || got.Room.Spec.Integrations.Mumble == nil || got.Room.Spec.Integrations.Mumble.Channel != "Friends/Gaming" {
		t.Fatalf("the schema pruned the voice mapping: %+v, %v", got.Room.Spec.Integrations, err)
	}
	for _, m := range []*rooms.MumbleIntegration{{}, {Channel: "Raid"}, nil} {
		_, after, err := rc.SetMumble(ctx, "friends", m, nil)
		if err != nil {
			t.Fatalf("SetMumble(%+v) rejected: %v", m, err)
		}
		got := after.Room.Spec.Integrations.Mumble
		if (got == nil) != (m == nil) || (got != nil && *got != *m) {
			t.Fatalf("SetMumble(%+v) stored %+v", m, got)
		}
	}
	// R89 (docs/93 D25): the camera setting survives the schema on create
	// and through SetCameras' merge patch, on and off.
	if _, err := rc.CreateStatic(ctx, kube.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatalf("create with cameras rejected: %v", err)
	}
	if got, err := rc.Get(ctx, "faces"); err != nil || !got.Room.Spec.Cameras {
		t.Fatalf("the schema pruned spec.cameras: %+v, %v", got.Room.Spec, err)
	}
	for _, on := range []bool{false, true, false} {
		_, after, err := rc.SetCameras(ctx, "faces", on, nil)
		if err != nil || after.Room.Spec.Cameras != on {
			t.Fatalf("SetCameras(%v): stored %v, %v", on, after.Room.Spec.Cameras, err)
		}
	}
	if _, err := rc.DeleteExisting(ctx, "faces", nil); err != nil {
		t.Fatalf("DeleteExisting(faces): %v", err)
	}
	if _, err := rc.DeleteExisting(ctx, "friends", nil); err != nil {
		t.Fatalf("DeleteExisting(friends): %v", err)
	}

	// A secret-less room, then an explicit delete of each — the Secret goes
	// with the managed one.
	if _, err := rc.CreateStatic(ctx, kube.StaticRoom{Code: "open"}); err != nil {
		t.Fatalf("secret-less create rejected: %v", err)
	}
	for _, name := range []string{"tuhisroom", "open"} {
		if _, err := rc.DeleteExisting(ctx, name, nil); err != nil {
			t.Fatalf("DeleteExisting(%s): %v", name, err)
		}
	}
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatalf("clientset: %v", err)
	}
	if _, err := cs.CoreV1().Secrets(ns).Get(ctx, kube.RoomSecretName("tuhisroom"), metav1.GetOptions{}); err == nil {
		t.Fatal("the portal's attach Secret outlived its room")
	}

	// And the schema is ON: an unknown spec.kind is enum-rejected.
	dc, err := dynamic.NewForConfig(cfg)
	if err != nil {
		t.Fatalf("dynamic client: %v", err)
	}
	bad := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": rooms.SchemeGroupVersion.String(),
		"kind":       rooms.Kind,
		"metadata":   map[string]any{"name": "badkind"},
		"spec":       map[string]any{"kind": "ephemeral"},
	}}
	if _, err := dc.Resource(rooms.GroupVersionResource).Namespace(ns).Create(ctx, bad, metav1.CreateOptions{}); err == nil {
		t.Fatal("the schema accepted an unknown spec.kind — OpenAPI validation is not in force")
	}

	// R60 (docs/62 D2, D4): the creator stamp survives the real API server,
	// and a guarded delete is bound to the object its check saw. The check
	// itself swaps the room for a new one of the same name — the race the UID
	// precondition exists for — and the API server must refuse the delete,
	// leaving the newcomer standing.
	if _, err := rc.CreateStatic(ctx, kube.StaticRoom{Code: "botroom", CreatedBy: "bot-sub"}); err != nil {
		t.Fatalf("stamped create rejected: %v", err)
	}
	stamped, err := rc.Get(ctx, "botroom")
	if err != nil || stamped.CreatedBy != "bot-sub" {
		t.Fatalf("the creator stamp did not round-trip: %+v, %v", stamped, err)
	}
	_, err = rc.DeleteExisting(ctx, "botroom", func(kube.RoomObject) error {
		if _, err := rc.DeleteExisting(ctx, "botroom", nil); err != nil {
			return err
		}
		_, err := rc.CreateStatic(ctx, kube.StaticRoom{Code: "botroom", CreatedBy: "someone-else"})
		return err
	})
	if !errors.Is(err, kube.ErrRoomNotFound) {
		t.Fatalf("delete of a swapped room: err = %v, want ErrRoomNotFound", err)
	}
	survivor, err := rc.Get(ctx, "botroom")
	if err != nil || survivor.CreatedBy != "someone-else" {
		t.Fatalf("the room re-created under the checked name was deleted unchecked: %+v, %v", survivor, err)
	}
}
