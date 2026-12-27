SDK_GROUPS = %i[test sinatra ruby_openai].freeze
require_relative "support"
require "openai"
require "cortad/auto" # the one line, after the SDK's own

class RubyOpenaiTest < Minitest::Test
  include Harness
  include RackCases
  include SinatraCases

  MODEL = "gpt-test".freeze

  def ask
    client = OpenAI::Client.new(access_token: "sk-test", uri_base: "#{ORIGIN}/openai", request_timeout: 10)
    parameters = { model: MODEL, messages: [{ role: "user", content: ASKED }] }
    client.chat(parameters: parameters)
    client.chat(parameters: parameters.merge(stream: proc { |_chunk, _bytes| }))
  end
end
