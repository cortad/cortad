"""http.client, which urllib, urllib3, requests, botocore (boto3) and httplib2 all send through, watched
at the connection: putrequest names the request, send carries its bytes, getresponse hands back the
answer. The answer's socket file is then read through a tap, so every byte the app reads is seen once,
whichever reader reads it (http.client's own, urllib3's chunked reader, botocore's event stream). Bytes
are kept as they crossed the wire; the flush unchunks and decompresses them."""

import re

from .clients import sending
from .net import abort, answered, begin, finish, got, sent

_CHUNKED = re.compile(rb"\r\ntransfer-encoding:[^\r\n]*chunked", re.I)


class _Pending:
    """A request on a connection, until its answer arrives. busy: inside the connection's own send,
    where a proxy's CONNECT goes out before the request it carries."""

    __slots__ = ("rec", "head", "busy")

    def __init__(self, rec):
        self.rec, self.head, self.busy = rec, True, False


def http_client(module, guard):
    def putrequest(original):
        def putrequest(self, method, url, *args, **kwargs):
            out = original(self, method, url, *args, **kwargs)
            guard(_begin, self, method, url)
            return out
        return putrequest

    def send(original):
        def send(self, data):
            pending = getattr(self, "_cortad", None)
            if pending is None or pending.busy:
                return original(self, data)
            if pending.rec.http is not None:
                guard(_sent, pending, data)
            pending.busy = True
            try:
                return original(self, data)
            except BaseException as e:
                guard(_failed, self, pending, e)
                raise
            finally:
                pending.busy = False
        return send

    def getresponse(original):
        def getresponse(self, *args, **kwargs):
            pending = getattr(self, "_cortad", None)
            if pending is None:
                return original(self, *args, **kwargs)
            self._cortad = None
            try:
                response = original(self, *args, **kwargs)
            except BaseException as e:
                guard(finish, pending.rec, e)
                raise
            guard(_tapped, response, pending.rec, guard)
            return response
        return getresponse

    connection = module.HTTPConnection
    return [(connection, "putrequest", putrequest), (connection, "send", send), (connection, "getresponse", getresponse)]


def _begin(conn, method, url):
    left = getattr(conn, "_cortad", None)
    if left is not None:
        # The connection's last request never asked for its answer.
        conn._cortad = None
        finish(left.rec, abort())
    if sending.get():
        return
    rec = begin(method, url if url.startswith(("http://", "https://")) else _origin(conn), url)
    if rec is not None:
        conn._cortad = _Pending(rec)


def _origin(conn):
    """The server the request is for: through a proxy's tunnel, the tunnel's end."""
    tunnel = getattr(conn, "_tunnel_host", None)
    host, port = (tunnel, conn._tunnel_port) if tunnel else (conn.host, conn.port)
    if ":" in host:
        host = f"[{host}]"
    scheme = "https" if conn.default_port == 443 else "http"
    return f"{scheme}://{host}" if port in (None, conn.default_port) else f"{scheme}://{host}:{port}"


def _sent(pending, data):
    """The request's bytes after its header block. A file or iterable given to send is read by send
    itself, never here."""
    if not isinstance(data, (bytes, bytearray, memoryview)):
        return
    if pending.head:
        block = data if isinstance(data, (bytes, bytearray)) else bytes(data)
        end = block.find(b"\r\n\r\n")
        if end < 0:
            return
        pending.head = False
        if _CHUNKED.search(block, 0, end):
            pending.rec.http["sent_chunked"] = True
        data = block[end + 4:]
    sent(pending.rec, data)


def _failed(conn, pending, error):
    if getattr(conn, "_cortad", None) is pending:
        conn._cortad = None
    finish(pending.rec, error)


def _tapped(response, rec, guard):
    if rec.http is None:
        rec.status = response.status
    else:
        answered(rec, response.status, response.getheader("content-type"), response.getheader("content-encoding"))
        if response.chunked:
            rec.http["chunked"] = True
    if response.fp is None:
        finish(rec)
    else:
        response.fp = _Tap(response.fp, rec, response.length, response.chunked, guard)


class _Tap:
    """The answer's socket file, telling its request each part read from it; everything else is the
    file's own. Whether the answer came whole is told by its length, its last chunk, or its end."""

    __slots__ = ("_fp", "_rec", "_guard", "_left", "_chunked", "_done")

    def __init__(self, fp, rec, length, chunked, guard):
        self._fp, self._rec, self._guard = fp, rec, guard
        self._left, self._chunked, self._done = length, chunked, False

    def read(self, *args):
        data = self._fp.read(*args)
        self._guard(self._seen, data, not args or args[0] != 0)
        return data

    def read1(self, *args):
        data = self._fp.read1(*args)
        self._guard(self._seen, data, not args or args[0] != 0)
        return data

    def readinto(self, b):
        n = self._fp.readinto(b)
        self._guard(self._seen_into, b, n)
        return n

    def readline(self, *args):
        line = self._fp.readline(*args)
        self._guard(self._seen_line, line, not args or args[0] != 0)
        return line

    def close(self):
        try:
            self._fp.close()
        finally:
            self._guard(self._closed)

    def __getattr__(self, name):
        return getattr(self._fp, name)

    def __iter__(self):
        return self

    def __next__(self):
        line = self.readline()
        if not line:
            raise StopIteration
        return line

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def _seen(self, data, asked):
        self._took(len(data), asked)
        got(self._rec, data)

    def _seen_into(self, b, n):
        if n is not None:
            self._took(n, len(b) > 0)
            if n and self._rec.http is not None:
                got(self._rec, bytes(memoryview(b)[:n]))

    def _took(self, n, asked):
        """n bytes read; none, when something was asked for, is the end of an answer with no length."""
        if n:
            if self._left is not None:
                self._left -= n
        elif asked and not self._chunked:
            self._done = True

    def _seen_line(self, line, asked):
        # In a chunked answer every line read is a chunk's size, or its trailer; a size of 0 is the last.
        if self._chunked and line[:1] == b"0":
            try:
                self._done = self._done or int(line.split(b";", 1)[0], 16) == 0
            except ValueError:
                pass
        self._seen(line, asked)

    def _closed(self):
        # An answer that failed is told by its status, whether or not the app read its body.
        whole = self._rec.status >= 400 or (self._done if self._chunked or self._left is None else self._left <= 0)
        finish(self._rec, None if whole else abort())
