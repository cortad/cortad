require "json"
require "open3"
require "rbconfig"

# What Cortad adds to each path of an app, in nanoseconds: the same work measured without Cortad loaded and
# with it, in processes of their own, each pair repeated and the least taken.
module Bench
  PATHS = {
    "request" => "An incoming request that calls no model, through the middleware",
    "outbound" => "An outbound request outside any turn",
    "step" => "An outbound request kept as a step of a turn",
    "model" => "A model call, keeping its request and response",
    "turn" => "A whole request that calls a model, to its delivery at Cortad"
  }.freeze
  PAIRS = 3

  module_function

  def added
    runs = Array.new(PAIRS) { %w[bare with].to_h { |mode| [mode, run(mode)] } }
    PATHS.keys.to_h do |path|
      bare = runs.map { _1["bare"][path] }.min
      with = runs.map { _1["with"][path] }.min
      [path, { bare: bare, with: with, added: with - bare }]
    end
  end

  def run(mode)
    out, status = Open3.capture2e(RbConfig.ruby, File.expand_path("run.rb", __dir__), mode)
    raise "bench #{mode} failed: #{out}" unless status.success?

    JSON.parse(out.lines.last)
  end
end

if $PROGRAM_NAME == __FILE__
  Bench.added.each do |path, figures|
    puts format("%-9s %-62s %7.0f ns added (%.0f with, %.0f bare)", path, Bench::PATHS[path], figures[:added], figures[:with], figures[:bare])
  end
end
