package serve

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"

	"github.com/Tuhis/gawk/gawk-server/internal/popsrv/popsrvtest"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// R39 (PR #280 review): the ban source's first events come within
// milliseconds of its start and reach terminate(), which reads the edge
// manager and, through the hub's hooks, the coordinator. The stake is not
// only a data race: a kill actuated before the coordinator is connected
// tears the broadcast down here and never deletes its origin Lease, so the
// rest of the fleet keeps routing viewers to a dead origin.
//
// A PreRun hook runs between the connect and the start phase. There nothing
// has acted yet; after it, the file source's synchronous startup load kills a
// live broadcast, and in cluster mode its Lease goes with it. Without
// -cluster-mode the kill works all the same: enforcement is not a federation
// feature (docs/42 §4.3).
func TestABanPresentAtStartupKillsThroughAConnectedRelay(t *testing.T) {
	for _, clusterMode := range []bool{true, false} {
		t.Run(fmt.Sprintf("cluster=%v", clusterMode), func(t *testing.T) {
			noKube(t)
			popsrvtest.DisableWatchListClient(t)
			kube := fake.NewClientset()
			dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
				map[schema.GroupVersionResource]string{rooms.GroupVersionResource: rooms.ListKind})
			bansFile := filepath.Join(t.TempDir(), "bans.json")
			args := []string{"-addr", "127.0.0.1:0", "-metrics-addr", "off", "-rooms", "-moderation-source", "file:" + bansFile}
			if clusterMode {
				args = append(args, "-cluster-mode", "-internal-psk", "psk", "-internal-server-name", "relay.example",
					"-resume-token-key", strings.Repeat("ab", 32))
			}
			leases := kube.CoordinationV1().Leases("gawk")
			countLeases := func(ctx context.Context) int {
				l, err := leases.List(ctx, metav1.ListOptions{})
				if err != nil {
					t.Error(err)
				}
				return len(l.Items)
			}

			bans := func(w Wired) (n int) {
				for _, c := range w.Bans.ActiveCounts(time.Now()) {
					n += c
				}
				return n
			}

			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var id string
			done := make(chan error, 1)
			go func() {
				done <- Run(ctx, parseCfg(t, args...), devCertFunc(t), slog.New(slog.DiscardHandler), Options{
					Env: &Env{PodName: "relay-0", PodIP: "10.0.0.7", Namespace: "gawk", Kube: kube, Dynamic: dyn},
					PreRun: []func(Wired) error{func(w Wired) error {
						if n := len(kube.Actions()) + len(dyn.Actions()); n != 0 {
							t.Errorf("%d Kubernetes calls before the start phase", n)
						}
						if n := bans(w); n != 0 {
							t.Errorf("%d bans loaded before the start phase", n)
						}
						var err error
						if id, _, err = w.Registry.StartPublish(""); err != nil {
							return err
						}
						if clusterMode {
							if _, err := w.Coord.Claim(ctx, id, false); err != nil {
								return err
							}
							if n := countLeases(ctx); n != 1 {
								t.Errorf("%d Leases after the claim, want 1", n)
							}
						}
						return os.WriteFile(bansFile, []byte(`[{"target":{"type":"broadcastId","value":"`+id+`"},"reason":"kill"}]`), 0o600)
					}},
					Extra: []func(context.Context, Wired) error{func(ctx context.Context, w Wired) error {
						defer cancel()
						if n := bans(w); n != 1 {
							t.Errorf("%d bans loaded after the start phase, want 1", n)
						}
						if _, _, known := w.Registry.BroadcastState(id); known {
							t.Error("the banned broadcast survived the ban source's first load")
						}
						if clusterMode {
							if n := countLeases(ctx); n != 0 {
								t.Error("the killed broadcast's origin Lease is still there")
							}
						}
						return nil
					}},
				})
			}()
			select {
			case err := <-done:
				if err != nil {
					t.Fatalf("Run = %v", err)
				}
			case <-time.After(30 * time.Second):
				t.Fatal("Run did not return")
			}
		})
	}
}
