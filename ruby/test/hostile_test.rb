require_relative "test_helper"

# What a stranger can put in a request, and what the app itself can pass in, never switches watching off.
class HostileTest < CortadTest
  def token(claims) = "h.#{[claims].pack('m0').tr('+/', '-_').delete('=')}.s"

  def ask(headers = {}, input = "{}")
    app = lambda do |env|
      env["rack.input"].read
      chat
      [200, { "content-type" => "text/plain" }, ["Your claim is open."]]
    end
    serve(app, method: "POST", input: input, headers: { "CONTENT_TYPE" => "application/json" }.merge(headers))
  end

  def test_a_header_that_is_not_text_does_not_switch_off_the_requests_after_it
    ENV["CORTAD_USER_HEADER"] = "X-User-Id"
    ask("HTTP_X_USER_ID" => "\xff\xfe honest".dup.force_encoding("UTF-8"), "HTTP_AUTHORIZATION" => "Bearer #{token('{"sub":1e999}')}")
    ask({ "HTTP_X_USER_ID" => "honest", "HTTP_COOKIE" => "x=1" }, '{"chatId":"honest-chat-1"}')
    assert Cortad.watching?(:server)
    honest = turns(2).find { _1["conversation"] }
    assert_equal [digest("honest"), digest("honest-chat-1", "conversation")], honest.values_at("user", "conversation")
    assert_equal "Your claim is open.", honest.dig("delivered", "text")
  end

  def test_a_body_whose_conversation_overflows_does_not_switch_off_the_requests_after_it
    app = lambda do |env|
      env["rack.input"].read
      chat
      [200, {}, ["ok"]]
    end
    serve(app, method: "POST", headers: { input: '{"conversationId":1e999}', "CONTENT_TYPE" => "application/json" })
    serve(app, method: "POST", headers: { input: '{"conversationId":"honest-chat-2"}', "CONTENT_TYPE" => "application/json" })
    assert Cortad.watching?(:server)
    assert_includes turns(2).map { _1["conversation"] }, digest("honest-chat-2", "conversation")
  end

  def test_a_cookie_that_is_not_text_does_not_switch_off_the_requests_after_it
    ask("HTTP_COOKIE" => "session=\xff\xfe12345678".dup.force_encoding("UTF-8"))
    assert Cortad.watching?(:server)
    assert_equal 1, turns(1).size
  end

  def test_secrets_in_a_step_path_leave_masked_and_a_long_path_is_cut
    app = lambda do |_env|
      Net::HTTP.get(URI("#{@model.url}/bot123456789:AAEhBP0av18ZZQ-ABCDEFGHIJKLMNOPQRS/sendMessage"))
      Net::HTTP.get(URI("#{@model.url}/#{'a' * 6000}"))
      chat
      [200, {}, ["ok"]]
    end
    serve(app)
    steps = turns(1).first["steps"]
    refute_includes steps.first["path"], "AAEhBP0av18ZZQ"
    assert_includes steps.first["path"], "[redacted:"
    assert_operator steps.last["path"].length, :<=, 1024
  end

  def test_a_step_and_a_call_are_bounded_where_they_are_encoded
    step = Cortad::Encode.step(host: "h." * 200, path: "/#{'p/' * 100_000}")
    assert_equal [255, 1024], step.values_at(:host, :path).map(&:length)
    secret = "/hooks/ana@example.com/sk-abcdefghijklmnopqrstuv"
    assert_equal "/hooks/[redacted:email]/[redacted:apikey]", Cortad::Encode.step(host: "h", path: secret)[:path]
  end

  def test_identify_accepts_the_traits_as_a_hash_and_never_raises
    Cortad.identify("member-1", { plan: "pro" })
    Cortad.identify("member-2", { plan: "pro" }, country: "JO")
    Cortad.identify(nil)
    Cortad.identify(Object.new, 5)
    assert_equal({ "plan" => "pro" }, Cortad::Traits.for("member-1"))
    assert_equal({ "plan" => "pro", "country" => "JO" }, Cortad::Traits.for("member-2"))
    assert Cortad.watching?(:server)
  end
end
