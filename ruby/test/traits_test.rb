require_relative "test_helper"

class TraitsTest < CortadTest
  def ask(person)
    serve(lambda do |_env|
      Cortad.identify(person)
      chat
      [200, {}, ["ok"]]
    end)
  end

  # The runtime has no properties of its own, so the cases that give some are Node's and Python's.
  def test_each_case_in_test_fixtures_traits_json_leaves_as_given
    cases = JSON.parse(File.read(File.expand_path("../../test/fixtures/traits.json", __dir__))).reject { _1.key?("properties") }
    cases.each_with_index do |c, i|
      c["identify"].each { Cortad.identify("fixture-#{i}", _1) }
      ask("fixture-#{i}")
      turn = turns(i + 1)[i]
      assert_equal c["traits"], turn["traits"], c["case"]
      refute turn.key?("properties"), c["case"]
    end
  end

  def test_a_number_json_cannot_hold_leaves_the_turn_and_the_other_traits_alone
    Cortad.identify("member-1", plan: "pro", score: Float::NAN, rate: Float::INFINITY, seats: 3)
    ask("member-1")
    turn = turns(1).first
    assert_equal({ "plan" => "pro", "seats" => 3 }, turn["traits"])
    assert_equal 0, Cortad.wire.instance_variable_get(:@dropped)
  end

  def test_symbols_and_other_objects_are_kept_as_their_text
    Cortad.identify("member-3", tier: :gold, contact: URI("mailto:ana@example.com"))
    ask("member-3")
    assert_equal({ "tier" => "gold", "contact" => "mailto:ana@example.com" }, turns(1).first["traits"])
  end

  def test_a_trait_that_is_not_utf8_is_sent_as_utf8
    Cortad.identify("member-5", city: "M\xFCnchen".b, plan: "pro")
    ask("member-5")
    assert_equal({ "city" => "M�nchen", "plan" => "pro" }, turns(1).first["traits"])
  end

  def test_what_was_said_is_masked_beside_the_traits
    serve(lambda do |_env|
      Cortad.identify("member-6", email: "ana@example.com")
      chat(JSON.generate(model: "gpt-test", messages: [{ role: "user", content: "I am ana@example.com" }]))
      [200, {}, ["ok"]]
    end)
    turn = turns(1).first
    assert_equal({ "email" => "ana@example.com" }, turn["traits"])
    refute_includes turn["calls"].first["sent"], "ana@example.com"
  end

  def test_a_value_is_cut_to_a_kilobyte
    Cortad.identify("member-4", bio: "x" * 5000)
    assert_equal 1024, Cortad::Traits.for("member-4")["bio"].length
  end

  def test_the_table_lets_go_of_the_person_identified_longest_ago_and_of_no_one_else
    stub_const(Cortad::Traits, :MOST_PEOPLE, 3) do
      %w[a b c].each { Cortad::Traits.keep(_1, plan: _1) }
      Cortad::Traits.keep("a", plan: "again")
      Cortad::Traits.keep("d", plan: "d")
      assert_equal %w[c a d], %w[a b c d].select { Cortad::Traits.for(_1) }.sort_by { |id| %w[c a d].index(id) }
      assert_nil Cortad::Traits.for("b")
      assert_equal({ "plan" => "again" }, Cortad::Traits.for("a"))
    end
  end

  private

  def stub_const(owner, name, value)
    before = owner.const_get(name)
    owner.send(:remove_const, name)
    owner.const_set(name, value)
    yield
  ensure
    owner.send(:remove_const, name)
    owner.const_set(name, before)
  end
end
