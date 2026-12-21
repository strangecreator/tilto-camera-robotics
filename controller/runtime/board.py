"""Run one private, local-only station for the lifetime of the board app's pipe."""

import os
import re
import sys
import json
import socket
import asyncio
import logging
import secrets
import argparse
import platform
from pathlib import Path
from datetime import datetime

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE / "station"), str(HERE), str(HERE / "packages.zip"), str(HERE / "python/lib" / platform.machine())]

for name in ("AIOHTTP", "MULTIDICT", "YARL", "FROZENLIST", "PROPCACHE"):
    os.environ[name + "_NO_EXTENSIONS"] = "1"

import serial_guard


def emit(kind, **values):
    print(json.dumps({"type": kind, **values}), flush=True)


def safe_error(error):
    if isinstance(error, serial_guard.PortError):
        return str(error)

    if isinstance(error, PermissionError):
        return "Access denied. Close other arm controls and check serial port permissions."

    return "Could not start the board service. Check the app files, USB connection and log directory."


def pipe_key():
    key = sys.stdin.buffer.readline(64).rstrip(b"\r\n")

    if not re.fullmatch(rb"[A-Za-z0-9_-]{43}", key):
        raise ValueError("Missing station authorization")

    return key


async def serve(port, logs, key):
    from aiohttp import web

    import server
    import hardware
    from tests.mock_bus import MockBus

    hardware.port_name = lambda: serial_guard.check_port(port)
    source = server.Seeed if port else MockBus

    # Limit access to the three requests used by the local gateway. Keep the station's
    # original Host, Origin and WebSocket credential checks underneath this guard.
    @web.middleware
    async def authorize(request, handler):
        value = request.headers.get("X-Tilto-Station", "").encode("utf-8")

        if request.path not in {"/station.json", "/control", "/movement"} or not secrets.compare_digest(key, value):
            raise web.HTTPForbidden()

        return await handler(request)

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        if sys.platform == "win32":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)

        listener.bind(("127.0.0.1", 0))
        listener.setblocking(False)
        bound = listener.getsockname()[1]
        station = server.Station(source, bound)
        path = logs / (datetime.now().strftime("%Y%m%d-%H%M%S-%f") + "-station.jsonl")
        station.log = path.open("x", encoding="utf-8", buffering=1)
        station.record(event="start", mode=station.mode, revision=server.REVISION)
        app = station.app()
        app.middlewares.append(authorize)

        runner = web.AppRunner(app, access_log=None, shutdown_timeout=2)
        await runner.setup()

        try:
            await web.SockSite(runner, listener).start()
            emit("ready", origin=f"http://127.0.0.1:{bound}")
            await asyncio.to_thread(sys.stdin.buffer.read, 1)
        finally:
            await runner.cleanup()
            if station.log:
                station.record(event="exit")
                station.log.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--list", action="store_true")
    mode.add_argument("--preview", action="store_true")
    mode.add_argument("--port")
    parser.add_argument("--logs", type=Path)
    args = parser.parse_args()

    if args.list:
        emit("ports", ports=serial_guard.discover())
        return

    if not args.logs or not args.logs.is_absolute() or (not args.preview and not args.port):
        raise ValueError("Missing board options")

    # App secrets never enter command-line arguments, logs or crash messages.
    key = pipe_key()
    args.logs.mkdir(mode=0o700, parents=True, exist_ok=True)

    if args.port:
        serial_guard.check_port(args.port)

    asyncio.run(serve(args.port, args.logs, key))


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)

    if os.name == "posix":
        os.umask(0o077)

    try:
        main()
    except Exception as error:
        emit("error", message=safe_error(error))
        sys.exit(1)
