# Production Station for Mac

The standalone public build uses the Production Station icon, bundle identifier
and local profile. It does not touch Production Desk projects or feeds.

Build from `script-call/` using the pinned Electron installed for this checkout.
Set `STATION_NODE_HEADERS` to the pinned Node toolchain's `include/node`.
Place the verified Sparkle framework and redistributable Python runtime in
`../build/station-release-deps/` (see the corresponding license files).
Then run:

```sh
CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder \
  --config station/electron-builder-public.json --mac dir --arm64 --publish never
```

Developer ID sign the app and its bundled code with hardened runtime, submit
for Apple notarization, staple the returned ticket, and verify Gatekeeper before
archiving. Use the Production Station Sparkle Keychain account to sign the
final ZIP. Publish the ZIP before publishing its signed enclosure in the
standalone feed. Verify HTTPS download, hash, signature, and the Mac menu.
Keep updater installation gated on successfully flushing both project editors.
