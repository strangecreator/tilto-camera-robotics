"""Port selection fixtures and a private mock-bus integration check."""

import os
import sys
import json
import struct
import secrets
import hashlib
import unittest
import platform
import tempfile
import subprocess
from pathlib import Path
from zipfile import ZipFile
from unittest.mock import patch
from types import SimpleNamespace
from http.client import HTTPConnection

import prepare
import serial_guard

BASE = Path(__file__).resolve().parents[1] / ".private" / "board"
ARCH = "arm64" if platform.machine().lower() in {"arm64", "aarch64"} else "x64"
if sys.platform == "win32" and sys.maxsize < 2**32:
    ARCH = "ia32"
BUILD = BASE / (sys.platform + "-" + ARCH)
PYTHON = BUILD / ("python/python.exe" if os.name == "nt" else "python/bin/python3")
SERIAL = "Sample1234"
ADAPTER = {"vid_hex": "1234", "pid_hex": "5678", "serial_number": SERIAL}


def device(name, serial=SERIAL, pid=0x5678):
    return SimpleNamespace(vid=0x1234, pid=pid, serial_number=serial, device=name)


def reference(system):
    payload = prepare.adapter_reference(json.dumps(ADAPTER), system + "-x64")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "adapter.json"
        path.write_bytes(payload)
        return serial_guard.identity(path)


class SerialSelection(unittest.TestCase):
    def test_digest_only(self):
        source = json.dumps({**ADAPTER, "extra": "private"})
        for system in ("win32", "darwin", "linux"):
            result = json.loads(prepare.adapter_reference(source, system + "-arm64"))
            serial = SERIAL.upper() if system == "win32" else SERIAL
            expected = hashlib.sha256(serial.encode("ascii")).hexdigest()

            self.assertEqual(result, {"vid_hex": "1234", "pid_hex": "5678", "serial_sha256": expected})

    def test_invalid_identity(self):
        for serial in (None, "", " ", 123, "Sämple", "Sample\n"):
            with self.assertRaises(ValueError):
                prepare.adapter_reference(json.dumps({**ADAPTER, "serial_number": serial}), "linux-x64")

            self.assertFalse(serial_guard.rows([device("COM1", serial)], reference("win32"), "win32")[0]["compatible"])

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "adapter.json"
            for record in (ADAPTER, {"serial_sha256": "z" * 64}, {"serial_sha256": "a" * 63}):
                path.write_text(json.dumps(record), encoding="utf-8")
                with self.assertRaises(serial_guard.PortError):
                    serial_guard.identity(path)

    def test_windows_instance_id(self):
        found = [device("COM17", "sample1234"), device("COM2", None), device("COM3", "OTHER"), device("COM4", pid=0)]
        result = serial_guard.rows(found, reference("win32"), "win32")

        self.assertEqual({row["port"]: row["compatible"] for row in result}, {"COM17": True, "COM2": False, "COM3": False})
        self.assertNotIn(SERIAL.upper(), json.dumps(result).upper())

    def test_ambiguous_identity(self):
        result = serial_guard.rows([device("COM1"), device("COM2", SERIAL.upper())], reference("win32"), "win32")
        self.assertFalse(any(row["compatible"] for row in result))

    def test_native_case(self):
        for system, port in (("linux", "/dev/ttyACM0"), ("darwin", "/dev/cu.usbmodem1")):
            expected = reference(system)
            self.assertTrue(serial_guard.rows([device(port)], expected, system)[0]["compatible"])
            self.assertFalse(serial_guard.rows([device(port, SERIAL.upper())], expected, system)[0]["compatible"])

    def test_wrong_device_or_removed(self):
        with patch.object(serial_guard, "discover", return_value=[{"port": "COM2", "compatible": False}]):
            for name in ("COM1", "COM2"):
                with self.assertRaises(serial_guard.PortError):
                    serial_guard.check_port(name)

    def test_native_paths(self):
        found = [device("/dev/ttyACM0"), device("/dev/ttyUSB10"), device("/dev/cu.usbmodem1"), device("/dev/ttyS1")]

        for system, ports in (("linux", ["/dev/ttyACM0", "/dev/ttyUSB10"]), ("darwin", ["/dev/cu.usbmodem1"])):
            result = serial_guard.rows(found, reference(system), system)
            self.assertEqual([row["port"] for row in result], ports)


class BuildMetadata(unittest.TestCase):
    def test_portable_linux_prefix(self):
        original = "build_time_vars = {'prefix': '/build/python', 'BINDIR': '/build/python/bin'}"
        expected = "build_time_vars = {'prefix': '/usr/local', 'BINDIR': '/usr/local/bin'}"
        self.assertEqual(prepare.portable_sysconfig(original), expected)


@unittest.skipUnless(BASE.is_dir(), "Prepare one or more targets first")
class PortableResources(unittest.TestCase):
    def test_native_bundles(self):
        for target in sorted(BASE.glob("*-*")):
            if not target.is_dir():
                continue

            with self.subTest(target=target.name):
                system, arch = target.name.split("-")
                adapter = target / "adapter.json"
                self.assertEqual(set(json.loads(adapter.read_bytes())), {"vid_hex", "pid_hex", "serial_sha256"})
                serial_guard.identity(adapter)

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
                    if system == "linux":
                        files = [name for name in library.namelist() if name.startswith("_sysconfigdata_")]
                        self.assertTrue(files)
                        for name in files:
                            content = library.read(name)
                            self.assertFalse(b"/.private/" in content or b"/Users/" in content)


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
