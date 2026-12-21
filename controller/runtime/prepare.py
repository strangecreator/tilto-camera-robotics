"""Prepare the private station resources for the desktop board app."""

import re
import ast
import sys
import json
import shutil
import argparse
import tempfile
import subprocess
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

from serial_guard import serial_digest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from export_station import ROOT, RELEASE_SHA256, STATION, sha256

OUTPUT = ROOT / ".private" / "board"
CACHE = ROOT / ".private" / "build" / ".cache" / "python"
SOURCE = STATION + "App/"
PYTHON = "3.12.14"
PORTABLE = {
    "linux-x64": "linux-x86_64-gnu",
    "linux-arm64": "linux-aarch64-gnu",
    "win32-x64": "windows-x86_64-none",
    "win32-arm64": "windows-aarch64-none",
    "win32-ia32": "windows-x86-none"
}
MAC = {"darwin-arm64": "arm64", "darwin-x64": "x86_64"}


def copy(source, destination, executable=False):
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, destination)
    destination.chmod(0o755 if executable else 0o644)


def adapter_reference(data, target):
    source = json.loads(data)
    digest = serial_digest(source.get("serial_number"), target.split("-")[0])
    if digest is None:
        raise ValueError("Invalid USB adapter serial number.")

    reference = {"vid_hex": source["vid_hex"], "pid_hex": source["pid_hex"], "serial_sha256": digest}
    return json.dumps(reference).encode("utf-8")


def portable_sysconfig(text):
    # uv embeds the local Python installation path in the Linux build variables.
    assignment, = ast.parse(text).body
    prefix = ast.literal_eval(assignment.value)["prefix"]
    if not prefix.startswith("/") or prefix == "/":
        raise ValueError("Unexpected Linux Python installation prefix.")

    return text.replace(prefix, "/usr/local")


def install_python(target, destination):
    distribution = f"cpython-{PYTHON}-{PORTABLE[target]}"
    source = CACHE / distribution

    if not source.is_dir():
        subprocess.run(["uv", "python", "install", "--no-bin", "--install-dir", str(CACHE), distribution], check=True)

    # Keep the platform's own stdlib, native extensions and runtime dependencies.
    windows = target.startswith("win32-")
    lib = Path("Lib") if windows else Path("lib/python3.12")
    ignored = {"__pycache__", "ensurepip", "idlelib", "lib2to3", "site-packages", "tkinter", "turtledemo", "venv", "test", "tests"}

    if windows:
        for path in ["python.exe", "LICENSE.txt", *[dll.name for dll in source.glob("*.dll")]]:
            copy(source / path, destination / path)

        for file in (source / "DLLs").iterdir():
            if file.is_file() and not file.name.startswith(("_test", "tcl", "tk", "_tkinter")):
                copy(file, destination / "DLLs" / file.name)
    else:
        copy(source / "bin/python3.12", destination / "bin/python3", executable=True)
        for file in (source / lib / "lib-dynload").glob("*.so"):
            if not file.name.startswith("_tkinter"):
                copy(file, destination / lib / "lib-dynload" / file.name)

    copy(source / lib / "os.py", destination / lib / "os.py")
    path = destination / ("python312.zip" if windows else "lib/python312.zip")

    with ZipFile(path, "w", compression=ZIP_DEFLATED, compresslevel=2) as library:
        for file in sorted((source / lib).rglob("*.py")):
            relative = file.relative_to(source / lib)
            if ignored.intersection(relative.parts):
                continue

            if not windows and file.name.startswith("_sysconfigdata_"):
                library.writestr(str(relative), portable_sysconfig(file.read_text(encoding="utf-8")))
            else:
                library.write(file, str(relative))


