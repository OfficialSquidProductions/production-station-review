# Shared project sync

The host is authoritative for the shared project. A guest receives the existing collaboration projection only after device approval. The projection includes the supported workspace fields and explicitly shared attachments. It excludes contacts, raw project storage, paths, issued PDFs, credentials, presence, and editable lock state.

The guest keeps a separate read-only copy in its Production Station profile. Production Station opens that copy with the operating system's protected storage. A failed or interrupted catch-up leaves the previous complete revision and its last-sync time available. Production Station advances both only after the new projection and all requested automatic attachments have been verified and committed together.

On an authorized rejoin, the guest identifies its saved revision after host approval. A retained base receives a delta. A missing base receives a fresh projection. Attached contents are compared by SHA-256 and length, so a modified map needs new bytes even when its name is unchanged, and a renamed script can reuse its existing verified bytes.

The file manifest has opaque file IDs. It never carries host filesystem paths. The host approves each file explicitly, and the guest keeps verified contents within its own protected profile. The automatic transfer budget is 1 MiB per attachment and 2 MiB per catch-up. A larger selection can appear as available from the host without starting an automatic transfer.

Shared Files displays the host’s original labels. The protected cache selects an attachment by file ID and stores its verified bytes by content hash. **Save File Copy** uses a Windows-compatible suggested name and adds a number if Downloads already has an equivalent name. The save checks the chosen folder for case and Unicode spelling collisions and creates a new file exclusively. If the selected name is taken, choose another name. The saved shared copy and host files are unaffected by an export.

The guest can read the last committed copy offline and remove it from its local profile. Revocation ends future access. A host cannot remotely erase a copy the guest already received. Offline guest suggestions remain disabled.

## Implementation checkpoint

The revision planner, bounded chunk transfer, and atomic protected cache have focused Node tests. Both role-direction fixture cases exercise the same request and chunk handling with a replaced map and a script rename. The measured attachment bytes are the new map length and zero for the unchanged script. The fixtures verify readback after reopening and check that an interrupted transfer or canceled commit preserves the previous saved revision and sync time.

A protected signing identity binds each shared project and scenario to a fresh challenge on the approved connection. Local fixtures check that the scope remains stable across connections and profile reopen, and verify listing and removal of copies independently of original files. A loopback Worker test sends the scope proof, revision, and a chunked attachment through an encrypted guest stream while checking that a second admitted guest sees none of that exchange.

The separate native QA branch uses the retained four-guest Mac QA application code. Its protocol is enabled only in the disposable `0.2.6-project-sync.1` package on a loopback relay. It uses the normal Host/Join sidebar, an explicit file picker, saved-copy browsing and removal, and the committed revision time. The fixture tests substitute the picker’s selected path, validate no project data before host approval, and check offline read-only behavior.

The packaged macOS test exercises real protected storage in two clean profiles, leaves and reopens the saved copy after a restart, interrupts a catch-up after encryption and before its commit, then rejoins and opens both saved files. The loopback session harness counts attachment requests and checks that only the same-name replacement map transfers. Additional release gates include Windows native QA, a paired Mac/Windows test in both directions, compatibility with the live relay's room-wide byte and frame limits, and a final check of how Lined Script previews behave offline.
