"""Build one private copy of the same notice for each person."""

import re
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr, getaddresses

EMAIL_RE = re.compile(r"^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$")


class PrivacyError(RuntimeError):
    """Raised when a copy would reveal anyone except its one recipient."""


class MailboxError(RuntimeError):
    """Raised when the mailbox settings cannot send."""


def one_line(value: str) -> str:
    return re.sub(r"[\r\n]+", " ", value or "").strip()


def valid_email(value: str) -> bool:
    text = (value or "").strip().lower()
    return bool(text) and len(text) <= 254 and EMAIL_RE.fullmatch(text) is not None


def parse_line(line: str) -> tuple[dict | None, str | None]:
    line = one_line(line)
    if not line:
        return None, None
    name = ""
    email = ""
    bracket = re.fullmatch(r"(.*)<([^<>]+)>", line)
    if bracket:
        name = bracket.group(1).strip().strip('"')
        email = bracket.group(2).strip()
    else:
        parts = [part.strip() for part in line.split(",") if part.strip()]
        email_parts = [part for part in parts if valid_email(part)]
        if len(email_parts) == 1:
            email = email_parts[0]
            name = " ".join(part for part in parts if part.lower() != email.lower())
        else:
            return None, "Use one email address, or a name and an email."
    email = email.lower()
    name = one_line(name)[:100]
    if not valid_email(email):
        return None, "That email address does not look complete."
    return {"name": name, "email": email}, None


def parse_people(text: str) -> tuple[list[dict], list[dict]]:
    people = []
    skipped = []
    seen = set()
    for raw in (text or "").splitlines():
        line = one_line(raw)
        if not line or line.startswith("#"):
            continue
        person, error = parse_line(line)
        if error:
            skipped.append({"line": line, "reason": error})
            continue
        if person["email"] in seen:
            skipped.append({"line": line, "reason": "That address is repeated in this paste."})
            continue
        seen.add(person["email"])
        people.append(person)
    return people, skipped


def display_name(person: dict) -> str:
    name = one_line(person.get("name") or "")
    if name:
        return name
    local = person["email"].split("@", 1)[0]
    pretty = re.sub(r"[._+\-]+", " ", local).strip()
    return pretty.title() if pretty else "there"


def personalize(template: str, person: dict) -> str:
    name = display_name(person)
    return (
        (template or "")
        .replace("{{name}}", name)
        .replace("{{email}}", person["email"])
    )


def text_to_html(text: str) -> str:
    import html

    blocks = []
    for paragraph in (text or "").split("\n\n"):
        lines = "<br>\n".join(html.escape(line) for line in paragraph.split("\n"))
        if lines:
            blocks.append(f"<p style=\"margin:0 0 1em\">{lines}</p>")
    body = "\n".join(blocks) or "<p></p>"
    return (
        "<!DOCTYPE html><html><body "
        "style=\"font-family:Georgia,serif;color:#1e1a16;font-size:16px;"
        f"line-height:1.5;margin:0;padding:24px\">{body}</body></html>"
    )


def _addresses(msg: EmailMessage, header: str) -> list[str]:
    values = msg.get_all(header, [])
    return [addr.lower() for _, addr in getaddresses(values) if addr]


def assert_single_recipient(msg: EmailMessage, only_email: str, others: list[str]) -> None:
    """Refuse to hand a message to the mail server if anyone else is listed."""
    only = only_email.lower()
    listed = _addresses(msg, "To")
    copied = _addresses(msg, "Cc") + _addresses(msg, "Bcc")
    if listed != [only] or copied:
        raise PrivacyError(
            "Refusing to send because this copy would show someone other than the one recipient."
        )
    header_blob = msg.as_bytes().split(b"\n\n", 1)[0].decode("utf-8", "replace").lower()
    for other in others:
        other = (other or "").lower()
        if not other or other == only:
            continue
        pattern = (
            r"(?<![a-z0-9._%+\-])"
            + re.escape(other)
            + r"(?![a-z0-9._%+\-])"
        )
        if re.search(pattern, header_blob):
            raise PrivacyError(
                "Refusing to send because another person's address is in the email header."
            )


