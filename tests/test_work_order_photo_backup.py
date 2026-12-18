import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "deployment/pull/work-order-photo-backup.py"
OBJECT = "work-orders/00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002.webp"
BYTES = b"synthetic image byte fixture"
CREDENTIAL = "sb_secret_synthetic_fixture"


class StorageFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.headers.get("apikey") != CREDENTIAL or self.headers.get("Authorization"):
            self.send_error(401)
        elif self.path == "/storage/v1/object/authenticated/work-order-photos/" + OBJECT and OBJECT in self.server.objects:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(self.server.objects[OBJECT])
        else:
            self.send_error(404)

    def do_POST(self):
        if self.headers.get("apikey") != CREDENTIAL or self.headers.get("Authorization") or self.headers.get("x-upsert") != "false":
            self.send_error(401)
        elif self.path != "/storage/v1/object/work-order-photos/" + OBJECT:
            self.send_error(404)
        elif OBJECT in self.server.objects:
            self.send_error(409)
        else:
            self.server.objects[OBJECT] = self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(200)
            self.end_headers()


class PhotoRecoveryTest(unittest.TestCase):
    def test_export_verify_restore_and_refusal(self):
        with TemporaryDirectory() as scratch, ThreadingHTTPServer(("127.0.0.1", 0), StorageFixture) as server:
            backend = Thread(target=server.serve_forever, daemon=True)
            backend.start()
            self.addCleanup(backend.join)
            try:
                server.objects = {OBJECT: BYTES}
                endpoint = f"http://127.0.0.1:{server.server_port}"
                root = Path(scratch)
                manifest = root / "inventory.json"
                photo_dir = root / "photos"
                row = {"path": OBJECT, "bytes": len(BYTES), "digest": hashlib.sha256(BYTES).hexdigest(),
                       "state": "ready", "present": True}
                snapshot = {"bucket": {"public": False, "limit": 1000000, "types": ["image/webp"]},
                            "other_object_count": 0, "orphan_count": 0, "photos": [row]}
                manifest.write_text(json.dumps(snapshot), encoding="utf-8")

                def execute(mode, success=True, url=endpoint):
                    result = subprocess.run(
                        [sys.executable, str(SCRIPT), mode, str(manifest), str(photo_dir), "--endpoint", url],
                        input=CREDENTIAL + "\n", text=True, capture_output=True, check=False, timeout=15,
                    )
                    self.assertEqual(result.returncode == 0, success, result.stderr)
                    self.assertNotIn(CREDENTIAL, result.stdout + result.stderr)

                execute("export")
                execute("verify")
                server.objects = {}
                execute("restore", False, "https://tkofnsyqywhixuotbiet.supabase.co")
                execute("restore")
                self.assertEqual(server.objects, {OBJECT: BYTES})
                execute("restore", False)  # No overwriting.
                (photo_dir / OBJECT).write_bytes(b"corrupt")
                execute("verify", False)
                server.objects = {}
                execute("restore", False)
                self.assertEqual(server.objects, {})
            finally:
                server.shutdown()


if __name__ == "__main__":
    unittest.main()
