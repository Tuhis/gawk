package popsrvtest

import (
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	dynamicfake "k8s.io/client-go/dynamic/fake"

	"github.com/Tuhis/gawk/gawk-server/pops"
)

// A status write that read a Pop before a patch must not undo the patch:
// home writes a Pop's status all the time, and a test's patch it lost left
// the test waiting for a change that was gone.
func TestPopsRejectAWriteFromBeforeAPatch(t *testing.T) {
	client := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
		map[schema.GroupVersionResource]string{pops.GroupVersionResource: pops.ListKind},
		PopObject(&pops.Pop{ObjectMeta: metav1.ObjectMeta{Name: "lan", Namespace: HarnessNamespace}}))
	installPopCAS(client)
	res := client.Resource(pops.GroupVersionResource).Namespace(HarnessNamespace)
	read, err := res.Get(t.Context(), "lan", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	patch := []byte(`{"status":{"message":"patched"}}`)
	if _, err := res.Patch(t.Context(), "lan", types.MergePatchType, patch, metav1.PatchOptions{}, "status"); err != nil {
		t.Fatal(err)
	}
	if _, err := res.UpdateStatus(t.Context(), read, metav1.UpdateOptions{}); !apierrors.IsConflict(err) {
		t.Fatalf("a write from before the patch = %v, want a conflict", err)
	}
}
