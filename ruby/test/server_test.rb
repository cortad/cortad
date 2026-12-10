require_relative "test_helper"

class ServerTest < CortadTest
  # A body that calls the model between its chunks, as a streaming response does.
  class Lazy
    attr_reader :closed

    def initialize(test) = @test = test

    def each
      yield "before "
      @test.chat
      yield "after"
    end

    def close = @closed = true
  end

  class Pathed
    def to_path = __FILE__

    def each(&) = File.foreach(__FILE__, &)
  end

  def ask(env)
    input = JSON.parse(env["rack.input"].read)
    Net::HTTP.get(URI("#{@model.url}/search?q=claim"))
    answer = chat(QUESTION.sub("Is my claim open?", "#{input['message']}"))
    [200, { "content-type" => "text/plain; charset=utf-8" }, [JSON.parse(answer).dig("choices", 0, "message", "content")]]
  end

  def test_a_request_is_one_turn_with_who_asked_and_what_they_received
    ENV["CORTAD_USER_HEADER"] = "X-User-Id"
    status, _, text = serve(method(:ask).to_proc, "/api/ask", method: "POST", headers: {
      input: '{"conversationId":"conv-12345","message":"Is my claim open? Write to ana@example.com"}',
      "CONTENT_TYPE" => "application/json", "HTTP_X_USER_ID" => "user-7", "HTTP_COOKIE" => "cortad_visit=0f0e0d0c-aaaa"
    })
    assert_equal [200, "Your claim is open."], [status, text]
    turn = turns(1).first
    assert_equal [digest("user-7"), "header"], turn.values_at("user", "user_source")
    assert_equal [digest("conv-12345", "conversation"), "request"], turn.values_at("conversation", "conversation_source")
    assert_equal ["0f0e0d0c-aaaa", 200], turn.values_at("visit", "status")
    assert_equal({ "type" => "text/plain; charset=utf-8", "text" => "Your claim is open." }, turn["delivered"])
    assert_equal [["GET", "/search", 200]], turn["steps"].map { _1.values_at("method", "path", "status") }
    call = turn["calls"].first
    assert_equal ["/v1/chat/completions", 200], call.values_at("path", "status")
    assert_includes call["sent"], "[redacted:email]"
    refute_includes call["sent"], "ana@example.com"
    assert_includes call["got"], '"content":"Your claim is open."'
    assert_match %r{\Acortad-ruby/\d}, @sink.deliveries.first[:sdk]
    assert_empty @sink.leaks
  end

  def test_the_conversation_comes_from_the_body_and_nothing_a_client_sends_names_a_person
    app = lambda do |env|
      env["rack.input"].read
      chat
      [200, {}, ["ok"]]
    end
    serve(app, method: "POST", headers: {
      input: '{"userId":"body-user","chatId":"chat-1"}', "CONTENT_TYPE" => "application/json", "HTTP_X_USER_ID" => "header-user",
      "HTTP_AUTHORIZATION" => "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0b2tlbi11c2VyIn0.sig", "HTTP_COOKIE" => "connect.sid=s%3Aopaque-session-value"
    })
    turn = turns(1).first
    assert_equal [nil, nil, digest("chat-1", "conversation")], turn.values_at("user", "user_source", "conversation")
  end

  def test_a_request_that_called_no_model_is_let_go
    serve(->(_env) { Net::HTTP.get(URI("#{@model.url}/search")) && [200, {}, ["ok"]] })
    Cortad.flush(1)
    sleep 0.05
    assert_empty @sink.snapshot
    assert_equal 0, Cortad::Held.bytes
  end

  def test_a_call_on_a_models_path_that_is_no_models_is_a_step_and_its_body_stays
    notify = ->(_env) { Net::HTTP.post(URI("#{@model.url}/api/v10/channels/1234/messages"), '{"content":"Your order shipped, Ana."}', "content-type" => "application/json") && [200, {}, ["ok"]] }
    serve(notify)
    serve(->(env) { notify.call(env) && chat && [200, {}, ["ok"]] })
    turn = turns(1).first
    Cortad.flush(1)
    assert_equal 1, @sink.snapshot.size
    assert_equal [["POST", "/api/v10/channels/1234/messages"]], turn["steps"].map { _1.values_at("method", "path") }
    assert_equal ["/v1/chat/completions"], turn["calls"].map { _1["path"] }
    refute_includes JSON.generate(turn), "Ana"
  end

  def test_the_app_names_the_person_and_the_conversation_with_what_it_knows
    app = lambda do |_env|
      Cortad.identify("member-42", plan: "pro", email: "ana@example.com", seats: 3, owner: false)
      Cortad.conversation("case-7")
      chat
      [200, {}, ["ok"]]
    end
    serve(app, headers: { "HTTP_X_USER_ID" => "someone-else" })
    turn = turns(1).first
    assert_equal [digest("member-42"), "app", digest("case-7", "conversation"), "app"], turn.values_at("user", "user_source", "conversation", "conversation_source")
    assert_equal({ "plan" => "pro", "email" => "[redacted:email]", "seats" => 3, "owner" => false }, turn["properties"])
  end

  def test_identify_outside_any_request_still_lays_traits_on_the_person_later
    ENV["CORTAD_USER_HEADER"] = "X-User-Id"
    Cortad.identify("member-9", plan: "team")
    serve(->(_env) { chat && [200, {}, ["ok"]] }, headers: { "HTTP_X_USER_ID" => "member-9" })
    assert_equal({ "plan" => "team" }, turns(1).first["properties"])
  end

  def test_only_what_is_written_after_the_first_model_call_is_received
    body = Lazy.new(self)
    _, _, text = serve(->(_env) { [200, { "content-type" => "text/plain" }, body] })
    assert_equal "before after", text
    assert body.closed
    assert_equal "after", turns(1).first.dig("delivered", "text")
  end

  def test_the_apps_own_exception_is_raised_as_before_and_its_turn_says_so
    app = lambda do |_env|
      chat
      raise ArgumentError, "the app's own bug"
    end
    error = assert_raises(ArgumentError) { serve(app) }
    assert_equal "the app's own bug", error.message
    turn = turns(1).first
    assert_equal [500, "ArgumentError"], [turn["status"], turn.dig("error", "name")]
  end

  def test_an_app_wrapped_twice_opens_one_turn
    inner = Cortad::Middleware.new(->(_env) { chat && [200, {}, ["ok"]] })
    env = Rack::MockRequest.env_for("/")
    _, _, body = Cortad::Middleware.new(inner).call(env)
    body.each { _1 }
    body.close
    assert_equal 1, turns(1).size
  end

  def test_a_hijacked_response_ends_its_turn_at_once
    app = ->(_env) { chat && [101, { "rack.hijack" => proc {} }, []] }
    _, headers, = Cortad::Middleware.new(app).call(Rack::MockRequest.env_for("/"))
    assert_respond_to headers["rack.hijack"], :call
    assert_equal 1, turns(1).size
  end

  def test_the_body_keeps_every_behaviour_of_the_one_it_wraps
    bodies = {
      "array" => ["a", "b"],
      "each and close" => Lazy.new(self),
      "to_path" => Pathed.new,
      "streaming" => proc { |stream| stream.write("a") && stream.close },
      "none" => Class.new { def each; end }.new
    }
    bodies.each do |name, body|
      _, _, wrapped = Cortad::Middleware.new(->(_env) { [200, {}, body] }).call(Rack::MockRequest.env_for("/"))
      %i[each call to_ary to_path].each do |behaviour|
        assert_equal body.respond_to?(behaviour), wrapped.respond_to?(behaviour), "#{name} #{behaviour}"
      end
      assert_respond_to wrapped, :close, "#{name} must end its turn when the server closes it"
      wrapped.close
    end
  end

  def test_a_streaming_body_is_kept_as_it_writes
    body = proc do |stream|
      chat
      stream.write("Your claim ")
      stream << "is open."
      stream.close
    end
    written = StringIO.new
    _, _, wrapped = Cortad::Middleware.new(->(_env) { [200, { "content-type" => "text/plain" }, body] }).call(Rack::MockRequest.env_for("/"))
    wrapped.call(written)
    wrapped.close
    assert_equal "Your claim is open.", written.string
    assert_equal "Your claim is open.", turns(1).first.dig("delivered", "text")
  end

  def test_an_array_body_taken_whole_is_kept
    _, _, wrapped = Cortad::Middleware.new(->(_env) { chat && [200, {}, ["Your claim ", "is open."]] }).call(Rack::MockRequest.env_for("/"))
    assert_equal ["Your claim ", "is open."], wrapped.to_ary
    wrapped.close
    assert_equal "Your claim is open.", turns(1).first.dig("delivered", "text")
  end

  def test_the_body_closes_the_one_it_wraps_once_and_the_apps_close_errors_are_its_own
    closes = 0
    body = Class.new do
      define_method(:each) { |&b| b.call("x") }
      define_method(:close) do
        closes += 1
        raise "close failed"
      end
    end.new
    _, _, wrapped = Cortad::Middleware.new(->(_env) { chat && [200, {}, body] }).call(Rack::MockRequest.env_for("/"))
    assert_raises(RuntimeError) { wrapped.close }
    assert_equal 1, closes
    assert_equal 1, turns(1).size
  end

  def test_rack_lint_accepts_the_wrapped_app
    app = Rack::Lint.new(Cortad::Middleware.new(Rack::Lint.new(->(_env) { chat && [200, { "content-type" => "text/plain" }, ["ok"]] })))
    status, _, body = app.call(Rack::MockRequest.env_for("/"))
    body.each { _1 }
    body.close
    assert_equal 200, status
    assert_equal 1, turns(1).size
  end

  def test_the_request_body_the_app_reads_is_unchanged
    json = '{"message":"hello","n":1}'
    seen = []
    app = lambda do |env|
      input = env["rack.input"]
      seen << input.gets << input.read(3) << input.read << input.rewind << input.read << input.size
      chat
      [200, {}, ["ok"]]
    end
    serve(app, method: "POST", headers: { input: json, "CONTENT_TYPE" => "application/json" })
    assert_equal [json, nil, "", 0, json, json.bytesize], seen
    turns(1)
  end

  # Rack 3's inputs cannot rewind, and an app that asks must be told so, as Rails does.
  def test_the_request_body_offers_what_the_input_it_wraps_offers
    seen = {}
    app = lambda do |env|
      seen[:rewind] = env["rack.input"].respond_to?(:rewind)
      seen[:text] = env["rack.input"].read
      [200, {}, ["ok"]]
    end
    json = '{"a":1}'
    forward_only = Class.new do
      def initialize(text)
        @io = StringIO.new(text)
      end

      def read(*args) = @io.read(*args)

      def each(&) = @io.each(&)
    end
    env = Rack::MockRequest.env_for("/", method: "POST", "CONTENT_TYPE" => "application/json", input: json).merge("rack.input" => forward_only.new(json))
    Cortad::Middleware.new(app).call(env)[2].close
    assert_equal({ rewind: false, text: json }, seen)
  end

  def test_a_body_that_is_not_json_or_is_too_large_is_not_tapped
    original = nil
    app = lambda do |env|
      original = env["rack.input"].class
      [200, {}, ["ok"]]
    end
    serve(app, method: "POST", headers: { input: "a=b", "CONTENT_TYPE" => "application/x-www-form-urlencoded" })
    assert_equal StringIO, original
    serve(app, method: "POST", headers: { input: "{}", "CONTENT_TYPE" => "application/json", "CONTENT_LENGTH" => (300 << 10).to_s })
    assert_equal StringIO, original
    serve(app, method: "POST", headers: { input: "{}", "CONTENT_TYPE" => "application/json" })
    assert_equal Cortad::Server::Input, original
  end
end
