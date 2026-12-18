# TAKweb Watch – Privacy Policy

Last updated: 18 December 2026

TAKweb Watch is a Garmin Connect IQ app that shows the TAK picture (contacts, markers, maps) of a TAKweb server on the
watch and reports the watch's position to it. This policy explains what the app sends, where it goes and what it does
not do.

## Who receives the data

The app talks **only to the TAKweb server in your watch link**. The organisation that runs that server gives you the link
(TAKweb admin → Users → ⌚ Watch link) and is responsible for the data on it. The developer of the app does not run
these servers and receives **no data** from the app.

The requests go from the watch over Bluetooth to the Garmin Connect app on your phone and from there over HTTPS to the
TAKweb server. Garmin's own privacy policy applies to that transport.

## What the app sends

| Data | When | Why |
|---|---|---|
| Watch link token (from the settings) | with every request | identifies your user on your TAKweb server |
| GPS position (latitude, longitude), accuracy, heading, speed | at the chosen interval (default 30 s) while "Send position" is on | your position is reported to your TAK network as a position report under your callsign, like a TAK device |
| Status (OK, Moving, Halt, Contact, Help) | with the position, when you choose one | shown to your TAK network |
| Current position, zoom level and screen size | when the map picture is loaded | the server draws the map around you |

You can switch position reporting off at any time (menu → Send position). The app then sends no position reports to
your TAK network. While the map is on (menu → Map), the request for the map picture still contains the watch's current
position so that the server can draw the map around you; the server uses it only for that picture and neither forwards
nor stores it. With the map off as well, the app sends no position at all.

## What the app does not do

- It sends nothing to the developer or to any third party (no analytics, no advertising, no tracking).
- It sends nothing when no watch link is set.
- It stores no data on the watch beyond its settings (watch link, interval, switches).

## What the TAKweb server does with the data

Your position and status are forwarded to the TAK server of your organisation and are visible to the TAK users who may
see your user (by group), as with any TAK device. The TAKweb server keeps the markers and drawings your watch received
(up to 30 days) and its own last known position of the watch (minutes) so the watch shows the right picture. How long the
TAK server keeps position reports is decided by its operator. For access to or deletion of your data, contact the
organisation that gave you the watch link.

The operator of the TAKweb server can publish its own privacy policy on the server (shown at `https://<your server>/privacy`).
When it does, the watch link only works after you accepted that policy once – on your TAKweb access page or in TAKweb.

## Contact

Questions about the app: https://github.com/fredy060795/5036-TAKweb/issues

Source code: https://github.com/fredy060795/5036-TAKweb
