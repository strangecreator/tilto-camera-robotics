"""Port selection fixtures and a private mock-bus integration check."""

import os
import sys
import json
import struct
import secrets
import unittest
import platform
import tempfile
import subprocess
from pathlib import Path
from zipfile import ZipFile
from unittest.mock import patch
from types import SimpleNamespace
from http.client import HTTPConnection

import serial_guard

BASE = Path(__file__).resolve().parents[1] / ".private" / "board"
ARCH = "arm64" if platform.machine().lower() in {"arm64", "aarch64"} else "x64"
if sys.platform == "win32" and sys.maxsize < 2**32:
    ARCH = "ia32"
BUILD = BASE / (sys.platform + "-" + ARCH)
PYTHON = BUILD / ("python/python.exe" if os.name == "nt" else "python/bin/python3")
REFERENCE = (0x1234, 0x5678, "SAMPLE1234")


def device(name, serial=REFERENCE[2], pid=REFERENCE[1]):
    return SimpleNamespace(vid=REFERENCE[0], pid=pid, serial_number=serial, device=name)


class SerialSelection(unittest.TestCase):
    def test_windows_instance_id(self):
        found = [device("COM17", "sample1234"), device("COM2", None), device("COM3", "OTHER"), device("COM4", pid=0)]
        result = serial_guard.rows(found, REFERENCE, "win32")

        self.assertEqual({row["port"]: row["compatible"] for row in result}, {"COM17": True, "COM2": False, "COM3": False})
        self.assertNotIn(REFERENCE[2], json.dumps(result).upper())

    def test_ambiguous_identity(self):
        result = serial_guard.rows([device("COM1"), device("COM2")], REFERENCE, "win32")
        self.assertFalse(any(row["compatible"] for row in result))

    def test_wrong_device_or_removed(self):
        with patch.object(serial_guard, "discover", return_value=[{"port": "COM2", "compatible": False}]):
            for name in ("COM1", "COM2"):
                with self.assertRaises(serial_guard.PortError):
                    serial_guard.check_port(name)

    def test_native_paths(self):
        found = [device("/dev/ttyACM0"), device("/dev/ttyUSB10"), device("/dev/cu.usbmodem1"), device("/dev/ttyS1")]

        for system, ports in (("linux", ["/dev/ttyACM0", "/dev/ttyUSB10"]), ("darwin", ["/dev/cu.usbmodem1"])):
            result = serial_guard.rows(found, REFERENCE, system)
            self.assertEqual([row["port"] for row in result], ports)


@unittest.skipUnless(BASE.is_dir(), "Prepare one or more targets first")
class PortableResources(unittest.TestCase):
    def test_native_bundles(self):
        for target in sorted(BASE.glob("*-*")):
            if not target.is_dir():
                continue

            with self.subTest(target=target.name):
                system, arch = target.name.split("-")
                executable = target / ("python/python.exe" if system == "win32" else "python/bin/python3")
                with executable.open("rb") as stream:
                    header = stream.read(4096)

                if system == "win32":
                    index = struct.unpack_from("<I", header, 0x3c)[0]
                    self.assertEqual(struct.unpack_from("<H", header, index + 4)[0], {"ia32": 0x14c, "x64": 0x8664, "arm64": 0xaa64}[arch])
                elif system == "linux":
                    self.assertEqual(struct.unpack_from("<H", header, 18)[0], {"x64": 62, "arm64": 183}[arch])
                elif system == "darwin":
                    self.assertEqual(struct.unpack_from("<I", header, 4)[0], {"x64": 0x01000007, "arm64": 0x0100000c}[arch])
                else:
                    self.fail("Unknown platform")

                with ZipFile(target / "packages.zip") as packages:
                    self.assertIsNone(packages.testzip())
                    backend = {"win32": "windows", "darwin": "osx", "linux": "linux"}[system]
                    self.assertIn(f"serial/tools/list_ports_{backend}.py", packages.namelist())
                    self.assertIn("serial/serialwin32.py" if system == "win32" else "serial/serialposix.py", packages.namelist())

                with ZipFile(target / ("python/python312.zip" if system == "win32" else "python/lib/python312.zip")) as library:
                    self.assertIsNone(library.testzip())


@unittest.skipUnless(PYTHON.is_file(), "Build private resources for this platform first")
class BundledStation(unittest.TestCase):
    def test_mock_and_private_http(self):
        secret = secrets.token_urlsafe(32)

        with tempfile.TemporaryDirectory() as logs:
            args = [PYTHON, "-IBS", "-X", "utf8", BUILD / "board.py", "--preview", "--logs", logs]

            with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8") as child:
                child.stdin.write(secret + "\n")
                child.stdin.flush()
                ready = json.loads(child.stdout.readline())
                self.assertEqual(ready["type"], "ready")
                self.assertRegex(ready["origin"], r"^http://127\.0\.0\.1:[0-9]+$")
                headers = {"X-Tilto-Station": secret}
                endpoint = ready["origin"].removeprefix("http://")
                http = HTTPConnection(endpoint, timeout=3)

                for route, auth, want in (
                    ("/", headers, 403),
                    ("/station.json", {}, 403),
                    ("/control", {}, 403),
                    ("/movement", {"X-Tilto-Station": "wrong"}, 403),
                    ("/station.json", headers, 200),
                    ("/movement", headers, 200),
                ):
                    http.request("GET", route, headers=auth)
                    response = http.getresponse()
                    data = response.read()
                    self.assertEqual(response.status, want)
                    if want == 200 and route == "/station.json":
                        self.assertEqual(json.loads(data)["mode"], "test")

                http.close()
                child.stdin.close()
                self.assertEqual(child.wait(timeout=6), 0)

            log = next(Path(logs).glob("*.jsonl")).read_text(encoding="utf-8")
            self.assertNotIn(secret, log)
            self.assertIn('"event":"start"', log)

    def test_rejects_mismatched_encoder_offsets(self):
        script = """
import sys
from types import SimpleNamespace
sys.path.insert(0, sys.argv[1])
import board
import hardware

# Skip the initializer so the test cannot open a USB port.
bus = hardware.Seeed.__new__(hardware.Seeed)
bus.baseline = hardware.a.load_baseline()
bus.last, bus.config, bus.port = {}, {}, None
for joint in hardware.IDS:
    registers = list(bus.baseline[str(joint)])
    bus.packet = SimpleNamespace(readTxRx=lambda *args: (registers, 0, 0))
    assert bus._read(joint)["id"] == joint
    bus.config.clear()
    registers[31] ^= 1
    try:
        bus._read(joint)
    except hardware.BusError as error:
        assert "calibration" in str(error)
    else:
        raise AssertionError("Mismatched encoder accepted")
"""
        args = [PYTHON, "-IBS", "-X", "utf8", "-c", script, BUILD]
        subprocess.run(args, check=True, timeout=7)

    def test_invalid_key(self):
        with tempfile.TemporaryDirectory() as logs:
            args = [PYTHON, "-IBS", "-X", "utf8", BUILD / "board.py", "--preview", "--logs", logs]
            result = subprocess.run(args, input=b"wrong\n", capture_output=True, timeout=7)

            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(json.loads(result.stdout)["type"], "error")
            self.assertNotIn(b"wrong", result.stdout)


if __name__ == "__main__":
    unittest.main()
