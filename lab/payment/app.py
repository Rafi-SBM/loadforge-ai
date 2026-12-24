import json
import os
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

SCENARIO = os.getenv("LOADFORGE_SCENARIO", "healthy")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        return

    def response(self, status, data):
        payload = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path == "/health":
            return self.response(200, {"status": "ok", "scenario": SCENARIO})
        return self.response(404, {"error": "not_found"})

    def do_POST(self):
        if self.path != "/authorize":
            return self.response(404, {"error": "not_found"})
        if SCENARIO == "retry_storm" and int(time.time() * 10) % 5 == 0:
            return self.response(502, {"error": "payment_upstream_unavailable"})
        return self.response(
            200, {"status": "authorized", "authorization_id": "fixture-auth"}
        )


HTTPServer(("0.0.0.0", 8001), Handler).serve_forever()
