SDK_GROUPS = %i[test sinatra openai].freeze
require_relative "support"
require "openai"
require "cortad/auto" # the one line, after the SDK's own

class OpenaiTest < Minitest::Test
  include Harness
  include RackCases
  include SinatraCases

  MODEL = "gpt-test".freeze

  def ask
    client = OpenAI::Client.new(api_key: "sk-test", base_url: "#{ORIGIN}/openai/v1", max_retries: 0)
    params = { model: MODEL, messages: [{ role: "user", content: ASKED }] }
    client.chat.completions.create(**params)
    client.chat.completions.stream_raw(**params).each { |_chunk| }
  end
end
