require "json"

module Cortad
  # Which outbound requests are model calls: a POST whose path ends as a model API's does, decided as
  # the npm package decides (js/capture/match.mjs), so a compatible, proxied or self-hosted endpoint is
  # seen without a list. test/fixtures/paths.json holds the cases every runtime is tested on.
  module Match
    ENDINGS = %w[/completions /responses /messages :generateContent :streamGenerateContent :rawPredict
                 :streamRawPredict /api/chat /api/generate /v2/chat /v1/chat /generate /generate_stream].freeze
    BEDROCK = %r{/model/[^/]+/(?:converse|converse-stream|invoke|invoke-with-response-stream)\z}
    HUGGING_FACE = /(?:\A|\.)api-inference\.huggingface\.co\z/

    module_function

    # A request body a model API reads, as Cortad's reader decides (js/capture/read.mjs): a JSON object
    # with what a provider is asked, and on a path ending /messages, Anthropic's messages and max_tokens,
    # which no chat or mail API's message has. test/fixtures/bodies.json holds the cases.
    def model_body?(path, body)
      v = JSON.parse(body)
      return false unless v.is_a?(Hash)
      return v["messages"].is_a?(Array) && v["max_tokens"].is_a?(Numeric) if path.end_with?("/messages")

      v["messages"].is_a?(Array) || v["contents"].is_a?(Array) || %w[input prompt].any? { v[_1].is_a?(String) || v[_1].is_a?(Array) } ||
        %w[inputs inputText message].any? { v[_1].is_a?(String) }
    rescue JSON::ParserError, JSON::NestingError, EncodingError
      false
    end

    def model?(path, host)
      return true if path.end_with?(*ENDINGS)
      return true if path.include?("/model/") && BEDROCK.match?(path)
      return false unless path.start_with?("/models/")

      HUGGING_FACE.match?(host.sub(/:\d*\z/, ""))
    end
  end
end
