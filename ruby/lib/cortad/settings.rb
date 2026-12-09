require "uri"

module Cortad
  # What the environment says: the key, where it goes and which release is running.
  module Settings
    KEY_PREFIX = "ct_ing_"
    RELEASE_VARS = %w[VERCEL_GIT_COMMIT_SHA CF_PAGES_COMMIT_SHA RENDER_GIT_COMMIT RAILWAY_GIT_COMMIT_SHA
                      SOURCE_VERSION GITHUB_SHA K_REVISION].freeze

    module_function

    def key = ENV.fetch("CORTAD_API_KEY", "")

    def disabled? = %w[1 true yes].include?(ENV.fetch("CORTAD_DISABLED", "").downcase)

    def key_valid?(key) = key.start_with?(KEY_PREFIX) && key.length >= KEY_PREFIX.length + 8

    def release
      RELEASE_VARS.each do |name|
        value = ENV.fetch(name, "")
        return value unless value.empty?
      end
      nil
    end

    # Cortad, or this machine for a review copy. Anything else is refused, so an environment variable
    # can never send a conversation somewhere else.
    def api(raw = ENV.fetch("CORTAD_URL", ""))
      uri = URI.parse(raw.empty? ? "https://cortad.com" : raw)
      return unless uri.host && %w[http https].include?(uri.scheme)

      host = uri.hostname
      ours = uri.scheme == "https" && (host == "cortad.com" || host.end_with?(".cortad.com"))
      local = %w[localhost 127.0.0.1 ::1].include?(host)
      return unless ours || local

      port = uri.port == uri.default_port ? "" : ":#{uri.port}"
      "#{uri.scheme}://#{uri.host}#{port}/api"
    rescue URI::InvalidURIError
      nil
    end
  end
end
