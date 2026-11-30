"""Local files for the recipient list, mailbox, draft, and attachment."""

import json
import os
import threading
import uuid
from pathlib import Path


class Store:
    LIMIT = 1000

    def __init__(self, root: Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        os.chmod(self.root, 0o700)
        self._lock = threading.Lock()

    def _read(self, name: str, default):
        path = self.root / name
        if not path.exists():
            return default
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return default

    def _write(self, name: str, value) -> None:
        path = self.root / name
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(path)

    def recipients(self) -> list[dict]:
        with self._lock:
            data = self._read("recipients.json", [])
            return data if isinstance(data, list) else []

    def add_people(self, people: list[dict]) -> tuple[list[dict], list[dict]]:
        with self._lock:
            current = self._read("recipients.json", [])
            if not isinstance(current, list):
                current = []
            existing = {item.get("email") for item in current}
            added = []
            skipped = []
            for person in people:
                if person["email"] in existing:
                    skipped.append({"email": person["email"], "reason": "Already on the list."})
                    continue
                if len(current) >= self.LIMIT:
                    skipped.append({
                        "email": person["email"],
                        "reason": "The list holds 1000 people. Send this batch, then add more.",
                    })
                    continue
                item = {
                    "id": uuid.uuid4().hex,
                    "name": person.get("name") or "",
                    "email": person["email"],
                }
                current.append(item)
                existing.add(item["email"])
                added.append(item)
            self._write("recipients.json", current)
            return added, skipped

    def remove(self, recipient_id: str) -> bool:
        with self._lock:
            current = self._read("recipients.json", [])
            kept = [item for item in current if item.get("id") != recipient_id]
            if len(kept) == len(current):
                return False
            self._write("recipients.json", kept)
            return True

    def clear_recipients(self) -> None:
        with self._lock:
            self._write("recipients.json", [])

    def draft(self) -> dict:
        with self._lock:
            data = self._read("draft.json", {})
            if not isinstance(data, dict):
                data = {}
            return {
                "subject": str(data.get("subject") or ""),
                "body": str(data.get("body") or ""),
            }

    def save_draft(self, subject: str, body: str) -> dict:
        draft = {"subject": subject[:200], "body": body[:100_000]}
        with self._lock:
            self._write("draft.json", draft)
        return draft

    def settings(self) -> dict:
        with self._lock:
            data = self._read("smtp.json", {})
            return data if isinstance(data, dict) else {}

    def save_settings(self, incoming: dict) -> dict:
        with self._lock:
            current = self._read("smtp.json", {})
            if not isinstance(current, dict):
                current = {}
            password = incoming.get("password") or ""
            if incoming.get("clear_password"):
                password = ""
            elif not password:
                password = current.get("password") or ""
            saved = {
                "host": (incoming.get("host") or "").strip(),
                "port": int(incoming.get("port") or 587),
                "security": incoming.get("security") or "starttls",
                "user": (incoming.get("user") or "").strip(),
                "password": password,
                "from_email": (incoming.get("from_email") or "").strip().lower(),
                "from_name": (incoming.get("from_name") or "").strip()[:100],
            }
            if saved["security"] not in {"starttls", "ssl", "none"}:
                saved["security"] = "starttls"
            self._write("smtp.json", saved)
            return saved

    def attachment_meta(self) -> dict | None:
        with self._lock:
            meta = self._read("attachment.json", None)
            path = self.root / "attachment.bin"
            if not isinstance(meta, dict) or not path.exists():
                return None
            return {
                "filename": meta.get("filename") or "attachment",
                "contentType": meta.get("contentType") or "application/octet-stream",
                "size": path.stat().st_size,
            }

    def attachment(self) -> dict | None:
        with self._lock:
            meta = self._read("attachment.json", None)
            path = self.root / "attachment.bin"
            if not isinstance(meta, dict) or not path.exists():
                return None
            return {
                "filename": meta.get("filename") or "attachment",
                "content_type": meta.get("contentType") or "application/octet-stream",
                "data": path.read_bytes(),
            }

    def save_attachment(self, filename: str, content_type: str, data: bytes) -> dict:
        with self._lock:
            target = self.root / "attachment.bin"
            tmp = self.root / "attachment.bin.tmp"
            tmp.write_bytes(data)
            os.chmod(tmp, 0o600)
            tmp.replace(target)
            meta = {
                "filename": filename or "attachment",
                "contentType": content_type or "application/octet-stream",
                "size": len(data),
            }
            self._write("attachment.json", meta)
            return {"filename": meta["filename"], "contentType": meta["contentType"], "size": meta["size"]}

    def clear_attachment(self) -> None:
        with self._lock:
            for name in ("attachment.bin", "attachment.json"):
                path = self.root / name
                if path.exists():
                    path.unlink()

    def append_log(self, entry: dict) -> None:
        with self._lock:
            current = self._read("send-log.json", [])
            if not isinstance(current, list):
                current = []
            current.append(entry)
            self._write("send-log.json", current[-30:])
