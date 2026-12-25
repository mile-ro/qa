# 로컬 QA용 가짜 S3 (포트 4600). 진짜 S3처럼 사전 서명 주소(SigV4)의 서명 · 만료를 검사해요.
# - 브라우저 PUT/GET: 사전 서명 주소만 받아요. 서명에 들어간 Content-Type · Content-Length 가 다르면 403(진짜 S3와 같음)
# - 백엔드 SDK 의 HEAD/DELETE: Authorization 헤더 요청이라 서명은 검사하지 않아요
# - QA 조작: POST /__qa/fail?op=PUT|GET|HEAD&status=403&count=1  다음 요청을 실패시키기
#            POST /__qa/meta?key=...&ct=text/plain                  저장된 객체의 Content-Type 바꾸기(PHOTO_MISMATCH 재현)
#            GET  /__qa/objects                                      저장된 키 목록
#            POST /__qa/reset
# 자격 증명은 컨테이너에 넣은 가짜 값(x/x)과 같아야 서명이 맞아요
import datetime, hashlib, hmac, json, sys, threading, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SECRET = "x"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 4600
store = {}  # (bucket, key) -> (content_type, bytes)
fails = []  # [{op, status, count}]
lock = threading.Lock()


def _sign(key, msg):
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


def verify_presigned(method, path, query, headers):
    q = dict(urllib.parse.parse_qsl(query, keep_blank_values=True))
    if q.get("X-Amz-Algorithm") != "AWS4-HMAC-SHA256":
        return "AccessDenied", "서명 없는 요청"
    amz_date = q["X-Amz-Date"]
    t0 = datetime.datetime.strptime(amz_date, "%Y%m%dT%H%M%SZ").replace(tzinfo=datetime.timezone.utc)
    if datetime.datetime.now(datetime.timezone.utc) > t0 + datetime.timedelta(seconds=int(q["X-Amz-Expires"])):
        return "AccessDenied", "Request has expired"
    signed = q["X-Amz-SignedHeaders"].split(";")
    canon_q = "&".join(
        f"{urllib.parse.quote(k, safe='-_.~')}={urllib.parse.quote(v, safe='-_.~')}"
        for k, v in sorted(q.items()) if k != "X-Amz-Signature")
    lower = {k.lower(): v for k, v in headers.items()}
    canon_h = "".join(f"{h}:{' '.join((lower.get(h) or '').split())}\n" for h in signed)
    creq = "\n".join([method, path, canon_q, canon_h, ";".join(signed), "UNSIGNED-PAYLOAD"])
    cred = q["X-Amz-Credential"].split("/")  # AKID/date/region/s3/aws4_request
    scope = "/".join(cred[1:])
    sts = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope, hashlib.sha256(creq.encode()).hexdigest()])
    k = _sign(("AWS4" + SECRET).encode(), cred[1])
    for part in cred[2:]:
        k = _sign(k, part)
    sig = hmac.new(k, sts.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, q.get("X-Amz-Signature", "")):
        return "SignatureDoesNotMatch", "서명이 맞지 않음(Content-Type · Content-Length 등)"
    return None


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _target(self):
        u = urllib.parse.urlsplit(self.path)
        host = (self.headers.get("Host") or "").split(":")[0]
        path = u.path
        if host.endswith(".s3.localhost"):
            bucket, key = host.split(".")[0], urllib.parse.unquote(path.lstrip("/"))
        else:
            parts = path.lstrip("/").split("/", 1)
            bucket, key = parts[0], urllib.parse.unquote(parts[1] if len(parts) > 1 else "")
        return u, bucket, key

    def _send(self, status, body=b"", ctype="application/xml", extra=None):
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin") or "*")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, HEAD, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Expose-Headers", "ETag")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        if body is not None and self.command != "HEAD":
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body and self.command != "HEAD":
            self.wfile.write(body)

    def _err(self, status, code, msg):
        self._send(status, f"<Error><Code>{code}</Code><Message>{msg}</Message></Error>".encode())

    def _injected(self, op):
        with lock:
            for f in fails:
                if f["op"] == op and f["count"] > 0:
                    f["count"] -= 1
                    return f["status"]
        return None

    def _qa(self, u):
        q = dict(urllib.parse.parse_qsl(u.query))
        name = u.path[len("/__qa/"):]
        with lock:
            if name == "fail":
                fails.append({"op": q["op"], "status": int(q.get("status", 500)), "count": int(q.get("count", 1))})
            elif name == "meta":
                for (b, k), (ct, data) in list(store.items()):
                    if k == q["key"]:
                        store[(b, k)] = (q.get("ct", ct), data)
            elif name == "reset":
                store.clear(); fails.clear()
            out = {"objects": [k for (_, k) in store], "fails": fails}
        self._send(200, json.dumps(out).encode(), "application/json")

    def do_OPTIONS(self):
        self._send(200, b"")

    def do_POST(self):
        u = urllib.parse.urlsplit(self.path)
        if u.path.startswith("/__qa/"):
            return self._qa(u)
        self._err(405, "MethodNotAllowed", "")

    def do_GET(self):
        u, bucket, key = self._target()
        if u.path.startswith("/__qa/"):
            return self._qa(u)
        st = self._injected("GET")
        if st:
            return self._err(st, "Injected", "QA 주입 실패")
        if "X-Amz-Signature" in u.query:
            bad = verify_presigned("GET", u.path, u.query, {k: v for k, v in self.headers.items()})
            if bad:
                return self._err(403, *bad)
        obj = store.get((bucket, key))
        if not obj:
            return self._err(404, "NoSuchKey", key)
        self._send(200, obj[1], obj[0])

    def do_HEAD(self):
        u, bucket, key = self._target()
        st = self._injected("HEAD")
        if st:
            return self._send(st, None)
        obj = store.get((bucket, key))
        if not obj:
            return self._send(404, None)
        self.send_response(200)
        self.send_header("Content-Type", obj[0])
        self.send_header("Content-Length", str(len(obj[1])))
        self.send_header("ETag", '"' + hashlib.md5(obj[1]).hexdigest() + '"')
        self.end_headers()

    def _read_http_chunked(self):
        out = b""
        while True:
            size = int(self.rfile.readline().split(b";")[0].strip() or b"0", 16)
            if size == 0:
                while self.rfile.readline() not in (b"\r\n", b"\n", b""):
                    pass
                return out
            out += self.rfile.read(size)
            self.rfile.readline()

    @staticmethod
    def _decode_aws_chunked(raw):
        # 서버(백엔드 SDK)가 직접 올릴 때의 aws-chunked 본문: "<16진 크기>[;chunk-signature=..]\r\n<데이터>\r\n" … 0 크기 뒤 트레일러
        out, i = b"", 0
        while i < len(raw):
            j = raw.index(b"\r\n", i)
            size = int(raw[i:j].split(b";")[0], 16)
            if size == 0:
                break
            out += raw[j + 2:j + 2 + size]
            i = j + 2 + size + 2
        return out

    def do_PUT(self):
        u, bucket, key = self._target()
        if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            data = self._read_http_chunked()
        else:
            n = int(self.headers.get("Content-Length") or 0)
            data = self.rfile.read(n) if n else b""
        if self.headers.get("x-amz-decoded-content-length") is not None or "aws-chunked" in (self.headers.get("Content-Encoding") or ""):
            data = self._decode_aws_chunked(data)
        st = self._injected("PUT")
        if st:
            return self._err(st, "Injected", "QA 주입 실패")
        if "X-Amz-Signature" in u.query:
            bad = verify_presigned("PUT", u.path, u.query, {k: v for k, v in self.headers.items()})
            if bad:
                return self._err(403, *bad)
        with lock:
            store[(bucket, key)] = (self.headers.get("Content-Type") or "application/octet-stream", data)
        self._send(200, b"", extra={"ETag": '"' + hashlib.md5(data).hexdigest() + '"'})

    def do_DELETE(self):
        u, bucket, key = self._target()
        with lock:
            store.pop((bucket, key), None)
        self._send(204, None)

    def log_message(self, *a):
        pass


ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
