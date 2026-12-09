package serve

import (
	"errors"
	"os"

	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// Env is where this process runs: its pod identity (the downward API's
// POD_NAME, POD_IP and POD_NAMESPACE) and its Kubernetes clients. Only
// cluster mode reads it; a single-pod relay never touches the API.
//
// Run resolves it from the pod's own environment unless Options.Env supplies
// one. It exists so the real wiring can be run against fake clients: each
// cluster builder used to call rest.InClusterConfig and os.Getenv itself, so
// no test could start Run in cluster mode, and the tests that needed a
// fleet assembled one by hand, which is the "wired only in the test helper"
// failure CODE-REVIEW.md describes.
type Env struct {
	PodName   string
	PodIP     string
	Namespace string
	// Kube serves the broadcast and PoP Leases; Dynamic the Room and Pop CRs.
	Kube    kubernetes.Interface
	Dynamic dynamic.Interface
}

// errNotInCluster wraps what rest.InClusterConfig said; each builder adds
// what it needed the cluster for.
var errNotInCluster = errors.New("no in-cluster kubernetes config")

// inClusterEnv reads the pod's environment and builds both clients.
func inClusterEnv() (*Env, error) {
	restCfg, err := rest.InClusterConfig()
	if err != nil {
		return nil, errors.Join(errNotInCluster, err)
	}
	kube, err := kubernetes.NewForConfig(restCfg)
	if err != nil {
		return nil, err
	}
	dyn, err := dynamic.NewForConfig(restCfg)
	if err != nil {
		return nil, err
	}
	return &Env{
		PodName:   os.Getenv("POD_NAME"),
		PodIP:     os.Getenv("POD_IP"),
		Namespace: os.Getenv("POD_NAMESPACE"),
		Kube:      kube,
		Dynamic:   dyn,
	}, nil
}

// envOr returns env when one was supplied and the pod's own otherwise.
func envOr(env *Env) (*Env, error) {
	if env != nil {
		return env, nil
	}
	return inClusterEnv()
}

// podName is the pod's name from a supplied Env, else POD_NAME.
func podName(env *Env) string {
	if env != nil && env.PodName != "" {
		return env.PodName
	}
	return os.Getenv("POD_NAME")
}

// podIP is the pod's address from a supplied Env, else POD_IP.
func podIP(env *Env) string {
	if env != nil && env.PodIP != "" {
		return env.PodIP
	}
	return os.Getenv("POD_IP")
}
