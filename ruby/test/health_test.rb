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
    assert_equal({ "first_name" => "Ana", "plan" => "care" }, turn["properties"])
    refute_match(/Ruiz/, JSON.generate(turn.except("properties")))
  end

  def test_a_misspelled_opt_in_turns_health_on_and_says_so
    with_env("CORTAD_MASK" => " Helth ") do
      _, said = capture_io { assert Cortad::Settings.health? }
      assert_match(/CORTAD_MASK is not "health"; health masking is on/, said)
    end
    with_env("CORTAD_MASK" => "") { refute Cortad::Settings.health? }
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
