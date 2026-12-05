# Production Station private source review

Four disconnected source trees for a read-only code audit. Each starts at the recorded Git commit. Station-owned source is included as complete files. Paths and configuration values altered for privacy or offline review are recorded separately. This tree has no Git history, runnable deployment workflow, or default build target at its root.

| Directory | Source commit | Included source files |
|---|---|---:|
| `source/macos-026-reference/` | `ed40e78115764eedb3a098b2cd3d6d901de69859` | 232 |
| `source/windows-026-reference/` | `7f37df45dc081c7fce37bef7d9f1e108637b3f27` | 240 |
| `source/desktop-collaboration-candidate/` | `32011fe88a994ab26cd6233dba3fa4020844ac60` | 313 |
| `source/windows-collaboration-reference/` | `c5973966d0afccac08599566666c5aae10945e5b` | 291 |

- **Mac retail reference.** The retained source for the 0.2.6 candidate, including the Electron and Sparkle updater paths, macOS signing and packaging source, entitlements, renderer, shared Desk runtime and tests.
- **Windows retail reference.** Its separate 0.2.6 source line with NSIS packaging, the authenticated manifest and Windows updater, and native smoke test source.
- **Current desktop collaboration candidate.** Its own full source tree tracks incremental shared-project sync, field locks and auto-approval, Breakdown note review, offline Lined Script recovery, ordinary save revision checks and portable Save File Copy. Key commits are 5298f36, 44167e4, 94bf70d, 5208b6f and 32011fe. Review the desktop entry point in script-call/desktop/main.cjs, transaction paths in desk/server.py and script-call/station/desk-runtime.cjs, and collaboration and synchronization modules in script-call/station.
- **Windows collaboration reference.** The divergent Windows runtime and packaging line as captured at c597396. It includes the two-peer Cloudflare reference and Windows packaging and updater source. It precedes this desktop candidate's project sync and recovery fixes. The captured Worker source also appears under the candidate's script-call/station/collab-cloudflare/worker. Its Wrangler configuration is readable review text. The Node fixture tests and local/native harness source are included where tracked.

## Provenance and limits

The listed commits establish tracked source identity. The exact public 0.2.6 executables, release-feed payloads, signing keys, and deployed Cloudflare Worker versions were outside this export. A previously retained redacted hosted Worker packet was reviewed separately. Its later enrollment, one-room and capacity configurations, assembled QA Worker bundles, and test evidence are outside this tracked snapshot because they could not be tied to one of these Git revisions. The staged recovery packages used 94bf70d and 5208b6f plus a separately applied Windows QA startup shim. The underlying Windows runtime reference is included. There is no assertion that 32011fe is built into those packages or that the Windows branch is merged into the desktop candidate.

`MANIFEST.tsv` identifies each member's SHA-256, size and source origin. `REDACTIONS.tsv` records changed value classes, `INERT-FILES.tsv` maps files stored as review text, and `EXCLUSIONS.tsv` counts withheld tracked paths by category and source tree. The archive omits packaged dependencies and redistributables, trademarks and artwork assets, PDF renderer distribution payloads, opaque project fixtures and named synthetic projects, purchaser/workstation data, live service identifiers, real invites, logs, private notes, account data, private inputs and signing material. Dependency and installer manifests, lockfiles, and existing MIT and applicable third-party notices remain available. The retained lockfiles and test source can refer to omitted files. Several inputs have deliberately inactive review values. This is a source-review snapshot. No program was launched and no test, install, release or deployment was run during assembly.

## Review focus

1. Inspect admission, field locks, approvals, the offline boundary, and which project data is projected.
2. Compare file delta verification, cancellation, atomic cache commits and portable exports.
3. Compare macOS and Windows release trust chains, update selection, and safe failure behavior.
4. Identify which conclusions follow from the tracked trees and which need separate packaged, hosted or cross-platform evidence.

## Archived relay review supplement

The separate [archived relay packet](archived-relay-review/readme.txt) contains the already-redacted Worker and client snapshots, inert Wrangler configurations, and sanitized QA timeline. Its [manifest](archived-relay-review/manifest.txt) describes the retained evidence. The [optional presence patch](archived-relay-review/optional-presence-offline-only.patch.txt) is an isolated QA-only change that passed five offline fixture checks; it has not been deployed. These files are material for review, not a verified mirror of the live Worker or a combined release candidate.

The repository copy also masks signed-download query values in the two updater fixtures.
