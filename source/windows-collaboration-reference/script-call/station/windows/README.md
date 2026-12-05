# Production Station for Windows

The Windows 11 x64 package uses the Production Station planning and call-sheet
workspace. The per-user installer includes the Python planning engine, PDF
reader and Chromium runtime. It uses `%APPDATA%\Production Station` and its
own installer identity. The QA installer and profile use **Production Station
QA**. Production Desk and Script Call have separate profiles and update
channels. Windows email opens a reviewed unsent `.eml` with attached PDF or
PNG pages. The mail client controls whether an unsent message opens in compose
or read-only mode.

## Build

Run from the checkout with Python 3.9 or newer, Node 24 and npm. For Windows,
use PowerShell and set build options through `$env:` as needed.

```powershell
python script-call/station/windows/prepare.py
cd script-call
npm ci --no-audit --no-fund
npx --no-install electron-builder --config station/windows/electron-builder.cjs --win nsis --x64 --publish never
```

`prepare.py` fetches and verifies the pinned CPython embed distribution,
pypdf wheel and PDF.js assets. It preserves the included licenses. Both packages use the original red SP on
white artwork. The Windows ICO contains 16, 24, 32, 48, 64, 128 and 256 px sizes. The default build is a local
unsigned candidate. Use `STATION_WIN_BUILD_KIND=qa` for disposable native
installation tests. `STATION_WIN_VERSION` and `STATION_WIN_OUTPUT` allow a
second version in a distinct output directory. Both default and QA
builds report that public updates are disabled.

Use `STATION_WIN_BUILD_KIND=metadata-release` for the unsigned production
installer with automatic GitHub checks and the pinned production Ed25519 key.
Use `metadata-qa` with a separate `STATION_WIN_UPDATE_PUBLIC_KEY` for an
isolated QA feed.

For Authenticode-signed Windows builds, set `STATION_WIN_BUILD_KIND=release`
or `signed-qa` on Windows and configure the approved Windows code-signing
credentials for electron-builder. Set `STATION_WIN_PUBLISHER` to the full,
exact subject returned by `(Get-AuthenticodeSignature <installer>).SignerCertificate.Subject`.
Set `STATION_WIN_UPDATE_PUBLIC_KEY` to the dedicated Ed25519 public PEM.
Use distinct keys for the production and QA feeds. Keep the private keys
outside the checkout and packaging directories.

## Native acceptance

Run `verify-installed.ps1` with the absolute paths to the QA and QA upgrade
installers. Use a disposable Windows user and stage dependencies before
offline QA. The runner installs into an isolated directory, checks the
installed app, applies the upgrade over it, reopens the same synthetic
profile and checks the archived PDF hash. The `-Full` switch runs the prior
packaged workflow suite. Use a Windows user with an assigned mail client to
verify the optional `STATION_TEST_MAIL=1` handoff, with an `example.invalid`
Bcc and attachments inspected before discarding the draft.

The cross-platform regression writes screenshots and a `summary.json` with
A4 page sizes, positioned text and link annotations. Compare these with the
Mac run at the same content size. Optional Reross and screenplay fonts are
discovered locally. Compare typography with matching fonts where licensed and
record the fallback already present on each system. Run the address and NWS
tests independently when online.

## Windows update assets

The public installer is
`Production-Station-Windows-<version>-x64-Setup.exe` under `windows-v<version>`.
Its signed metadata is
`production-station-windows-stable-x64.json` under the separate
`windows-stable` tag in `OfficialSquidProductions/production-station`.
The QA paths use `windows-qa` for the channel and version tag prefix.
The updater verifies the Ed25519 envelope, the exact artifact identity and
trust policy, length and SHA-256. A signed release history rejects older
versions, stale manifest revisions, and changes to the installer for the
same version. The Authenticode mode also requires the pinned publisher.
Windows applies its usual application-control policies to the downloaded
installer through the shell, with the Internet-zone mark preserved. The
shell receives the Production Station window as the owner for confirmation.
If Windows declines the launch, the running app restores the workspace view
and reports whether Windows canceled or blocked the installer.

The production signing helper stores the dedicated Windows private key in
macOS Keychain. Its `init` and `public` operations output the public PEM.
The production manifest generator uses the helper to sign the manifest, and
only the signature leaves the helper. Use the existing keychain item
`org.squidproductions.productionstation.windows.release-signing` before
building a public candidate. Never reuse the Mac signing key.

From `script-call`, with `STATION_WIN_KEYCHAIN_HELPER` set to the absolute
path to the compiled helper, stage a production manifest locally:

```sh
node station/windows/manifest.cjs windows-stable <version> <installer.exe> <release-notes.txt> <output-directory>
```

For an Authenticode build, run the same command on Windows with
`STATION_WIN_TRUST_MODE=authenticode`, the pinned publisher and public key,
and `STATION_WIN_UPDATE_KEY_FILE` pointing to a protected signing key.

After native validation and publication approval, create the versioned
Windows release with the verified installer and its SHA-256. Keep the Mac
release marked latest. Confirm the immutable download path and digest from
GitHub before publishing the manifest at the Windows channel tag. The
manifest lasts 30 days and needs renewal while that release remains current.
Verify automatic discovery, download, backup, and restart on a Windows test
profile using the live public feed before exposing the website download.
