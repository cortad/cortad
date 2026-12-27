# A Rails app whose only mention of Cortad is the Gemfile's line, called through a real SDK.
ENV["BUNDLE_GEMFILE"] = File.expand_path("Gemfile", __dir__)
SDK_GROUPS = [].freeze
require_relative "../sdk/support"
ENV["ORIGIN"] = ORIGIN
require_relative "app"

class RailsTest < Minitest::Test
  include Harness

  MODEL = "gpt-test".freeze

  def ask = nil

  def test_the_gemfile_line_alone_watches_a_rails_app
    refute_match(/cortad/i, File.read(File.expand_path("app.rb", __dir__)), "the app never names Cortad")
    assert_match(/^gem "cortad", .*require: "cortad\/auto"$/, File.read(File.expand_path("Gemfile", __dir__)))
    assert_equal Cortad::Middleware, App.middleware.first.klass
    read(served(App))
  end
end
