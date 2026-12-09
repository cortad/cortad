require "json"
require "net/http"
require "openssl"
require "webrick"
require "zlib"

# Servers on this machine that stand in for Cortad and for a model provider.
module StandIns
  KEY = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx".freeze

  class Server
    attr_reader :port

    # Returns once the server is serving: a shutdown that comes before it starts would leave it running.
    def initialize(&handler)
      started = Queue.new
      @server = WEBrick::HTTPServer.new(Port: 0, BindAddress: "127.0.0.1", Logger: WEBrick::Log.new(File::NULL),
                                        AccessLog: [], DoNotReverseLookup: true, StartCallback: -> { started << true })
      @server.mount_proc("/") { |req, res| handler.call(req, res) }
      @port = @server.config[:Port]
      @thread = Thread.new { @server.start }
      started.pop
    end

    def url = "http://127.0.0.1:#{@port}"

    def stop
      @server.shutdown
      @thread.join
    end
  end

  # Stands in for Cortad: checks each delivery's signature as the API does and keeps the raw turns.
  class Sink
    attr_accessor :status, :delay
    attr_reader :attempts, :leaks

    def initialize
      @status = 202
      @delay = 0
      @refusals = []
      @attempts = []
      @turns = []
      @leaks = []
      @lock = Mutex.new
      @server = Server.new { |req, res| take(req, res) }
    end

    def url = @server.url

    def stop = @server.stop

    def snapshot = @lock.synchronize { @turns.dup }

    # Answers the next deliveries with these statuses, then as usual.
    def refuse_next(*statuses) = @lock.synchronize { @refusals.concat(statuses) }

    # What each delivery said of itself: its sdk, how many turns it carried, how many were dropped before it.
    def deliveries = @lock.synchronize { @attempts.dup }

    private

    def take(req, res)
      body = req.body.to_s
      unless req.path == "/api/v1/turns" && signed?(req, body)
        res.status = 401
        return
      end
      sleep @delay
      payload = JSON.parse(Zlib.gunzip(body))
      status = @lock.synchronize do
        @leaks << req.raw_header.join if req.raw_header.join.include?(KEY)
        @leaks << payload.to_json if payload.to_json.include?(KEY)
        status = @refusals.shift || @status
        @attempts << { sdk: payload["sdk"], turns: payload["raw"].size, dropped: payload["dropped"], status: status }
        @turns.concat(payload["raw"]) if status < 300
        status
      end
      res.status = status
    end

    def signed?(req, body)
      digest = OpenSSL::Digest::SHA256.hexdigest(KEY)
      sum = OpenSSL::Digest::SHA256.hexdigest(body)
      mac = OpenSSL::HMAC.hexdigest("SHA256", digest, "v1.#{req["x-cortad-timestamp"]}.#{req["x-cortad-nonce"]}.#{sum}")
      req["x-cortad-key"] == KEY[0, 15] && req["x-cortad-signature"] == "v1=#{mac}" && req["content-encoding"] == "gzip"
    end
  end

  # Stands in for a provider: OpenAI's chat, whole or streamed, and a search the app calls on the way.
  # Whatever the app sent is kept, to be compared with what it meant to send.
  class Model
    ANSWER = '{"id":"c1","object":"chat.completion","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":5}}'.freeze
    PARTS = ["Your claim ", "is open."].freeze

    attr_reader :received

    def initialize
      @received = Queue.new
      @server = Server.new { |req, res| answer(req, res) }
    end

    def url = @server.url

    def stop = @server.stop

    def sent = Array.new(@received.size) { @received.pop.b }

    private

    def answer(req, res)
      @received << req.body.to_s
      return search(res) if req.path == "/search"

      sleep 0.4 if req["x-slow"]
      return gzip(req, res) if req["x-gzip"]

      body = JSON.parse(req.body.to_s)
      body["stream"] ? stream(req, res) : whole(res)
    end

    def search(res)
      res["content-type"] = "application/json"
      res.body = '{"hits":1}'
    end

    def whole(res)
      res["content-type"] = "application/json"
      res.body = ANSWER
    end

    def gzip(_req, res)
      res["content-type"] = "application/json"
      res["content-encoding"] = "gzip"
      res.body = Zlib.gzip(ANSWER)
    end

    def stream(req, res)
      res["content-type"] = "text/event-stream"
      events = PARTS.map { event(_1) }
      events << event("", finish: "stop") << "data: [DONE]\n\n" unless req.query_string.to_s.include?("cut")
      res.body = events.join
    end

    def event(text, finish: nil)
      delta = text.empty? ? {} : { content: text }
      "data: #{JSON.generate(id: 'c1', model: 'gpt-test', choices: [{ index: 0, delta: delta, finish_reason: finish }])}\n\n"
    end
  end
end
