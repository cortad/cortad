require "digest"
require "net/http"
require "openssl"
require "securerandom"
require_relative "clock"
require_relative "settings"

module Cortad
  # One gzipped batch on its way to Cortad: signed with the key's digest and posted.
  module Delivery
    TIMEOUT = 10
    PROTOCOL = "1"

    module_function

    # The status Cortad answered with.
    def post(endpoint, key, body)
      http = Net::HTTP.new(endpoint.hostname, endpoint.port)
      http.use_ssl = endpoint.scheme == "https"
      http.open_timeout = http.read_timeout = http.write_timeout = TIMEOUT
      request = Net::HTTP::Post.new(endpoint.request_uri, signed(key, body))
      request.body = body
      http.start { http.request(request).code.to_i }
    end

    # What the key gives each request: its id, a time, a nonce used once and an HMAC over them and the
    # body, keyed with the key's SHA-256, which is all Cortad stores. The key never leaves.
    def signed(key, body)
      nonce = SecureRandom.hex(16)
      stamp = Clock.ms.to_s
      sum = Digest::SHA256.hexdigest(body)
      mac = OpenSSL::HMAC.hexdigest("SHA256", Digest::SHA256.hexdigest(key), "v#{PROTOCOL}.#{stamp}.#{nonce}.#{sum}")
      {
        "Content-Type" => "application/json", "Content-Encoding" => "gzip",
        "X-Cortad-Key" => key[0, Settings::KEY_PREFIX.length + 8], "X-Cortad-Timestamp" => stamp,
        "X-Cortad-Nonce" => nonce, "X-Cortad-Signature" => "v#{PROTOCOL}=#{mac}"
      }
    end
  end
end
