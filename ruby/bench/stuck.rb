# Lets bench/bench.rb show where a stuck side is.
require "rbconfig"

# Linux lets only a process's ancestors trace it, so the gdb the bench runs, a sibling of this side, could not
# attach. PR_SET_PTRACER names the bench, and with it its children, as allowed.
prctl = { "x86_64" => 157, "aarch64" => 167 }[RbConfig::CONFIG["host_cpu"]]
if RUBY_PLATFORM.include?("linux") && prctl
  begin
    syscall(prctl, 0x59616d61, Process.ppid) # PR_SET_PTRACER
  rescue SystemCallError, NotImplementedError
    nil
  end
end

# On TERM, every Ruby thread's backtrace. Written from a thread of its own, since a trap handler may not take
# the lock STDERR's writes do; it never runs at all if the side is stuck holding Ruby's own lock.
trap("TERM") do
  Thread.new do
    STDERR.puts "TERM at the bench deadline; every Ruby thread:"
    Thread.list.each { |thread| STDERR.puts "#{thread.inspect}\n  #{Array(thread.backtrace).join("\n  ")}" }
    exit!(1)
  end
end
