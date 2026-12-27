require_relative "middleware"

module Cortad
  # Wraps the app Rack::Builder builds, once: Sinatra, Roda, Hanami and a plain config.ru all build theirs
  # with it. Rails has its own, first in its stack (Cortad::Railtie), and an app wrapped twice opens one turn.
  module Builder
    BUILDING = :cortad_building

    # Prepended to Rack::Builder.
    module ToApp
      # The apps a builder builds for its own maps are built inside this call, so only the outer one is wrapped.
      def to_app
        return super if Thread.current[BUILDING]

        Thread.current[BUILDING] = true
        app = begin
          super
        ensure
          Thread.current[BUILDING] = nil
        end
        Cortad.watching?(:server) ? Middleware.new(app) : app
      end
    end

    # Now if Rack::Builder is loaded, else as soon as it is defined: the line may come before the framework's,
    # and a gem that needs only rack/utils defines Rack without it.
    def self.install
      return ::Rack::Builder.prepend(ToApp) if defined?(::Rack::Builder)

      TracePoint.new(:class) do |event|
        next unless event.self.name == "Rack::Builder"

        event.disable
        event.self.prepend(ToApp)
      end.enable
    end
  end
end
