import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from runner.loadforge.runners.readiness import ReadinessFailure, wait_for_health


class HealthHandler(BaseHTTPRequestHandler):
    ready = False

    def do_GET(self):
        self.send_response(200 if self.ready and self.path == "/health" else 503)
        self.end_headers()

    def log_message(self, *_args):
        return


def test_readiness_failure_is_classified_as_preflight():
    server = HTTPServer(("127.0.0.1", 0), HealthHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with pytest.raises(ReadinessFailure, match="FAILED_PREFLIGHT"):
            wait_for_health(f"http://127.0.0.1:{server.server_port}", "/health", 1)
    finally:
        server.shutdown()
        thread.join(timeout=2)
