#!/usr/bin/env bash
# The deploy files, applied for real (docs/92 PX3 criterion 3): a kind
# cluster (containerd, and kindnet, which enforces NetworkPolicy), a stock
# murmur with gawk-mmproxy patched into its pod by kustomization.yaml, and
# probe pods. It checks what docs/92 promises of these exact files:
#
#   1. a probe in a pod labelled as the bridge reaches murmur through the
#      proxy, and murmur logs the header's address (uid 65532 + the file
#      capability under containerd: allowPrivilegeEscalation must be true);
#   2. a pod without the label can't reach the proxy's port at all (D9);
#   2b. nor can a pod with the bridge's label in another namespace (pods
#      choose their own labels; the policy names the bridge's namespace);
#   3. with the routes init container denied NET_ADMIN, murmur's pod still
#      starts and is Ready, and the proxy refuses with a FIN (D4, D5, D15);
#   4. with the proxy failing closed while murmur stays up (murmur's port
#      pointed elsewhere), murmur's pod stays Ready and in its endpoints
#      (D15);
#   5. killing `serve` restarts the container, and murmur's pod is Ready
#      again and proxying afterwards (D15, §8). The brief NotReady between
#      is not asserted: it can be shorter than any poll.
#
#   gawk-mmproxy/deploy/k8s/kind-test.sh            # builds, creates, tests, deletes
#   KEEP_CLUSTER=1 gawk-mmproxy/deploy/k8s/kind-test.sh
#
# Env: KIND_CLUSTER (default gawk-mmproxy), KIND_NODE_IMAGE, MMPROXY_IMAGE
# (default: built from the repository as gawk-mmproxy:kind), KIND_KUBECONFIG
# (default: a temporary file; the caller's kubeconfig is never written).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
cluster="${KIND_CLUSTER:-gawk-mmproxy}"
image="${MMPROXY_IMAGE:-gawk-mmproxy:kind}"
ns=mmproxy-kind
ctx="kind-$cluster"
k() { kubectl --context "$ctx" -n "$ns" "$@"; }
fail() { echo "::error::kind-test: $*" >&2; k get pods -o wide >&2 || true; k logs deploy/murmur --all-containers --tail=40 >&2 || true; exit 1; }
work=$(mktemp -d)
# Its own kubeconfig: never write the caller's.
export KUBECONFIG="${KIND_KUBECONFIG:-$work/kubeconfig}"

