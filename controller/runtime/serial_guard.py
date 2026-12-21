"""Resolve a selected serial device against the calibrated adapter reference."""

import os
import re
import sys
import json
import shutil
import hashlib
import subprocess
from pathlib import Path


class PortError(RuntimeError):
    pass


def serial_digest(serial, platform):
    if not isinstance(serial, str) or not serial.isascii() or not serial.isprintable() or not serial.strip():
        return None

    # Windows can capitalize USB device instance IDs. Unix preserves case.
    normalized = serial.upper() if platform == "win32" else serial
    return hashlib.sha256(normalized.encode("ascii")).hexdigest()


def identity(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    digest = data.get("serial_sha256")

    if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise PortError("The station needs a valid USB adapter reference.")

    return int(data["vid_hex"], 16), int(data["pid_hex"], 16), digest


def rows(devices, reference, platform):
    vid, pid, expected = reference
    found = []

    for dev in devices:
        if (dev.vid, dev.pid) != (vid, pid):
            continue

        name = dev.device

        if platform == "win32" and not re.fullmatch(r"COM[1-9][0-9]*", name):
            continue

        if platform == "darwin" and not name.startswith("/dev/cu."):
            continue

        if platform.startswith("linux") and not re.fullmatch(r"/dev/tty(?:ACM|USB)[0-9]+", name):
            continue

        actual = serial_digest(dev.serial_number, platform)
        matched = actual is not None and actual == expected
        found.append({"port": name, "label": "Seeed · " + name, "compatible": matched})

    if sum(item["compatible"] for item in found) > 1:
        for item in found:
            item["compatible"] = False

    return sorted(found, key=lambda item: item["port"])


def discover():
    from serial.tools import list_ports

    reference = identity(Path(__file__).with_name("adapter.json"))
    return rows(list_ports.comports(), reference, sys.platform)


def check_port(name):
    selected = next((item for item in discover() if item["port"] == name), None)

    if not selected:
        raise PortError("USB board unavailable. Reconnect it and refresh the port list.")

    if not selected["compatible"]:
        raise PortError("USB adapter identity is missing, ambiguous or different from this arm’s reference.")

    if os.name == "posix":
        if not os.access(name, os.R_OK | os.W_OK):
            raise PortError("The system denied access to the selected serial port. Check USB permissions.")

        # Check both names for the same macOS adapter. Linux also takes an exclusive lock on the open fd.
        names = [name, name.replace("/cu.", "/tty.")] if sys.platform == "darwin" else [name]
        lsof = "/usr/sbin/lsof" if sys.platform == "darwin" else shutil.which("lsof")

        if lsof and subprocess.run([lsof, "-t", *names], capture_output=True, timeout=4).returncode != 1:
            raise PortError("USB port busy. Close other arm controls and try again.")

    return name


def claim(serial):
    if os.name != "posix":
        # PySerial opens the Windows COM handle with a zero share mode.
        return

    import fcntl
    import termios

    if sys.platform.startswith("linux"):
        fcntl.flock(serial.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

    fcntl.ioctl(serial.fileno(), termios.TIOCEXCL)
