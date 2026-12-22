# Station 1 — billing keeps going when the internet drops

Decided 2026-12-10. One PC per venue runs the Crew desktop app as the **station**.
While the internet works, nothing changes: every device talks to the cloud as
today. The station quietly keeps a copy of what billing needs. When the internet
drops, Crew devices on the venue Wi-Fi switch to the station, which takes
orders, prints KOTs and bills, and collects payments. When the internet comes
back, the station uploads what happened and the cloud records it. **The cloud
stays the single source of truth.**

Not in Station 1: going through the station while online (faster local
printing), a standby station, areas. Those are Station 2 and 3.

## 1. Pieces

| Piece | Where | Job |
|---|---|---|
| Station role | `desktop/station/` in the Electron main process | Local database (`node:sqlite`, built into Electron 44), LAN server on port 7420, mirror, outbox, upload |
| Station API | backend `src/routes/v1/crew/station.routes.ts` | Pair a PC as station, snapshot, open bills, passes, event upload |
| Device switch | Crew `services/api.ts` + `stores/connectivity.ts` | Cloud unreachable and station reachable → offline-capable calls go to the station |
| Pricing core | shared copy of `checkout-pricing` maths | The station prices bills exactly as the cloud does |

## 2. While online: keep a mirror

- **Snapshot** `GET /api/crew/station/snapshot`: menu (items, categories,
  modifiers, availability), tables, tax config, charges, bill config, venue
  payment methods, printers, staff names, KOT and invoice counters. Pulled on
  start, on the Ably events that change any of these, and every 10 minutes.
- **Open bills** `GET /api/crew/station/open-sessions`: every ACTIVE session
  with its orders, items and payments. Refreshed on order/payment events, so
  the station can carry on any bill that is open when the internet drops.
- **Heartbeat**: the station reports its LAN address (IP + port) to the cloud;
  devices learn it while online, so they know where to go offline.
- **Station passes**: while online each Crew device fetches a pass, a token the
  cloud signs with the venue's station secret (given to the station at
  pairing). The station checks passes with that secret, offline. Valid 14 days,
  refreshed while online.

## 3. Going offline

- Every device already detects "No internet" (`stores/connectivity.ts`).
- A device in that state probes `http://<station>:7420/health` with its pass.
  If the station answers, the device is in **station mode**: the bar says
  "No internet · Station is billing", and offline-capable calls go there.
- If the station itself has internet but the device does not (a phone on bad
  mobile data), the station relays the call to the cloud. Station 1 can ship
  without the relay; then the device just shows "No internet".

## 4. What works offline (Station 1)

Works: open a table or takeaway, place staff orders, add items, cancel an
unsent item, KOT print, view and print the bill, cash / UPI (venue QR, staff
confirms) / Card / owner methods / split, close the table, the crew note.

Waits for the internet (greyed out with "Needs internet"): QR diner ordering
(diners are on their own mobile data, so their orders still reach the cloud
and print LATE on reconnect), Pay later (khata), refunds, bill edits, manager
PIN actions, offers and loyalty, stock, attendance, WhatsApp e-bills (queued
and sent on reconnect).

## 5. Numbers and IDs

- Every record the station creates gets an id `st_<cuid>`; that id is also
  the idempotency key, so a re-sent upload never doubles anything.
- **Bills**: the station has its own GST series, `<prefix>/<YY-YY>/<n>`, e.g.
  `S1/26-27/000142` (GST allows 16 characters, so the prefix is 3 at most). It
  never collides with the cloud's `INV/…` series (GST allows several series).
  The count survives uploads and restarts. A different PC always gets a new
  prefix (S1 → S2), because the old one may have printed bills we never saw.
- **KOTs**: offline KOTs are numbered `S-1, S-2…` per day, so they never
  repeat a number the cloud gives a QR order meanwhile.

## 6. Pricing offline

The station prices with a copy of the pure maths in
`checkout-pricing.service.ts` (subtotal → discount → charges → GST → tip,
round-off), fed from the snapshot. A parity test runs the same fixtures through
both copies. The cloud stores offline orders **as billed** (the guest already
has that paper bill); it never re-prices them.

## 7. Coming back: upload and replay

- Every offline action is an event in the station's outbox:
  `{ id, seq, type, at, payload }`. Types: `session.open`, `order.place`,
  `order.cancelItem`, `bill.print`, `payment.collect`, `session.close`,
  `session.note`.
- `POST /api/crew/station/events` takes a batch in `seq` order. The cloud keeps
  a `StationEvent` row per event id (applied / skipped / needs review) and
  answers with the last applied `seq`; the station deletes up to there.
- Applying writes Session / Order / OrderItem / Payment rows directly, with the
  offline timestamps, amounts and bill number, then refreshes the ledger and
  sends the usual Ably events so Partner and devices update.
- Conflicts go to **Needs review** in Partner instead of being guessed: a table
  that a QR guest also opened in the cloud meanwhile, an item deleted from the
  menu, a session the owner closed in the cloud.

## 8. Limits

- Offline days 1–7 normal; days 8–10 a warning on the station and devices;
  after day 10 no new bills until it connects (open bills can still be
  settled). Soft or hard lock is still an open decision.
- Only the paired station PC serves; a second PC can't claim it without the
  owner in Partner.

## 9. Build order

