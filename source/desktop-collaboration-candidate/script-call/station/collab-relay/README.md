# Production Station collaboration relay

This is an in-memory rendezvous and encrypted mailbox for explicitly started
collaboration sessions. It does not serve the Production Station web app, read
project files, connect to the host's local API, or keep durable messages.
Deploy this component separately from the app. The host still owns the project
and decides what can be seen or changed. Connecting to a mailbox is not
approval to see any project data.

## Development and integration

From the checkout root, with Node.js 22 or newer:

```sh
node --test script-call/station/collab-relay/relay.test.cjs
STATION_RELAY_PORT=9785 node script-call/station/collab-relay/server.cjs
```

`client.cjs` is meant for the trusted Electron main process, not renderer code.
Use the same configured relay URL on Mac and Windows. Its API is:

- `await startHost({relayUrl})` returns a host connection. This is the first
  network operation; do not call it during app startup or when opening the
  sidebar panel.
- `await host.invite()` returns `{code, expiresAt, inviteId}`. The host can copy
  the code. The guest types or pastes it in the app, with optional grouping
  hyphens.
- `await joinHost({relayUrl, code})` accepts the code and returns the
  guest connection and starts an authenticated ephemeral key exchange. This is
  the other explicit network entry point. Both clients must poll before
  `guest.paired` becomes true and the guest can send an app message.
- An active host calls `await host.poll()` regularly; results are
  `[{peerId,inviteId,message}]`. A guest polls with `await guest.poll()`, receiving
  `[{message}]`. Process the previous result before polling again; the next
  poll acknowledges the previously returned mailbox cursor. Configure a
  1–2-second interval with no overlapping ticks and back off on network failures.
- `host.send(peerId, json)` and `guest.send(json)` enqueue authenticated JSON
  envelopes. A successful send is **not** a recipient acknowledgement. The
  guest first sends an encrypted join message. Only the app on the host,
  after explicit approval, can send a project snapshot or process proposals.
  Give data mutations idempotent application request IDs and handle receipts
  separately. One message can have at most 256 KiB of plaintext including
  its wrapper; chunk and validate large authorized artifacts, and respect
  backpressure instead of growing client memory indefinitely.
- Following a guest poll, `guest.hostPresent` is a relay availability hint
  (`null` before the first poll). Guest writes are paused at the relay after
  15 seconds without host traffic. Host and guest code must also mark the
  local view stale if requests fail, and should not report unsent proposals as
  submitted. A 404 means a session/invite/peer no longer exists; a 425 indicates
  the host is temporarily offline and a later retry may succeed.
- `await host.revoke(peerId)` clears the local peer keys immediately and asks
  the relay to disconnect it. `await host.end()` immediately clears all local
  keys and closes communication even if the final relay request fails. Guests
  use `await guest.end()` to leave. Keep End Session available during network
  failures. Stale relay state expires after two minutes without a host.
- Allow unencrypted HTTP only in explicit synthetic QA with
  `{relayUrl:'http://127.0.0.1:9785',allowInsecureLoopback:true}`. Never expose
  that override to release builds. In production, use a trusted HTTPS endpoint
  configured by the app or administrator; never extract a relay URL from an
  join code.

## Owner-controlled deployment

Use a dedicated endpoint under the owner's control with a trusted TLS
certificate and an HTTPS reverse proxy. The relay listens only on loopback and
does not initiate connections to devices. Mac and Windows clients open
outbound HTTPS, so the dorm or home network needs no local router changes.
For example, with Caddy and a directly internet-facing Caddy instance:

```caddy
relay.example.invalid {
    @station path /v1/*
    handle @station {
        reverse_proxy 127.0.0.1:9785 {
            header_up X-Real-IP {http.request.remote.host}
        }
    }
    handle {
        respond 404
    }
}
```

Replace the example host with the approved service hostname and configure the
same base URL on both platforms. Turn on
`STATION_RELAY_TRUST_LOCAL_PROXY=1` only if that local proxy overwrites
`X-Real-IP` and untrusted local users cannot reach the relay. Otherwise clients
behind that proxy share its IP rate limit. Do not log request bodies, headers,
invite identifiers or authentication values at the proxy. Add rate limits at the
edge, a resource limit on the service, a restrictive firewall, and a documented
metadata-retention policy. Plan for interruption if the process restarts; state
is not persisted. No endpoint is provisioned or implied by these instructions.

## Properties and limits

The relay sees IP and session metadata, ephemeral relay credential checks,
invitation lookup hashes, message sizes, routing and timing. The random 128-bit
invite authenticates each side's ephemeral X25519 public key. HKDF-SHA-256
derives application keys from the shared secret and binds both public keys,
room, peer and direction. Only pairing frames use invite-derived keys. App
payloads use the separate AES-256-GCM keys, so later disclosure of an invite
alone does not reveal recorded app messages. A stolen unused invite can still
be presented to the host for approval. Treat the invite as a private
credential and keep it out of logs and telemetry. Clients discard the ephemeral
private keys after pairing and suppress replayed application sequences. The
relay can still drop traffic or misreport availability. Both devices need a
build with the same pairing protocol. Earlier beta builds cannot pair.

The relay expires unredeemed invites after 10 minutes, rooms at 12 hours, and
silent hosts or peers after two minutes. Each room has at most five mailbox
peers and ten outstanding invitations. Queue sizes, per-IP and authorized
request rates, room memory and global aggregate memory are bounded. The service
needs its own deployment review and a real two-network HTTPS smoke test with
native Mac and Windows builds before public release. The local transport tests
do not establish campus connectivity.
