# TAKweb Watch for Garmin (Connect IQ)

Native Garmin watch app on the TAKweb watch API – the same as `/eud/watch` in the browser (Connect IQ store: **TAKweb Watch**).
It needs a [TAKweb](https://github.com/fredy060795/5036-TAKweb) server that is connected to a TAK server –
OpenTAKServer or [TAKweb Server](https://github.com/fredy060795/5040-TAKweb_Server); the watch itself only talks to TAKweb.

What it does:

- **Radar**: me in the middle, contacts with the MIL-STD-2525 / APP-6 frames and colours – friend blue rectangle,
  hostile red diamond, neutral green square, unknown yellow quatrefoil; rings at half and full range, north mark;
  contacts outside the range sit as a dot on the edge; names only where they do not overlap. Bottom line: the nearest
  hostile (else the nearest contact) with distance and direction. Optional "heading up".
- **Map in the radar**: TAKweb sends a map picture in screen size (PNG): base map (OpenTopoMap by default, Admin →
  OpenTAKServer → Missions → "⌚ Maps on watches": base map and brightness), the map images (GroundOverlay, also tile
  pyramids) and lines/areas of the KML/KMZ in the user's missions, pushed data packages and data packages for all
  devices, plus TAK drawings. Points come as data and get their symbol and name on the watch. A new picture comes on
  zoom, after moving a quarter of the range and every 2 minutes; in between it moves with the own GPS. With the picture
  the radar is north up. Bottom line: "map ok", "map ..", "map: no pos" (no own position yet) or "map err <code>"; on
  "out of memory" the watch asks for a smaller picture. Menu → Map switches it off.
- **List**: nearest first, name, distance, direction; header with callsign and status.
- **Menu**: status (OK / Moving / Halt / Contact / Help, from the server), send own position on/off, interval
  10/30/60 s, map on/off, heading up, clear markers (markers and drawings on this watch, with a question first).
- **Deleted markers** go from the watch within seconds (also when they were deleted while the watch was off).
- **Own GPS position** to the server every interval (with the status) – arrives in TAK as the user (`WATCH-<username>`).

| Button / touch | Radar | List |
|---|---|---|
| Select (start) / tap | → list | → radar |
| Up / swipe down | zoom in | scroll up |
| Down / swipe up | zoom out | scroll down |
| Menu (hold up) / hold screen | menu | menu |
| Back | leave the app | leave the app |

## Set up on the watch

1. TAKweb admin → Users → user → **⌚ Watch link** (copy the link).
2. Install the app (Store or sideload, below).
3. Garmin Connect app on the phone → Devices → watch → Connect IQ apps → **TAKweb Watch → Settings** → paste the
   watch link (`https://…/eud/watch/#w=…`), choose send/interval.
4. Start the app on the watch.

**Requirements**: the watch talks to the server only through the paired phone (Bluetooth + Garmin Connect app running).
The TAKweb server must be reachable from the phone over **HTTPS with a valid certificate** (public domain, e.g. Let's
Encrypt) – Garmin refuses self-signed certificates (`takweb.local` does not work, error "HTTPS with a valid certificate
needed"). The app polls `GET /api/watch/state?lite=1&max=20` (short JSON, the 20 nearest contacts – watches have only a
few KB per answer) and sends `POST /api/watch/pos`.

**Limits**: a watch app only runs while it is open (no position in the background; that would need a background service
with at most one report every 5 minutes). Status changes are sent with the next position report, so only with
"Send position" on.

## Build

1. **Connect IQ SDK** (free): <https://developer.garmin.com/connect-iq/sdk/> → SDK Manager → download the current SDK
   and the **devices** of `manifest.xml` (Garmin login needed for the device files). Java 17+ is needed.
   Easiest: VS Code with the extension "Monkey C" (Garmin) – it builds, runs the simulator and makes the developer key.
2. **Developer key** once (keep it safe – Store updates must be signed with the same key; never commit it):

       openssl genrsa -out developer_key.pem 4096
       openssl pkcs8 -topk8 -inform PEM -outform DER -in developer_key.pem -out developer_key.der -nocrypt

3. Build:

       ./build.sh fenix7          # bin/TAKweb-fenix7.prg for one watch
       ./build.sh store           # bin/TAKweb.iq for the Connect IQ Store (all devices)

   (`CIQ_SDK=<sdk folder>` when `monkeyc` is not in PATH; `KEY=<file>` for another key file.)
4. **Simulator**: `connectiq` (start the simulator), then `monkeydo bin/TAKweb-fenix7.prg fenix7`. In the simulator,
   Settings → App settings set the watch link; the simulator reaches the server directly (no phone).

Devices: all Garmin watches with Connect IQ 3.1 or newer (fēnix 5 and newer, epix, Enduro, Forerunner, Instinct,
Venu, vívoactive 3–6, MARQ, D2, Descent, Approach) – the list is in `manifest.xml`. A device the SDK does not know
yet: download it in the SDK Manager, or remove its line.

## Install

- **Sideload** (testing, no review): connect the watch by USB, copy `TAKweb-<device>.prg` into `GARMIN/APPS/`,
  unplug. Note: sideloaded apps get **no settings page** in the Garmin Connect app, so the watch link cannot be pasted
  there – for real use take the Store (beta is enough).
- **Connect IQ Store** (recommended for a team): upload `TAKweb.iq` at <https://apps.garmin.com/developer/> → new app,
  as **Beta app** (only visible to you / testers by link, no public listing) or public. Review takes a few days.
  Then everybody installs it in the Garmin Connect app and pastes the watch link in its settings.

## Costs

| What | Cost |
|---|---|
| Connect IQ SDK, simulator, VS Code extension | free |
| Garmin developer account (Store upload, also beta apps) | free |
| Store listing (public or beta) | free – Garmin takes no fee for free apps |
| HTTPS certificate for the TAKweb server (Let's Encrypt) | free |
| Paid apps (Connect IQ Pro) | not needed |
| Test watch | any watch from the list; the simulator covers most of it |

## Privacy

What the app sends and to whom: [PRIVACY.md](PRIVACY.md) (also the privacy policy link for the Connect IQ store).
