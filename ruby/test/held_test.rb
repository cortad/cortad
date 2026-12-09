require_relative "test_helper"

# The bytes a process keeps are given back when a turn is dropped without being sent or closed.
class HeldTest < CortadTest
  def hold(size) = Cortad::Buffer.new.add("x" * size, 1 << 20)

  def collected?
    20.times do
      GC.start
      return true if Cortad::Held.bytes.zero?
    end
    false
  end

  def test_a_buffer_nobody_took_gives_its_bytes_back_when_it_is_collected
    hold(1000)
    assert collected?, "#{Cortad::Held.bytes} bytes still held"
  end

  def test_a_buffer_that_was_taken_gives_them_back_once
    buffer = Cortad::Buffer.new
    buffer.add("x" * 1000, 4096)
    assert_equal 1000, Cortad::Held.bytes
    buffer.take
    assert_equal 0, Cortad::Held.bytes
    buffer = nil
    GC.start
    assert_equal 0, Cortad::Held.bytes
  end

  def test_requests_whose_body_the_server_never_closes_do_not_use_up_the_budget
    app = ->(_env) { chat && [200, { "content-type" => "text/plain" }, ["Your claim is open."]] }
    5.times do
      _, _, body = Cortad::Middleware.new(app).call(Rack::MockRequest.env_for("/"))
      body.each { _1 }
    end
    assert_operator Cortad::Held.bytes, :>, 0
    assert collected?, "#{Cortad::Held.bytes} bytes still held"
  end
end
