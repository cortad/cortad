using Microsoft.SemanticKernel;
using Microsoft.SemanticKernel.ChatCompletion;
using System.ComponentModel;

public class Assistant
{
    const string Instructions = @"You are the travel desk assistant for Northwind.
You rebook flights after a cancellation. Never charge a fee for a rebooking the airline caused;
always tell the traveller the new departure time and gate.";

    [KernelFunction, Description("Find the next flights to a destination.")]
    public string NextFlights(string destination) => $"flights to {destination}";

    public async Task<string> Answer(IChatCompletionService chat, Kernel kernel, string question)
    {
        var history = new ChatHistory(Instructions);
        history.AddUserMessage(question);
        var reply = await chat.GetChatMessageContentAsync(history, kernel: kernel);
        return reply.Content ?? "";
    }
}
