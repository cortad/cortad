require "rails"
require "action_controller/railtie"
require "logger"

# What the app has: Rails, the Gemfile, and an SDK.
Bundler.require(:default)

class ChatController < ActionController::API
  def create
    client = OpenAI::Client.new(access_token: "sk-test", uri_base: "#{ENV.fetch('ORIGIN')}/openai", request_timeout: 10)
    parameters = { model: "gpt-test", messages: [{ role: "user", content: "Is my claim open?" }] }
    client.chat(parameters: parameters)
    client.chat(parameters: parameters.merge(stream: proc { |_chunk, _bytes| }))
    render plain: "Your claim is open."
  end
end

class App < Rails::Application
  config.root = __dir__
  config.eager_load = false
  config.logger = Logger.new(File::NULL)
  config.secret_key_base = "0" * 64
  config.api_only = true
  config.hosts.clear
  routes.append { post "/chat", to: "chat#create" }
end

App.initialize!
