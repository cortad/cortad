# Stands in for Cortad in its own process, so the cost of receiving what is sent is not counted against the
# app: prints its port, then answers every request 202.
require "socket"

server = TCPServer.new("127.0.0.1", 0)
puts server.addr[1]
$stdout.flush

loop do
  Thread.new(server.accept) do |client|
    head = +""
    head << client.readpartial(4096) until head.include?("\r\n\r\n")
    rest = head[/content-length: (\d+)/i, 1].to_i - head.split("\r\n\r\n", 2).last.bytesize
    client.read(rest) if rest.positive?
    client.write("HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
  rescue SystemCallError, EOFError
    nil
  ensure
    client.close
  end
end
