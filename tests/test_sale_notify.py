"""Privacy checks: each person gets their own envelope, and nobody else is listed."""

import base64
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from email import message_from_bytes
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app import make_server  # noqa: E402
from mailer import (  # noqa: E402
    PrivacyError,
    assert_single_recipient,
    build_message,
    parse_people,
    send_individually,
)
from practice_inbox import start_background  # noqa: E402
from store import Store  # noqa: E402

ENV_KEYS = (
    "SMTP_HOST",
    "SMTP_PORT",
    "SMTP_SECURITY",
    "SMTP_USER",
    "SMTP_PASSWORD",
    "SMTP_FROM",
    "SMTP_FROM_NAME",
)


class ParseTests(unittest.TestCase):
    def test_lines_become_separate_people(self):
        people, skipped = parse_people(
            "\n".join([
                "# comment",
                "ada@example.com",
                "Ada Lovelace, ada.lovelace@example.com",
                "Ben <ben@example.com>",
                "not an email",
                "ADA@example.com",
            ])
        )
        self.assertEqual(
            [(person["name"], person["email"]) for person in people],
            [
                ("", "ada@example.com"),
                ("Ada Lovelace", "ada.lovelace@example.com"),
                ("Ben", "ben@example.com"),
            ],
        )
        self.assertEqual(len(skipped), 2)


class MessageTests(unittest.TestCase):
    def settings(self):
        return {
            "host": "127.0.0.1",
            "port": 1025,
            "security": "none",
            "user": "",
            "password": "",
            "from_email": "notices@example.com",
            "from_name": "Sale Notify",
        }

    def test_headers_list_only_one_person_and_keep_the_attachment(self):
        people = [
            {"name": "Lovelace, Ada", "email": "ada@example.com"},
            {"name": "José Ben", "email": "ben@example.com"},
        ]
        attachment = {
            "filename": "sale.pdf",
            "content_type": "application/pdf",
            "data": b"%PDF-1.4 sale",
        }
        messages = [
            build_message(
                settings=self.settings(),
                person=person,
                subject="The sale is on, {{name}}",
                body="Hello {{name}} at {{email}}.\n\nThe notice is attached.\n",
                attachment=attachment,
            )
            for person in people
        ]
        for message, person, other in zip(messages, people, reversed(people)):
            assert_single_recipient(message, person["email"], [other["email"]])
            self.assertIsNone(message["Cc"])
            self.assertIsNone(message["Bcc"])
            self.assertEqual(message.get_content_type(), "multipart/mixed")
            types = [part.get_content_type() for part in message.walk()]
            self.assertIn("multipart/alternative", types)
            self.assertIn("application/pdf", types)
            plain = message.get_body(preferencelist=("plain",)).get_content()
            self.assertIn(person["email"], plain)
            self.assertNotIn(other["email"], plain)
            filenames = [part.get_filename() for part in message.walk() if part.get_filename()]
            self.assertEqual(filenames, ["sale.pdf"])

    def test_guard_rejects_a_copied_recipient(self):
        message = build_message(
            settings=self.settings(),
            person={"name": "Ada", "email": "ada@example.com"},
            subject="Sale",
            body="Hello",
        )
        message["Cc"] = "ben@example.com"
        with self.assertRaises(PrivacyError):
            assert_single_recipient(message, "ada@example.com", ["ben@example.com"])

    def test_a_leaky_subject_is_not_handed_to_the_mail_server(self):
        sent = []

        class Fake:
            def __init__(self, _settings):
                pass

            def start(self):
                pass

            def send(self, envelope_from, envelope_to, raw):
                sent.append((envelope_from, list(envelope_to), raw))

            def close(self):
                pass

        people = [
            {"name": "Ada", "email": "ada@example.com"},
            {"name": "Ben", "email": "ben@example.com"},
        ]
        events = list(send_individually(
            self.settings(),
            people,
            "Sale for ada@example.com and ben@example.com",
            "Hello {{name}}",
            client_factory=Fake,
        ))
        self.assertEqual(sent, [])
        self.assertEqual(len(events), 2)
        self.assertTrue(all(event["ok"] is False for event in events))


class StoreTests(unittest.TestCase):
    def test_duplicates_and_cap(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp))
            added, skipped = store.add_people([
                {"name": "Ada", "email": "ada@example.com"},
                {"name": "Again", "email": "ada@example.com"},
            ])
            self.assertEqual(len(added), 1)
            self.assertEqual(skipped[0]["reason"], "Already on the list.")
            original = Store.LIMIT
            Store.LIMIT = 1
            try:
                _added, skipped = store.add_people([{"name": "Ben", "email": "ben@example.com"}])
            finally:
                Store.LIMIT = original
            self.assertIn("1000", skipped[0]["reason"])
            self.assertEqual(len(store.recipients()), 1)


