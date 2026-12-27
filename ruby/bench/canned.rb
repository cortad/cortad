require "net/http"

# A Net::HTTP connection to nowhere: every request is answered from memory, so what is measured is the
# work Net::HTTP does with and without Cortad, not the network's.
module Canned
  ANSWER = '{"id":"c1","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}]}'.freeze
  QUESTION = '{"model":"gpt-test","messages":[{"role":"system","content":"You answer claims."},{"role":"user","content":"Is my claim open?"}]}'.freeze

  # What Net::BufferedIO wraps in place of a socket.
  class Wire
    def initialize(body)
      @response = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: #{body.bytesize}\r\n\r\n#{body}"
      @idle, @open = IO.pipe
    end

    def read_nonblock(_length, buffer = nil, exception: true) = buffer ? buffer.replace(@response) : @response.dup

    def write_nonblock(chunk, exception: true) = chunk.bytesize

    def to_io = @idle

    def close; end

    def closed? = false
  end

  module_function

  def connection(body = ANSWER)
    http = Net::HTTP.new("api.test", 80)
    http.instance_variable_set(:@started, true)
    http.instance_variable_set(:@socket, Net::BufferedIO.new(Wire.new(body), read_timeout: 60, write_timeout: 60, continue_timeout: nil, debug_output: nil))
    http
  end

  def post(http, path = "/v1/chat/completions")
    request = Net::HTTP::Post.new(path, "content-type" => "application/json")
    request.body = QUESTION
    http.request(request).body
  end

  def get(http, path = "/q")
    http.request(Net::HTTP::Get.new(path)).body
  end
end
