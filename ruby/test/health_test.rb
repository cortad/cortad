require_relative "test_helper"

class HealthTest < CortadTest
  def ask(health)
    Cortad.wire.instance_variable_set(:@health, health)
    serve(lambda do |_env|
      Cortad.identify("patient-7", first_name: "Ana", plan: "care")
      Cortad.hide("Ana Ruiz", ["  "], 7)
      chat
      [200, {}, ["Ruiz, your results are in."]]
    end)
    turns(1).first
  ensure
    Cortad.wire.instance_variable_set(:@health, false)
  end

  def test_with_health_on_the_turn_is_marked_and_hidden_words_and_named_traits_never_leave
    turn = ask(true)
    assert_equal "health", turn["mask"]
    assert_equal({ "first_name" => "[redacted:name]", "plan" => "care" }, turn["properties"])
    refute_match(/Ruiz|Ana\b/, JSON.generate(turn))
  end

  def test_with_health_off_hidden_words_still_never_leave_and_the_turn_is_unmarked
    turn = ask(false)
    assert_nil turn["mask"]
    assert_equal({ "first_name" => "[redacted:hidden]", "plan" => "care" }, turn["properties"])
    refute_match(/Ruiz|Ana\b/, JSON.generate(turn))
  end

  def test_a_misspelled_opt_in_turns_health_on_and_says_so
    with_env("CORTAD_MASK" => " Helth ") do
      _, said = capture_io { assert Cortad::Settings.health? }
      assert_includes said, 'CORTAD_MASK is set but is not "health", so health masking is on anyway. ' \
                            "Set it to health to silence this, or unset it to turn masking off."
    end
    with_env("CORTAD_MASK" => "") { refute Cortad::Settings.health? }
  end

  OUTSIDE = "hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.".freeze
  LIMITS = "hide holds at most 100 phrases of 200 characters; the rest are not masked.".freeze
  LATE = "hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.".freeze

  def test_hide_warns_once_outside_a_request_past_its_limits_and_after_its_turn_and_masks_the_100_it_holds
    names = Array.new(105) { |i| "Patient#{(65 + (i % 26)).chr}#{(65 + (i / 26)).chr}" }
    turn = nil
    said = Fresh.stderr do
      2.times { Cortad.hide("Ana Ruiz") }
      serve(lambda do |_env|
        2.times { Cortad.hide(names, "x" * 201) }
        chat(JSON.generate(model: "gpt-test", messages: [{ role: "user", content: names.join(" ") }]))
        [200, {}, ["ok"]]
      end)
      turn = turns(1).first
      late = Cortad::Turn.new
      Cortad::Store.within(late) do
        late.close
        2.times { Cortad.hide("Ana Ruiz") }
      end
    end
    assert_equal [OUTSIDE, LIMITS, LATE].map { "cortad: #{_1}\n" }.join, said
    assert_equal 100, turn["calls"][0]["sent"].scan("[redacted:hidden]").size
  end

  private

  def with_env(values)
    before = values.keys.to_h { [_1, ENV.fetch(_1, nil)] }
    values.each { ENV[_1] = _2 }
    Cortad.instance_variable_get(:@said)&.delete(:mask)
    yield
  ensure
    before.each { ENV[_1] = _2 }
  end
end
