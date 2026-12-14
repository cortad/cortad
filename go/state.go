package cortad

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const keyPrefix = "ct_ing_"

var (
	current atomic.Pointer[wire]
	refused atomic.Bool
	lookAt  atomic.Int64
	warned  sync.Map
)

var releaseVars = []string{"VERCEL_GIT_COMMIT_SHA", "CF_PAGES_COMMIT_SHA", "RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA", "SOURCE_VERSION", "GITHUB_SHA", "K_REVISION"}

// wireOn is the way out, once Deming is on. A missing key is looked for again a second later, so an
// app that loads its .env after starting is still seen; a wrong key or address is said once and
// stays off.
func wireOn() *wire {
	if w := current.Load(); w != nil {
		return w
	}
	if refused.Load() {
		return nil
	}
	now := time.Now().UnixNano()
	if now < lookAt.Load() {
		return nil
	}
	lookAt.Store(now + int64(time.Second))
	key := os.Getenv("CORTAD_API_KEY")
	if key == "" || truthy(os.Getenv("CORTAD_DISABLED")) {
		return nil
	}
	if !strings.HasPrefix(key, keyPrefix) || len(key) < len(keyPrefix)+8 {
		refuse("CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.")
		return nil
	}
	api := cortadAPI(os.Getenv("CORTAD_URL"))
	if api == "" {
		refuse("CORTAD_URL is not Cortad, so Deming is off.")
		return nil
	}
	current.CompareAndSwap(nil, newWire(api+"/v1/turns", key, releaseOf(), userHeader(), healthOn()))
	return current.Load()
}

// healthOn is CORTAD_MASK=health, which masks a health conversation's identifiers too (health.go). Any
// other value turns it on as well, with a warning: a misspelled opt-in must not send what it meant to mask.
func healthOn() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("CORTAD_MASK")))
	if v == "" {
		return false
	}
	if v != "health" {
		warn("mask", `CORTAD_MASK is set but is not "health", so health masking is on anyway. Set it to health to silence this, or unset it to turn masking off.`)
	}
	return true
}

var headerName = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// userHeader is the header the app's own gateway sets to the person it signed in, where the app names
// one in CORTAD_USER_HEADER. A client can send any header, so none is read unless the app says so.
func userHeader() string {
	name := strings.TrimSpace(os.Getenv("CORTAD_USER_HEADER"))
	if name != "" && !headerName.MatchString(name) {
		warn("user header", "CORTAD_USER_HEADER is not a header name, so no person is read from requests.")
		return ""
	}
	return name
}

func on() bool { return wireOn() != nil }

func refuse(why string) {
	refused.Store(true)
	warn(why, why)
}

// cortadAPI is Cortad, or this machine for a review copy. Anything else is refused, so an
// environment variable can never send a conversation somewhere else.
func cortadAPI(raw string) string {
	if raw == "" {
		raw = "https://cortad.com"
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return ""
	}
	host := u.Hostname()
	ours := u.Scheme == "https" && (host == "cortad.com" || strings.HasSuffix(host, ".cortad.com"))
	local := (host == "localhost" || host == "127.0.0.1" || host == "::1") && (u.Scheme == "http" || u.Scheme == "https")
	if !ours && !local {
		return ""
	}
	return u.Scheme + "://" + u.Host + "/api"
}

func releaseOf() string {
	for _, k := range releaseVars {
		if v := os.Getenv(k); v != "" {
			return v
		}
	}
	return ""
}

func truthy(v string) bool {
	v = strings.ToLower(v)
	return v == "1" || v == "true" || v == "yes"
}

func warn(kind, message string) {
	if _, said := warned.LoadOrStore(kind, true); !said {
		fmt.Fprintln(os.Stderr, "cortad: "+message)
	}
}

// guard keeps a fault of Cortad's own out of the app: the part it happened in stops watching and
// says so once, and the app's work goes on as if Cortad were not there.
func guard(off *atomic.Bool, what string) {
	if p := recover(); p != nil {
		off.Store(true)
		warn(what, fmt.Sprintf("Deming could not watch this app's %s (%v); everything else is watched.", what, p))
	}
}

func uuid() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b[:])
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

func ms(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}

// What Identify said of each person, laid on their later turns, each call's traits over the ones before.
// ponytail: at least the mostPeople people identified last, in two generations, as the npm package
// keeps them: a person identified joins the young one, and when it fills the old one is dropped whole.
const mostPeople = 10_000

var (
	traitsMu    sync.Mutex
	youngTraits = map[string]map[string]any{}
	oldTraits   = map[string]map[string]any{}
)

func keepTraits(user string, t map[string]any) {
	traitsMu.Lock()
	defer traitsMu.Unlock()
	was := traitsHeld(user)
	merged := make(map[string]any, len(was)+len(t))
	for k, v := range was {
		merged[k] = v
	}
	for k, v := range t {
		merged[k] = v
	}
	youngTraits[user] = merged
	if len(youngTraits) >= mostPeople {
		oldTraits, youngTraits = youngTraits, map[string]map[string]any{}
	}
}

func traitsFor(user string) map[string]any {
	traitsMu.Lock()
	defer traitsMu.Unlock()
	return traitsHeld(user)
}

func traitsHeld(user string) map[string]any {
	if t, ok := youngTraits[user]; ok {
		return t
	}
	return oldTraits[user]
}
