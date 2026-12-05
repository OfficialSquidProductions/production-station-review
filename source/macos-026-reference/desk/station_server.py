"""Require the Electron host's per-launch token before serving any Desk data."""
import hmac
import os

from server import Handler, ThreadingHTTPServer, main

token = os.environ.pop("PRODUCTION_STATION_DESK_TOKEN")
check_origin = Handler.local_request


def local_request(self, mutation=False):
    presented = self.headers.get("X-Production-Station", "")
    if not presented.isascii() or not hmac.compare_digest(token, presented):
        self.reply({"error": "Production Station desktop access required."}, 403)
        return False
    return check_origin(self, mutation)


ThreadingHTTPServer.request_queue_size = 64
Handler.local_request = local_request
main()
