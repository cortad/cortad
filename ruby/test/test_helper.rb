$LOAD_PATH.unshift File.expand_path("../lib", __dir__)

require "minitest/autorun"
require "cortad"
require_relative "support/stand_ins"

Cortad.start
Cortad::Wire.idle = 0.005

# A test that hangs fails within four minutes, naming itself and where every thread stood, instead of
# holding CI until the job is cancelled with nothing in the log to say which test it was. The budget
# test sets a limit of its own.
module Watchdog
  LIMIT = 240

  def watchdog_seconds = LIMIT

  def run
    test = "#{self.class}##{name}"
    limit = watchdog_seconds
    dog = Thread.new do
      sleep limit
      # STDERR, not $stderr: a test that captures $stderr would take the dump with it when exit! drops it.
      STDERR.puts "#{test} still running after #{limit}s; every thread:"
      Thread.list.each { |thread| STDERR.puts "#{thread.inspect}\n  #{Array(thread.backtrace).join("\n  ")}" }
      exit!(1)
    end
    super
  ensure
    dog&.kill
  end
end
Minitest::Test.prepend(Watchdog)

# Puts Cortad back as a process starts it, between tests.
module Fresh
  module_function

  def reset
    wire = Cortad.instance_variable_get(:@wire)
    wire&.flush(0.2)
    wire&.instance_variable_get(:@thread)&.kill
    { "@wire" => nil, "@refused" => false, "@look_at" => 0.0, "@said" => {}, "@off" => {} }.each do |name, value|
      Cortad.instance_variable_set(name, value)
    end
    Cortad::Held.instance_variable_set(:@bytes, 0)
    Cortad::Held.lapsed.clear
    Cortad::Late.clear
    Cortad::Traits.clear
  end

  def stderr
    real = $stderr
    $stderr = StringIO.new
    yield
    $stderr.string
  ensure
    $stderr = real
  end
end

class CortadTest < Minitest::Test
  PERSON = "person-1".freeze

  def setup
    Fresh.reset
    @sink = StandIns::Sink.new
    @model = StandIns::Model.new
    ENV["CORTAD_API_KEY"] = StandIns::KEY
    ENV["CORTAD_URL"] = @sink.url
    ENV.delete("CORTAD_DISABLED")
  end

  def teardown
    Fresh.reset
    @sink.stop
    @model.stop
    ENV.delete("CORTAD_API_KEY")
    ENV.delete("CORTAD_URL")
    ENV.delete("CORTAD_USER_HEADER")
  end

  QUESTION = '{"model":"gpt-test","messages":[{"role":"system","content":"You answer claims."},{"role":"user","content":"Is my claim open?"}]}'.freeze

  # Calls the stand-in model the way an app's HTTP client does and returns what it read.
  def chat(body = QUESTION, path: "/v1/chat/completions", headers: {}, &block)
    uri = URI("#{@model.url}#{path}")
    request = Net::HTTP::Post.new(uri, { "content-type" => "application/json" }.merge(headers))
    request.body = body
    Net::HTTP.start(uri.host, uri.port) do |http|
      block ? http.request(request, &block) : http.request(request).body
    end
  end

  # Waits for n turns to arrive and returns every one that has.
  def turns(count)
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 5
    loop do
      Cortad.flush(1)
      arrived = @sink.snapshot
      return arrived if arrived.size >= count
      flunk "#{arrived.size} turns arrived, wanted #{count}" if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline

      sleep 0.01
    end
  end
end

require "rack"

class CortadTest
  # Serves one request through the middleware, as a server does: every chunk of the body, then close.
  def serve(app, path = "/", method: "GET", input: nil, headers: {})
    env = Rack::MockRequest.env_for(path, { method: method, input: input }.merge(headers))
    status, response_headers, body = Cortad::Middleware.new(app).call(env)
    text = +""
    body.each { text << _1 }
    body.close if body.respond_to?(:close)
    [status, response_headers, text]
  end

  # What the app's id for a person, or with kind "conversation" for a conversation, leaves as.
  def digest(id, kind = "user") = OpenSSL::HMAC.hexdigest("SHA256", StandIns::KEY, "cortad:#{kind}:#{id}")
end
