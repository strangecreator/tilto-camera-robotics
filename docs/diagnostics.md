# Meeting diagnostics

For a slow or black picture, check the phone preview first. Keep the meeting page visible. Note the approximate time and time zone of the interruption.

## Find a session

The phone sends meeting diagnostics automatically. On the desktop, choose **Settings → Diagnostics → Save log** for a local copy
of receiver events, including earlier calls.

The operator can inspect the same events on the relay. From a repository checkout with Node installed, run the following commands.
Set `REMOTE` to the SSH host and `FILE` to an exported JSON path.

```sh
ssh "$REMOTE" 'journalctl -u tilto --since "15 minutes ago" -o cat --no-pager' | node scripts/diagnose.mjs
node scripts/diagnose.mjs < "$FILE"
```

The report orders events by UTC. For a relay host on another time zone, run Node with `TZ` set to the relay's time zone.
An export's random `client` value identifies one call on that device. Find it in the server report and use the matching `room` label
to follow all three sides. Client clocks can differ. The report uses monotonic elapsed time for per-device rates and sequence numbers to deduplicate retries.

## Read the evidence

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

## Storage

The relay receives reports for authenticated meetings. A separate random label identifies each room and publisher connection.
The records contain numeric counters, event codes and timestamps. Media, meeting links, credentials, exception text and motor commands stay out of these records.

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
