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

    # The header the app's own gateway sets to the person it signed in, where the app names one in
    # CORTAD_USER_HEADER, as Rack keys it. A client can send any header, so none is read unless the app says so.
    def user_header
      name = ENV.fetch("CORTAD_USER_HEADER", "").strip
      return if name.empty?
      return "HTTP_#{name.upcase.tr('-', '_')}" if name.match?(/\A[A-Za-z0-9-]{1,64}\z/)

      Cortad.warn_once(:user_header, "CORTAD_USER_HEADER is not a header name, so no person is read from requests.")
      nil
    end

    # CORTAD_MASK=health masks a health conversation's identifiers too (Health). Any other value turns it on
    # as well, with a warning: a misspelled opt-in must not send what it meant to mask.
    def health?
      value = ENV.fetch("CORTAD_MASK", "").strip.downcase
      return false if value.empty?

      unless value == "health"
        Cortad.warn_once(:mask, 'CORTAD_MASK is set but is not "health", so health masking is on anyway. ' \
                                "Set it to health to silence this, or unset it to turn masking off.")
      end
      true
    end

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
