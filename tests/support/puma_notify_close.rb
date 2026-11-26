# Adapted from Puma's BSD-3-Clause regression; see puma_notify_close.LICENSE.
# https://github.com/puma/puma/blob/24c0702b550839121d680d62e1c38fb976ce5dde/test/test_puma_server_notify_close_race.rb
require "io/wait"
require "puma"

report, result = IO.pipe
pid = fork do
  report.close
  server = Puma::Server.new(->(_env) { [200, {}, ["synthetic lifecycle fixture"]] })
  check, notify = IO.pipe
  loop { break if notify.write_nonblock("x" * 4096, exception: false) == :wait_writable }
  loop { break if notify.write_nonblock("x", exception: false) == :wait_writable }
  server.instance_variable_set(:@notify, notify)
  main = Thread.current
  closer = Thread.new do
    Thread.pass until main.status == "sleep"
    sleep 0.1
    notify.close
    check.close
  end
  Signal.trap("USR1") { server.send(:notify_safely, Puma::Const::STOP_COMMAND) }
  Process.kill("USR1", Process.pid)
  result.syswrite(closer.join(1) ? "closed" : "hung")
  exit! 0
end
result.close
begin
  abort "Puma #{Puma::Const::PUMA_VERSION}: command-pipe close timed out while signal handler writes" unless report.wait_readable(3)
  outcome = report.read
  abort "Puma #{Puma::Const::PUMA_VERSION}: command-pipe close failed: #{outcome}" unless outcome == "closed"
  puts "Puma #{Puma::Const::PUMA_VERSION}: command-pipe close completed"
ensure
  begin
    Process.kill("KILL", pid)
  rescue Errno::ESRCH
  end
  begin
    Process.wait(pid)
  rescue Errno::ECHILD
  end
  report.close
end
