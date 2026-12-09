SDK_GROUPS = %i[test sinatra anthropic].freeze
require_relative "support"
require "anthropic"
require "cortad/auto" # the one line, after the SDK's own

class AnthropicTest < Minitest::Test
  include Harness
  include RackCases
  include SinatraCases

  MODEL = "claude-test".freeze

  def ask
    client = Anthropic::Client.new(api_key: "sk-ant-test", base_url: "#{ORIGIN}/anthropic", max_retries: 0)
    params = { model: MODEL, max_tokens: 100, messages: [{ role: "user", content: ASKED }] }
    client.messages.create(**params)
    client.messages.stream(**params).text.each { |_text| }
  end
end
