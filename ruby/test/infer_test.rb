require_relative "test_helper"

class InferTest < Minitest::Test
  def jwt(claims) = jwt_text(JSON.generate(claims))

  def jwt_text(claims) = "#{['{"alg":"none"}'].pack('m0').tr('+/', '-_').delete('=')}.#{[claims].pack('m0').tr('+/', '-_').delete('=')}.sig"

  def read(env, body = nil)
    Cortad::Infer.request({ "PATH_INFO" => "/", "QUERY_STRING" => "" }.merge(env), body)
  end

  def test_the_person_is_read_from_the_header_first
    who = read({ "HTTP_X_USER_ID" => "user-7", "HTTP_AUTHORIZATION" => "Bearer #{jwt(sub: 'other')}" }, '{"userId":"body-user"}')
    assert_equal ["user-7", "header"], [who.user, who.user_source]
  end

  def test_then_the_json_body
    assert_equal ["u-1", "body"], read({}, '{"userId":"u-1"}').then { [_1.user, _1.user_source] }
    assert_equal ["u-2", "body"], read({}, '{"user_id":"u-2"}').then { [_1.user, _1.user_source] }
    assert_equal ["u-3", "body"], read({}, '{"user":"u-3"}').then { [_1.user, _1.user_source] }
    assert_equal ["42", "body"], read({}, '{"userId":42}').then { [_1.user, _1.user_source] }
    assert_nil read({}, '{"user":{"name":"x"}}').user
  end

  def test_then_the_subject_of_a_bearer_token_without_verifying_it
    who = read("HTTP_AUTHORIZATION" => "Bearer #{jwt(sub: 'sub-9')}")
    assert_equal ["sub-9", "token"], [who.user, who.user_source]
    assert_nil read("HTTP_AUTHORIZATION" => "Bearer not-a-token").user
  end

  def test_then_a_session_cookie
    who = read("HTTP_COOKIE" => "theme=dark; connect.sid=s%3Aabcdef123456")
    assert_equal ["connect.sid:s:abcdef123456", "session"], [who.user, who.user_source]
    token = read("HTTP_COOKIE" => "session=#{jwt(sub: 'cookie-user')}")
    assert_equal ["cookie-user", "token"], [token.user, token.user_source]
    assert_nil read("HTTP_COOKIE" => "session=short").user
  end

  def test_an_id_longer_than_the_limit_is_not_one
    assert_nil read({ "HTTP_X_USER_ID" => "x" * 201 }).user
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
  end

  def test_a_number_json_cannot_hold_is_not_an_id
    assert_nil read({}, '{"userId":1e999}').user
    assert_nil read({}, '{"chatId":-1e999}').conversation
    assert_nil read("HTTP_AUTHORIZATION" => "Bearer #{jwt_text('{"sub":1e999}')}").user
    assert_nil read({}, '{"userId":1e300}').user, "an id of 301 digits is longer than any id may be"
  end

  def test_a_number_is_an_id_as_every_runtime_writes_it
    {
      "42" => "42", "3.0" => "3", "100.0" => "100", "-2.5" => "-2.5", "1e-7" => "0.0000001", "123.456" => "123.456",
      "12345678901234567890" => "12345678901234567000", "1e20" => "100000000000000000000", "0" => "0"
    }.each { |json, id| assert_equal id, read({}, %({"userId":#{json}})).user, json }
  end

  def test_headers_that_are_not_text_are_read_without_failing
    broken = "\xff\xfe abc".dup.force_encoding("UTF-8")
    %w[HTTP_COOKIE PATH_INFO QUERY_STRING HTTP_AUTHORIZATION HTTP_X_CORTAD_VISIT HTTP_X_USER_ID].each do |name|
      value = name == "HTTP_AUTHORIZATION" ? "Bearer #{broken}.#{broken}.#{broken}" : "session=#{broken}#{broken}12345678"
      read(name => value)
    end
  end

  def test_random_bytes_in_every_header_are_read_without_failing
    random = Random.new(7)
    200.times do
      env = %w[HTTP_COOKIE PATH_INFO QUERY_STRING HTTP_AUTHORIZATION HTTP_X_CORTAD_VISIT HTTP_X_USER_ID].to_h do |name|
        [name, Array.new(random.rand(0..40)) { random.rand(256).chr }.join.force_encoding("UTF-8")]
      end
      read(env, Array.new(random.rand(0..40)) { random.rand(256).chr }.join)
    end
  end
end