class DeskTests(unittest.TestCase):
    def setUp(self):
        self._env = {key: os.environ.pop(key, None) for key in ENV_KEYS}
        self.tmp = tempfile.TemporaryDirectory()
        self.httpd = make_server(Path(self.tmp.name))
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.inbox_port, self.inbox, self.stop_inbox = start_background()

    def tearDown(self):
        self.stop_inbox()
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        self.tmp.cleanup()
        for key, value in self._env.items():
            if value is not None:
                os.environ[key] = value

    def call(self, method, path, payload=None, timeout=10):
        data = None if payload is None else json.dumps(payload).encode()
        request = urllib.request.Request(self.base + path, data=data, method=method)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read().decode()
                kind = response.headers.get("Content-Type", "")
                if "json" in kind and "ndjson" not in kind:
                    return response.status, json.loads(raw)
                return response.status, raw
        except urllib.error.HTTPError as exc:
            body = exc.read().decode()
            return exc.code, json.loads(body)

    def test_page_and_private_delivery(self):
        status, page = self.call("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn("separate email", page)

        status, added = self.call("POST", "/api/recipients", {
            "name": "Ada Lovelace",
            "email": "ada@example.com",
        })
        self.assertEqual(status, 200)
        status, added = self.call("POST", "/api/recipients", {"lines": "José <ben@example.com>"})
        self.assertEqual(status, 200)
        self.assertEqual([person["email"] for person in added["recipients"]], ["ada@example.com", "ben@example.com"])

        status, attached = self.call("POST", "/api/attachment", {
            "filename": "sale.pdf",
            "contentType": "application/pdf",
            "dataBase64": base64.b64encode(b"%PDF-1.4 sale notice").decode(),
        })
        self.assertEqual(attached["attachment"]["filename"], "sale.pdf")

        ada = added["recipients"][0]
        status, preview = self.call("POST", "/api/preview", {
            "recipientId": ada["id"],
            "subject": "The sale is on",
            "body": "Hello {{name}}.",
        })
        self.assertEqual(status, 200)
        self.assertIn("ada@example.com", preview["to"])
        self.assertNotIn("ben@example.com", preview["to"])
        self.assertIsNone(preview["cc"])
        self.assertIsNone(preview["bcc"])
        self.assertIn("Ada Lovelace", preview["text"])
        self.assertNotIn("José", preview["text"])
        self.assertEqual(preview["attachment"], "sale.pdf")

        status, _saved = self.call("PUT", "/api/settings", {
            "host": "127.0.0.1",
            "port": self.inbox_port,
            "security": "none",
            "user": "",
            "password": "",
            "clear_password": True,
            "from_email": "notices@example.com",
            "from_name": "Sale Notify",
        })
        self.assertEqual(status, 200)

        status, stream = self.call("POST", "/api/send", {
            "subject": "The sale is on, {{name}}",
            "body": "Hello {{name}}.\n\nYour copy is attached.\n",
        })
        self.assertEqual(status, 200)
        events = [json.loads(line) for line in stream.splitlines() if line.strip()]
        results = [event for event in events if event["type"] == "result"]
        done = events[-1]
        self.assertEqual(done["type"], "done")
        self.assertEqual(done["sent"], 2)
        self.assertEqual(done["failed"], 0)
        self.assertEqual([event["email"] for event in results], ["ada@example.com", "ben@example.com"])

        self.assertEqual(len(self.inbox), 2)
        seen = set()
        for item in self.inbox:
            self.assertEqual(len(item["rcpts"]), 1)
            parsed = message_from_bytes(item["raw"])
            header = item["raw"].split(b"\r\n\r\n", 1)[0].decode()
            self.assertIsNone(parsed["Cc"])
            self.assertIsNone(parsed["Bcc"])
            recipient = item["rcpts"][0]
            seen.add(recipient)
            self.assertIn(recipient, parsed["To"])
            other = "ben@example.com" if recipient == "ada@example.com" else "ada@example.com"
            self.assertNotIn(other, header)
            filenames = [part.get_filename() for part in parsed.walk() if part.get_filename()]
            self.assertEqual(filenames, ["sale.pdf"])
            payload = b"".join(
                part.get_payload(decode=True) or b""
                for part in parsed.walk()
                if part.get_filename() == "sale.pdf"
            )
            self.assertEqual(payload, b"%PDF-1.4 sale notice")
        self.assertEqual(seen, {"ada@example.com", "ben@example.com"})


if __name__ == "__main__":
    unittest.main()
