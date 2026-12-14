package cortad

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestHealthMaskingAndHiddenWordsGiveTheFixture(t *testing.T) {
	raw, err := os.ReadFile("../test/fixtures/health.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Texts []struct{ Text, Masked string }
		Keys  []struct {
			Key   string
			Label *string
		}
		Bodies []struct{ Body, Masked json.RawMessage }
		Hidden []struct {
			Words        []string
			Text, Masked string
		}
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	on := cleaner{health: true}
	for _, c := range fixture.Texts {
		if got := on.words(c.Text); got != c.Masked {
			t.Errorf("%q\n got %q\nwant %q", c.Text, got, c.Masked)
		}
	}
	for _, c := range fixture.Bodies {
		var got, want any
		masked := maskJSON(c.Body, on)
		if json.Unmarshal([]byte(masked), &got) != nil || json.Unmarshal(c.Masked, &want) != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%s\n got %s\nwant %s", c.Body, masked, c.Masked)
		}
	}
	for _, c := range fixture.Keys {
		want := ""
		if c.Label != nil {
			want = *c.Label
		}
		if got := keyed(c.Key); got != want {
			t.Errorf("keyed(%q) = %q, want %q", c.Key, got, want)
		}
	}
	for _, c := range fixture.Hidden {
		hidden := cleaner{hidden: newHider(addHidden(nil, c.Words))}
		if got := hidden.words(c.Text); got != c.Masked {
			t.Errorf("%v in %q\n got %q\nwant %q", c.Words, c.Text, got, c.Masked)
		}
	}
}

func TestWithHealthOnEverythingUnderAKeyedKeyGoesWholeAndKeptNamesElsewhereStay(t *testing.T) {
	clean := cleaner{health: true, hidden: newHider([]string{"Jane Doe"})}
	body := maskJSON([]byte(`{"messages":[{"role":"user","name":"Jane","content":"Hi, my name is Jane Doe."},`+
		`{"type":"tool_use","name":"lookup_patient","input":{"patient_name":"jane doe","mrn":12345678,`+
		`"address":{"type":"home","street":"12 Main St","lines":["Flat 2",4,true,null]},"reason":"refill for Jane"}}]}`), clean)
	want := `{"messages":[{"content":"Hi, my name is [redacted:name].","name":"[redacted:hidden]","role":"user"},` +
		`{"input":{"address":{"lines":["[redacted:address]","[redacted:address]",true,null],"street":"[redacted:address]","type":"[redacted:address]"},` +
		`"mrn":"[redacted:mrn]","patient_name":"[redacted:name]","reason":"refill for [redacted:hidden]"},"name":"lookup_patient","type":"tool_use"}]}`
	if body != want {
		t.Errorf("masked\n got %s\nwant %s", body, want)
	}
	if got := maskJSON([]byte(`{"content":"my name is Jane Doe","patient_name":"Jane"}`), cleaner{}); got != `{"content":"my name is Jane Doe","patient_name":"Jane"}` {
		t.Errorf("with health off %s", got)
	}
}

