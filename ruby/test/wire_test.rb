require "open3"
require_relative "test_helper"

class WireTest < CortadTest
  # A turn that made one model call and has finished: its last call ending hands it to the wire.
  def finished_turn
    turn = Cortad::Turn.new(closed: true)
    call = Cortad::Call.new(turn, "api.test", "/v1/chat/completions")
    turn.begin_call(call)
    call.keep_sent(QUESTION)
    call.finish(nil, true)
    turn
  end

  def test_a_key_set_after_start_turns_deming_on
    ENV.delete("CORTAD_API_KEY")
    chat
    assert_nil Cortad.wire
    ENV["CORTAD_API_KEY"] = StandIns::KEY
    sleep 1.1
    chat
    assert_equal 1, turns(1).size
  end

  def test_a_refused_key_turns_deming_off_and_says_so_once
    @sink.refuse_next(401)
    said = Fresh.stderr do
      3.times do
        chat
        sleep 0.05
      end
      Cortad.flush(1)
    end
    assert_equal 1, said.scan("refused").size
    refute_predicate Cortad, :on?
  end

  def test_a_key_that_is_not_cortads_or_an_address_that_is_not_stays_off
    [["sk-not-cortad-0123456789", @sink.url], [StandIns::KEY, "https://example.com"], [StandIns::KEY, "http://cortad.com"],
     [StandIns::KEY, "https://cortad.com.evil.example"], [StandIns::KEY, "not a url"]].each do |key, url|
      Fresh.reset
      ENV["CORTAD_API_KEY"] = key
      ENV["CORTAD_URL"] = url
      said = Fresh.stderr { refute_predicate Cortad, :on?, "on with #{key} at #{url}" }
      assert_includes said, "Deming is off"
    end
  end

  def test_cortad_and_this_machine_are_the_only_places_it_sends
    { "https://cortad.com" => "https://cortad.com/api", "https://eu.cortad.com/x?y=1" => "https://eu.cortad.com/api",
      "http://localhost:3000" => "http://localhost:3000/api", "http://[::1]:8080" => "http://[::1]:8080/api" }.each do |url, api|
      assert_equal api, Cortad::Settings.api(url)
    end
  end

  def test_the_environment_can_turn_it_off
    ENV["CORTAD_DISABLED"] = "1"
    chat
    refute_predicate Cortad, :on?
  ensure
    ENV.delete("CORTAD_DISABLED")
  end

  def test_the_key_never_leaves_the_app
    chat
    turns(1)
    assert_empty @sink.leaks
  end

  def test_a_busy_or_down_cortad_is_retried_with_every_byte_kept
    @sink.refuse_next(503, 429)
    chat
    arrived = nil
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    arrived = turns(1)
    assert_equal [503, 429, 202], @sink.deliveries.map { _1[:status] }
    assert_in_delta 3, Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, 1.0, "backoff of one second, then two"
    assert_equal QUESTION, arrived.first["calls"].first["sent"].then { JSON.generate(JSON.parse(_1)) }
    assert_includes arrived.first["calls"].first["got"], "Your claim is open."
  end

  def test_an_answer_that_is_neither_success_nor_a_retry_drops_the_batch_and_counts_it
    @sink.refuse_next(400)
    chat
    Cortad.flush(2)
    chat
    turns(1)
    assert_equal [400, 202], @sink.deliveries.map { _1[:status] }
    assert_equal [0, 1], @sink.deliveries.map { _1[:dropped] }
  end

  def test_turns_go_in_batches_of_fifty
    Cortad::Wire.idle = 0.3
    Cortad.wire
    120.times { finished_turn }
    assert_equal 120, turns(120).size
    sizes = @sink.deliveries.map { _1[:turns] }
    assert_equal 120, sizes.sum
    assert_operator sizes.max, :<=, 50
  ensure
    Cortad::Wire.idle = 0.005
  end

  def test_no_more_than_ten_thousand_turns_wait_and_the_oldest_are_counted_as_dropped
    Cortad::Wire.idle = 30
    wire = Cortad.wire
    10_010.times { finished_turn }
    assert wire.flush(60)
    assert_equal 10_000, @sink.snapshot.size
    assert_equal 10, @sink.deliveries.first[:dropped]
  ensure
    Cortad::Wire.idle = 0.005
  end

  def test_what_waits_is_sent_when_the_program_exits
    script = <<~RUBY
      require "cortad/auto"
      require "net/http"
      Net::HTTP.start("127.0.0.1", #{@model.instance_variable_get(:@server).port}) do |http|
        http.post("/v1/chat/completions", '#{QUESTION}', "content-type" => "application/json")
      end
    RUBY
    out, status = Open3.capture2e(subprocess_env, RbConfig.ruby, "-I#{File.expand_path('../lib', __dir__)}", "-e", script)
    assert_predicate status, :success?, out
    assert_equal 1, @sink.snapshot.size
  end

  def test_a_program_leaves_after_two_seconds_whatever_cortad_is_doing
    @sink.delay = 4
    script = <<~RUBY
      require "cortad/auto"
      require "net/http"
      Net::HTTP.start("127.0.0.1", #{@model.instance_variable_get(:@server).port}) do |http|
        http.post("/v1/chat/completions", '#{QUESTION}', "content-type" => "application/json")
      end
    RUBY
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    _, status = Open3.capture2e(subprocess_env, RbConfig.ruby, "-I#{File.expand_path('../lib', __dir__)}", "-e", script)
    elapsed = Process.clock_gettime(Process::CLOCK_MONOTONIC) - started
    assert_predicate status, :success?
    assert_in_delta 2.3, elapsed, 0.8
  end

  def test_a_program_with_nothing_waiting_exits_without_delay
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    _, status = Open3.capture2e(subprocess_env, RbConfig.ruby, "-I#{File.expand_path('../lib', __dir__)}", "-e", 'require "cortad/auto"')
    assert_predicate status, :success?
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 1.0
    assert_empty @sink.snapshot
  end

  def test_a_forked_child_sends_its_own_turns_and_not_its_parents
    Cortad::Wire.idle = 30
    wire = Cortad.wire
    finished_turn
    pid = fork do
      Cortad::Wire.idle = 0.005
      finished_turn
      exit!(wire.flush(5) ? 0 : 1)
    end
    status = wait_or_kill(pid, 15)
    refute_nil status, "the forked child did not finish in 15 seconds"
    assert_predicate status, :success?, "the forked child could not flush its turn"
    assert_equal 1, @sink.snapshot.size, "the child sent only what it made itself"
    Cortad::Wire.idle = 0.005
    assert wire.flush(5)
    assert_equal 2, turns(2).map { _1["id"] }.uniq.size
  ensure
    Cortad::Wire.idle = 0.005
  end

  def test_a_sink_on_an_ipv6_loopback_address_is_reached
    server = begin
      TCPServer.new("::1", 0)
    rescue SystemCallError
      skip "no IPv6 loopback on this machine"
    end
    thread = Thread.new do
      client = server.accept
      head = +""
      head << client.readpartial(1) until head.end_with?("\r\n\r\n")
      client.read(head[/content-length: (\d+)/i, 1].to_i)
      client.write("HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
      client.close
    end
    api = Cortad::Settings.api("http://[::1]:#{server.addr[1]}")
    assert_equal 202, Cortad::Delivery.post(URI("#{api}/v1/turns"), StandIns::KEY, "{}")
  ensure
    thread&.join(2)
    server&.close
  end

  private

  def wait_or_kill(pid, seconds)
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + seconds
    while Process.clock_gettime(Process::CLOCK_MONOTONIC) < deadline
      _, status = Process.wait2(pid, Process::WNOHANG)
      return status if status

      sleep 0.05
    end
    Process.kill(:KILL, pid)
    Process.wait(pid)
    nil
  end

  def subprocess_env
    Bundler.with_unbundled_env { { "CORTAD_API_KEY" => StandIns::KEY, "CORTAD_URL" => @sink.url } }
  end
end
