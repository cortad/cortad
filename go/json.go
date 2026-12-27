package cortad

import (
	"bytes"
	"encoding/json"
	"errors"
	"sort"
)

// object is a JSON object with its keys in the order they came. Masking needs the order: two keys
// masked alike are told apart by a count, the second one met taking " 2".
type object []member

type member struct {
	key   string
	value any
}

func (o object) has(key string) bool {
	for _, m := range o {
		if m.key == key {
			return true
		}
	}
	return false
}

func (o object) get(key string) any {
	for _, m := range o {
		if m.key == key {
			return m.value
		}
	}
	return nil
}

// sortedObject is a map, the app's traits say, in its keys' order.
func sortedObject(m map[string]any) object {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	o := make(object, len(keys))
	for i, k := range keys {
		o[i] = member{k, m[k]}
	}
	return o
}

// mostDepth is encoding/json's own nesting limit. Decoder.Token does not keep it, and every pass
// over a decoded body recurses once per level, so decodeJSON keeps it itself.
const mostDepth = 10_000

var errTooDeep = errors.New("cortad: JSON nested too deep")

// decodeJSON reads one JSON value, objects as object and numbers as json.Number. depth is how many
// objects and lists the value sits inside.
func decodeJSON(d *json.Decoder, depth int) (any, error) {
	tok, err := d.Token()
	if err != nil {
		return nil, err
	}
	if tok == json.Delim('{') || tok == json.Delim('[') {
		if depth++; depth > mostDepth {
			return nil, errTooDeep
		}
	}
	switch tok {
	case json.Delim('{'):
		o := object{}
		for d.More() {
			k, err := d.Token()
			if err != nil {
				return nil, err
			}
			v, err := decodeJSON(d, depth)
			if err != nil {
				return nil, err
			}
			o = append(o, member{k.(string), v})
		}
		_, err = d.Token()
		return o, err
	case json.Delim('['):
		list := []any{}
		for d.More() {
			v, err := decodeJSON(d, depth)
			if err != nil {
				return nil, err
			}
			list = append(list, v)
		}
		_, err = d.Token()
		return list, err
	}
	return tok, nil
}

// encodeJSON writes a value decodeJSON read, or the app's traits, with no HTML escaping.
func encodeJSON(v any) []byte {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	writeJSON(&b, e, v)
	return b.Bytes()
}

func writeJSON(b *bytes.Buffer, e *json.Encoder, v any) {
	switch x := v.(type) {
	case object:
		b.WriteByte('{')
		for i, m := range x {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJSON(b, e, m.key)
			b.WriteByte(':')
			writeJSON(b, e, m.value)
		}
		b.WriteByte('}')
	case []any:
		b.WriteByte('[')
		for i, item := range x {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJSON(b, e, item)
		}
		b.WriteByte(']')
	default:
		if e.Encode(x) != nil {
			b.WriteString("null")
			return
		}
		b.Truncate(b.Len() - 1)
	}
}

func (o object) MarshalJSON() ([]byte, error) { return encodeJSON(o), nil }