def build_message(
    *,
    settings: dict,
    person: dict,
    subject: str,
    body: str,
    attachment: dict | None = None,
) -> EmailMessage:
    sender = settings["from_email"].strip().lower()
    sender_name = one_line(settings.get("from_name") or "")
    msg = EmailMessage()
    msg["From"] = formataddr((sender_name, sender)) if sender_name else sender
    recipient_name = one_line(person.get("name") or "")
    msg["To"] = formataddr((recipient_name, person["email"])) if recipient_name else person["email"]
    msg["Subject"] = one_line(personalize(subject, person))[:200]
    text = personalize(body, person)
    msg.set_content(text)
    msg.add_alternative(text_to_html(text), subtype="html")
    if attachment and attachment.get("data"):
        ctype = attachment.get("content_type") or "application/octet-stream"
        if "/" not in ctype or ctype.startswith("multipart/"):
            ctype = "application/octet-stream"
        maintype, subtype = ctype.split("/", 1)
        filename = one_line(attachment.get("filename") or "attachment")[:180] or "attachment"
        msg.add_attachment(
            attachment["data"],
            maintype=maintype,
            subtype=subtype,
            filename=filename,
        )
    return msg


def safe_error(exc: BaseException, password: str = "") -> str:
    text = str(exc).replace("\r", " ").replace("\n", " ").strip()
    if password:
        text = text.replace(password, "••••")
    if len(text) > 300:
        text = text[:300] + "…"
    return text or exc.__class__.__name__


def settings_problem(settings: dict) -> str | None:
    host = (settings.get("host") or "").strip()
    if not host:
        return "Save the outgoing mailbox before sending."
    try:
        port = int(settings.get("port") or 0)
    except (TypeError, ValueError):
        return "The mailbox port needs to be a number."
    if port < 1 or port > 65535:
        return "The mailbox port needs to be between 1 and 65535."
    security = settings.get("security") or "starttls"
    if security not in {"starttls", "ssl", "none"}:
        return "Choose STARTTLS, SSL, or no encryption."
    sender = (settings.get("from_email") or "").strip()
    if not valid_email(sender):
        return "Add the From address people should see."
    return None


class SmtpClient:
    def __init__(self, settings: dict):
        self.settings = settings
        self.smtp = None

    def start(self) -> None:
        problem = settings_problem(self.settings)
        if problem:
            raise MailboxError(problem)
        self._connect()

    def _connect(self) -> None:
        host = self.settings["host"].strip()
        port = int(self.settings["port"])
        security = self.settings.get("security") or "starttls"
        if security == "ssl":
            self.smtp = smtplib.SMTP_SSL(
                host,
                port,
                timeout=30,
                context=ssl.create_default_context(),
            )
            self.smtp.ehlo()
        else:
            self.smtp = smtplib.SMTP(host, port, timeout=30)
            self.smtp.ehlo()
            if security == "starttls":
                self.smtp.starttls(context=ssl.create_default_context())
                self.smtp.ehlo()
        user = (self.settings.get("user") or "").strip()
        if user:
            self.smtp.login(user, self.settings.get("password") or "")

    def send(self, envelope_from: str, envelope_to: list[str], raw: str) -> None:
        if len(envelope_to) != 1:
            raise PrivacyError("The mail server would have been given more than one address.")
        try:
            self._send_once(envelope_from, envelope_to, raw)
        except smtplib.SMTPServerDisconnected:
            self._connect()
            self._send_once(envelope_from, envelope_to, raw)

    def _send_once(self, envelope_from: str, envelope_to: list[str], raw: str) -> None:
        refused = self.smtp.sendmail(envelope_from, envelope_to, raw)
        if refused:
            raise smtplib.SMTPRecipientsRefused(refused)

    def close(self) -> None:
        if not self.smtp:
            return
        try:
            self.smtp.quit()
        except Exception:
            try:
                self.smtp.close()
            except Exception:
                pass
        self.smtp = None


def send_individually(
    settings: dict,
    people: list[dict],
    subject: str,
    body: str,
    attachment: dict | None = None,
    client_factory=SmtpClient,
):
    """Yield one result per person. Each yield is its own envelope."""
    client = client_factory(settings)
    others_by_email = {person["email"]: [item["email"] for item in people if item["email"] != person["email"]] for person in people}
    try:
        client.start()
    except Exception as exc:
        yield {
            "type": "connect_error",
            "error": safe_error(exc, settings.get("password") or ""),
        }
        return
    try:
        sender = settings["from_email"].strip().lower()
        for index, person in enumerate(people, start=1):
            try:
                msg = build_message(
                    settings=settings,
                    person=person,
                    subject=subject,
                    body=body,
                    attachment=attachment,
                )
                assert_single_recipient(msg, person["email"], others_by_email[person["email"]])
                client.send(sender, [person["email"]], msg.as_string())
                yield {"type": "result", "index": index, "email": person["email"], "ok": True}
            except Exception as exc:
                yield {
                    "type": "result",
                    "index": index,
                    "email": person["email"],
                    "ok": False,
                    "error": safe_error(exc, settings.get("password") or ""),
                }
    finally:
        client.close()
