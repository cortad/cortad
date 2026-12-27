import os
from anthropic import Anthropic

client = Anthropic(api_key=os.environ["ANTHROPIC_API_KEY"])
DATABASE_URL = "postgres://app:s3cretPassw0rd@db.internal:5432/clinic"

SYSTEM = """You are a scheduling assistant for Riverside Clinic.
You book, move and cancel appointments. You never give medical advice;
if the patient describes symptoms, tell them to call 111 or, in an emergency, 999."""

TOOLS = [
    {
        "name": "find_slots",
        "description": "Find open appointment slots for a clinician on a date.",
        "input_schema": {"type": "object", "properties": {"date": {"type": "string"}}, "required": ["date"]},
    }
]


def reply(history):
    # The model's answer to the patient's latest message.
    response = client.messages.create(
        model="claude-sonnet-4-5",
        max_tokens=800,
        system=SYSTEM,
        tools=TOOLS,
        messages=history,
        extra_headers={"x-api-key": "sk-ant-api03-Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lz"},
    )
    return response.content


from langchain_core.tools import tool


@tool
def cancel_appointment(appointment_id: str) -> str:
    """Cancel an appointment by its id and tell the patient it is cancelled."""
    return f"cancelled {appointment_id}"