def edit(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Unexpected station source near {old!r}")

    return text.replace(old, new)


def transport(text):
    # The macOS implementation takes a TIOCEXCL lock. Windows already opens
    # the COM handle exclusively. Keep the original read/write gates intact.
    text = edit(text, "import fcntl", "import serial_guard")
    text = edit(text, "import termios\n", "")
    text = edit(text, "from record_e_wrist import a, port_name", "import arm_reference as a")
    text = edit(text, "fcntl.ioctl(self.port.ser.fileno(),termios.TIOCEXCL)", "serial_guard.claim(self.port.ser)")

    return text


def station(text):
    # Diagnostics start before the first serial open, even when it fails.
    begin = text.index("        if self.mode=='usb':\n            path=MOTOR/'logs'")
    end = text.index("        self.totalwrites=0", begin)
    text = text[:begin] + text[end:]

    return edit(text, "self.record(connected=self.device.device", "self.record(connected=self.mode")


def mapping(html):
    # The gateway reads these arrays only. Exclude the unrelated simulator and its large 3D assets.
    title = '<meta name="station-token" content="%%SECRET%%"><title>SO-101 · Movement control · E 1.6</title>'
    if title not in html:
        raise ValueError("Unexpected movement page revision")

    lines = [title]

    for key in ("sign", "const zeroAt", "const offsets"):
        matches = re.findall(key + r"=\[[\d.,\- ]+\]", html)
        if len(matches) != 1:
            raise ValueError("Unexpected movement page reference")
        lines.extend(matches)

    return "\n".join(lines)


def build(package, target, destination):
    for filename in ("board.py", "serial_guard.py"):
        copy(HERE / filename, destination / filename)

    for name in package.namelist():
        if not name.startswith(SOURCE) or name.endswith("/"):
            continue

        rel = name[len(SOURCE):]
        if target in MAC and rel.startswith("runtime/"):
            if rel.startswith("runtime/bin/"):
                if rel != f"runtime/bin/python-{MAC[target]}":
                    continue
                rel = "python/bin/python3"
            else:
                rel = "python/" + rel.removeprefix("runtime/")
        elif rel in {"adapter.json", "reference.json", "arm_reference.py", "preview.json", "requirements.lock", "packages.zip"}:
            pass
        elif rel.startswith("Notices/") or (rel.startswith("station/") and rel.endswith(".py")):
            pass
        elif rel != "station/combined/SO101-Movement-Control.html":
            continue

        out = destination / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        data = package.read(name)

        if rel == "adapter.json":
            data = adapter_reference(data, target)
        elif rel == "station/hardware.py":
            data = transport(data.decode()).encode()
        elif rel == "station/server.py":
            data = station(data.decode()).encode()
        elif rel.endswith(".html"):
            data = mapping(data.decode()).encode()
        elif rel == "Notices/README.txt":
            data = (
                f"CPython {PYTHON} from Astral python-build-standalone.\n"
                "https://github.com/astral-sh/python-build-standalone/releases\n"
                "The app includes a subset of the Python standard library and the packages in requirements.lock.\n"
                "Licenses and attribution files are in the Notices folder.\n"
            ).encode()

        out.write_bytes(data)
        out.chmod(0o755 if rel == "python/bin/python3" else 0o644)

    if target in PORTABLE:
        install_python(target, destination / "python")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--target", choices=[*MAC, *PORTABLE], action="append")
    parser.add_argument("--replace", action="store_true")
    args = parser.parse_args()

    if sha256(args.archive) != RELEASE_SHA256:
        raise SystemExit("Expected the original SO101-Meeting-Mac-v1.6-E.zip. Verify the archive and checksum.")

    OUTPUT.mkdir(mode=0o700, parents=True, exist_ok=True)

    with ZipFile(args.archive) as source:
        for target in args.target or [*MAC, *PORTABLE]:
            dest = OUTPUT / target

            if dest.exists() and not args.replace:
                raise SystemExit(f"Station resources exist for {target}. Use --replace to rebuild.")

            with tempfile.TemporaryDirectory(dir=OUTPUT) as temporary:
                fresh = Path(temporary) / target
                build(source, target, fresh)

                if dest.exists():
                    shutil.rmtree(dest)
                fresh.rename(dest)

            print(f"Prepared {target}", flush=True)


if __name__ == "__main__":
    main()
