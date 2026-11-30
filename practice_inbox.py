"""A mailbox that never leaves this computer, for checking private copies.

Run it, point Sale Notify at 127.0.0.1 port 1025 with encryption set to
"None", and send. Each person's message is saved under data/practice-inbox/.
"""

import asyncio
import sys
import threading
from email import message_from_bytes
from pathlib import Path


def _summary(rcpts: list[str], raw: bytes) -> str:
    try:
        parsed = message_from_bytes(raw)
        visible = parsed.get("To") or "(no To header)"
        subject = parsed.get("Subject") or "(no subject)"
    except Exception:
        visible = "(unreadable)"
        subject = "(unreadable)"
    envelope = ", ".join(rcpts) if rcpts else "(nobody)"
    flag = ""
    if len(rcpts) != 1:
        flag = "  ** envelope did not have exactly one address **"
    return f"Accepted for {envelope} · To: {visible} · {subject}{flag}"


def save_message(directory: Path, rcpts: list[str], raw: bytes, index: int) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"{index:03d}.eml"
    target.write_bytes(raw)
    print(_summary(rcpts, raw), flush=True)
    print(f"  saved {target}", flush=True)


async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, sink) -> None:
    async def send(line: str) -> None:
        writer.write((line + "\r\n").encode("ascii"))
        await writer.drain()

    await send("220 practice inbox ready")
    in_data = False
    data = bytearray()
    rcpts: list[str] = []
    try:
        while not reader.at_eof():
            line = await reader.readline()
            if not line:
                break
            if in_data:
                if line in (b".\r\n", b".\n"):
                    in_data = False
                    raw = bytes(data)
                    data = bytearray()
                    accepted = list(rcpts)
                    rcpts = []
                    sink(accepted, raw)
                    await send("250 accepted")
                else:
                    if line.startswith(b".."):
                        line = line[1:]
                    data.extend(line)
                continue
            text = line.decode("utf-8", "replace").strip()
            command = text.upper()
            if command.startswith("EHLO") or command.startswith("HELO"):
                writer.write(b"250-practice\r\n250 HELP\r\n")
                await writer.drain()
            elif command.startswith("MAIL FROM"):
                rcpts = []
                await send("250 ok")
            elif command.startswith("RCPT TO"):
                address = text.split(":", 1)[-1].strip()
                if address.startswith("<") and ">" in address:
                    address = address[1:address.index(">")]
                rcpts.append(address.strip().lower())
                await send("250 ok")
            elif command == "DATA":
                data = bytearray()
                in_data = True
                await send("354 end with <CRLF>.<CRLF>")
            elif command in {"RSET", "NOOP"}:
                if command == "RSET":
                    rcpts = []
                await send("250 ok")
            elif command == "QUIT":
                await send("221 bye")
                break
            else:
                await send("502 command not implemented")
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass


def start_background(directory: Path | None = None):
    """Start an inbox on a free local port. Returns (port, messages, stop)."""
    messages = []
    ready = threading.Event()
    info = {}
    counter = {"n": 0}

    def sink(rcpts, raw):
        counter["n"] += 1
        record = {"rcpts": list(rcpts), "raw": raw}
        messages.append(record)
        if directory is not None:
            save_message(directory, rcpts, raw, counter["n"])

    async def runner():
        server = await asyncio.start_server(
            lambda reader, writer: handle(reader, writer, sink),
            "127.0.0.1",
            0,
        )
        info["server"] = server
        info["port"] = server.sockets[0].getsockname()[1]
        ready.set()
        try:
            await server.serve_forever()
        except asyncio.CancelledError:
            pass

    def thread_main():
        loop = asyncio.new_event_loop()
        info["loop"] = loop
        asyncio.set_event_loop(loop)
        try:
            loop.run_until_complete(runner())
        except asyncio.CancelledError:
            pass
        finally:
            loop.close()

    thread = threading.Thread(target=thread_main, daemon=True)
    thread.start()
    if not ready.wait(5):
        raise RuntimeError("Practice inbox did not start.")

    def stop():
        loop = info.get("loop")
        server = info.get("server")
        if not loop or not server:
            return

        def _stop():
            server.close()

        loop.call_soon_threadsafe(_stop)
        thread.join(timeout=3)

    return info["port"], messages, stop


async def serve(port: int, directory: Path) -> None:
    counter = {"n": 0}

    def sink(rcpts, raw):
        counter["n"] += 1
        save_message(directory, rcpts, raw, counter["n"])

    server = await asyncio.start_server(
        lambda reader, writer: handle(reader, writer, sink),
        "127.0.0.1",
        port,
    )
    print(f"Practice inbox listening on 127.0.0.1:{port}", flush=True)
    print("In Sale Notify choose “Use practice inbox”, then send.", flush=True)
    print(f"Copies land in {directory}", flush=True)
    async with server:
        await server.serve_forever()


def main() -> None:
    port = int(sys.argv[1] if len(sys.argv) > 1 else "1025")
    directory = Path(__file__).resolve().parent / "data" / "practice-inbox"
    try:
        asyncio.run(serve(port, directory))
    except OSError as exc:
        print(f"Could not listen on 127.0.0.1:{port}: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
