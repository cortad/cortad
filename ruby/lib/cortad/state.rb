require_relative "clock"
require_relative "settings"

module Cortad
  PARTS = { outbound: "outbound requests", server: "incoming requests" }.freeze

  @lock = Mutex.new
  @wire = nil
  @refused = false
  @look_at = 0.0
  @said = {}
  @off = {}

  class << self
    # The way out, once Deming is on. A missing key is looked for again a second later, so an app that
    # loads its .env after starting is still seen; a wrong key or address is said once and stays off.
    def wire
      @wire || discover
    end

    def on? = !wire.nil?

    def watching?(part) = !@off[part]

    def refuse(why)
      @refused = true
      @wire = nil
      warn_once(why, why)
    end

    def warn_once(kind, message)
      first = @lock.synchronize { @said[kind] ? false : (@said[kind] = true) }
      $stderr.puts("cortad: #{message}") if first
    end

    # Keeps a fault of Cortad's own out of the app: the part it happened in stops watching and says so
    # once, and the app's work goes on as if Cortad were not there. Never wraps the app's own code.
    def guard(part)
      yield
    rescue StandardError, SystemStackError => e
      @off[part] = true
      warn_once(part, "Deming could not watch this app's #{PARTS.fetch(part)} (#{e.message}); everything else is watched.")
      nil
    end

    private

    def discover
      return if @refused

      now = Clock.mono
      return if now < @look_at

      @look_at = now + 1
      key = Settings.key
      return if key.empty? || Settings.disabled?
      return refuse("CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.") unless Settings.key_valid?(key)

      api = Settings.api
      return refuse("CORTAD_URL is not Cortad, so Deming is off.") unless api

      header = Settings.user_header
      health = Settings.health?
      @lock.synchronize { @wire ||= Wire.new("#{api}/v1/turns", key, Settings.release, header, health) }
    end
  end
end
