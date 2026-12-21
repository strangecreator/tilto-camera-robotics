"""Build a private Mac USB bundle from an existing, calibrated Meeting Camera archive."""
import argparse
import hashlib

from copy import copy
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent
RELEASE_SHA256 = "08bce080efeec79b58d5ff326fe163618ed80e85e2effc9fd610c7a0c22b64e6"
STATION = "SO101-Meeting-Mac/SO101-Control-Mac/"
BUNDLE = "Tilto-arm-Mac/"
OUTPUT = ROOT / ".private" / "Tilto-arm-Mac.zip"


def sha256(path):
    digest = hashlib.sha256()

    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)

    return digest.hexdigest()


def export(source):
    if sha256(source) != RELEASE_SHA256:
        raise SystemExit("Expected the original SO101-Meeting-Mac-v1.6-E.zip. Verify the release and checksum.")

    files = [
        "README.md", "package.json", "package-lock.json", "gateway.mjs",
        "LICENSE-original-SO-ARM100.txt", ".prettierrc",
    ]
    files.extend(f.relative_to(ROOT) for f in (ROOT / "src").glob("*.mjs"))
    files.extend(f.relative_to(ROOT) for f in (ROOT / "tests").glob("*.test.mjs"))
    files.append("src/geometry.json")

    OUTPUT.parent.mkdir(mode=0o700, exist_ok=True)
    temporary = OUTPUT.with_suffix(".tmp")

    try:
        with ZipFile(source) as archive, ZipFile(temporary, "w", compression=ZIP_DEFLATED) as result:
            temporary.chmod(0o600)
            for original in archive.infolist():
                if not original.filename.startswith(STATION):
                    continue

                # Keep the launcher and interpreter executable after extraction.
                entry = copy(original)
                entry.filename = BUNDLE + "station/" + original.filename[len(STATION):]
                result.writestr(entry, archive.read(original))

            for file in sorted(files, key=str):
                result.write(ROOT / file, BUNDLE + "controller/" + str(file))

            result.writestr(BUNDLE + "START HERE.txt", "Open controller/README.md. Use the private Mac bundle instructions.\n")

        with ZipFile(temporary) as check:
            if check.testzip():
                raise SystemExit("Archive check failed.")

        temporary.replace(OUTPUT)
    finally:
        temporary.unlink(missing_ok=True)

    print("Private arm-specific package in .private/")
    print(f"{sha256(OUTPUT)}  {OUTPUT.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Local copy of SO101-Meeting-Mac-v1.6-E.zip")
    export(parser.parse_args().archive)
