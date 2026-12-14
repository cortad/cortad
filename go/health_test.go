package cortad

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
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

func TestWithHealthOnAValueUnderAKeyThatNamesAPersonGoesWholeAndKeptNamesStay(t *testing.T) {
	clean := cleaner{health: true, hidden: newHider([]string{"Jane Doe"})}
	body := maskJSON([]byte(`{"messages":[{"role":"user","name":"Jane","content":"Hi, my name is Jane Doe."},`+
		`{"type":"tool_use","name":"lookup_patient","input":{"patient_name":"jane doe","mrn":12345678,`+
		`"address":{"type":"home","street":"12 Main St","lines":["Flat 2",4,true,null]},"reason":"refill for Jane"}}]}`), clean)
	want := `{"messages":[{"content":"Hi, my name is [redacted:name].","name":"[redacted:hidden]","role":"user"},` +
		`{"input":{"address":{"lines":["[redacted:address]","[redacted:address]",true,null],"street":"[redacted:address]","type":"home"},` +
		`"mrn":"[redacted:id]","patient_name":"[redacted:name]","reason":"refill for [redacted:hidden]"},"name":"lookup_patient","type":"tool_use"}]}`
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

func TestHealthMaskingStaysLinearOnHostileText(t *testing.T) {
	spaces := strings.Repeat(" ", 64<<10)
	clean := cleaner{health: true, hidden: newHider([]string{"aa", "Jane Doe"})}
	for _, text := range []string{"Hi" + spaces + "1", "zip" + spaces + "x", "Member" + spaces + "x", "aged" + spaces + "x", "my name is" + spaces + "1", "www." + strings.Repeat(".", 64<<10), strings.Repeat("a", 64<<10), strings.Repeat("Jane Doex ", 6<<10)} {
		began := time.Now()
		clean.words(text)
		if took := time.Since(began); took > 2*time.Second {
			t.Errorf("%q... took %v", text[:12], took)
		}
	}
}