// ask serves one turn that names a patient in its traits, hides the patient's name and speaks of them,
// and returns it as it reached Cortad.
func ask(t *testing.T, mask string) (rawTurn, string) {
	s := start(t)
	t.Setenv("CORTAD_MASK", mask)
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		Identify(r.Context(), "patient-7", map[string]any{"first_name": "Ana", "plan": "care"})
		Hide(r.Context(), "Ana Ruiz", "  ", "x")
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"I'm Ana Ruiz, born 03/14/1950."}]}`)
		io.WriteString(w, "Ruiz, your results are in.")
	})))
	defer app.Close()
	stderr := os.Stderr
	r, w, _ := os.Pipe()
	os.Stderr = w
	res, err := http.Get(app.URL)
	if err == nil {
		res.Body.Close()
	}
	turn := s.wait(t, 1)[0]
	os.Stderr = stderr
	w.Close()
	said, _ := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return turn, string(said)
}

var patient = regexp.MustCompile(`Ruiz|\bAna\b`)

func TestWithHealthOnTheTurnIsMarkedAndHiddenWordsAndNamedTraitsNeverLeave(t *testing.T) {
	turn, said := ask(t, "health")
	whole, _ := json.Marshal(turn)
	props, _ := turn.Properties.(map[string]any)
	if turn.Mask != "health" || props["first_name"] != "[redacted:name]" || props["plan"] != "care" || said != "" {
		t.Errorf("mask %q, properties %v, said %q", turn.Mask, turn.Properties, said)
	}
	if patient.Match(whole) || !strings.Contains(turn.Calls[0].Sent, "born [redacted:date]") {
		t.Errorf("the turn left as %s", whole)
	}
}

func TestWithHealthOffHiddenWordsStillNeverLeaveAndTheTurnIsUnmarked(t *testing.T) {
	turn, _ := ask(t, "")
	whole, _ := json.Marshal(turn)
	props, _ := turn.Properties.(map[string]any)
	if turn.Mask != "" || props["first_name"] != "[redacted:hidden]" || strings.Contains(string(whole), `"mask"`) {
		t.Errorf("mask %q, properties %v", turn.Mask, turn.Properties)
	}
	if patient.Match(whole) || !strings.Contains(turn.Calls[0].Sent, "born 03/14/1950") || turn.Delivered.Text != "[redacted:hidden], your results are in." {
		t.Errorf("the turn left as %s", whole)
	}
}

func TestAMisspelledOptInTurnsHealthOnAndSaysSo(t *testing.T) {
	turn, said := ask(t, " Helth ")
	if turn.Mask != "health" || !strings.Contains(said, `CORTAD_MASK is not "health"; health masking is on.`) {
		t.Errorf("mask %q, said %q", turn.Mask, said)
	}
}

// Go's regular expressions never backtrack, but each pattern still costs a few microseconds a KiB, and
// the race detector multiplies that many times over. So the time is held to its growth: four times the
// text takes about four times as long, where a pass that went back over what it had read would take
// sixteen. Without the race detector, 32 KiB is also held under half a second.
func TestHealthMaskingStaysLinearOnHostileText(t *testing.T) {
	hidden := newHider([]string{"aa", "Jane Doe"})
	mask := func(text string) { hidden.mask(health(text)) }
	cases := map[string]func(int) string{
		"spaces after a greeting": func(n int) string { return "Hi" + strings.Repeat(" ", n) + "1" },
		"spaces after zip":        func(n int) string { return "zip" + strings.Repeat(" ", n) + "x" },
		"spaces after member":     func(n int) string { return "Member" + strings.Repeat(" ", n) + "x" },
		"spaces after aged":       func(n int) string { return "aged" + strings.Repeat(" ", n) + "x" },
		"spaces after my name is": func(n int) string { return "my name is" + strings.Repeat(" ", n) + "1" },
		"spaces after fax":        func(n int) string { return "Fax" + strings.Repeat(" ", n) + "x" },
		"colons for an address":   func(n int) string { return strings.Repeat("a:", n/2) },
		"an image never closed":   func(n int) string { return "data:image/png;base64," + strings.Repeat("A", n) },
		"keyed keys left empty":   func(n int) string { return strings.Repeat(`"zip":"",`, n/9) },
		"a keyed list never shut": func(n int) string { return `{"zip": ` + strings.Repeat(`["`, n/2) },
		"dots after www.":         func(n int) string { return "www." + strings.Repeat(".", n) },
		"a hidden word unbroken":  func(n int) string { return strings.Repeat("a", n) },
		"a hidden name run on":    func(n int) string { return strings.Repeat("Jane Doex ", n/10) },
	}
	for name, text := range cases {
		small, large := fastest(mask, text(8<<10)), fastest(mask, text(32<<10))
		t.Logf("%s: 8 KiB %v, 32 KiB %v", name, small, large)
		if growth := float64(large) / float64(small); growth > 8 {
			t.Errorf("%s: 8 KiB took %v and 32 KiB %v, %.1f times as long", name, small, large, growth)
		}
		if !raceDetector && large > 500*time.Millisecond {
			t.Errorf("%s: 32 KiB took %v", name, large)
		}
	}
}

func fastest(f func(string), text string) time.Duration {
	best := time.Duration(1<<63 - 1)
	for i := 0; i < 2; i++ {
		began := time.Now()
		f(text)
		if took := time.Since(began); took < best {
			best = took
		}
	}
	return best
}
