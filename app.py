"""Local desk for one sale notice sent as a private email to each person."""

import base64
import json
import os
import re
import traceback
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from mailer import (
    assert_single_recipient,
    build_message,
    one_line,
    parse_people,
    safe_error,
    send_individually,
    settings_problem,
    valid_email,
)
from store import Store

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
MAX_JSON = 1_000_000
MAX_UPLOAD = 18_000_000
MAX_ATTACHMENT = 10 * 1024 * 1024

ENV_FIELDS = {
    "host": "SMTP_HOST",
    "port": "SMTP_PORT",
    "security": "SMTP_SECURITY",
    "user": "SMTP_USER",
    "password": "SMTP_PASSWORD",
    "from_email": "SMTP_FROM",
    "from_name": "SMTP_FROM_NAME",
}


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def apply_env(settings: dict) -> dict:
    merged = dict(settings)
    for field, env_name in ENV_FIELDS.items():
        value = os.environ.get(env_name)
        if value:
            merged[field] = value
    try:
        merged["port"] = int(merged.get("port") or 587)
    except (TypeError, ValueError):
        merged["port"] = 0
    merged["security"] = merged.get("security") or "starttls"
    merged["from_email"] = (merged.get("from_email") or "").strip().lower()
    return merged


def effective_settings(store: Store) -> dict:
    saved = store.settings()
    base = {
        "host": saved.get("host") or "",
        "port": saved.get("port") or 587,
        "security": saved.get("security") or "starttls",
        "user": saved.get("user") or "",
        "password": saved.get("password") or "",
        "from_email": saved.get("from_email") or "",
        "from_name": saved.get("from_name") or "",
    }
    return apply_env(base)


def public_settings(settings: dict) -> dict:
    return {
        "host": settings.get("host") or "",
        "port": int(settings.get("port") or 587),
        "security": settings.get("security") or "starttls",
        "user": settings.get("user") or "",
        "passwordSet": bool(settings.get("password")),
        "from_email": settings.get("from_email") or "",
        "from_name": settings.get("from_name") or "",
        "fromEnv": sorted(name for name in ENV_FIELDS.values() if os.environ.get(name)),
    }


