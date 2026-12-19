"""Local HTTP server wrapping lambda_handler for rapid PWA + backend integration."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from typing import Any
from urllib.parse import parse_qs, urlsplit

from .handler import lambda_handler


class _LambdaBridgeHandler(BaseHTTPRequestHandler):
    def _dispatch(self, method: str) -> None:
        length = int(self.headers.get("Content-Length", "0") or "0")
        body = self.rfile.read(length).decode("utf-8") if length > 0 else ""
        query = parse_qs(urlsplit(self.path).query)
        event: dict[str, Any] = {
            "queryStringParameters": {k: v[0] for k, v in query.items()} or None,
            "rawPath": self.path.split("?", 1)[0],
            "headers": {k: v for k, v in self.headers.items()},
            "requestContext": {
                "http": {
                    "method": method,
                    "path": self.path.split("?", 1)[0],
                }
            },
            "body": body,
            "isBase64Encoded": False,
        }
        resp = lambda_handler(event, None)
        status = int(resp.get("statusCode", 200))
        self.send_response(status)
        for k, v in (resp.get("headers") or {}).items():
            self.send_header(k, v)
        self.end_headers()
        resp_body = resp.get("body") or ""
        if resp_body:
            self.wfile.write(resp_body.encode("utf-8"))

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch("PUT")

    def do_PATCH(self) -> None:  # noqa: N802
        self._dispatch("PATCH")

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch("DELETE")

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._dispatch("OPTIONS")


def main() -> None:
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), _LambdaBridgeHandler)
    print(f"MATRAGATE local API listening on http://localhost:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
