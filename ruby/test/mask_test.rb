require "open3"
require_relative "test_helper"

class MaskTest < Minitest::Test
  CASES = {
    "mail ana@example.com now" => "mail [redacted:email] now",
    "card 4111 1111 1111 1111 ok" => "card [redacted:card] ok",
    "order 1234 5678 9012 3456 ok" => "order 1234 5678 9012 3456 ok",
    "key sk-proj-abcdefghijklmnop1234" => "key [redacted:apikey]",
    "Authorization: Bearer abc.def.ghijk" => "Authorization: [redacted:auth]",
    "ssn 123-45-6789" => "ssn [redacted:ssn]",
    "call 0792004566 or 020 7946 0958" => "call [redacted:phone] or [redacted:phone]",
    "date 01-02-2024, 0.123456789" => "date 01-02-2024, 0.123456789",
    "p=0.0123456789" => "p=0.0123456789",
    "confidence 0.0123456789" => "confidence 0.0123456789",
    "call 0792004566 now" => "call [redacted:phone] now",
    "Tel.0792004566" => "Tel.[redacted:phone]",
    "Tel.020 7946 0958" => "Tel.[redacted:phone]",
    "05-11-2026 09:15" => "05-11-2026 09:15",
    "on 01-02-2024 10:30 the call" => "on 01-02-2024 10:30 the call",
    "06-12-34-56-78" => "[redacted:phone]",
    "090-1234-5678" => "[redacted:phone]",
    "call 07-92-004566 now" => "call [redacted:phone] now",
    "05-11-2026 0792004566" => "05-11-2026 [redacted:phone]",
    "order 12345 0792004566" => "order 12345 [redacted:phone]",
    "order 12345 123-45-6789" => "order 12345 [redacted:ssn]",
    "ref 123456789 020 7946 0958" => "ref 123456789 [redacted:phone]",
    "on 05-12-2026 07 92 00 45 66" => "on [redacted:phone]",
    "account 1234567890 07 92 00 45 66" => "account 1234567890 [redacted:phone]",
    "05-11-2026 020 7946 0958" => "[redacted:phone]",
    "415-555-0100 1234" => "[redacted:phone] 1234",
    "0792004566 12345" => "[redacted:phone] 12345",
    "020 7946 0958 12" => "[redacted:phone] 12",
    "café 415-555-0100 1234" => "café [redacted:phone] 1234",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY----- after" => "[redacted:key] after",
    "postgres://admin:hunter22@db.local/app" => "[redacted:url-cred]db.local/app",
    "caféAKIAIOSFODNN7EXAMPLE" => "café[redacted:aws]"
  }.freeze

  def test_words_are_masked
    CASES.each { |input, want| assert_equal want, Cortad::Mask.scrub(input), input }
  end

  def test_json_is_masked_value_by_value_and_its_names_are_kept
    body = Cortad::Mask.body('{"id":"chatcmpl-0123456789abcdefghijklmnopqrstuv","model":"gpt-4o","seed":4111111111111111,' \
                             '"user":"ana@example.com","messages":[{"role":"user","content":"ana@example.com"}]}', "application/json")
    [%("id":"chatcmpl-0123456789abcdefghijklmnopqrstuv"), %("seed":4111111111111111), %("user":"[redacted:email]"),
     %("content":"[redacted:email]"), %("role":"user")].each { |want| assert_includes body, want }
  end

  def test_an_email_under_a_kept_name_is_masked_and_every_other_id_stays
    body = JSON.parse(Cortad::Mask.json('{"id":"chat:ana@example.com","messages":[{"role":"user","name":"ana@example.com","content":"hi"},{"role":"tool","tool_call_id":"call_0123456789abcdefghijklmnopqrstuv","name":"lookup","content":"ok"}]}'))
    assert_equal "chat:[redacted:email]", body["id"]
    assert_equal ["[redacted:email]", "lookup"], body["messages"].map { _1["name"] }
    assert_equal "call_0123456789abcdefghijklmnopqrstuv", body["messages"][1]["tool_call_id"]
  end

  HEALTH = JSON.parse(File.read(File.expand_path("../../test/fixtures/health.json", __dir__)))

  def test_health_masking_and_hidden_words_give_the_fixture
    health = Cortad::Mask.cleaner(true, nil)
    HEALTH["texts"].each { assert_equal _1["masked"], health.scrub(_1["text"]), _1["text"] }
    HEALTH["keys"].each { assert_equal _1["label"].to_s, Cortad::Health.keyed(_1["key"]).to_s, _1["key"] }
    HEALTH["bodies"].each { assert_equal _1["masked"], JSON.parse(Cortad::Mask.json(JSON.generate(_1["body"]), health)) }
    HEALTH["hidden"].each do |c|
      assert_equal c["masked"], Cortad::Mask.cleaner(false, hidden(c["words"])).scrub(c["text"]), c["text"]
    end
    HEALTH["hiddenBodies"].each do |c|
      assert_equal c["masked"], JSON.parse(Cortad::Mask.json(JSON.generate(c["body"]), Cortad::Mask.cleaner(false, hidden(c["words"]))))
    end
  end

  def hidden(words)
    Set.new.tap { Cortad::Health.hide(_1, words) }
  end

  def test_hide_holds_100_phrases_of_200_characters_and_says_when_one_did_not_fit
    words = Set.new
    assert Cortad::Health.hide(words, Array.new(100) { "Name#{_1}" })
    assert Cortad::Health.hide(words, ["Name0"])
    refute Cortad::Health.hide(words, ["Name100"])
    assert_equal 100, words.size
    refute Cortad::Health.hide(Set.new, ["x" * 201])
  end

  def test_a_hidden_phrase_read_from_a_latin1_column_is_still_masked
    latin1 = "Jos\xE9 Garc\xEDa".b
    assert_equal "[redacted:hidden] called; [redacted:hidden] too.", Cortad::Mask.cleaner(false, hidden([latin1])).scrub("José García called; García too.")
  end

  def test_with_health_on_everything_under_a_key_that_names_a_person_goes_whole_and_a_tools_name_stays
    clean = Cortad::Mask.cleaner(true, Set["Jane Doe"])
    body = JSON.parse(Cortad::Mask.json('{"messages":[{"role":"user","name":"Jane","content":"Hi, my name is Jane Doe."},' \
                                        '{"type":"tool_use","name":"lookup_patient","input":{"patient":{"name":"Jane Doe","id":"p-7"},"mrn":12345678,' \
                                        '"address":{"type":"home","street":"12 Main St","lines":["Flat 2",4]},"reason":"refill for Jane"}}]}', clean))
    assert_equal({ "role" => "user", "name" => "[redacted:name]", "content" => "Hi, my name is [redacted:name]." }, body["messages"][0])
    assert_equal({ "patient" => { "name" => "[redacted:name]", "id" => "[redacted:name]" }, "mrn" => "[redacted:mrn]",
                   "address" => { "type" => "[redacted:address]", "street" => "[redacted:address]", "lines" => ["[redacted:address]", "[redacted:address]"] },
                   "reason" => "refill for [redacted:hidden]" }, body["messages"][1]["input"])
    assert_equal "lookup_patient", body["messages"][1]["name"]
    assert_equal '{"content":"my name is Jane Doe","patient_name":"Jane"}', Cortad::Mask.json('{"content":"my name is Jane Doe","patient_name":"Jane"}')
  end

  def test_health_masking_stays_linear_on_hostile_text
    health = Cortad::Mask.cleaner(true, nil)
    spaces = " " * (64 << 10)
    run = 64 << 10
    ["Hi#{spaces}1", "zip#{spaces}x", "Member#{spaces}x", "aged#{spaces}x", "my name is#{spaces}1", "www.#{'.' * run}", "Fax#{spaces}1",
     "Phone:#{'1 ' * (run / 2)}", "data:image/png;base64,#{'A' * run}", "a:" * (run / 2), "Cook " * (run / 5), %({"patient":#{'[' * run}),
     %({"patient":"#{'\\' * run}), %("zip":) * (run / 6), "lives in #{'Ab ' * (run / 3)}", "é\"zip\":\"#{'é' * run}"].each do |text|
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      health.scrub(text)
      assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 2, text[0, 12]
    end
  end

  def test_an_image_or_a_sound_sent_inline_leaves_as_its_size
    image = "iVBORw0KGgo" * 400
    body = Cortad::Mask.json(%({"messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,#{image}"}}]}],"contents":[{"parts":[{"inlineData":{"mimeType":"audio/wav","data":"#{image}"}}]}],"note":{"data":"#{image}"}}))
    refute_includes body, "iVBORw0KGgo"
    assert_equal 3, body.scan('"[inline 3 KB]"').size
  end

  def test_ids_leave_as_the_digests_every_runtime_makes
    fixture = JSON.parse(File.read(File.expand_path("../../test/fixtures/ids.json", __dir__)))
    fixture["ids"].each { assert_equal _1["digest"], Cortad::Encode.digest(fixture["key"], _1["kind"], _1["id"]), _1["id"] }
  end

  def test_an_event_stream_is_masked_line_by_line
    stream = Cortad::Mask.body("event: delta\ndata: {\"text\":\"ana@example.com\"}\n\ndata: [DONE]\n\n", "text/event-stream")
    assert_equal "event: delta\ndata: {\"text\":\"[redacted:email]\"}\n\ndata: [DONE]\n\n", stream
  end

  def test_ndjson_is_masked_line_by_line
    lines = Cortad::Mask.body(%({"a":"ana@example.com"}\n{"b":"ssn 123-45-6789"}\n), "application/x-ndjson")
    assert_equal %({"a":"[redacted:email]"}\n{"b":"ssn [redacted:ssn]"}\n), lines
  end

  def test_bytes_that_are_not_text_still_leave_as_text
    assert_equal "caf� [redacted:email]", Cortad::Mask.scrub("caf\xE9 ana@example.com".b)
  end

  # The patterns are the ones js/pii.mjs holds, in its order, as written there.
  def test_the_patterns_are_the_npm_packages_own
    script = "import { PII } from '#{File.expand_path('../../js/pii.mjs', __dir__)}'; console.log(JSON.stringify(PII))"
    out, status = Open3.capture2("node", "--input-type=module", "-e", script)
    assert_predicate status, :success?
    assert_equal JSON.parse(out), Cortad::Mask::PII
  end

  def test_a_number_leaves_as_it_was_written_and_one_json_cannot_hold_does_not_drop_the_body
    json = '{"logprob":1e999,"a":1.50,"b":1E3,"big":12345678901234567890123,"text":"ana@example.com"}'
    assert_equal '{"logprob":1e999,"a":1.50,"b":1E3,"big":12345678901234567890123,"text":"[redacted:email]"}',
                 Cortad::Mask.body(json, "application/json")
  end

  def test_a_private_key_block_is_masked_only_when_it_closes_within_its_window
    block = ->(size) { "-----BEGIN PRIVATE KEY-----#{'A' * size}-----END PRIVATE KEY-----" }
    assert_equal "[redacted:key]", Cortad::Mask.scrub(block.call(8192))
    refute_includes Cortad::Mask.scrub(block.call(8193)), "[redacted:key]"
    assert_equal "a [redacted:key] b [redacted:key] c", Cortad::Mask.scrub("a #{block.call(5)} b #{block.call(7)} c")
    late = "-----BEGIN PRIVATE KEY-----#{' ' * 9000}-----BEGIN RSA PRIVATE KEY-----ab-----END RSA PRIVATE KEY-----"
    assert_equal "-----BEGIN PRIVATE KEY-----#{' ' * 9000}[redacted:key]", Cortad::Mask.scrub(late)
  end

  def test_text_made_of_key_markers_costs_no_more_than_other_text
    plain = "lorem ipsum dolor " * 14_000
    markers = "-----BEGIN PRIVATE KEY-----" * 9_300
    time = lambda do |text|
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      Cortad::Mask.scrub(text)
      Process.clock_gettime(Process::CLOCK_MONOTONIC) - started
    end
    time.call(plain)
    assert_operator time.call(markers), :<=, time.call(plain) * 4 + 0.05
  end

  SPACE_CODES = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, *0x2000..0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff].freeze

  # The npm package's own scrub, run on the same strings.
  def scrubbed_by_js(strings)
    script = "import { scrub } from '#{File.expand_path('../../js/pii.mjs', __dir__)}';" \
             "const all = JSON.parse(await new Response(process.stdin).text()); console.log(JSON.stringify(all.map(scrub)))"
    out, status = Open3.capture2("node", "--input-type=module", "-e", script, stdin_data: JSON.generate(strings))
    assert_predicate status, :success?
    JSON.parse(out)
  end

  def test_masking_agrees_with_the_npm_package_on_every_kind_of_space
    cases = SPACE_CODES.map { [_1].pack("U") }.flat_map do |space|
      ["Bearer#{space}abcdefghijklmnop", "bearer#{space}#{space}abcdefghijklmnop.x", "http://u:p#{space}w@h/x", "http://user#{space}x:pw@h/x",
       "http://u#{space}:pw@h/x", "https://a:b@h/ and Bearer#{space}tok-0123456789abcdef", "call#{space}415#{space}555#{space}0100"]
    end
    js = scrubbed_by_js(cases)
    cases.each_with_index { |text, i| assert_equal js[i], Cortad::Mask.scrub(text), text.inspect }
  end

  # A key block is found first, so where one overlaps a longer match (a token run running into its marker)
  # the block is masked whole and the npm package's output keeps a fragment of it: two sets of parts.
  RANDOM_PARTS = [
    ["Bearer ", "\u00a0", " ", "\u2003", "\n", "ana@example.com", "4111 1111 1111 1111", "123-45-6789", "http://u:p@h/",
     "sk-abcdefghijklmnopqrstuv", "10.0.0.1", "x", "a" * 40, "eyJhbGciOiJI.eyJzdWIiOiIx.abcdefgh12"],
    ["-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY----- ", "-----BEGIN RSA PRIVATE KEY-----", " ", "ab", "\n", "ana@example.com ", "\u00a0"]
  ].freeze

  def test_masking_agrees_with_the_npm_package_on_random_text
    random = Random.new(11)
    cases = RANDOM_PARTS.flat_map { |parts| Array.new(1500) { Array.new(random.rand(1..9)) { parts[random.rand(parts.size)] }.join } }
    js = scrubbed_by_js(cases)
    cases.each_with_index { |text, i| assert_equal js[i], Cortad::Mask.scrub(text), text.inspect }
  end
end
