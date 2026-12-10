# The real SDKs, called inside requests an app serves with Cortad watching, against the stand-in server
# the npm package's tests use (test/serve.mjs). That server reads what arrives as Cortad's API does, so
# each test checks the turn Deming will read. Each SDK runs in its own process: the OpenAI gems share a
# require name.
#
# A test file names the Gemfile groups it runs with, then requires this file:
#
#   SDK_GROUPS = %i[test sinatra ruby_openai].freeze
#   require_relative "support"
ENV["BUNDLE_GEMFILE"] ||= File.expand_path("../../Gemfile", __dir__)
require "bundler"
Bundler.setup(:default, *SDK_GROUPS)

$LOAD_PATH.unshift File.expand_path("../../lib", __dir__)
require "json"
require "net/http"
require "openssl"
require "rack"
require "rackup"
require "webrick"

KEY = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx".freeze
STAND_IN = File.expand_path("../../../test/serve.mjs", __dir__)
ASKED = "Is my claim open?".freeze
CONVERSATION = "conv-ruby-1".freeze
PERSON = "person-1".freeze

# Registered before Minitest's own, so it runs after the tests.
stand_in = IO.popen(["node", STAND_IN])
ORIGIN = stand_in.gets.strip.freeze
at_exit { Process.kill("TERM", stand_in.pid) }
require "minitest/autorun"
ENV["CORTAD_API_KEY"] = KEY
ENV["CORTAD_URL"] = ORIGIN
# The header these apps' own gateway sets to the person it signed in, named to Cortad.
ENV["CORTAD_USER_HEADER"] = "X-User-Id"

# Serving an app and reading the turn Deming makes of one request. A test class defines MODEL and ask: the
# SDK's whole call and then its streamed one.
module Harness
  # What the app does with a request: read who is asking, ask the model, answer.
  def answer(body)
    JSON.parse(body)
    ask
    "Your claim is open."
  end

  private

  # Runs app on a server of this process and makes one request to it, as the person in a conversation.
  def served(app)
    Cortad::Wire.idle = 0.01
    before = ruby_turns.size
    @raw_before = ruby_raw.size
    server = nil
    ready = Queue.new
    thread = Thread.new do
      Rackup::Handler::WEBrick.run(app, Host: "127.0.0.1", Port: 0, Logger: WEBrick::Log.new(ENV["DEBUG"] ? $stderr : File::NULL), AccessLog: []) do |s|
        server = s
        ready << true
      end
    end
    ready.pop
    post_chat(server.config[:Port])
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 10
    loop do
      Cortad.flush(1)
      all = ruby_turns
      return all.drop(before) if all.size > before
      flunk "no turn arrived" if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline

      sleep 0.02
    end
  ensure
    server&.shutdown
    thread&.join
  end

  def post_chat(port)
    request = Net::HTTP::Post.new("/chat", "content-type" => "application/json", "x-user-id" => PERSON)
    request.body = JSON.generate(conversationId: CONVERSATION)
    response = Net::HTTP.start("127.0.0.1", port) { _1.request(request) }
    assert_equal "200", response.code
    assert_equal "Your claim is open.", response.body
  end

  def ruby_turns = ruby_batches.flat_map { _1["body"]["turns"] }

  # The same turns as they crossed the wire, before the API read them.
  def ruby_raw = ruby_batches.flat_map { _1["body"]["raw"] }

  def ruby_batches
    batches = JSON.parse(Net::HTTP.get(URI("#{ORIGIN}/__batches")))
    batches.select { _1.dig("body", "sdk").to_s.start_with?("cortad-ruby/") }
  end

  # The turn Deming reads: both calls, their model, what the person asked and the answer.
  def read(turns)
    assert_equal 1, turns.size
    turn = turns.first
    assert_equal 2, turn["calls"].size, turn.inspect
    turn["calls"].each_with_index do |call, i|
      assert_equal self.class::MODEL, call["model"], "call #{i}"
      assert_includes JSON.generate(call["output"]), "Your claim", "call #{i}"
      assert_nil call["error"], "call #{i}"
    end
    assert_equal ASKED, turn["input"]
    assert_equal "Your claim is open.", turn["output"]
    assert_equal OpenSSL::HMAC.hexdigest("SHA256", KEY, "cortad:conversation:#{CONVERSATION}"), turn["conversation"]
    assert_equal OpenSSL::HMAC.hexdigest("SHA256", KEY, "cortad:user:#{PERSON}"), turn["user"]
    whole, streamed = ruby_raw.drop(@raw_before).first["calls"]
    assert_equal "application/json", whole["type"].split(";").first
    assert_includes streamed["type"], "event-stream"
    assert_operator streamed["first"], :>=, streamed["start"]
  end
end

module RackCases
  def test_a_rack_app_served_by_webrick
    test = self
    app = ->(env) { [200, { "content-type" => "text/plain" }, [test.answer(env["rack.input"].read)]] }
    read(served(Rack::Builder.new { run app }.to_app))
  end
end

module SinatraCases
  def test_a_sinatra_app
    require "sinatra/base"
    test = self
    sinatra = Class.new(Sinatra::Base) do
      set :host_authorization, permitted_hosts: []
      set :protection, false
      post("/chat") do
        content_type "text/plain"
        test.answer(request.body.read)
      end
    end
    read(served(sinatra))
  end
end
