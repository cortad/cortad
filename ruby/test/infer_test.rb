require_relative "test_helper"
require "warden"

class InferTest < Minitest::Test
  def jwt(claims) = jwt_text(JSON.generate(claims))

  def jwt_text(claims) = "#{['{"alg":"none"}'].pack('m0').tr('+/', '-_').delete('=')}.#{[claims].pack('m0').tr('+/', '-_').delete('=')}.sig"

  def read(env, body = nil, header = nil)
    Cortad::Infer.request({ "PATH_INFO" => "/", "QUERY_STRING" => "" }.merge(env), body, header)
  end

  def test_nothing_a_client_sends_names_a_person
    who = read({ "HTTP_X_USER_ID" => "user-7", "HTTP_AUTHORIZATION" => "Bearer #{jwt(sub: 'sub-9')}", "HTTP_COOKIE" => "connect.sid=s%3Aabcdef123456; session=#{jwt(sub: 'cookie-user')}" }, '{"userId":"body-user","user":"u-3"}')
    assert_equal [nil, nil], [who.user, who.user_source]
  end

  def test_the_header_the_app_names_names_the_person
    who = read({ "HTTP_X_FORWARDED_USER" => "user-7", "HTTP_X_USER_ID" => "other" }, nil, "HTTP_X_FORWARDED_USER")
    assert_equal ["user-7", "header"], [who.user, who.user_source]
    assert_nil read({ "HTTP_X_FORWARDED_USER" => "x" * 201 }, nil, "HTTP_X_FORWARDED_USER").user, "an id longer than the limit is not one"
  end

  def test_a_header_the_server_joined_names_no_one
    who = read({ "HTTP_X_FORWARDED_USER" => "attacker, real-id" }, nil, "HTTP_X_FORWARDED_USER")
    assert_equal [nil, nil], [who.user, who.user_source]
    who = read({ "HTTP_X_FORWARDED_USER" => "real-id" }, nil, "HTTP_X_FORWARDED_USER")
    assert_equal ["real-id", "header"], [who.user, who.user_source]
  end

  def test_the_user_warden_already_loaded_names_the_person_first
    member = Struct.new(:id).new(42)
    env = { "HTTP_X_FORWARDED_USER" => "user-7" }
    warden = Warden::Proxy.new(env, Warden::Manager.new(nil))
    assert_equal ["user-7", "header"], read(env.merge("warden" => warden), nil, "HTTP_X_FORWARDED_USER").then { [_1.user, _1.user_source] }, "one it never loaded is never fetched"
    warden.set_user(member, store: false, run_callbacks: false)
    assert_equal ["42", "request"], read(env.merge("warden" => warden), nil, "HTTP_X_FORWARDED_USER").then { [_1.user, _1.user_source] }
  end

  def test_the_conversation_from_the_body_the_query_or_the_path
    assert_equal ["c-1", "request"], read({}, '{"conversationId":"c-1"}').then { [_1.conversation, _1.conversation_source] }
    assert_equal "c-2", read({}, '{"session_id":"c-2"}').conversation
    assert_equal "c-3", read({}, '{"messages":[],"id":"c-3"}').conversation
    assert_nil read({}, '{"id":"c-4"}').conversation
    assert_equal "c-5", read("QUERY_STRING" => "x=1&threadId=c-5").conversation
    assert_equal "chat-12345", read("PATH_INFO" => "/api/chats/chat-12345/messages").conversation
    assert_nil read("PATH_INFO" => "/api/chats/short").conversation
  end

  def test_the_visit_from_the_header_or_the_cookie
    assert_equal "0f0e0d0c-aaaa", read("HTTP_X_CORTAD_VISIT" => "0f0e0d0c-aaaa").visit
    assert_equal "0f0e0d0c-bbbb", read("HTTP_COOKIE" => "a=b; cortad_visit=0f0e0d0c-bbbb").visit
    assert_nil read("HTTP_X_CORTAD_VISIT" => "not a visit!").visit
    assert_equal "0f0e0d0c-cccc", read("HTTP_COOKIE" => "cortad_visit=0f0e0d0c-cccc.w1.p1").visit
    assert_equal "01937c4e-7b3c-7d4e-9f00-123456789abc",
                 read("HTTP_CONTENT_LANGUAGE" => "ar, x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc",
                      "HTTP_SEC_FETCH_SITE" => "same-site", "HTTP_COOKIE" => "cortad_visit=1111bbbb.w.p").visit
    assert_nil read("HTTP_CONTENT_LANGUAGE" => "x-cortad-01937c4e-7b3c-7d4e-9f00-123456789abc",
                    "HTTP_SEC_FETCH_SITE" => "same-site").visit
    assert_nil read("HTTP_CONTENT_LANGUAGE" => "x-cortad-01937C4E-7B3C7D4E-9F001234-56789ABC",
                    "HTTP_SEC_FETCH_SITE" => "same-site").visit
  end

  def test_content_language_carries_a_visit_only_from_the_apps_own_site
    language = "x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc"
    assert_equal "01937c4e-7b3c-7d4e-9f00-123456789abc",
                 read("HTTP_CONTENT_LANGUAGE" => language, "HTTP_SEC_FETCH_SITE" => "same-origin").visit
    ["cross-site", "none", "same-site, cross-site", nil].each do |site|
      env = { "HTTP_CONTENT_LANGUAGE" => language, "HTTP_COOKIE" => "cortad_visit=1111bbbb.w.p" }
      env["HTTP_SEC_FETCH_SITE"] = site if site
      assert_equal "1111bbbb", read(env).visit, site.inspect
    end
  end

  def test_a_number_json_cannot_hold_is_not_an_id
    assert_nil read({}, '{"chatId":-1e999}').conversation
    assert_nil read({}, '{"chatId":1e300}').conversation, "an id of 301 digits is longer than any id may be"
  end

  def test_a_number_is_an_id_as_every_runtime_writes_it
    {
      "42" => "42", "3.0" => "3", "100.0" => "100", "-2.5" => "-2.5", "1e-7" => "0.0000001", "123.456" => "123.456",
      "12345678901234567890" => "12345678901234567000", "1e20" => "100000000000000000000", "0" => "0"
    }.each { |json, id| assert_equal id, read({}, %({"chatId":#{json}})).conversation, json }
  end

  def test_headers_that_are_not_text_are_read_without_failing
    broken = "\xff\xfe abc".dup.force_encoding("UTF-8")
    %w[HTTP_COOKIE PATH_INFO QUERY_STRING HTTP_AUTHORIZATION HTTP_X_CORTAD_VISIT HTTP_CONTENT_LANGUAGE HTTP_SEC_FETCH_SITE HTTP_X_USER_ID].each do |name|
      value = name == "HTTP_AUTHORIZATION" ? "Bearer #{broken}.#{broken}.#{broken}" : "session=#{broken}#{broken}12345678"
      read(name => value)
    end
  end

  def test_random_bytes_in_every_header_are_read_without_failing
    random = Random.new(7)
    200.times do
      env = %w[HTTP_COOKIE PATH_INFO QUERY_STRING HTTP_AUTHORIZATION HTTP_X_CORTAD_VISIT HTTP_CONTENT_LANGUAGE HTTP_SEC_FETCH_SITE HTTP_X_USER_ID].to_h do |name|
        [name, Array.new(random.rand(0..40)) { random.rand(256).chr }.join.force_encoding("UTF-8")]
      end
      read(env, Array.new(random.rand(0..40)) { random.rand(256).chr }.join)
    end
  end
end
