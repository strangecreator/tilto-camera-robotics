# Meeting diagnostics

For a slow or black picture, check the phone preview first. Keep the meeting page visible.
For a pairing or motion issue, start with the relay timeline. It includes [Tilto Board](#tilto-board) and station reports from Board 0.1.9 onward.
In either case, note the approximate time and time zone of the interruption. Keep all three codes private.

## Find a session

The phone sends meeting diagnostics automatically. On the desktop, choose **Settings → Diagnostics → Save log** for a local copy
of receiver events, including earlier calls.

The operator can inspect the same events on the relay. From a repository checkout with Node installed, run the following commands.
Set `REMOTE` to the SSH host and `FILE` to an exported JSON path.

```sh
ssh "$REMOTE" 'journalctl -u tilto --since "15 minutes ago" -o cat --no-pager' | node scripts/diagnose.mjs
ssh "$REMOTE" 'journalctl -u tilto --since "15 minutes ago" -o cat --no-pager' | node scripts/diagnose.mjs --room "$TRACE"
node scripts/diagnose.mjs < "$FILE"
```

The report orders events by UTC. For a relay host on another time zone, run Node with `TZ` set to the relay's time zone.
An export's random `client` value identifies one call on that device. Find it in the server report and use the matching `room` label
to follow the phone, receiver and relay. Client clocks can differ. The report uses monotonic elapsed time for per-device rates and sequence numbers to deduplicate retries.

## Tilto Board

When you select **Connect**, Board 0.1.9 and later send diagnostics to the server encoded in the board code.
Use the 11-character room label from the summary as `TRACE`. The app generates a new 16-character `run` label
for each connection attempt. Match the attempt to the local station folder using that label.
The room summary counts unique batches, gaps between observed batch numbers, skipped records and motor writes.
A missing final batch is only detectable by comparing with the original files.

Look at the `acquisition` event for station ownership, motion, feedback age and other conditions at the time of Acquire.
A late request produces `expired_input` with `action=acquire`, shown as `acquire_late` in the summary.
Starting with Board 0.1.12, a `delay` with `reason=network` marks a temporary hold at 500 ms during active control.
A neutral heartbeat with a fresh tick clears the hold. A `control_expired` entry means the operator must acquire control again.
Other `delay` entries record processing intervals of 100 ms or feedback ages of 150 ms.
Those two thresholds affect logging only. Compare `stepMs`, `feedbackAge` and the relay timing counters below.

Each upload comes from the current attempt's Board and station files, including setup events since the previous disconnect.
The app sends validated control inputs, joint targets, measured positions, motor voltage, temperature, torque,
write requests, confirmations, hold checks, travel and thermal events and bounded servo error traces.
The app and relay filter fields and text through [a shared vocabulary](../server/board_fields.json).
Unknown text becomes `other`. Pairing secrets, clipboard contents, serial numbers, file paths and media stay out of reports.

The uploader reads the next chunk asynchronously, compresses larger batches and retries the same batch during outages.
On disconnect it can drain for up to five minutes while the app and meeting remain open.
Quitting allows up to 1.8 seconds for final delivery after the USB worker stops.
The device token stays in memory. Ending the meeting revokes upload access.
Earlier versions and attempts that never get valid credentials have only local Board and station logs.
Use the originals for any missing periods.

### Local copies

On the computer connected by USB, select **Open logs** in Tilto Board. The app creates its log folder
under `app.getPath('userData')/logs` on startup, before scanning ports or pairing.
Files use JSON Lines, one event per line. Look for both files from the affected session.

| File | Contents |
| --- | --- |
| `*-board-000.jsonl`, `*-board-001.jsonl`, … | App version and platform, USB discovery, station checks, relay connection, pairing, operator presence, control input, joint readings, targets, stops, updates and shutdown |
| `<run>/*-station.jsonl` | Local station events and motor sensor readings for each USB or simulated session |

The board app uses UTC timestamps and splits its log into numbered parts at about 16 MiB.
Keep adjacent parts covering the incident. Match the station file to the connection time on the USB computer.
The station records sensor readings locally. The app records validated control fields and samples joint state on status changes,
about every 100 ms while moving and every second at rest. The `simulated` field identifies a test session.
Treat the server and USB computer logs as private hardware and movement data.
The board app excludes pairing codes, clipboard contents and raw socket frames from these logs.
A normal station exit records `station_exit` with code 0. A null exit code can also result from the five-second shutdown timeout.
Read these JSONL files directly. The `diagnose.mjs` script above processes relay journals and receiver exports.

### Trace a failed connection

1. Check `scan` and `ports`. A `compatible` count of zero points to USB discovery or adapter identity.
   Check the data cable, driver and serial number. For `station_ready` without `verified`, inspect the station file
   for power, port ownership and motor feedback.
2. Find `relay_open` and `paired` on the board. On the relay, match the same time to `device auth_start`,
   `device open` and `device paired`. A rejected device credential calls for the **Arm board code** from the live phone meeting.
3. Look for `operator open` on the relay and `presence` with `online: true` on the board.
   The receiver needs the phone’s **Meeting code** and the current **Control code** from Tilto Board.
   The relay waits for fresh video before enabling traffic. The operator then needs current telemetry and must
   turn **Torque** on or choose **Acquire** if already holding.
4. For interrupted motion, compare the `tick` and `seq` fields of each `input` entry with nearby `state` entries.
   The `age` field measures the time since the board sent the echoed tick, in milliseconds.
   The measured joints are `joints` and the planner goals are `target`. Look for `expired_input`, `ignored_sequence`,
   `stop`, `relay_closed` and `disconnect`. The control deadline is 1,500 ms from the last accepted telemetry tick's
   issue time. Pending acquisition and earlier Board versions use 500 ms.

| Relay event | What to check |
| --- | --- |
| `auth_rejected` | Role, meeting and current code. A board reconnect changes the control code. |
| `role_unavailable` | Another board or operator already holds that role. |
| `pair_failed` | The relay failed to deliver the private grant to the board. Check connectivity and pair again. |
| `revoked` | The board session closed. Obtain the new control code after reconnecting it. |
| `queue_full`, `expired`, `write_deadline`, `no_ping_reply` | Check network delay, the receiving process and computer sleep. |

### Control timing

The relay writes a `Control` summary for each paired operator about every five seconds and a final one at disconnect.
Find the affected room's `sample` and `final` entries in the journal.

```sh
ssh "$REMOTE" 'journalctl -u tilto --since "15 minutes ago" -o cat --no-pager' | grep -E 'Control room=.* role=operator event=(sample|final)'
```

| Fields | Meaning |
| --- | --- |
| `ms`, `states`, `inputs` | Interval duration and number of Board states and Receiver inputs that reached the relay while video allowed control. |
| `state_gap_ms`, `input_gap_ms` | Longest silence from each side, including outstanding gaps. A large input gap can be normal while idle. |
| `active_gap_ms` | Longest input gap while the Board reported acquisition in progress or control active. Pausing video resets all gap timers. |
| `echoes`, `echo_avg_ms`, `echo_max_ms` | Number, mean and maximum delay for matched telemetry ticks, from the relay through the Receiver and back to the relay. |
| `active`, `arming`, `acquire`, `stop` | Counts of active and acquiring Board states, then Acquire and Stop requests. |
| `signals`, `expiries` | States carrying a watchdog flag and transitions into expiry. With older Board versions, zero signals means expiry and arming status are unknown. |

Compare echo delays with the Board report's `age`, which also covers both network legs between Board and relay.
A high echo delay includes Receiver scheduling time. The Control summary contains aggregate timings. The separate Board records include individual ticks.

## Read the media evidence

| Observation | Check next |
| --- | --- |
| Low phone capture rate or long preview gaps | Visibility, camera mute, wake lock and local preview |
| Capture continues while encoding slows | Browser bandwidth and CPU limitation flags, encoded and sent frames |
| Steady sender rate with few relay markers | Uplink transport, packet loss and delay |
| Steady relay markers and low receive rate | Downlink, retransmissions and jitter |
| Receive rate exceeds decoding rate | Keyframes, loss, decoder drops and freezes |
| Decoded rate exceeds displayed rate | Hidden or minimized receiver, playback pause and display scheduling |

A relay marker approximates an encoded frame boundary. Content and brightness remain private, so these counts alone cannot identify a covered lens.
An absent field means the browser omitted that measurement. The requested track rate can differ from actual capture or presentation.
The phone and receiver sample WebRTC counters roughly every second while the page is running. Reports normally leave in three-second batches.
The relay counts video packets, marker bits, bytes and forwarding failures every five seconds, even when the picture stalls.

The phone reports camera permission errors as 102 and capture failures as 103. Codes 111 and 112 identify the wake lock
and camera restart. Microphone permission, capture and sender failures use 113, 114 and 115 respectively.

## Phone, receiver and relay storage

The relay receives reports for authenticated meetings. A separate random label identifies each room and publisher connection.
Phone and receiver reports carry numeric counters, event codes and timestamps. Only Board diagnostics include validated arm commands.

Each browser profile keeps up to 14,400 events in IndexedDB. A device retries up to 300 pending events in memory during the call.
Closing the app, losing network access or suspending the browser can prevent the final upload. The desktop export can recover missing receiver events.
A camera error before room creation stays in the phone browser’s IndexedDB database `tilto.diagnostics`, in the `events` store.
A microphone failure can reach the server once the video meeting connects. Browser storage limits and clearing site data affect that device's history.

The Linux service writes to the journal. An hourly timer compresses new service entries into the private directory
`/var/log/tilto-archive`. The archive keeps the newest files within 2 GiB by default.
Set `TILTO_ARCHIVE_BYTES` in a `tilto-archive.service` systemd override to change the budget.
The system journal rotates separately. To check a specific archived hour, use the timestamp in its filename.

```sh
systemctl status tilto-archive.timer
ls -lh /var/log/tilto-archive/
gzip -dc /var/log/tilto-archive/tilto-YYYYMMDDTHH*.log.gz | node scripts/diagnose.mjs
```