cleanup() {
  rm -rf "$work"
  if [[ -z "${KEEP_CLUSTER:-}" ]]; then kind delete cluster --name "$cluster" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

if [[ -z "${MMPROXY_IMAGE:-}" ]]; then
  docker build -q -f "$repo/gawk-mmproxy/deploy/Dockerfile" -t "$image" "$repo" >/dev/null
fi
# The probe: a static binary in a tiny image, test only.
(cd "$repo/gawk-mmproxy" && CGO_ENABLED=0 go build -o "$work/probe" ./testdata/probe)
printf 'FROM alpine:3.24\nCOPY probe /probe\nENTRYPOINT ["/probe"]\n' > "$work/Dockerfile"
docker build -q -t gawk-mmproxy-probe:kind "$work" >/dev/null

if ! kind get clusters 2>/dev/null | grep -qx "$cluster"; then
  kind create cluster --name "$cluster" ${KIND_NODE_IMAGE:+--image "$KIND_NODE_IMAGE"} --wait 120s
fi
kind export kubeconfig --name "$cluster" >/dev/null
load() {
  # `kind load` imports with --all-platforms, which fails for a pulled
  # multi-platform image under Docker's containerd image store ("content
  # digest ... not found"); import the one platform by hand instead.
  kind load docker-image --name "$cluster" "$1" >/dev/null 2>&1 && return 0
  local node
  for node in $(kind get nodes --name "$cluster"); do
    docker save --platform "linux/$(go env GOARCH)" "$1" | docker exec -i "$node" ctr --namespace=k8s.io images import - >/dev/null || return 1
  done
}
retry() { # what... : five tries, backing off, each failure's output shown
  local n out
  for n in 1 2 3 4 5; do
    out=$("$@" 2>&1) && return 0
    echo "kind-test: try $n of 5 failed: $*: $out" >&2
    [[ $n == 5 ]] || sleep $((n * 10))
  done
  return 1
}
# murmur, the one image the test doesn't build, is pulled by the runner's
# Docker and loaded, never by the kind node: the node has no registry
# mirror and no Docker Hub credentials, and its pulls failed in CI as
# ImagePullBackOff with no cause logged (docs/92 F21). The rendered murmur
# gets imagePullPolicy: Never, so a missing image fails the rollout instead
# of starting a pull. Only if the runner's copy can't be exported (a store
# missing the image's layers, F21) does the node pull it, with retries.
murmur_image=$(sed -n 's#^ *image: \(mumblevoip/mumble-server:[^ ]*\)$#\1#p' "$here/example/murmur.yaml")
[[ -n "$murmur_image" ]] || { echo "::error::kind-test: no murmur image in example/murmur.yaml" >&2; exit 1; }
retry docker pull --platform "linux/$(go env GOARCH)" "$murmur_image" || { echo "::error::kind-test: pulling $murmur_image" >&2; exit 1; }
if ! load "$murmur_image"; then
  echo "kind-test: $murmur_image didn't export from Docker (F21); the node pulls it" >&2
  for node in $(kind get nodes --name "$cluster"); do
    retry docker exec "$node" crictl pull "$murmur_image" || { echo "::error::kind-test: $node pulling $murmur_image" >&2; exit 1; }
  done
fi
for i in "$image" gawk-mmproxy-probe:kind; do load "$i"; done
kubectl --context "$ctx" create namespace "$ns" --dry-run=client -o yaml | kubectl --context "$ctx" apply -f - >/dev/null

render() { # the shipped files, with the image under test, murmur's loaded
  # image never pulled, and the policy's bridge namespace (CHANGEME: gawk)
  # pointed at this test's namespace
  kubectl kustomize "$here" | sed -e "s#ghcr.io/tuhis/gawk-mmproxy:[0-9][^ ]*#$image#" \
    -e "s#^\( *\)image: $murmur_image\$#&\n\1imagePullPolicy: Never#" \
    -e "s#kubernetes.io/metadata.name: gawk\$#kubernetes.io/metadata.name: $ns#"
}

probe() { # label src [namespace] -> one word
  local label="$1" src="$2" pns="${3:-$ns}" name="probe-$RANDOM"
  local kp=(kubectl --context "$ctx" -n "$pns")
  "${kp[@]}" run "$name" --image=gawk-mmproxy-probe:kind --image-pull-policy=Never --restart=Never \
    --labels="app.kubernetes.io/name=$label" -- -addr "mumble-mmproxy.$ns:64739" -src "$src" >/dev/null
  "${kp[@]}" wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$name" --timeout=60s >/dev/null 2>&1 || true
  "${kp[@]}" logs "$name" 2>/dev/null | head -1
  "${kp[@]}" delete pod "$name" --wait=false >/dev/null 2>&1 || true
}

murmur_saw() { # address: did murmur log a connection from it?
  # Captured, not piped: under pipefail, `kubectl logs | grep -q` fails once
  # grep exits at its match and kubectl's next write gets SIGPIPE. That failed
  # check 1 with the address in the log, and could have passed 2 and 2b wrongly.
  local log
  log=$(k logs deploy/murmur -c murmur) || fail "reading murmur's log"
  grep -qF "New connection: $1:" <<<"$log"
}
ready_pod() { k get pods -l app.kubernetes.io/name=murmur -o jsonpath='{.items[0].status.conditions[?(@.type=="Ready")].status}'; }
in_endpoints() { [[ -n "$(k get endpointslices -l kubernetes.io/service-name=murmur -o jsonpath='{.items[*].endpoints[?(@.conditions.ready==true)].addresses[*]}')" ]]; }

deploy() { # the shipped files, then an optional JSON patch for one variation
  render | k apply -f - >/dev/null
  if [[ -n "${1:-}" ]]; then
    k patch deploy murmur --type=json -p "$1" >/dev/null
  fi
  k rollout status deploy/murmur --timeout=180s >/dev/null || fail "murmur's rollout"
  sleep 3
}

# The index of a container by name, for the JSON patches.
cindex() { # kind name
  k get deploy murmur -o json | python3 -c "import json,sys; d=json.load(sys.stdin); print([c['name'] for c in d['spec']['template']['spec']['$1']].index('$2'))"
}

echo "1. the shipped files: a bridge-labelled probe reaches murmur with its header's address"
deploy
got=$(probe gawk-mumble-bridge 203.0.113.7:40001)
[[ "$got" == ok ]] || fail "bridge probe: $got (want ok)"
murmur_saw 203.0.113.7 || fail "murmur never logged 203.0.113.7"
echo "   ok"

echo "2. a pod without the bridge's label can't reach the proxy (NetworkPolicy)"
got=$(probe something-else 203.0.113.8:40001)
[[ "$got" == timeout || "$got" == refused ]] || fail "unlabelled probe: $got (want timeout)"
murmur_saw 203.0.113.8 && fail "murmur saw the unlabelled probe"
echo "   ok ($got)"

echo "2b. a bridge-labelled pod in another namespace can't reach it either"
kubectl --context "$ctx" create namespace "$ns-other" --dry-run=client -o yaml | kubectl --context "$ctx" apply -f - >/dev/null
got=$(probe gawk-mumble-bridge 203.0.113.12:40001 "$ns-other")
[[ "$got" == timeout || "$got" == refused ]] || fail "bridge-labelled probe from another namespace: $got (want timeout)"
murmur_saw 203.0.113.12 && fail "murmur saw the other namespace's probe"
kubectl --context "$ctx" delete namespace "$ns-other" --wait=false >/dev/null
echo "   ok ($got)"

echo "3. routes init denied NET_ADMIN: murmur's pod still Ready, the proxy refuses with a FIN"
deploy "[{\"op\":\"replace\",\"path\":\"/spec/template/spec/initContainers/$(cindex initContainers mmproxy-routes)/securityContext/capabilities/add\",\"value\":[\"NET_RAW\"]}]"
[[ "$(ready_pod)" == True ]] || fail "murmur's pod not Ready without the routes"
in_endpoints || fail "murmur's pod not in its endpoints without the routes"
got=$(probe gawk-mumble-bridge 203.0.113.9:40001)
[[ "$got" == eof ]] || fail "probe without routes: $got (want eof)"
echo "   ok"

echo "4. the proxy failing closed with murmur up: the pod stays Ready and in its endpoints"
deploy "[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/$(cindex containers mmproxy)/args\",\"value\":[\"serve\",\"-murmur-port\",\"1\"]}]"
got=$(probe gawk-mumble-bridge 203.0.113.10:40001)
[[ "$got" == eof ]] || fail "probe with murmur's port pointed elsewhere: $got (want eof)"
[[ "$(ready_pod)" == True ]] || fail "murmur's pod not Ready while the proxy fails closed"
in_endpoints || fail "murmur's pod left its endpoints while the proxy fails closed"
echo "   ok"

echo "5. killing serve: it restarts, and the pod is Ready and proxying again"
deploy
node=$(kubectl --context "$ctx" get nodes -o jsonpath='{.items[0].metadata.name}')
cid=$(docker exec "$node" crictl ps --name '^mmproxy$' -q | head -1)
[[ -n "$cid" ]] || fail "no mmproxy container on $node"
restarts0=$(k get pods -l app.kubernetes.io/name=murmur -o jsonpath='{.items[0].status.containerStatuses[?(@.name=="mmproxy")].restartCount}')
docker exec "$node" crictl stop -t 0 "$cid" >/dev/null
for _ in $(seq 60); do
  r=$(k get pods -l app.kubernetes.io/name=murmur -o jsonpath='{.items[0].status.containerStatuses[?(@.name=="mmproxy")].restartCount}')
  [[ "$r" -gt "$restarts0" && "$(ready_pod)" == True ]] && break
  sleep 1
done
[[ "$r" -gt "$restarts0" ]] || fail "mmproxy never restarted"
[[ "$(ready_pod)" == True ]] || fail "murmur's pod not Ready after mmproxy's restart"
got=$(probe gawk-mumble-bridge 203.0.113.11:40001)
[[ "$got" == ok ]] || fail "probe after the restart: $got (want ok)"
echo "   ok"
echo "kind-test: all passed"
