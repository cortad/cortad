require "open3"
require_relative "test_helper"

module Counter
  @built = 0

  class << self
    attr_accessor :built
  end

  def new(*)
    Counter.built += 1
    super
  end
end
Cortad::Middleware.singleton_class.prepend(Counter)

class BuilderTest < CortadTest
  # How many middlewares the block builds.
  def counting
    Counter.built = 0
    yield
    Counter.built
  end

  def test_the_app_a_builder_builds_is_wrapped_once
    app = ->(_env) { chat && [200, {}, ["ok"]] }
    built = counting do
      inner = Rack::Builder.new { run ->(_env) { [200, {}, ["inner"]] } }
      outer = Rack::Builder.new do
        map("/inner") { run inner.to_app }
        map("/") { run app }
      end
      @built = outer.to_app
    end
    assert_equal 1, built, "the app built for a map inside the outer one is built within its own call"
    assert_kind_of Cortad::Middleware, @built
  end

  def test_the_maps_inside_a_builder_do_not_each_open_a_turn
    app = Rack::Builder.new do
      map("/a") { run ->(_env) { [200, {}, ["a"]] } }
      map("/b") { run ->(_env) { [200, {}, ["b"]] } }
    end.to_app
    assert_kind_of Cortad::Middleware, app
    refute_kind_of Cortad::Middleware, app.instance_variable_get(:@app).instance_variable_get(:@mapping).first.last
  end

  def test_a_request_through_a_built_app_is_one_turn
    answer = ->(_env) { chat && [200, { "content-type" => "text/plain" }, ["Your claim is open."]] }
    app = Rack::Builder.new { run answer }.to_app
    ENV["CORTAD_USER_HEADER"] = "X-User-Id"
    env = Rack::MockRequest.env_for("/", "HTTP_X_USER_ID" => PERSON)
    _, _, body = app.call(env)
    body.each { _1 }
    body.close
    turn = turns(1).first
    assert_equal digest(PERSON), turn["user"]
    assert_equal "Your claim is open.", turn.dig("delivered", "text")
  end

  # The line may come before the framework's own: Rack::Builder is wrapped whenever it appears.
  def test_a_line_before_rack_is_loaded_still_wraps_the_app
    lib = File.expand_path("../lib", __dir__)
    script = <<~RUBY
      require "cortad/auto"
      puts defined?(::Rack).inspect
      require "rack"
      app = Rack::Builder.new { run ->(_env) { [200, {}, ["ok"]] } }.to_app
      puts app.class
    RUBY
    out, status = Open3.capture2e({ "BUNDLE_GEMFILE" => File.expand_path("../Gemfile", __dir__) }, RbConfig.ruby, "-rbundler/setup", "-I#{lib}", "-e", script)
    assert_predicate status, :success?, out
    assert_equal ["nil", "Cortad::Middleware"], out.lines.map(&:strip).last(2)
  end

  def test_a_line_after_rack_is_loaded_wraps_the_app
    lib = File.expand_path("../lib", __dir__)
    script = <<~RUBY
      require "rack"
      require "cortad/auto"
      puts Rack::Builder.new { run ->(_env) { [200, {}, ["ok"]] } }.to_app.class
    RUBY
    out, status = Open3.capture2e({ "BUNDLE_GEMFILE" => File.expand_path("../Gemfile", __dir__) }, RbConfig.ruby, "-rbundler/setup", "-I#{lib}", "-e", script)
    assert_predicate status, :success?, out
    assert_equal "Cortad::Middleware", out.lines.last.strip
  end
end
