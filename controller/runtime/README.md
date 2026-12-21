# Tilto Board USB runtime

The desktop app bundles Python, pySerial, the station and a hardware profile for the calibrated Variant E arm.
The host computer needs the USB driver and permission to use the serial port.

| Build target | Device |
| --- | --- |
| win32-x64, win32-arm64, win32-ia32 | A Windows COM port that reports the adapter serial number |
| linux-x64, linux-arm64 | A Linux glibc system with read and write access to the selected ttyACM or ttyUSB port |
| darwin-arm64, darwin-x64 | A macOS USB serial device under /dev/cu.* |

The desktop packages target x64 and arm64. The ia32 entry is for standalone USB runtime tests only.

## Build

Run from the controller directory with Python 3.10+ and uv. Supply the original, private station archive.

```sh
python3 -B runtime/prepare.py "$STATION_ARCHIVE"
python3 -B -m unittest discover -s runtime -v
```

Use `--target win32-x64` to prepare just the Windows x64 runtime. Repeat the flag to select additional targets. Add `--replace` to refresh existing targets.

The script checks the archive against the SHA-256 digest in export_station.py and prepares `controller/.private/board/<target>`.
The Mac interpreters come from the original release. The other targets use the platform's CPython 3.12.14 distribution from uv.
The generated profile contains the USB vendor and product IDs, a SHA-256 digest of the adapter serial number and the motor calibration.
The Linux Python library uses a portable prefix for its build metadata.

## Connection

The desktop process runs board.py with `--list` for USB discovery. Matching devices with a missing, different or ambiguous serial stay disabled.
Windows builds uppercase the serial before hashing during packaging and discovery. Linux and macOS use the exact serial.
A matching serial still requires the station to validate the six servo identities and their saved encoder offsets before control.

For a session, launch with `--port <device>` or `--preview` and an absolute `--logs` directory. Preview uses the station's mock bus.
The parent supplies a random 32-byte key as a base64url line on stdin and keeps the pipe open until shutdown.
A ready event on stdout announces the ephemeral loopback origin. The local gateway sends the key in X-Tilto-Station for the three allowed routes.
The WebSocket also checks the station token and origin. Closing stdin shuts down the station.

The station writes time-stamped JSONL traces in the app log directory.
The mock tests exercise the local protocol, USB identity fixtures and calibration checks without opening serial hardware.
