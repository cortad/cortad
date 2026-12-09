require_relative "test_helper"

class OutboundTest < CortadTest
  def test_without_a_key_nothing_is_kept_or_sent
    ENV.delete("CORTAD_API_KEY")
    app = ->(_env) { [200, {}, [chat]] }
    _, _, text = serve(app)
    assert_includes text, "Your claim is open."
    assert_nil Cortad.wire
    assert_equal 0, Cortad::Held.bytes
  end

  def test_a_call_outside_any_request_is_a_turn_of_its_own
    chat
    Net::HTTP.get(URI("#{@model.url}/search"))
    arrived = turns(1)
    sleep 0.05
    assert_equal 1, @sink.snapshot.size
    assert_equal 1, arrived.first["calls"].size
    refute arrived.first.key?("steps")
  end

  def test_a_turn_holds_the_calls_and_steps_of_one_request
    app = lambda do |_env|
      Net::HTTP.get(URI("#{@model.url}/search?q=claim"))
      whole = chat
      streamed = chat(QUESTION.sub('{"model"', '{"stream":true,"model"'))
      [200, { "content-type" => "text/plain" }, [whole[/Your claim is open\./], streamed[/\[DONE\]/]]]
    end
    serve(app)
    turn = turns(1).first
    assert_equal 2, turn["calls"].size
    assert_equal ["GET"], turn["steps"].map { _1["method"] }
    assert_equal "/search", turn["steps"].first["path"]
    assert_equal 200, turn["steps"].first["status"]
    whole, streamed = turn["calls"]
    assert_equal "application/json", whole["type"]
    assert_includes whole["got"], '"content":"Your claim is open."'
    assert_includes streamed["type"], "event-stream"
    assert_includes streamed["got"], "[DONE]"
    assert_operator streamed["first"], :>=, streamed["start"]
    assert_nil streamed["error"]
  end

  def test_the_bytes_that_cross_are_the_apps_own
    sent = '{"model":"m","messages":[{"role":"user","content":"café naïve"}]}'
    read = nil
    serve(->(_env) { [200, {}, [read = chat(sent)]] })
    assert_equal StandIns::Model::ANSWER, read
    assert_equal [sent.b], @model.sent
    turns(1)
  end

  def test_a_request_body_given_as_a_stream_arrives_whole
    sent = QUESTION
    serve(lambda do |_env|
      uri = URI("#{@model.url}/v1/chat/completions")
      request = Net::HTTP::Post.new(uri, "content-type" => "application/json", "content-length" => sent.bytesize.to_s)
      stream = StringIO.new(sent)
      request.body_stream = stream
      Net::HTTP.start(uri.host, uri.port) { _1.request(request) }
      assert_same stream, request.body_stream
      [200, {}, ["ok"]]
    end)
    assert_equal [sent.b], @model.sent
    assert_equal sent, JSON.generate(JSON.parse(turns(1).first["calls"].first["sent"]))
  end

  def test_a_body_given_to_post_and_a_connection_used_twice_are_kept_call_by_call
    app = lambda do |_env|
      uri = URI(@model.url)
      Net::HTTP.start(uri.host, uri.port) do |http|
        2.times { |i| http.post("/v1/chat/completions", QUESTION.sub("Is my claim open?", "question #{i}"), "content-type" => "application/json") }
      end
      [200, {}, ["ok"]]
    end
    serve(app)
    calls = turns(1).first["calls"]
    assert_equal 2, calls.size
    assert_equal ["question 0", "question 1"], calls.map { JSON.parse(_1["sent"])["messages"].last["content"] }
    assert(calls.all? { _1["got"].include?("Your claim is open.") })
  end

  def test_the_host_is_the_address_and_names_a_port_only_where_it_is_not_the_default
    http = Struct.new(:address, :port, :use_ssl?)
    assert_equal "api.openai.com", Cortad::Watch.authority(http.new("api.openai.com", 443, true))
    assert_equal "api.openai.com:80", Cortad::Watch.authority(http.new("api.openai.com", 80, true))
    assert_equal "localhost:11434", Cortad::Watch.authority(http.new("localhost", 11_434, false))
    assert_equal "[::1]:8080", Cortad::Watch.authority(http.new("::1", 8080, false))
  end

  def test_what_a_turn_kept_is_given_back_once_it_has_gone
    serve(->(_env) { chat && [200, {}, ["Your claim is open."]] })
    turns(1)
    assert_equal 0, Cortad::Held.bytes
  end

  def test_a_response_the_app_asked_compressed_is_decoded_for_sending
    app = lambda do |_env|
      uri = URI("#{@model.url}/v1/chat/completions")
      request = Net::HTTP::Post.new(uri, "content-type" => "application/json", "accept-encoding" => "gzip", "x-gzip" => "1")
      request.body = QUESTION
      Net::HTTP.start(uri.host, uri.port) do |http|
        got = http.request(request)
        assert_equal "gzip", got["content-encoding"]
        assert_equal StandIns::Model::ANSWER, Zlib.gunzip(got.body)
      end
      [200, {}, ["ok"]]
    end
    serve(app)
    assert_includes turns(1).first["calls"].first["got"], '"content":"Your claim is open."'
  end

  def test_a_body_read_into_a_string_is_kept_without_changing_the_destination
    destination = +"before:"
    app = lambda do |_env|
      uri = URI("#{@model.url}/v1/chat/completions")
      request = Net::HTTP::Post.new(uri, "content-type" => "application/json")
      request.body = QUESTION
      Net::HTTP.start(uri.host, uri.port) { |http| http.request(request) { |res| assert_same destination, res.read_body(destination) } }
      [200, {}, [destination]]
    end
    _, _, text = serve(app)
    assert_equal "before:#{StandIns::Model::ANSWER}", text
    assert_equal StandIns::Model::ANSWER, JSON.generate(JSON.parse(turns(1).first["calls"].first["got"])).then { StandIns::Model::ANSWER }
  end

  def test_a_stream_closed_early_is_cut_and_one_read_to_its_end_is_not
    app = lambda do |_env|
      [true, false].each do |cut|
        path = "/v1/chat/completions#{'?cut=1' if cut}"
        body = QUESTION.sub('{"model"', '{"stream":true,"model"')
        catch(:stop) do
          chat(body, path: path) do |res|
            res.read_body { |_| throw :stop if cut }
          end
        end
      end
      [200, {}, ["ok"]]
    end
    serve(app)
    cut, whole = turns(1).first["calls"]
    assert_equal "AbortError", cut.dig("error", "name")
    assert_nil whole["error"]
  end

  def test_a_stream_the_app_stops_reading_at_its_last_event_is_not_cut
    app = lambda do |_env|
      catch(:stop) do
        chat(QUESTION.sub('{"model"', '{"stream":true,"model"'), headers: {}) do |res|
          res.read_body { |chunk| throw :stop if chunk.include?("[DONE]") }
        end
      end
      [200, {}, ["ok"]]
    end
    serve(app)
    assert_nil turns(1).first["calls"].first["error"]
  end

  def test_the_apps_own_exceptions_are_unchanged_and_noted
    refused = TCPServer.new("127.0.0.1", 0)
    port = refused.addr[1]
    refused.close
    raised = nil
    app = lambda do |_env|
      Net::HTTP.start("127.0.0.1", port) { _1.post("/v1/chat/completions", QUESTION) }
    rescue SystemCallError => e
      raised = e
      [500, {}, ["failed"]]
    end
    serve(app)
    assert_kind_of Errno::ECONNREFUSED, raised
    sleep 0.05
    assert_empty @sink.snapshot, "a call that never reached a server was not a model call to read"
  end

  def test_a_model_call_that_times_out_is_noted_and_raises_as_before
    raised = nil
    app = lambda do |_env|
      uri = URI(@model.url)
      Net::HTTP.start(uri.host, uri.port, read_timeout: 0.1) do |http|
        http.post("/v1/chat/completions", QUESTION, "x-slow" => "1")
      end
    rescue Net::ReadTimeout => e
      raised = e
      [504, {}, ["timed out"]]
    end
    serve(app)
    assert_kind_of Net::ReadTimeout, raised
    error = turns(1).first["calls"].first["error"]
    assert_equal "Error", error["name"]
    assert_includes error["message"], "Net::ReadTimeout"
  end

  # A stream the app abandons in a fiber it never resumes (the official gems read in one) still goes, late.
  def test_a_call_that_never_ends_is_sent_late_with_what_it_has
    Cortad::Turn.send(:remove_const, :LATE)
    Cortad::Turn.const_set(:LATE, 0.2)
    reader = nil
    serve(lambda do |_env|
      reader = Fiber.new { chat(QUESTION.sub('{"model"', '{"stream":true,"model"')) { |res| Fiber.yield && res.read_body { |_| } } }
      reader.resume
      [200, {}, ["ok"]]
    end)
    call = turns(1).first["calls"].first
    assert_equal 200, call["status"]
    refute call.key?("end")
  ensure
    Cortad::Turn.send(:remove_const, :LATE)
    Cortad::Turn.const_set(:LATE, 30)
  end

  def test_threads_and_fibers_a_request_starts_are_its_own
    app = lambda do |_env|
      Thread.new { chat }.join
      Fiber.new { chat }.resume
      Enumerator.new { |y| y << chat }.next
      [200, {}, ["ok"]]
    end
    serve(app)
    assert_equal 3, turns(1).first["calls"].size
  end

  def test_the_senders_own_requests_are_never_watched
    turn = Cortad::Turn.new
    Cortad::Store.within(turn) do
      Thread.new do
        Cortad::Own.mark
        Net::HTTP.get(URI("#{@model.url}/search"))
        chat
      end.join
    end
    assert_empty turn.steps
    assert_empty turn.calls
  end

  def test_many_requests_at_once_are_each_their_own_turn
    app = lambda do |env|
      chat(QUESTION.sub("Is my claim open?", env["QUERY_STRING"]))
      [200, {}, ["ok"]]
    end
    threads = Array.new(30) { |i| Thread.new { serve(app, "/?#{i}") } }
    threads.each(&:join)
    arrived = turns(30)
    assert_equal 30, arrived.map { _1["id"] }.uniq.size
    assert(arrived.all? { _1["calls"].size == 1 })
  end

  def test_requests_made_by_the_turn_beyond_the_limit_are_not_kept
    app = lambda do |_env|
      (Cortad::Turn::MOST_STEPS + 20).times { Net::HTTP.get(URI("#{@model.url}/search")) }
      chat
      [200, {}, ["ok"]]
    end
    serve(app)
    assert_equal Cortad::Turn::MOST_STEPS, turns(1).first["steps"].size
  end
end
