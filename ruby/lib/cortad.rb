require_relative "cortad/state"
require_relative "cortad/builder"
require_relative "cortad/outbound"
require_relative "cortad/store"
require_relative "cortad/traits"
require_relative "cortad/version"
require_relative "cortad/wire"

# Sends the turns of an app's AI to Cortad Deming: each request the app serves that calls a model, every
# model call made while answering it, the other requests made on the way, and what the person received.
# Nothing is kept or sent until CORTAD_API_KEY is set, and nothing the app sends or receives is changed.
#
# Model calls are read back on Cortad's server, by the code the cortad npm package reads its own with:
# the bytes that crossed the network leave the app masked, never parsed into an SDK's types.
module Cortad
  @started = false

  class << self
    # Watches Net::HTTP and the Rack app. It runs once however often it is called; requiring
    # "cortad/auto" calls it.
    def start
      return if @started

      @started = true
      guard(:outbound) { Outbound.install }
      guard(:server) do
        Builder.install
        require_relative "cortad/railtie" if defined?(::Rails::Railtie)
      end
      at_exit { @wire&.flush(2) }
    end

    # Names the person the current turn answers, where the request does not carry them as Cortad reads
    # it, and lays traits (plain values such as plan, role or country) on that person's turns from here on.
    def identify(user_id, laid = nil, **traits)
      guard(:server) do
        id = user_id.to_s
        next if id.empty?

        traits = laid.merge(traits) if laid.is_a?(Hash)
        Traits.keep(id, traits) unless traits.empty?
        Store.current&.identify(id)
      end
      nil
    end

    # Masks these words anywhere in the current request's turn, at most 100 phrases of 200 characters each.
    # Outside a request it does nothing and warns once; mask the text yourself before the call.
    def hide(*phrases)
      guard(:server) do
        next unless on?

        fit = Store.current&.hide(phrases)
        if fit.nil? && Store.held?
          warn_once(:hide_late, "hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.")
        elsif fit.nil?
          warn_once(:hide_outside, "hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.")
        elsif !fit
          warn_once(:hide_limits, "hide holds at most 100 phrases of 200 characters; the rest are not masked.")
        end
      end
      nil
    end

    # Names the conversation the current turn belongs to, where the request does not.
    def conversation(id)
      guard(:server) do
        name = id.to_s
        Store.current&.name_conversation(name) unless name.empty?
      end
      nil
    end

    # Sends every finished turn now and returns once they have gone or timeout seconds have passed.
    def flush(timeout = 5)
      @wire ? @wire.flush(timeout) : true
    end
  end
end