1. Backend: `Station` model + migration, pair / snapshot / open-sessions /
   passes / heartbeat endpoints.
2. Station core: SQLite store, mirror sync, LAN server with `/health` and pass
   checks.
3. Pricing core copy + parity tests.
4. Station offline endpoints: sessions, orders, KOT print, bill, payments, close.
5. Crew device switch to station mode; "Needs internet" states.
6. Cloud replay + Needs review in Partner.
7. Partner settings (choose the station PC, bill prefix), the 10-day limit.
8. End-to-end test: pull the router's WAN cable at a test venue.

## 10. The whole floor without internet (19 Dec 2026)

Phones and the kitchen tablet now work through the station during an outage,
not only billing.

**Who the till is.** The PC decides, not each device. Two failed checks and it
is `serving`; it stays so until the outage's bills are uploaded (5 min at most).
Every device keeps one request open to it (`GET /v1/events`,
`services/stationLink.ts`) and hears the change at once. So a phone that still
has mobile data also orders through the PC; its order would otherwise sit in the
cloud, where a kitchen without internet cannot see it. Changes only the cloud can
make are refused meanwhile (`needsCloudTill`), never sent past the PC.

**Live events** carry the cloud's names and payloads and reach the same handlers
(`services/realtime.ts`), so screens and printers need no second code path.

**Works:** tables, orders, serve and undo, cancel, payments, takeaway and
handover, the kitchen screen, KOTs and invoices on whichever device holds the
printer. **Waits for internet:** QR orders, due (khata), refunds, e-bills,
offers, discounts, moving or merging tables. (Staff sign-in works: §11.)

**Wi-Fi without internet (Android).** Android moves apps to mobile data on such
a Wi-Fi. `modules/quinckle-lan` sends station requests over the Wi-Fi itself.
It is native code, so it needs a new app build; without it the phone must have
mobile data off.

**Kitchen tablet.** It has a station pass of its own (role KITCHEN: queue and
printing only) and can be switched on in the middle of an outage.

**The PC's address changed.** Devices look through the neighbouring addresses and
only show their pass to a station that names the same venue. A fixed address for
the PC in the router is still better.

**At the venue:** PC, router and kitchen printer need power (a small UPS). On
first start Windows asks whether to allow the app on the network: allow
"Private networks", or no device can reach it. The router must not isolate
Wi-Fi clients from each other (guest networks do).

## 11. Signing in with a PIN without internet (21 Dec 2026)

A shared tablet locks after 2 minutes idle, so the next person must be able to
sign in during an outage too.

**The device's own pass.** While online, every paired device except a kitchen
one keeps a pass of its own (`GET /api/crew/device/station-pass`, role
`DEVICE`, 14 days; `services/station.ts` `refreshDevicePass`). A personal
phone's pass names its owner. The station lets this pass do two things and
nothing else: `GET /v1/lock/staff` and `POST /v1/lock/sign-in`
(`desktop/station/lock.js`), and only while the PC is the till.

**The PIN check.** The snapshot carries each active staffer's PIN hash (the
same one-way scrypt hash the cloud keeps) and their capabilities. The PC
checks the PIN itself; 5 wrong tries lock that person out for 15 minutes, as
in the cloud. The hashes never leave the PC: `/v1/snapshot` strips them (and
phone numbers) before a device sees it. A right PIN gets a station pass for
that person (24 h), so their orders carry their name.

**On the device.** The lock screen asks the cloud first. With no answer at all
it asks the PC (staff list, then PIN) and says "No internet. Signing in
through the main station." The person then works through the PC. The cloud
token underneath still belongs to the previous person, so nothing is saved
(a restart comes back to the lock screen), and the PIN is kept in memory only.
When the internet is back the app signs the same person in to the cloud with
it; if that PIN no longer works, the device goes to the lock screen.

**Worth knowing.** Anyone who copies the PC's data folder could try all
10,000 four-digit PINs against those hashes. The PC already holds the venue's
pass secret, so it must be looked after anyway; it is the owner's counter PC.

**The counter PC itself (22 Dec 2026).** The main station is for managers
(role Manager / ADMIN) only, and its lock screen shows no names: a manager
types their PIN and that says who it is (`POST /api/crew/device/sign-in-pin`
online, `POST /v1/lock/pin` offline; its own pass carries `main: true`, and
`/device/me` returns `isMainStation`). So no two managers of a venue may share
a PIN: setting one that another manager uses is refused (`PIN_TAKEN`); if two
still match, neither gets in (`PIN_SHARED`). Wrong tries count per PC: 5, then
15 minutes. Other staff are refused there (`MANAGERS_ONLY`), and the
tap-a-name route is closed on it. Shared tablets are unchanged.

**The counter PC prints while locked (22 Dec 2026).** The order screens did
the printing, and they close when the PC locks, so a locked PC printed
nothing. `components/device/CounterPcPrinting.tsx` (root layout) now prints
whenever the counter PC is locked or nobody is signed in: it listens on the
kitchen channel (new orders, invoices, retries) like a kitchen tablet. With
the last person's sign-in still valid it uses that; without one it uses the
PC's own print pass (`POST /api/crew/device/station-print`, a kitchen-type
token marked `station`, accepted only while that PC is the main station):
printing and the kitchen channel only. Offline it prints through its own till
with a KITCHEN station pass.

