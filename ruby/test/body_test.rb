require_relative "test_helper"

# What the person receives, as the wrapped body hands it on.
class BodyTest < CortadTest
  def wrapped(body, headers = { "content-type" => "text/plain" })
    _, _, out = Cortad::Middleware.new(->(_env) { chat && [200, headers, body] }).call(Rack::MockRequest.env_for("/"))
    out
  end

  def test_each_without_a_block_is_the_enumerator_the_body_would_give
    body = wrapped(["Your claim ", "is open."])
    assert_equal ["Your claim ", "is open."], body.each.to_a
    body.close
  end

  def test_print_printf_and_puts_to_a_stream_are_kept_as_the_text_they_write
    stream = StringIO.new
    body = wrapped(proc do |out|
      out.puts("Your claim")
      out.print("is ", "open")
      out.printf(" %d time.", 1)
      out.close_write
    end)
    body.call(stream)
    body.close
    assert_equal "Your claim\nis open 1 time.", stream.string
    assert_equal "Your claim\nis open 1 time.", turns(1).first.dig("delivered", "text")
  end

  def test_a_body_cut_short_is_marked_and_one_written_to_its_end_is_not
    cut = Class.new do
      def each
        yield "Your claim "
        raise Errno::EPIPE
      end
    end.new
    body = wrapped(cut)
    assert_raises(Errno::EPIPE) { body.each { _1 } }
    body.close
    whole = wrapped(["Your claim is open."])
    whole.each { _1 }
    whole.close
    cut_turn, whole_turn = turns(2).sort_by { _1.key?("aborted") ? 0 : 1 }
    assert_equal true, cut_turn["aborted"]
    refute whole_turn.key?("aborted")
  end

  def test_what_is_not_text_is_not_kept
    body = wrapped(["\x89PNG\r\n".b], { "content-type" => "image/png" })
    body.each { _1 }
    body.close
    refute turns(1).first.key?("delivered")
  end
end
