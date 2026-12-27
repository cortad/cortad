"""The WebSocket clients Python apps reach realtime models through, each telling the socket's session
every text message it sends and receives: websockets (its sync and asyncio connections, which the
openai SDK's realtime client and google-genai's live client sit on, and its legacy client),
websocket-client, and aiohttp's ws_connect."""

from .sockets import address, received, sent, session_of


class _Fragments:
    """A message sent or received in frames, whole once its last frame is in."""

    __slots__ = ("text", "parts")

    def __init__(self):
        self.text, self.parts = False, None

    def add(self, opcode, data, fin):
        """The whole message (str for text, bytes for binary) once complete, else None."""
        if opcode != "CONT":
            self.text, self.parts = opcode == "TEXT", []
        elif self.parts is None:
            return None
        self.parts.append(bytes(data))
        if not fin:
            return None
        whole, self.parts = b"".join(self.parts), None
        return whole.decode("utf-8", "replace") if self.text else whole


def websockets_protocol(module, guard):
    """websockets' own protocol, which both its sync and asyncio connections drive, frame by frame. A
    client knows its address as uri (wsuri before version 14); a server's sockets are never a model's."""
    Protocol = getattr(module, "Protocol", None)
    if Protocol is None:
        return []

    def frames(proto, attr):
        """The socket's session and the message being put together in one direction."""
        uri = getattr(proto, "uri", None) or getattr(proto, "wsuri", None)
        session = session_of(proto, uri and address(uri.secure, uri.host, uri.port, uri.resource_name))
        if not session:
            return None, None
        pending = getattr(proto, attr, None)
        if pending is None:
            pending = _Fragments()
            setattr(proto, attr, pending)
        return session, pending

    def frame_sent(proto, opcode, data, fin):
        session, pending = frames(proto, "_cortad_out")
        if session:
            whole = pending.add(opcode, data, fin)
            if isinstance(whole, str):
                sent(session, whole)

    def frame_received(proto, frame):
        opcode = getattr(frame.opcode, "name", "")
        if opcode in ("TEXT", "BINARY", "CONT"):
            session, pending = frames(proto, "_cortad_in")
            if session:
                whole = pending.add(opcode, frame.data, frame.fin)
                if whole is not None:
                    received(session, whole)

    def outgoing(opcode):
        def make(original):
            def send(self, data, *args, **kwargs):
                guard(frame_sent, self, opcode, data, args[0] if args else kwargs.get("fin", True))
                return original(self, data, *args, **kwargs)
            return send
        return make

    def recv_frame(original):
        def recv_frame(self, frame):
            original(self, frame)
            guard(frame_received, self, frame)
        return recv_frame

    return [
        (Protocol, "send_text", outgoing("TEXT")), (Protocol, "send_binary", outgoing("BINARY")),
        (Protocol, "send_continuation", outgoing("CONT")), (Protocol, "recv_frame", recv_frame),
    ]


def websockets_legacy(module, guard):
    """websockets' legacy asyncio client, whose messages arrive whole through read_message."""
    Common = module.WebSocketCommonProtocol

    def socket_session(proto):
        if not getattr(proto, "is_client", False) or getattr(proto, "path", None) is None:
            return False
        host = getattr(proto, "request_headers", {}).get("Host", "")
        return session_of(proto, f"{'wss' if getattr(proto, 'secure', True) else 'ws'}://{host}{proto.path}")

    def message_sent(proto, message):
        session = socket_session(proto)
        if session:
            sent(session, message)

    def message_received(proto, message):
        session = socket_session(proto)
        if session:
            received(session, message)

    def send(original):
        async def send(self, message, *args, **kwargs):
            if isinstance(message, str):
                guard(message_sent, self, message)
            return await original(self, message, *args, **kwargs)
        return send

    def read_message(original):
        async def read_message(self, *args, **kwargs):
            message = await original(self, *args, **kwargs)
            if message is not None:
                guard(message_received, self, message)
            return message
        return read_message

    return [(Common, "send", send), (Common, "read_message", read_message)]


def websocket_client(module, guard):
    """websocket-client's WebSocket, which its WebSocketApp drives too, told its address at connect."""
    WebSocket = module.WebSocket
    TEXT, BINARY = module.ABNF.OPCODE_TEXT, module.ABNF.OPCODE_BINARY

    def payload_sent(ws, payload):
        session = getattr(ws, "_cortad", None)
        if session:
            sent(session, payload.decode("utf-8", "replace") if isinstance(payload, (bytes, bytearray)) else payload)

    def frame_received(ws, opcode, frame):
        session = getattr(ws, "_cortad", None)
        if session:
            data = frame.data
            received(session, data.decode("utf-8", "replace") if opcode == TEXT and isinstance(data, (bytes, bytearray)) else data)

    def connect(original):
        def connect(self, url, *args, **kwargs):
            out = original(self, url, *args, **kwargs)
            guard(session_of, self, str(url))
            return out
        return connect

    def send(original):
        def send(self, payload, opcode=TEXT, *args, **kwargs):
            if opcode == TEXT:
                guard(payload_sent, self, payload)
            return original(self, payload, opcode, *args, **kwargs)
        return send

    def recv_data_frame(original):
        def recv_data_frame(self, *args, **kwargs):
            opcode, frame = original(self, *args, **kwargs)
            if opcode in (TEXT, BINARY):
                guard(frame_received, self, opcode, frame)
            return opcode, frame
        return recv_data_frame

    return [(WebSocket, "connect", connect), (WebSocket, "send", send), (WebSocket, "recv_data_frame", recv_data_frame)]


def aiohttp_ws(module, guard):
    """aiohttp's client socket: every receive goes through receive, every text through send_str or
    send_frame."""
    Socket = module.ClientWebSocketResponse
    TEXT, BINARY = module.WSMsgType.TEXT, module.WSMsgType.BINARY

    def socket_session(ws):
        response = getattr(ws, "_response", None)
        return session_of(ws, str(response.url) if response is not None else "")

    def text_sent(ws, data):
        session = socket_session(ws)
        if session:
            sent(session, data)

    def message_received(ws, data):
        session = socket_session(ws)
        if session:
            received(session, data)

    def send_str(original):
        async def send_str(self, data, *args, **kwargs):
            guard(text_sent, self, data)
            return await original(self, data, *args, **kwargs)
        return send_str

    def send_frame(original):
        async def send_frame(self, message, opcode, *args, **kwargs):
            if opcode == TEXT:
                guard(text_sent, self, bytes(message).decode("utf-8", "replace"))
            return await original(self, message, opcode, *args, **kwargs)
        return send_frame

    def receive(original):
        async def receive(self, *args, **kwargs):
            message = await original(self, *args, **kwargs)
            if message.type in (TEXT, BINARY):
                guard(message_received, self, message.data)
            return message
        return receive

    return [(Socket, "send_str", send_str), (Socket, "send_frame", send_frame), (Socket, "receive", receive)]
