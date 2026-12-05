"""Require the Electron host's per-launch token before serving any Desk data."""
import hmac
import hashlib
import os
import re

from project_file import COLLABORATION_RECEIPTS, validate_workspace
from server import Handler, LOCK, ThreadingHTTPServer, atomic_save, json_object, main

token = os.environ.pop("PRODUCTION_STATION_DESK_TOKEN")
check_origin = Handler.local_request


def local_request(self, mutation=False):
    presented = self.headers.get("X-Production-Station", "")
    if not presented.isascii() or not hmac.compare_digest(token, presented):
        self.reply({"error": "Production Station desktop access required."}, 403)
        return False
    return check_origin(self, mutation)

def commit_collaboration(self, value):
    workspace = validate_workspace(value.get('workspace'))
    receipt = value.get('receipt')
    folded = value.get('folded')
    operation_pattern = r'collab:[a-f0-9]{64}'
    if (not isinstance(receipt, dict) or receipt.get('projectId') != workspace['activeProject']
            or not re.fullmatch(operation_pattern, receipt.get('operationId', ''))
            or not isinstance(receipt.get('record'), dict)
            or not isinstance(folded, list)
            or any(not isinstance(item, str) or not re.fullmatch(operation_pattern, item) for item in folded)):
        raise ValueError('Invalid collaboration decision.')
    with LOCK:
        raw = self.server.datafile.read_bytes()
        receipts = json_object(raw).get(COLLABORATION_RECEIPTS, {})
        operation_id = receipt['operationId']
        if operation_id in receipts:
            if receipts[operation_id] != receipt:
                raise ValueError('This collaboration decision already exists.')
        elif hashlib.sha256(raw).hexdigest() != value.get('revision'):
            self.reply({'error': 'The planning workspace changed during approval. Review the field again.'}, 409)
            return
        else:
            for item in folded:
                receipts.pop(item, None)
            receipts[operation_id] = receipt
            workspace[COLLABORATION_RECEIPTS] = receipts
            atomic_save(self.server.datafile, workspace)
    self.reply({'saved': True})


ThreadingHTTPServer.request_queue_size = 64
Handler.local_request = local_request
Handler.commit_collaboration = commit_collaboration
if __name__ == '__main__':
    main()
