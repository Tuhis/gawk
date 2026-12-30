package roomcluster

import (
	"context"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
)

// ctxRooms wraps the store's client so a test sees each CR read's context,
// which the fake client ignores, and can hold or fail the read. Outside the
// fake for the reason parkedSecrets is.
type ctxRooms struct {
	dynamic.Interface
	before func(ctx context.Context) error
}

func (c *ctxRooms) Resource(gvr schema.GroupVersionResource) dynamic.NamespaceableResourceInterface {
	return ctxResource{NamespaceableResourceInterface: c.Interface.Resource(gvr), c: c}
}

type ctxResource struct {
	dynamic.NamespaceableResourceInterface
	c *ctxRooms
}

func (r ctxResource) Namespace(ns string) dynamic.ResourceInterface {
	return ctxNamespace{ResourceInterface: r.NamespaceableResourceInterface.Namespace(ns), c: r.c}
}

type ctxNamespace struct {
	dynamic.ResourceInterface
	c *ctxRooms
}

func (n ctxNamespace) Get(ctx context.Context, name string, o metav1.GetOptions, sub ...string) (*unstructured.Unstructured, error) {
	if err := n.c.before(ctx); err != nil {
		return nil, err
	}
	return n.ResourceInterface.Get(ctx, name, o, sub...)
}
