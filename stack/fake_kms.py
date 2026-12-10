# 로컬 QA용 가짜 KMS (포트 4599): GenerateDataKey · Decrypt 만. 진짜 암호화는 안 해요(CiphertextBlob = "FAKE" + 키)
# QA 조작: POST /__qa/fail?op=GenerateDataKey|Decrypt&count=1  다음 호출을 500으로 실패시키기
import base64, json, os, sys, threading, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ARN = "arn:aws:kms:ap-northeast-2:000000000000:key/fake"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 4599
fails = {}
lock = threading.Lock()


class H(BaseHTTPRequestHandler):
    def _out(self, status, obj):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/x-amz-json-1.1")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        u = urllib.parse.urlsplit(self.path)
        if u.path == "/__qa/fail":
            q = dict(urllib.parse.parse_qsl(u.query))
            with lock:
                fails[q["op"]] = fails.get(q["op"], 0) + int(q.get("count", 1))
            return self._out(200, fails)
        target = self.headers.get("X-Amz-Target", "")
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        op = target.split(".")[-1]
        with lock:
            if fails.get(op, 0) > 0:
                fails[op] -= 1
                return self._out(500, {"__type": "KMSInternalException", "message": "QA 주입 실패"})
        if op == "GenerateDataKey":
            key = os.urandom(32)
            out = {"KeyId": ARN, "Plaintext": base64.b64encode(key).decode(), "CiphertextBlob": base64.b64encode(b"FAKE" + key).decode()}
        elif op == "Decrypt":
            blob = base64.b64decode(body["CiphertextBlob"])
            out = {"KeyId": ARN, "Plaintext": base64.b64encode(blob[4:]).decode()}
        else:
            out = {"KeyId": ARN}
        self._out(200, out)

    def log_message(self, *a):
        pass


ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
