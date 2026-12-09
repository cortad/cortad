SDK_GROUPS = %i[test sinatra ruby_llm].freeze
require_relative "support"
require "ruby_llm"
require "cortad/auto" # the one line, after the SDK's own

RubyLLM.configure do |config|
  config.openai_api_key = "sk-test"
  config.openai_api_base = "#{ORIGIN}/openai/v1"
  config.max_retries = 0
end

class RubyLlmTest < Minitest::Test
  include Harness
  include RackCases
  include SinatraCases

  MODEL = "gpt-test".freeze

  def ask
    chat = -> { RubyLLM.chat(model: MODEL, provider: :openai, assume_model_exists: true) }
    chat.call.ask(ASKED)
    chat.call.ask(ASKED) { |_chunk| }
  end
end
