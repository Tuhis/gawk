package rooms

import (
	"os"
	"reflect"
	"strings"
	"testing"

	"sigs.k8s.io/yaml"
)

// The chart's Room CRD, read as kubectl and the API server read it
// (sigs.k8s.io/yaml, YAML 1.1). R97's first schema had `required: [on,
// spec]`: YAML 1.1 reads a bare `on` as true, and the API server refused
// the whole CRD (the dev stack's kube-bootstrap caught it). So: every
// `required` entry is a string, and every JSON field of the R97 types is a
// property of the schema under the name the type gives it.
func TestRoomCRDSchemaCarriesTheAskToJoinFields(t *testing.T) {
	raw, err := os.ReadFile("../deploy/charts/gawk-server/templates/crd-room.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, l := range strings.Split(string(raw), "\n") {
		if !strings.Contains(l, "{{") {
			lines = append(lines, l)
		}
	}
	var crd map[string]any
	if err := yaml.Unmarshal([]byte(strings.Join(lines, "\n")), &crd); err != nil {
		t.Fatalf("the CRD does not parse: %v", err)
	}
	var walk func(path string, v any)
	walk = func(path string, v any) {
		switch x := v.(type) {
		case map[string]any:
			if req, ok := x["required"].([]any); ok {
				for _, r := range req {
					if _, ok := r.(string); !ok {
						t.Errorf("%s.required has %v (%T): quote it", path, r, r)
					}
				}
			}
			for k, c := range x {
				walk(path+"."+k, c)
			}
		case []any:
			for _, c := range x {
				walk(path+"[]", c)
			}
		}
	}
	walk("crd", crd)

	schema := crd["spec"].(map[string]any)["versions"].([]any)[0].(map[string]any)["schema"].(map[string]any)["openAPIV3Schema"].(map[string]any)
	props := func(m map[string]any, name string) map[string]any {
		p, ok := m["properties"].(map[string]any)[name].(map[string]any)
		if !ok {
			t.Fatalf("the schema has no property %q", name)
		}
		return p
	}
	spec, status := props(schema, "spec"), props(schema, "status")
	override := props(status, "askToJoin")
	for _, tc := range []struct {
		schema map[string]any
		typ    reflect.Type
		fields []string
	}{
		{spec, reflect.TypeOf(RoomSpec{}), []string{"AskToJoin", "Cameras"}},
		{status, reflect.TypeOf(RoomStatus{}), []string{"AskToJoin", "PassEpoch", "LastOccupied", "PassesRevoked"}},
		{override, reflect.TypeOf(AskToJoinOverride{}), []string{"On", "Spec"}},
	} {
		for _, f := range tc.fields {
			sf, _ := tc.typ.FieldByName(f)
			name := strings.Split(sf.Tag.Get("json"), ",")[0]
			if _, ok := tc.schema["properties"].(map[string]any)[name]; !ok {
				t.Errorf("%s.%s: no %q property in the CRD", tc.typ.Name(), f, name)
			}
		}
	}
}
