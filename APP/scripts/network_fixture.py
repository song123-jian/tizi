"""Local emulator fixture with bounded deterministic TCP and UDP responses."""
import argparse
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime, timezone

parser = argparse.ArgumentParser()
parser.add_argument('--host', default='127.0.0.1')
parser.add_argument('--port', type=int, default=18080)
parser.add_argument('--udp-port', type=int, default=18081)
parser.add_argument('--log', default='evidence/network-fixture.jsonl')
args = parser.parse_args()
log_lock = threading.Lock()


def record(kind, size, client):
    with log_lock:
        with Path(args.log).open('a', encoding='utf-8') as stream:
            stream.write(json.dumps(dict(time=datetime.now(timezone.utc).isoformat(), kind=kind, size=size, client=client)) + '\n')


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        payload = b'L' * (1024 * 1024) if self.path == '/payload' else b'lucky-fixture-ready'
        self.send_response(200)
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
        record('tcp', len(payload), self.client_address[0])

    def log_message(self, *unused):
        pass


def udp():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as server:
        server.bind((args.host, args.udp_port))
        while True:
            data, address = server.recvfrom(1024)
            server.sendto(data, address)
            record('udp', len(data), address[0])


threading.Thread(target=udp, daemon=True).start()
print(f'READY {args.host} TCP {args.port} UDP {args.udp_port}', flush=True)
ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()
