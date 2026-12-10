# Linux lets only a process's ancestors trace it, so the gdb bench/bench.rb runs on a stuck side, a sibling of
# the side, could not read its stacks. PR_SET_PTRACER names the bench, and with it its children, as allowed.
if RUBY_PLATFORM.include?("linux")
  begin
    require "fiddle"
    long = Fiddle::TYPE_LONG
    prctl = Fiddle::Function.new(Fiddle::Handle::DEFAULT["prctl"], [Fiddle::TYPE_INT, long, long, long, long], Fiddle::TYPE_INT)
    prctl.call(0x59616d61, Process.ppid, 0, 0, 0) # PR_SET_PTRACER
  rescue LoadError
    nil
  end
end
