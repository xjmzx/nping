<img src="docs/nping-lockup.svg" alt="nping" width="300">

# nping

A small Nostr relay connectivity tester — part of the **ndisc** suite.

Edit a list of relay URLs (prepopulated with `relay.nfunc.xyz`, `relay.damus.io`,
`nos.lol`) and ping them. Each relay reports three checks with per-stage
indicators and verbatim errors for working out connectivity issues:

1. **Connect** — open the WebSocket (TCP + TLS + HTTP upgrade), timed.
2. **Subscribe** — send a tiny `REQ` and wait for `EOSE`, timed; counts the
   events that arrived first, and surfaces `NOTICE` / `CLOSED`.
3. **Info (NIP-11)** — fetch the relay-information document (software, version,
   supported NIPs, payment/auth limitations). Fetched in Rust so the browser
   CORS wall most relays trip doesn't hide the answer.

The relay list is persisted locally.

## Views

Four, switched top right, remembered per section:

- **Cards** — the full card per entry, filling the width.
- **Four cards** — the same cards, two by two and drawn larger, for reading
  at a distance. Always four to a page.
- **List** — one line each, sortable.
- **Map** — where they are in the world, by status, with the round trip to
  each drawn as an arc.

The map places anything with a country code: hosts have one in their notes,
relays have one on the card beside the url. Both fields light a pin when the
code is one the map knows and say so when it isn't — ISO 3166 is full of
traps (`UK` is not Britain, which is `GB`; `SW` is neither Sweden nor
Switzerland, which are `SE` and `CH`), and a wrong code used to mean a
machine that silently never appeared. Common mix-ups get a suggestion.

A relay with nothing typed takes the location of a host that checks it.
Nothing is looked up or sent anywhere to work out where a machine is — the
code is typed, like the rest of the notes. Under the map, machines with no
code and machines with a code the map can't place are listed separately, the
second with the offending code beside each name.

A country is one pip on its own point, with the other machines there named
under it. Zoom in — wheel, double-click, the buttons, or `+` `−` `0` — and
once the gap is small enough on the ground to be honest, that pip fans out
into one per machine. Drag to pan.

**Latency arcs.** Type the country this computer is in, in the `Home` box
under the map, and an arc is drawn from there to each machine: thicker and
brighter is a shorter round trip, dashed means nothing has measured one yet.
For a host that is the ICMP average; for a relay it is the websocket connect,
which is several trips and a handshake rather than a ping, so the map calls it
`connect`. A clustered country draws one arc at its slowest, and the arcs
split with the pips as you zoom in. The toggle beside the zoom buttons turns
them off without forgetting where you are.

Home is typed for the same reason the rest is: placing you from your own
address would mean sending it to a geolocation service, and nping doesn't send
your addresses anywhere.

## Hosts

The **Hosts** view (server icon, top left) checks whole machines rather than
relays. Per host, each check is optional:

- **DNS** — A/AAAA lookup, timed (skipped for an IP address).
- **Ping** — ICMP via the system `ping` (it carries the raw-socket capability;
  Ubuntu keeps unprivileged ICMP sockets closed). No replies is amber, not red —
  plenty of servers filter ICMP.
- **Ports** — TCP connect per port: open / refused / timeout, with the error.
  Write `!22` for a port that should be **closed**: it passes when refused or
  silent and fails if it's ever open — a small firewall audit.
- **TLS** — handshake + chain verification, and the certificate's expiry, issuer,
  names and SHA-256 fingerprint. A certificate that fails verification is still
  read, so an expired one says how long ago. Amber under 14 days. For a host
  entered as an IP, set **TLS name** to check the certificate by domain.
- **HTTP(S)** — GET a page, following redirects: status, time, where it landed,
  and optionally whether the body contains some text. 4xx amber, 5xx or
  missing text red — catches a web server down while the box is up.
- **Relay** — the relay check above, against a `wss://` url on that host.
- **LND** — the p2p port (TCP reachability) and REST `GET /v1/state`, the one
  endpoint LND serves without a macaroon: `SERVER_ACTIVE`, `LOCKED`, … plus its
  self-signed certificate's fingerprint. LND binds REST to localhost unless
  `restlisten` says otherwise.
  **LND onion** dials the node's onion address (paste the URI from
  `lncli getinfo`) through the local Tor SOCKS proxy at `127.0.0.1:9050` —
  the only outside view of a node whose clearnet ports are firewalled.

The last result of each host is remembered across restarts, with the time it
was taken ("checked 14:02 · 3 min ago"), so an old result reads as old.
Changing what a host probes drops its result; renaming it, or turning `22`
into `!22`, doesn't.

**Hosting notes** — two sections in each host's settings, for your own
records: *Specs* (OS, location, memory, cores, storage, monthly traffic) and
*Hosting* (currency, annual cost, renewal date). The card shows them as two
summary lines; the renewal counts down, amber within 30 days and red once
lapsed. Notes never affect the host's status and are never sent anywhere —
they travel only in the hosts JSON export.

No hosts ship with the app. The list is stored locally and moves between
machines by JSON export/import.

## What's stored, and where

Everything lives in the webview's localStorage, under
`~/.local/share/uk.fizx.nping/localstorage/` on Linux — one file for the
installed app and a separate one for `make dev` builds, so the two never share
lists. Keys: `nping.relays`, `nping.relayPlaces`, `nping.hosts`,
`nping.hostResults`, `nping.view`, `nping.mode`, `nping.home`,
`nping.mapArcs`.

`nping.home` is the country code the map's arcs start from and `nping.mapArcs`
is whether they're drawn. Both describe the machine rather than either list,
so both views read the same two keys, and neither travels in an export.

Relay locations live in `nping.relayPlaces`, keyed by url rather than inside
the list, so the saved relay list keeps its plain array of urls.

Import and export go through native file dialogs, which start where the last
export or import was (keys `nping.hostsSync` / `nping.relaysSync`). There's no
auto-load. Import **merges** (entries already listed are skipped); export
writes the list only, never results.

Every edit is saved as you type. The footer says "✓ saved" after each one,
and whether the last export still matches the list; the export button shows
a dot while it doesn't.

## Stack

Tauri 2 + React + Vite + Tailwind (the suite stack). The probe lives in Rust
(`src-tauri/src/lib.rs`): blocking `tungstenite` (rustls) for the WebSocket and
`ureq` for the NIP-11 HTTP fetch, each bounded by explicit timeouts and run on
a blocking thread so relays probe concurrently.

## Develop

```sh
make deps     # npm install + cargo fetch
make dev      # tauri dev (hot reload)
make icons    # regenerate the bundle icon set from icon.svg
make build    # release binary
make install  # install binary + .desktop under ~/.local
make check    # typecheck + cargo check
```
