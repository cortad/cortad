# One side of the overhead measurement: the four paths of the app, timed with Cortad loaded ("with") or
# not loaded at all ("bare"), printing nanoseconds per operation as JSON. bench/bench.rb runs both and
# subtracts, so a slower machine moves both sides.
require "json"
require "rbconfig"
require "rack"
require_relative "canned"

MODE = ARGV.fetch(0)
ROUNDS = 7
ITERATIONS = 20_000
# A whole request that calls a model costs a hundred times the other paths, so it needs fewer runs to settle.
TURN_ITERATIONS = 5_000

sink = nil
# A side that hangs says where every thread stood and ends, so the budget test fails with the answer
# instead of waiting on it. Each side takes about ten seconds.
Thread.new do
  sleep 120
  STDERR.puts "bench #{MODE} still running after 120s; every thread:"
  Thread.list.each { |thread| STDERR.puts "#{thread.inspect}\n  #{Array(thread.backtrace).join("\n  ")}" }
  Process.kill("KILL", sink.pid) if sink
  exit!(1)
end

if MODE == "with"
  $LOAD_PATH.unshift File.expand_path("../lib", __dir__)
  sink = IO.popen([RbConfig.ruby, File.expand_path("sink.rb", __dir__)])
  ENV["CORTAD_API_KEY"] = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx"
  ENV["CORTAD_URL"] = "http://127.0.0.1:#{sink.gets.to_i}"
  require "cortad/auto"
  abort "Cortad is off" unless Cortad.on?
end

def with? = MODE == "with"

def in_turn
  return yield unless with?

  Cortad::Store.within(Cortad::Turn.new) { yield }
end

# Median of ROUNDS timings of iterations runs of the block, in nanoseconds per run.
def measure(iterations = ITERATIONS)
  iterations.times { yield } # warm up
  rounds = Array.new(ROUNDS) do
    GC.start
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC, :nanosecond)
    iterations.times { yield }
    (Process.clock_gettime(Process::CLOCK_MONOTONIC, :nanosecond) - started).fdiv(iterations)
  end
  rounds.sort[ROUNDS / 2]
end

page = ->(_env) { [200, { "content-type" => "text/plain" }, ["ok"]] }
app = with? ? Cortad::Middleware.new(page) : page
env = Rack::MockRequest.env_for("/health")
http = Canned.connection

results = {}
results["request"] = measure do
  _, _, body = app.call(env.dup)
  body.each { _1 }
  body.close if body.respond_to?(:close)
end
results["outbound"] = measure { Canned.get(http) }

# The turn a request opens is the middleware's work, measured on its own path; here it is already open.
step_turn = Cortad::Turn.new if with?
Fiber[:cortad_turn] = step_turn&.weak
results["step"] = measure do
  step_turn.steps.clear if step_turn && step_turn.steps.size >= Cortad::Turn::MOST_STEPS - 1
  Canned.get(http)
end
Fiber[:cortad_turn] = nil

results["model"] = measure do
  turn = Cortad::Turn.new if with?
  Fiber[:cortad_turn] = turn&.weak
  Canned.post(http)
  turn&.release
end
Fiber[:cortad_turn] = nil

# A whole request that calls a model: the app's own work, the turn's end, and the sender thread's masking,
# encoding, compression and signing of it, which share the process with the app. Measured last, since the
# sender goes on working through what is left of it.
asking = lambda do |_env|
  Canned.post(http)
  [200, { "content-type" => "text/plain" }, ["Your claim is open."]]
end
asked = with? ? Cortad::Middleware.new(asking) : asking
results["turn"] = measure(TURN_ITERATIONS) do
  _, _, body = asked.call(env.dup)
  body.each { _1 }
  body.close if body.respond_to?(:close)
end

puts JSON.generate(results)
Process.kill("KILL", sink.pid) if sink
