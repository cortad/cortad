require "openai"

class Concierge
  PROMPT = <<~PROMPT
    You are the concierge for Harbour Hotel. Answer guests' questions about rooms,
    breakfast times and local transport. Never confirm a booking yourself: hand the
    guest to the front desk for anything that changes a reservation.
  PROMPT

  def initialize
    @client = OpenAI::Client.new(access_token: ENV.fetch("OPENAI_API_KEY"))
  end

  def answer(question)
    @client.chat(parameters: { model: "gpt-4o", messages: [{ role: "system", content: PROMPT }, { role: "user", content: question }] })
  end
end
