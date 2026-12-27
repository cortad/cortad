require_relative "test_helper"

# A turn closed while a call is still open waits for its deadline on one thread shared by all.
class LateTest < CortadTest
  def test_ten_thousand_late_turns_start_one_thread_between_them
    before = Thread.list.size
    turns = Array.new(10_000) do
      Cortad::Turn.new.tap do |turn|
        turn.begin_call(Cortad::Call.new(turn, "api.test", "/v1/chat/completions"))
        turn.close
      end
    end
    assert_operator Thread.list.size - before, :<=, 1
    turns.each(&:release)
  end

  def test_a_late_turn_goes_at_its_deadline_with_what_it_has
    with_late(0.1) do
      turn = Cortad::Turn.new
      turn.begin_call(Cortad::Call.new(turn, "api.test", "/v1/chat/completions"))
      turn.close
      assert_equal 1, turns(1).size
    end
  end

  def test_a_turn_that_went_when_its_call_ended_is_not_sent_again_at_its_deadline
    with_late(0.1) do
      turn = Cortad::Turn.new
      call = Cortad::Call.new(turn, "api.test", "/v1/chat/completions")
      turn.begin_call(call)
      turn.close
      call.finish(nil, true)
      sleep 0.3
      assert_equal 1, turns(1).size
    end
  end

  private

  def with_late(seconds)
    Cortad::Turn.send(:remove_const, :LATE)
    Cortad::Turn.const_set(:LATE, seconds)
    yield
  ensure
    Cortad::Turn.send(:remove_const, :LATE)
    Cortad::Turn.const_set(:LATE, 30)
  end
end