def clean_settings(payload: dict, previous: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("Mailbox settings were not readable.")
    try:
        port = int(payload.get("port") or 587)
    except (TypeError, ValueError):
        raise ValueError("The mailbox port needs to be a number.") from None
    if port < 1 or port > 65535:
        raise ValueError("The mailbox port needs to be between 1 and 65535.")
    security = payload.get("security") or "starttls"
    if security not in {"starttls", "ssl", "none"}:
        raise ValueError("Choose STARTTLS, SSL, or no encryption.")
    if payload.get("clear_password"):
        password = ""
    elif payload.get("password"):
        password = str(payload.get("password"))
    else:
        password = previous.get("password") or ""
    return {
        "host": one_line(str(payload.get("host") or "")),
        "port": port,
        "security": security,
        "user": one_line(str(payload.get("user") or "")),
        "password": password,
        "from_email": one_line(str(payload.get("from_email") or "")).lower(),
        "from_name": one_line(str(payload.get("from_name") or ""))[:100],
    }


def decode_attachment(payload: dict) -> tuple[str, str, bytes]:
    filename = Path(str(payload.get("filename") or "attachment")).name
    filename = one_line(filename)[:180] or "attachment"
    if filename in {".", ".."}:
        filename = "attachment"
    content_type = str(payload.get("contentType") or "application/octet-stream").split(";", 1)[0].strip().lower()
    if not re.fullmatch(r"[a-z0-9.+-]+/[a-z0-9.+-]+", content_type):
        content_type = "application/octet-stream"
    raw_b64 = payload.get("dataBase64") or ""
    if not isinstance(raw_b64, str) or not raw_b64:
        raise ValueError("Choose a file to attach.")
    try:
        data = base64.b64decode(raw_b64, validate=True)
    except Exception as exc:
        raise ValueError("That file could not be read.") from exc
    if not data:
        raise ValueError("That file is empty.")
    if len(data) > MAX_ATTACHMENT:
        raise ValueError("Attachments need to be 10 MB or smaller.")
    return filename, content_type, data


def draft_from(payload: dict) -> tuple[str, str]:
    subject = one_line(str(payload.get("subject") or ""))[:200]
    body = payload.get("body") if isinstance(payload.get("body"), str) else ""
    body = body.replace("\x00", "")[:100_000]
    return subject, body


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "SaleNotify/1.0"

    @property
    def store(self) -> Store:
        return self.server.store

    def log_message(self, fmt: str, *args) -> None:
        print("%s %s" % (self.address_string(), fmt % args), flush=True)

    def handle_one_request(self) -> None:
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def _path(self) -> str:
        path = urlparse(self.path).path
        if path != "/" and path.endswith("/"):
            path = path[:-1]
        return path

    def _security_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; form-action 'self'; frame-ancestors 'none'")
        self.send_header("Cache-Control", "no-store")

    def _json(self, status: int, payload) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self._security_headers()
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self, limit: int) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError as exc:
            raise ValueError("Request is too large.") from exc
        if length < 0 or length > limit:
            raise ValueError("Request is too large.")
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("That request was not valid.") from exc
        if not isinstance(payload, dict):
            raise ValueError("That request was not valid.")
        return payload

    def _state(self) -> dict:
        return {
            "recipients": self.store.recipients(),
            "draft": self.store.draft(),
            "attachment": self.store.attachment_meta(),
            "settings": public_settings(effective_settings(self.store)),
        }

    def do_GET(self) -> None:
        try:
            path = self._path()
            if path == "/favicon.ico":
                self.close_connection = True
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self._security_headers()
                self.end_headers()
                return
            if path == "/api/state":
                self._json(200, self._state())
                return
            if path == "/":
                self._file(STATIC / "index.html")
                return
            if path.startswith("/static/"):
                relative = path[len("/static/"):]
                if not relative or "\\" in relative or relative.startswith("/"):
                    self._json(404, {"error": "Not found."})
                    return
                candidate = (STATIC / relative).resolve()
                if STATIC.resolve() not in candidate.parents:
                    self._json(404, {"error": "Not found."})
                    return
                self._file(candidate)
                return
            self._json(404, {"error": "Not found."})
        except Exception:
            traceback.print_exc()
            self._json(500, {"error": "Something went wrong on this computer."})

    def _file(self, path: Path) -> None:
        if not path.is_file():
            self._json(404, {"error": "Not found."})
            return
        types = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".svg": "image/svg+xml",
        }
        data = path.read_bytes()
        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", types.get(path.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self._security_headers()
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        path = self._path()
        try:
            if path == "/api/send":
                self._send()
                return
            limit = MAX_UPLOAD if path == "/api/attachment" else MAX_JSON
            payload = self._read_json(limit)
            if path == "/api/recipients":
                self._add_recipients(payload)
            elif path == "/api/attachment":
                self._save_attachment(payload)
            elif path == "/api/test-smtp":
                self._test_smtp(payload)
            elif path == "/api/preview":
                self._preview(payload)
            else:
                self._json(404, {"error": "Not found."})
        except ValueError as exc:
            self._json(400, {"error": str(exc)})
        except Exception:
            traceback.print_exc()
            self._json(500, {"error": "Something went wrong on this computer."})

    def do_PUT(self) -> None:
        path = self._path()
        try:
            payload = self._read_json(MAX_JSON)
            if path == "/api/draft":
                subject, body = draft_from(payload)
                self.store.save_draft(subject, body)
                self._json(200, {"draft": self.store.draft()})
            elif path == "/api/settings":
                cleaned = clean_settings(payload, effective_settings(self.store))
                self.store.save_settings(cleaned)
                self._json(200, {"settings": public_settings(effective_settings(self.store))})
            else:
                self._json(404, {"error": "Not found."})
        except ValueError as exc:
            self._json(400, {"error": str(exc)})
        except Exception:
            traceback.print_exc()
            self._json(500, {"error": "Something went wrong on this computer."})

    def do_DELETE(self) -> None:
        path = self._path()
        try:
            if path == "/api/recipients":
                self.store.clear_recipients()
                self._json(200, {"recipients": []})
                return
            if path == "/api/attachment":
                self.store.clear_attachment()
                self._json(200, {"attachment": None})
                return
            prefix = "/api/recipients/"
            if path.startswith(prefix):
                recipient_id = path[len(prefix):]
                if not re.fullmatch(r"[0-9a-f]{32}", recipient_id):
                    self._json(404, {"error": "That person is not on the list."})
                    return
                if not self.store.remove(recipient_id):
                    self._json(404, {"error": "That person is not on the list."})
                    return
                self._json(200, {"recipients": self.store.recipients()})
                return
            self._json(404, {"error": "Not found."})
        except Exception:
            traceback.print_exc()
            self._json(500, {"error": "Something went wrong on this computer."})

    def _add_recipients(self, payload: dict) -> None:
        chunks = []
        lines = payload.get("lines")
        if isinstance(lines, str) and lines.strip():
            chunks.append(lines)
        email = one_line(str(payload.get("email") or ""))
        name = one_line(str(payload.get("name") or ""))
        if email:
            chunks.append(f"{name} <{email}>" if name else email)
        if not chunks:
            raise ValueError("Add an email address.")
        people, skipped = parse_people("\n".join(chunks))
        if not people:
            reason = skipped[0]["reason"] if skipped else "Add an email address."
            raise ValueError(reason)
        added, duplicates = self.store.add_people(people)
        self._json(200, {
            "added": added,
            "skipped": skipped + duplicates,
            "recipients": self.store.recipients(),
        })

    def _save_attachment(self, payload: dict) -> None:
        filename, content_type, data = decode_attachment(payload)
        meta = self.store.save_attachment(filename, content_type, data)
        self._json(200, {"attachment": meta})

    def _test_smtp(self, payload: dict) -> None:
        from mailer import SmtpClient

        proposed = clean_settings(payload, effective_settings(self.store))
        settings = apply_env(proposed)
        problem = settings_problem(settings)
        if problem:
            raise ValueError(problem)
        client = SmtpClient(settings)
        try:
            client.start()
        except Exception as exc:
            raise ValueError(safe_error(exc, settings.get("password") or "")) from exc
        finally:
            client.close()
        self._json(200, {"ok": True, "message": f"Connected to {settings['host']}."})

    def _preview(self, payload: dict) -> None:
        people = self.store.recipients()
        if not people:
            raise ValueError("Add a person before previewing a copy.")
        subject, body = draft_from(payload)
        self.store.save_draft(subject, body)
        chosen = str(payload.get("recipientId") or "")
        person = next((item for item in people if item["id"] == chosen), people[0])
        settings = effective_settings(self.store)
        preview_settings = dict(settings)
        missing_from = not valid_email(preview_settings.get("from_email") or "")
        if missing_from:
            preview_settings["from_email"] = "preview@example.com"
            preview_settings["from_name"] = preview_settings.get("from_name") or ""
        attachment = self.store.attachment()
        msg = build_message(
            settings=preview_settings,
            person=person,
            subject=subject,
            body=body,
            attachment=attachment,
        )
        others = [item["email"] for item in people if item["email"] != person["email"]]
        assert_single_recipient(msg, person["email"], others)
        plain = msg.get_body(preferencelist=("plain",)).get_content()
        meta = self.store.attachment_meta()
        self._json(200, {
            "from": None if missing_from else msg["From"],
            "to": msg["To"],
            "cc": msg["Cc"],
            "bcc": msg["Bcc"],
            "subject": msg["Subject"],
            "text": plain,
            "attachment": meta["filename"] if meta else None,
            "mailboxReady": settings_problem(settings) is None,
        })

    def _send(self) -> None:
        payload = self._read_json(MAX_JSON)
        subject, body = draft_from(payload)
        if not subject or not body.strip():
            raise ValueError("Add a subject and a message before sending.")
        self.store.save_draft(subject, body)
        people = self.store.recipients()
        if not people:
            raise ValueError("Add at least one person.")
        settings = effective_settings(self.store)
        problem = settings_problem(settings)
        if problem:
            raise ValueError(problem)
        attachment = self.store.attachment()
        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Transfer-Encoding", "chunked")
        self._security_headers()
        self.end_headers()

        results = []
        connect_error = None
        if not self._event({"type": "start", "total": len(people)}):
            return
        try:
            for event in send_individually(settings, people, subject, body, attachment):
                if event["type"] == "connect_error":
                    connect_error = event["error"]
                else:
                    results.append({
                        "email": event["email"],
                        "ok": event["ok"],
                        "error": event.get("error") or "",
                    })
                if not self._event(event):
                    return
        except Exception as exc:
            traceback.print_exc()
            connect_error = safe_error(exc, settings.get("password") or "")
            self._event({"type": "connect_error", "error": connect_error})
        sent = sum(1 for item in results if item["ok"])
        failed = len(results) - sent
        summary = {
            "at": datetime.now(timezone.utc).isoformat(),
            "subject": subject,
            "sent": sent,
            "failed": failed,
            "connectError": connect_error,
            "results": results,
        }
        try:
            self.store.append_log(summary)
        except Exception:
            traceback.print_exc()
        self._event({"type": "done", "sent": sent, "failed": failed, "connectError": connect_error})
        self._end_chunks()

    def _event(self, payload: dict) -> bool:
        try:
            data = (json.dumps(payload) + "\n").encode("utf-8")
            self.wfile.write(f"{len(data):X}\r\n".encode("ascii"))
            self.wfile.write(data)
            self.wfile.write(b"\r\n")
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError, OSError):
            return False

    def _end_chunks(self) -> None:
        try:
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except OSError:
            pass


class ThreadingServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_server(root: Path, host: str = "127.0.0.1", port: int = 0) -> ThreadingServer:
    httpd = ThreadingServer((host, port), Handler)
    httpd.store = Store(root)
    return httpd


def main() -> None:
    load_dotenv(ROOT / ".env")
    host = os.environ.get("BIND_HOST", "127.0.0.1")
    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise SystemExit(
            "Sale Notify stays on this computer because it keeps your mailbox password locally."
        )
    port = int(os.environ.get("PORT", "8787"))
    try:
        httpd = make_server(ROOT / "data", host if host != "localhost" else "127.0.0.1", port)
    except OSError as exc:
        raise SystemExit(f"Could not listen on {host}:{port}: {exc}") from exc
    print(f"Sale Notify is running at http://127.0.0.1:{port}", flush=True)
    print("Leave this window open while you send. Press Ctrl+C to stop.", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.", flush=True)
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    main()
