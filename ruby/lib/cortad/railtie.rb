require "rails/railtie"
require_relative "middleware"

module Cortad
  # Puts the middleware first in a Rails app's stack, with no line beyond the Gemfile's.
  class Railtie < ::Rails::Railtie
    initializer "cortad.middleware" do |app|
      app.config.middleware.insert_before(0, Cortad::Middleware)
    end
  end
end
