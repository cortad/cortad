require "json"
require "open3"
require "rbconfig"
require "stringio"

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
  # A side takes about ten seconds on a CI runner.
  SIDE_SECONDS = 90
  GDB_SECONDS = 60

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
    command = [RbConfig.ruby, File.expand_path("run.rb", __dir__), mode]
    out, status = finish(command, SIDE_SECONDS) do |pid, printed|
      raise "bench #{mode} side did not finish in #{SIDE_SECONDS}s. It printed:\n#{printed}\nIts threads:\n#{threads_of(pid)}"
    end
    raise "bench #{mode} failed: #{out}" unless status.success?

    JSON.parse(out.lines.last)
  end

  # Runs command in a process group of its own, so the sink the "with" side starts ends with it, and returns
  # its output and status. Past the deadline, the block gets its pid and what it printed, while it still runs.
  def finish(command, seconds)
    stdin, out, waiter = Open3.popen2e(*command, pgroup: true)
    stdin.close
    output = StringIO.new
    reader = Thread.new { IO.copy_stream(out, output) }
    begin
      yield waiter.pid, output.string.dup unless waiter.join(seconds)
    ensure
      end_group(waiter.pid)
      waiter.join
      reader.join
      out.close
    end
    [output.string, waiter.value]
  end

  def end_group(leader)
    Process.kill("KILL", -leader)
  rescue Errno::ESRCH, Errno::EPERM
    nil
  end

  # What each thread of a stuck process waits on in the kernel, and its native stack when gdb is installed.
  # A side stuck below Ruby holds the lock a Ruby-level dump needs, so only these can see where it is.
  def threads_of(pid)
    tasks = Dir.glob("/proc/#{pid}/task/*").map do |task|
      state = proc_file("#{task}/status")[/^State:\s*(.*)$/, 1]
      "#{File.basename(task)} #{proc_file("#{task}/comm").chomp}: #{state}, in #{proc_file("#{task}/wchan")}"
    end
    [*tasks, native_stacks(pid)].join("\n")
  end

  def proc_file(path)
    File.read(path)
  rescue SystemCallError
    "?"
  end

  def native_stacks(pid)
    gdb = ENV.fetch("PATH", "").split(File::PATH_SEPARATOR).map { File.join(_1, "gdb") }.find { File.executable?(_1) }
    return "No gdb on this machine, so no native stacks." unless gdb

    command = [gdb, "-p", pid.to_s, "-batch", "-nx", "-ex", "thread apply all bt"]
    out, = finish(command, GDB_SECONDS) { |_, printed| return "gdb did not finish in #{GDB_SECONDS}s:\n#{printed}" }
    out
  end
end

if $PROGRAM_NAME == __FILE__
  Bench.added.each do |path, figures|
    puts format("%-9s %-62s %7.0f ns added (%.0f with, %.0f bare)", path, Bench::PATHS[path], figures[:added], figures[:with], figures[:bare])
  end
end
