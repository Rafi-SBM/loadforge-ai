import json, os, socket, time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

SCENARIO=os.getenv('LOADFORGE_SCENARIO','healthy')
PAYMENT_URL=os.getenv('PAYMENT_URL','http://payment:8001')
REDIS_HOST=os.getenv('REDIS_HOST','redis')
REDIS_PORT=int(os.getenv('REDIS_PORT','6379'))

def redis_ping():
    with socket.create_connection((REDIS_HOST, REDIS_PORT), timeout=0.5) as client:
        client.sendall(b'*1\r\n$4\r\nPING\r\n')
        return client.recv(32).startswith(b'+PONG')

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def response(self, status, data):
        payload=json.dumps(data).encode(); self.send_response(status); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(payload))); self.end_headers(); self.wfile.write(payload)
    def do_GET(self):
        if self.path in ('/health','/ready'): return self.response(200,{'status':'ok','scenario':SCENARIO,'dependencies':{'postgres':'configured','redis':'configured','payment':'proxied'}})
        return self.response(404,{'error':'not_found'})
    def do_POST(self):
        if self.path != '/checkout': return self.response(404,{'error':'not_found'})
        try:
            if not redis_ping(): return self.response(503,{'error':'cache_unavailable'})
        except OSError:
            return self.response(503,{'error':'cache_unavailable'})
        if SCENARIO == 'db_pool': time.sleep(.04)
        if SCENARIO == 'db_query': time.sleep(.12)
        if SCENARIO == 'cpu':
            for _ in range(1800000): pass
        attempts = 3 if SCENARIO == 'retry_storm' else 1
        payment_ok = False
        upstream_status = None
        for attempt in range(attempts):
            try:
                payment = urlopen(Request(PAYMENT_URL + '/authorize', method='POST'), timeout=2)
                payment_ok = 200 <= payment.status < 300
                upstream_status = payment.status
            except HTTPError as exc:
                upstream_status = exc.code
            except (OSError, URLError):
                upstream_status = None
            if payment_ok or (upstream_status is not None and upstream_status < 500):
                break
        if not payment_ok:
            return self.response(502 if upstream_status else 503, {'error':'payment_upstream_unavailable' if upstream_status else 'payment_unavailable', 'upstream_status':upstream_status, 'retry_attempts':attempt + 1})
        if SCENARIO == 'rate_limit' and int(time.time()*10)%7 == 0: return self.response(429,{'error':'rate_limited'})
        return self.response(201,{'order_id':'demo-order','status':'accepted','retry_attempts':attempt + 1})
HTTPServer(('0.0.0.0',8000),Handler).serve_forever()
