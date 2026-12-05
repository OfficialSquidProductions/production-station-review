# Production Station collaboration QA

The collaboration pilot uses a separate app ID, profile and build output. Use
fictional productions for this QA. The pilot has no updater feed. The Mac
build uses the local Python 3 runtime used by the existing local QA build.

## Mac

From `script-call/`, with the pinned Node and Electron toolchain:

```sh
CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder \
  --config station/electron-builder-collaboration.cjs --mac dir --arm64 --publish never
codesign --force --deep --sign - \
  '../build/collaboration-qa/mac-arm64/Production Station Collaboration QA.app'
```

The bundle is for private QA. It carries an ad hoc signature and does not have
a Developer ID or notarization ticket. Its profile name starts with
`Production Station Collaboration QA`.

From the checkout root, run the native Electron smoke against the source or set
`STATION_COLLAB_QA_BINARY` to the binary inside the packaged QA app. The test
launches separate synthetic profiles and an ephemeral relay on numeric loopback.

```sh
node --test script-call/station/collab-state.test.cjs script-call/station/collab-relay/relay.test.cjs
node script-call/station/verify-collaboration.cjs
```

For a manual pilot, set `STATION_COLLAB_RELAY_URL` before launch on each
participant's device. For manual same-Mac development only, run the relay on
numeric loopback and set `STATION_COLLAB_LOOPBACK=1` in each QA app's
environment. Use a different `STATION_QA_SEAT` for each QA profile on one
machine. The host starts the session and copies the code. The guest types
or pastes it in Host/Join Session and requests access. The host approves the
device. Both apps use their configured relay address.

## Windows

On the isolated Windows collaboration branch, build with
`STATION_WIN_BUILD_KIND=collaboration-qa` and `--publish never`. The QA
installer and profile are separate from both the normal installed app
and the existing Windows QA channel. The Windows artifact needs native
verification on a disposable Windows account before distribution.

## Pilot limits and release checks

- A host assigns one or more workspaces and chooses contributor or reviewer.
  The guest panel receives approved field projections. Lined script shares
  page text, normalized coverage coordinates and the active screenplay PDF
  up to 2 MB. The app verifies the transferred PDF digest and keeps the
  received bytes in memory. Guests draw coverage with the existing Lined
  Script tool. The host can review, apply or dismiss in place. Contact
  records, database files and issued documents stay on the host. Guests
  can still copy what they see.
- Use synthetic data until an owner-approved HTTPS relay has an admission,
  retention, capacity and operational review and the native apps pass relay
  tests on unrelated networks. The in-memory loopback relay is for development.
- Invites authenticate a fresh X25519 key exchange. App messages use separate
  session keys, which protect recorded traffic after later disclosure of an
  invite alone. Share codes privately and keep them out of logs and release
  evidence. Both devices need a build using the same pairing protocol.
- Ending retires host credentials locally even during a relay outage. When
  the relay cannot receive the termination, it blocks new joins and writes
  after the host-presence window (15 seconds) and expires an idle room after
  two minutes. Existing guests can still see previously received values until
  they leave or the session closes on their device.
- Planning saves include a private decision receipt in the same atomic
  workspace replacement. Daily Sheet saves include the receipt in the same
  SQLite transaction. On restart the host reconstructs any missing history
  from these receipts. Private receipts stay out of workspace API responses
  and portable exports. Existing history files are read without modifying
  the originals.
