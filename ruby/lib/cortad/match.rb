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

    def model?(path, host)
      return true if path.end_with?(*ENDINGS)
      return true if path.include?("/model/") && BEDROCK.match?(path)
      return false unless path.start_with?("/models/")

      HUGGING_FACE.match?(host.sub(/:\d*\z/, ""))
    end
  end
end
