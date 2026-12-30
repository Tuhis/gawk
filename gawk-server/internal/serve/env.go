package serve

import (
	"errors"
	"fmt"
	"net"
	"os"

	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// Env is where this process runs: its pod identity (the downward API's
// POD_NAME, POD_IP and POD_NAMESPACE) and its Kubernetes clients. Only
// cluster mode needs the clients; a single-pod relay never touches the API.
//
// Run resolves it once, from the pod's own environment unless Options.Env
// supplies one, so the real wiring can be run against fake clients: a fleet
// assembled by hand in a test is the "wired only in the test helper" failure
// CODE-REVIEW.md describes.
type Env struct {
	PodName   string
	PodIP     string
	Namespace string
	// Kube serves the broadcast and PoP Leases; Dynamic the Room and Pop CRs.
	// Both are nil without cluster mode.
	Kube    kubernetes.Interface
	Dynamic dynamic.Interface
}

// resolveEnv returns the environment every builder reads: env when one was
// supplied, else the pod's own. In cluster mode it requires a complete pod
// identity and, for the pod's own, builds both Kubernetes clients.
func resolveEnv(env *Env, clusterMode bool) (*Env, error) {
	if env == nil {
		env = &Env{
			PodName:   os.Getenv("POD_NAME"),
			PodIP:     os.Getenv("POD_IP"),
			Namespace: os.Getenv("POD_NAMESPACE"),
		}
		if clusterMode {
			if err := env.connect(); err != nil {
				return nil, fmt.Errorf("cluster-mode requires in-cluster kubernetes config: %w", err)
			}
		}
	}
	if clusterMode && (env.PodName == "" || env.PodIP == "" || env.Namespace == "") {
		return nil, errors.New("cluster-mode requires POD_NAME, POD_IP and POD_NAMESPACE (downward API)")
	}
	return env, nil
}

// connect builds both clients from the in-cluster config.
func (e *Env) connect() error {
	restCfg, err := rest.InClusterConfig()
	if err != nil {
		return err
	}
	if e.Kube, err = kubernetes.NewForConfig(restCfg); err != nil {
		return err
	}
	e.Dynamic, err = dynamic.NewForConfig(restCfg)
	return err
}

// identity names this process: POD_NAME in a cluster, the hostname
// otherwise, so a single-node deployment is still attributable, and fallback
// when neither is available.
func (e *Env) identity(fallback string) string {
	if e.PodName != "" {
		return e.PodName
	}
	if host, err := os.Hostname(); err == nil && host != "" {
		return host
	}
	return fallback
}

// advertise is the address other pods dial: the pod's IP with the relay's
// port.
func (e *Env) advertise(listen string) (string, error) {
	_, port, err := net.SplitHostPort(listen)
	if err != nil {
		return "", fmt.Errorf("cluster-mode: cannot derive advertise port from -addr %q: %w", listen, err)
	}
	return net.JoinHostPort(e.PodIP, port), nil
}
