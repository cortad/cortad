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
  # A side takes 12 to 45 seconds on a CI runner, as runners vary up to fourfold in speed.
  SIDE_SECONDS = 120
  GDB_SECONDS = 30
  # How long a stuck side gets, after TERM, to print its Ruby threads.
  DUMP_SECONDS = 5

  module_function

  # The longest Bench.added can run before a side's deadline ends it: every side but the last just inside its
  # deadline, then the last shown and killed.
  def longest = PAIRS * 2 * SIDE_SECONDS + GDB_SECONDS + DUMP_SECONDS

  def added
    runs = Array.new(PAIRS) { |pair| %w[bare with].to_h { |mode| [mode, run(mode, pair + 1)] } }
    PATHS.keys.to_h do |path|
      bare = runs.map { _1["bare"][path] }.min
      with = runs.map { _1["with"][path] }.min
      [path, { bare: bare, with: with, added: with - bare }]
    end
  end

  def run(mode, pair)
    out = side("bench #{mode} side of pair #{pair}", [RbConfig.ruby, File.expand_path("run.rb", __dir__), mode])
    JSON.parse(out.lines.last)
  end

  # Runs one side to its end and returns what it printed. Past the deadline, the side's threads are read from
  # below Ruby first, since a side stuck there holds the lock its own dump needs; then the side gets TERM, on
  # which it prints its Ruby threads if it still can, and is killed.
  def side(name, command, seconds: SIDE_SECONDS)
    out, status, native = finish(command, seconds) do |waiter|
      threads = threads_of(waiter.pid)
      signal("TERM", waiter.pid)
      waiter.join(DUMP_SECONDS)
      threads
    end
    raise "#{name} did not finish in #{seconds}s. It printed:\n#{out}\nIts threads, from below Ruby:\n#{native}" if native
    raise "#{name} failed: #{out}" unless status.success?

    out
  end

  # Runs command in a process group of its own, so the sink the "with" side starts ends with it. Returns its
  # output, its status and, when it ran past the deadline, what the block made of its waiter thread.
  def finish(command, seconds)
    stdin, out, waiter = Open3.popen2e(*command, pgroup: true)
    stdin.close
    output = StringIO.new
    reader = Thread.new { IO.copy_stream(out, output) }
    begin
      stuck = yield waiter unless waiter.join(seconds)
    ensure
      signal("KILL", -waiter.pid)
      waiter.join
      reader.join
      out.close
    end
    [output.string, waiter.value, stuck]
  end

  def signal(name, pid)
    Process.kill(name, pid)
  rescue Errno::ESRCH, Errno::EPERM
    nil
  end

  # What each thread of a process waits on in the kernel, and its native stack when gdb is installed.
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

    # Frame arguments can point at request data, and a hang needs only functions and lines.
    command = [gdb, "-p", pid.to_s, "-batch", "-nx", "-ex", "set print frame-arguments none", "-ex", "thread apply all bt"]
    out, _, stuck = finish(command, GDB_SECONDS) do
      "gdb did not finish in #{GDB_SECONDS}s."
    end
    [stuck, out].compact.join("\n")
  end
end

if $PROGRAM_NAME == __FILE__
  Bench.added.each do |path, figures|
    puts format("%-9s %-62s %7.0f ns added (%.0f with, %.0f bare)", path, Bench::PATHS[path], figures[:added], figures[:with], figures[:bare])
  end
end
