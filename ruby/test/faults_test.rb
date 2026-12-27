require_relative "test_helper"

# A fault inside Cortad never reaches the app: that part stops watching, says so once, and the app's work goes on.
class FaultsTest < CortadTest
  # Every method here can be made to raise, by name, for one test.
  module Fault
    BROKEN = {}

    def self.inject(owner, method)
      owner.prepend(Module.new do
        define_method(method) do |*args, **options, &block|
          raise "a bug in Cortad" if BROKEN[[owner, method]]

          super(*args, **options, &block)
        end
      end)
    end

    def self.break_on(owner, method) = BROKEN[[owner, method]] = true
  end

  TARGETS = {
    outbound: [[Cortad::Call, :answered], [Cortad::Watch.singleton_class, :build], [Cortad::Call, :finish]],
    server: [[Cortad::Turn, :deliver], [Cortad::Turn, :keep_body], [Cortad::Infer.singleton_class, :request],
             [Cortad::Server::Incoming, :tap_input], [Cortad::Server::Incoming, :answered], [Cortad::Server::Body, :initialize],
             [Cortad::Traits.singleton_class, :keep], [Cortad::Turn, :close]]
  }.freeze
  TARGETS.each_value { |list| list.each { |owner, method| Fault.inject(owner, method) } }
  Fault.inject(Cortad::Wire, :fill_batch)

  def teardown
    Fault::BROKEN.clear
    super
  end

  def watched(part, *fault)
    Fault.break_on(*fault)
    said = Fresh.stderr { yield }
    assert_equal 1, said.scan("could not watch this app's #{Cortad::PARTS.fetch(part)}").size, said
    refute Cortad.watching?(part)
  end

  def test_a_fault_while_watching_a_model_call_leaves_the_app_with_the_providers_answer
    answers = []
    watched(:outbound, Cortad::Call, :answered) { serve(->(_env) { 3.times { answers << chat } && [200, {}, ["ok"]] }) }
    assert_equal [StandIns::Model::ANSWER] * 3, answers
    assert Cortad.watching?(:server)
  end

  [[Cortad::Watch.singleton_class, :build], [Cortad::Call, :finish]].each do |owner, method|
    define_method("test_a_fault_in_#{owner.inspect.gsub(/\W+/, '_')}_#{method}_leaves_the_providers_answer") do
      answer = nil
      watched(:outbound, owner, method) { serve(->(_env) { answer = chat && [200, {}, ["ok"]] }) }
      assert_equal [200, {}, ["ok"]], answer
    end
  end

  def test_a_fault_while_keeping_what_the_person_received_leaves_the_response_as_it_was
    watched(:server, Cortad::Turn, :deliver) do
      _, _, text = serve(->(_env) { chat && [200, {}, ["Your claim ", "is open."]] })
      assert_equal "Your claim is open.", text
    end
    assert Cortad.watching?(:outbound)
  end

  def test_a_fault_while_reading_who_asked_leaves_the_response_as_it_was
    watched(:server, Cortad::Infer.singleton_class, :request) do
      assert_equal [200, "ok"], serve(->(_env) { chat && [200, {}, ["ok"]] }).then { [_1[0], _1[2]] }
    end
  end

  def test_a_fault_while_keeping_the_request_body_leaves_the_app_reading_it_whole
    watched(:server, Cortad::Turn, :keep_body) do
      app = ->(env) { [200, {}, [env["rack.input"].read]] }
      assert_equal '{"userId":"u"}', serve(app, method: "POST", headers: { input: '{"userId":"u"}', "CONTENT_TYPE" => "application/json" })[2]
    end
  end

  [[Cortad::Server::Incoming, :tap_input], [Cortad::Server::Incoming, :answered], [Cortad::Server::Body, :initialize]].each do |owner, method|
    define_method("test_a_fault_in_#{owner.name.split('::').last}_#{method}_leaves_the_apps_own_response") do
      watched(:server, owner, method) { assert_equal [200, "ok"], serve(->(_env) { [200, {}, ["ok"]] }).then { [_1[0], _1[2]] } }
    end
  end

  def test_a_fault_while_naming_the_person_leaves_the_request_going
    watched(:server, Cortad::Traits.singleton_class, :keep) do
      serve(lambda do |_env|
        Cortad.identify("member-1", plan: "pro")
        [200, {}, ["ok"]]
      end)
    end
  end

  def test_a_fault_while_ending_the_turn_leaves_the_response_as_it_was
    watched(:server, Cortad::Turn, :close) { assert_equal "ok", serve(->(_env) { chat && [200, {}, ["ok"]] })[2] }
  end

  def test_a_sender_that_stops_says_so_once_and_the_app_goes_on
    Fault.break_on(Cortad::Wire, :fill_batch)
    said = Fresh.stderr do
      serve(->(_env) { chat && [200, {}, ["ok"]] })
      Cortad.flush(0.5)
      sleep 0.05
    end
    assert_equal 1, said.scan("Deming's sender stopped").size
    assert_equal [StandIns::Model::ANSWER], [chat]
  end
end
