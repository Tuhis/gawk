package events

import (
	"encoding/json"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R100 (docs/103 D13, OD9, OD16): report events name the target and never
// the reporter. The portal keeps the reporter's nickname and keyed hash; no
// event, on any channel, carries them or anybody's address.

var reportTypes = []string{TypeReportReceived, TypeReportReminded, TypeReportResolved}

// reporterShaped matches a property that could carry the reporter or an
// address: anything naming a reporter, an IP, an address, a remote end or a
// hash. `reporters` — the distinct-reporter COUNT — is the one allowed
// reporter-word, and it is an integer.
var reporterShaped = regexp.MustCompile(`(?i)(reporter|^ip$|ips?$|addr|address|remote|hash|peer)`)

// reporterProperties returns every property in a schema document, at any
// depth, whose name could carry the reporter or an address — the check the
// report schemas must pass and a planted property must fail.
func reporterProperties(raw []byte) ([]string, error) {
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	var out []string
	walkSchema(doc, "", func(path string, node map[string]any) {
		props, _ := node["properties"].(map[string]any)
		for name, p := range props {
			if name == "reporters" {
				if pm, _ := p.(map[string]any); pm["$ref"] == "common.json#/$defs/count" {
					continue
				}
			}
			if reporterShaped.MatchString(name) {
				out = append(out, path+"/"+name)
			}
		}
	})
	sort.Strings(out)
	return out, nil
}

func TestReportSchemasCarryNoReporterAndNoAddress(t *testing.T) {
	c := load(t)
	for _, tp := range reportTypes {
		got, err := reporterProperties(c.schemas[SchemaFile(tp)])
		if err != nil {
			t.Fatal(err)
		}
		if len(got) > 0 {
			t.Errorf("schema of %s declares %v: a report event never carries an address, a reporter nickname or a reporter hash (docs/103 D13)", tp, got)
		}
		// The vector, as a consumer sees it: no key or value shaped like
		// either. The fixture is fictional, so an address there would be a
		// producer pattern someone copied.
		var v struct {
			Data map[string]any `json:"data"`
		}
		if err := json.Unmarshal(c.vectors[tp], &v); err != nil {
			t.Fatal(err)
		}
		for k := range v.Data {
			if k != "reporters" && reporterShaped.MatchString(k) {
				t.Errorf("vector %s carries %q", tp, k)
			}
		}
		if n, ok := v.Data["reporters"].(float64); !ok || n < 0 {
			t.Errorf("vector %s: reporters = %v, want a count", tp, v.Data["reporters"])
		}
	}
	// The Go shapes too: a field a producer could fill is a field that will
	// one day be filled.
	for _, typ := range []reflect.Type{reflect.TypeOf(ReportReceivedData{}), reflect.TypeOf(ReportRemindedData{}), reflect.TypeOf(ReportResolvedData{})} {
		for _, f := range reflect.VisibleFields(typ) {
			name := strings.Split(f.Tag.Get("json"), ",")[0]
			if name != "" && name != "reporters" && reporterShaped.MatchString(name) {
				t.Errorf("%s.%s (%q) could carry the reporter or an address", typ.Name(), f.Name, name)
			}
		}
	}
}

// TestReporterCheckCatchesAPlantedProperty proves the check above is not
// vacuous: each forbidden shape, planted in a report schema, is found.
func TestReporterCheckCatchesAPlantedProperty(t *testing.T) {
	c := load(t)
	for _, planted := range []string{"reporterNickname", "reporterHash", "reporterAddr", "remoteIp", "address", "addressHash", "reporters"} {
		var doc map[string]any
		if err := json.Unmarshal(c.schemas[SchemaFile(TypeReportReceived)], &doc); err != nil {
			t.Fatal(err)
		}
		// A planted `reporters` that is not the count is a list of who.
		doc["properties"].(map[string]any)[planted] = map[string]any{"type": "array", "items": map[string]any{"type": "string"}}
		raw, _ := json.Marshal(doc)
		got, err := reporterProperties(raw)
		if err != nil {
			t.Fatal(err)
		}
		if len(got) == 0 {
			t.Errorf("a planted %q was not found", planted)
		}
	}
}

// TestReportVocabulariesMatchTheirSources holds the schema enums, the Go
// constants, the wire's category names and adminapi's target words equal.
func TestReportVocabulariesMatchTheirSources(t *testing.T) {
	c := load(t)
	var common struct {
		Defs map[string]struct {
			Enum []string `json:"enum"`
		} `json:"$defs"`
	}
	if err := json.Unmarshal(c.schemas[CommonSchemaFile], &common); err != nil {
		t.Fatal(err)
	}
	var wireNames []string
	for v := uint8(1); v <= wire.ReportCategoryOther; v++ {
		wireNames = append(wireNames, wire.ReportCategoryName(v))
	}
	for _, tc := range []struct {
		def  string
		want []string
	}{
		{"reportCategory", ReportCategories()},
		{"reportCategory", wireNames},
		{"reportResolution", ReportResolutions()},
		{"reportTargetKind", []string{ReportTargetStream, ReportTargetPerson, ReportTargetVoiceUser}},
		{"reportTargetKind", []string{adminapi.ReportTargetStream, adminapi.ReportTargetPerson, adminapi.ReportTargetVoiceUser}},
	} {
		if got := common.Defs[tc.def].Enum; !reflect.DeepEqual(got, tc.want) {
			t.Errorf("common.json %s = %v, want %v", tc.def, got, tc.want)
		}
	}
}

// TestReportEventsAreModerationRows: every unfiltered webhook receives them,
// as it receives content_flag.raised (D13).
func TestReportEventsAreModerationRows(t *testing.T) {
	for _, tp := range reportTypes {
		row := strings.TrimPrefix(tp, TypePrefix)
		if got, ok := ModerationType(row); !ok || got != tp {
			t.Errorf("ModerationType(%q) = %q, %v; want %s", row, got, ok, tp)
		}
	}
	c := load(t)
	webhook := c.channelTypes("webhook")
	for _, tp := range reportTypes {
		found := false
		for _, typ := range webhook {
			if typ == tp {
				found = true
			}
		}
		if !found {
			t.Errorf("%s is not on the AsyncAPI webhook channel", tp)
		}
	}
}
