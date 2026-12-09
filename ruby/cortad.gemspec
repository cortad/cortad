require_relative "lib/cortad/version"

Gem::Specification.new do |spec|
  spec.name = "cortad"
  spec.version = Cortad::VERSION
  spec.summary = "Sends the turns of an app's AI to Cortad Deming."
  spec.description = "Watches the HTTP traffic of a Ruby app: each request it serves, every model call made " \
                     "while answering, who asked and what they received. Nothing is changed in the app."
  spec.authors = ["Cortad"]
  spec.license = "Nonstandard"
  spec.homepage = "https://cortad.com"
  spec.required_ruby_version = ">= 3.2"
  spec.files = Dir["lib/**/*.rb", "README.md", "LICENSE"]
  spec.require_paths = ["lib"]
  spec.metadata["rubygems_mfa_required"] = "true"
end
