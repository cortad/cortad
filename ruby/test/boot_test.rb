require "open3"
require "rbconfig"
require_relative "test_helper"

# Requiring cortad/auto is safe in any app, whichever part of Rack that app has loaded when it does.
class BootTest < Minitest::Test
  LIB = File.expand_path("../lib", __dir__)

  def boot(script)
    out, status = Open3.capture2e(RbConfig.ruby, "-rbundler/setup", "-I#{LIB}", "-e", script)
    [out, status.success?]
  end

  def test_a_rack_file_without_the_builder_is_not_a_failure
    %w[rack/utils rack/request rack/mime rack/media_type].each do |file|
      out, ok = boot(%(require "#{file}"; require "cortad/auto"))
      assert ok, "#{file}: #{out}"
      assert_empty out, file
    end
  end

  def test_the_builder_is_wrapped_when_it_comes_later
    out, ok = boot(<<~RUBY)
      require "rack/utils"
      require "cortad/auto"
      require "rack"
      app = Rack::Builder.new { run ->(_env) { [200, {}, []] } }.to_app
      puts app.class
    RUBY
    assert ok, out
    assert_equal "Cortad::Middleware", out.strip
  end

  def test_the_builder_is_wrapped_when_rack_was_loaded_first
    out, ok = boot(<<~RUBY)
      require "rack"
      require "cortad/auto"
      puts Rack::Builder.new { run ->(_env) { [200, {}, []] } }.to_app.class
    RUBY
    assert ok, out
    assert_equal "Cortad::Middleware", out.strip
  end

  def test_a_fault_while_starting_is_said_once_and_the_app_boots
    out, ok = boot(<<~RUBY)
      require "cortad"
      Cortad::Builder.define_singleton_method(:install) { raise "a bug in Cortad" }
      Cortad.start
      puts "booted"
    RUBY
    assert ok, out
    assert_includes out, "booted"
    assert_equal 1, out.scan("could not watch this app's incoming requests").size
  end
end
