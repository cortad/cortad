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

  def test_a_request_never_closed_lets_a_thread_it_started_keep_nothing
    go = Queue.new
    lingering = nil
    app = lambda do |_env|
      lingering = later_chat(go)
      chat
      [200, { "content-type" => "text/plain" }, ["Your claim is open."]]
    end
    # Served on a thread of its own, so nothing of the request is left on this stack for the collector to see.
    Thread.new do
      _, _, body = Cortad::Middleware.new(app).call(Rack::MockRequest.env_for("/"))
      body.each { _1 }
      assert_operator Cortad::Held.bytes, :>, 0
    end.join
    assert collected?, "#{Cortad::Held.bytes} bytes still held while the thread lives"

    go << true
    lingering.join
    assert_equal 1, turns(1).first["calls"].size, "the thread's later call joined the dropped request's turn"
  end

  # A thread that waits, then calls a model; started here so it holds nothing of the request but its storage.
  def later_chat(go) = Thread.new { go.pop && chat }

  def test_a_thread_that_outlives_its_request_keeps_an_empty_holder_not_the_turn
    go = Queue.new
    lingering = nil
    app = lambda do |_env|
      lingering = Thread.new { go.pop && Fiber[Cortad::Store::KEY] }
      chat
      [200, { "content-type" => "text/plain" }, ["Your claim is open."]]
    end
    _, _, body = Cortad::Middleware.new(app).call(Rack::MockRequest.env_for("/"))
    body.each { _1 }
    body.close
    go << true
    holder = lingering.value
    refute_nil holder, "the thread started inside the request saw no turn"
    assert_nil holder.turn, "the thread that outlived the request still holds the turn"
  end
end
