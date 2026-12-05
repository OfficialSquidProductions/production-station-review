# Production Station 0.2.4

Production Station is a local Apple silicon Mac test. The installed bundle is
`~/Applications/Production Station.app` and its bundle ID is
`org.squidproductions.productionstation.local`. The app opens Main breakdown in the saved active production. The installed profile lives in
`~/Library/Application Support/Production Station`. The signed QA bundle uses
the separate `org.squidproductions.productionstation.qa` identifier and
`Production Station QA 0.2.4` profile.

## Workflow

- Edit the production heading in place. Press Return or leave the field to save.
  Use Escape to cancel the text edit. The saved title appears in the picker,
  Call Sheet drafts, and exported planning and Scenic projects.
- Import a screenplay or a `.productiondesk` file in Main breakdown. Screenplay
  imports accept searchable PDF, native Fade In `.fadein`, Fountain, FDX, and
  plain text. Native Fade In imports retain screenplay text and scene structure.
  Use a PDF for original page layout and lining.
- One Scene shows the selected scene from the original PDF when its text
  matches the saved scene. This preserves dialogue indents, action margins,
  and continuations across page breaks. Edited or unmatched scenes display a
  formatted transcript. Turn it off for fixed PDF pages, or select Continuous
  Scroll to read the whole original PDF.
  Select text and use the plus button for the category on the Breakdown
  sheet. A typed value in that category takes priority. Original PDF selections
  tag the scene selected in the scene picker. The Script and Breakdown sheet
  fill the available window height and scroll independently.
- Use the Unscheduled search to find strips by scene number or wording. The
  list displays scenes in number order. Drag strips into a shooting day to set
  their shooting order. Click a day’s date to type or pick a new date.
- Open **Shooting Days** from the sidebar or the stripboard. Calendars start on
  Sunday. Drop a day card on a date or a scene card on another shooting day
  to move it without a confirmation dialog. Use Undo to reverse the move.
  The calendar rejects occupied dates and days off and flags availability
  conflicts without blocking the drop. The day menu and scene button offer
  keyboard-accessible destination pickers. Calendar settings that change
  working days recalculate dates in stripboard order. The day IDs survive
  that recalculation.
- In **Shot list**, select a scene or a shoot day in the current schedule.
  Shot times and day filters follow the linked scene in that schedule. Enter a
  suffix or a full shot number that matches the selected scene. On open, older
  full numbers with a unique, unoccupied scene match are repaired while
  preserving linked coverage and shot metadata.
- Open **Daily Sheet** from a calendar day. Scenes, cast assignments and
  scene-linked shoot locations are drawn from planning. In **Production Info**,
  add performer names, crew, addresses and logistics. Use **Daily Sheet** for
  calls, weather and day-specific notes, and **Template & Layout** for presets.
  The print preview updates as edits save and shows every page of the draft PDF.
  Edit the call-sheet company in Production Info, separately from the
  production title. Call Sheet settings controls the clock display in the
  active schedule’s editors, Shot List and draft PDFs. Automatic lunch is
  omitted when estimated wrap is less than six elapsed hours after crew call.
  Enter channel assignments in the Production Info Walkie Channels grid.
  Populated assignments and saved channel notes appear in inheriting drafts.
  In Cast calls, a blank Lose at uses estimated wrap when availability covers it,
  or the end of the actor’s continuous available window after their call. With
  all-day availability and no wrap, it stays blank. A manual entry overrides it;
  clearing that entry restores automatic timing.
- In **Daily Sheet → Schedule**, use **Add scene** to search the production and
  place a scene on the selected stripboard day. Moving an already scheduled
  scene requires confirmation. **AD / call-sheet notes** print in that scene's
  Notes cell and follow its strip when it moves. Breakdown instructions appear
  in the department grid.
- **Template & Layout** offers G-Casper-style, Original Narrative, and saved
  custom templates. Drafts using Compact Crew or Commercial / Documentary
  show Original Narrative and retain their existing layout and contents.
- In **Daily Sheet → Notes & advanced**, department instructions follow the
  scenes scheduled for the selected shooting day. Edit, rename, remove, or
  reset a row independently. **Only display departments from Breakdown**
  hides the other rows while retaining their edits. Earlier instruction text
  remains available in **Earlier saved instructions**. Edit global walkie
  assignments in **Production Info**. Saved daily walkie overrides still print.
- In 12-hour mode, enter clock times such as `8am`, `2pm` or `2:30pm`.
  Press Return or Tab to save and format the entry. Escape restores the last
  valid value. The Daily Sheet preview refreshes after a time is committed.
- In **Production Info → Locations**, paste a Google Maps link for shooting,
  parking, basecamp or hospital. A numbered address in the link or available
  from the selected place fills the corresponding empty address. Use **Resolve
  address** to try the same link again or check an existing link. Review the
  suggested result and choose **Replace address** to change an existing entry.
  Google may leave the address unavailable for pins or unsupported links.
- Daily Sheet PDFs, including **Email Call Sheet → PDF**, link the shooting
  location, parking, basecamp and hospital addresses to Google Maps. New PDFs
  use each saved Maps link or search for the address. Earlier issued PDFs keep
  their original contents.
- Opening a Daily Sheet draft requests the National Weather Service forecast
  when its shooting location has saved coordinates, a time zone, and a date
  in the approximately seven-day forecast window. **Weather & sun** has
  retry and manual controls. Local sunrise, sunset, and civil twilight use
  those coordinates offline. Address-only locations need coordinates before
  forecasts or solar calculations are available.
  The summary uses the selected local date’s daytime forecast and the night
  beginning that evening. The low stays blank when that evening has no
  forecast. Daily Sheet prints sub-one page scene lengths and totals as
  fractions such as `1/8`.
- Open **Cast availability** or **Crew availability** from Production Info.
  The chart shows Sunday through Saturday, highlights shooting dates in green,
  and accepts date jumps in MM/DD/YYYY. Use Undo availability or Command-Z
  to undo committed edits within the active chart.
- In **Production Info → Cast**, cards show the character followed by the
  performer name when both are available. Search by character, performer, or
  cast ID. Search **Crew** by name, role, or department, **Locations** by name
  or address, and **Scenes** by scene number, heading, synopsis, day/night
  or location. Use Clear or Escape in the search field to show the full list.
- **Review & issue** stores a numbered snapshot and PDF. A relevant planning
  change reopens the day as a draft. Use **Issued revisions** to view or export
  the original earlier PDF.
- Planning exports use `.productiondesk`. Use **Scenic production (.scenic)**
  to create a Scenic project with the production title, scenes, and planned
  shots. Shot-list CSV uses the existing Scenic shot-import workflow.
  Script Call exports its standalone `.callsheet` archive. Combined planning
  and call-sheet archive restore is deferred in this build.

## Pinned inputs

| Component | Version and provenance |
| --- | --- |
| Production Desk for Mac | 1.5.21 build 53, tag `macos-1.5.21-build-53`, commit `9a7b4115835b78e210dce606508161ceaa6d0842` in `OfficialSquidProductions/production-desk-updates`. `desk/` contains the Mac archive’s planning runtime and web assets. |
| Published Mac archive | `Production-Desk-1.5.21-53.zip`. Verified SHA-256 `50529e89af6e25f2fc4802104c68b7f8764b9b82e1a33506c06c3758911d705b`. |
| Script Call | 0.3.25, tag `v0.3.25`, commit `8ebe27f238c74f3abf36135c9100a873622b94fd`. Selected runtime and test sources are under `script-call/`. |
| Build | Node 24.13.0, npm 11.6.2, Electron 44.9.1, electron-builder 26.15.3, Playwright 1.62.1. The planning runtime invokes the Mac’s `/usr/bin/python3`; verification used Python 3.9.6. |

The installed bundle has a local ad hoc signature. Update integration is
disabled. Both original apps and their profiles were left intact.

## Build on this Mac

From this folder, with the workspace Node toolchain installed:

```sh
export PATH="$PWD/.toolchain/node-v24.13.0-darwin-arm64/bin:$PATH"
cd script-call
npm ci --no-audit --no-fund
CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder \
  --config station/electron-builder.json --mac dir --arm64 --publish never
codesign --force --deep --sign - '../build/local/mac-arm64/Production Station.app'
codesign --verify --deep --strict '../build/local/mac-arm64/Production Station.app'
```

Use `station/electron-builder-qa.json` to build the QA bundle and substitute
`../build/qa/mac-arm64/Production Station.app` for the signing commands. From
`script-call/`, run `node station/verify-bundle.cjs` against the QA bundle.
Run `node station/verify-schedule-placement.cjs` for the focused Daily Sheet
and layout preset checks. The optional `STATION_TEST_MAIL=1` flag hands the
fictional message to Apple Mail.

## Verification

- [Packaged scene placement and AD notes checks](evidence/0.2.4/schedule-placement.log)
  cover two-way stripboard sync, draft preview and email attachments, issued
  PDF preservation, and draft preset recall.
- [Packaged department instructions checks](evidence/0.2.3/department-instructions.log)
  cover linked breakdown notes, date scoping, legacy fields, row controls,
  long notes, printed walkies, D/N wrapping, and archived PDF attachments.

- [Packaged Locations and Scenes search checks](evidence/0.2.2/register-search.log)
  cover matching, independent search state, collapsed and open cards, edits,
  add and restore, and preservation of linked scene and schedule records.

- [Packaged roster checks](evidence/0.2.1/roster-search.log) cover character-first
  headings, search and keyboard focus, roster scrolling, availability, add and
  restore, and the Daily Sheet's original cast presentation.
- [Packaged weather and PDF checks](evidence/0.2.1/daily-links-weather.log)
  cover shoot-local forecast boundaries, old cache invalidation, missing
  weather periods, printable icon sizing, page eighths and immutable revisions.

- [Packaged PDF links and weather checks](evidence/0.2.0/daily-links-weather.log)
  cover all four layouts, Email Call Sheet PDF attachments, preserved issued
  bytes, a live NWS lookup at a public venue, and synthetic offline and
  delayed-response cases. [Local tests](evidence/0.2.0/local-suite.log).

- [Packaged address lookup checks](evidence/0.1.9/maps-address.log) cover
  independent location roles, same-link retry and replacement, preserving
  addresses on failed retries, stale requests, and preview after reopening.
  [Native paste checks](evidence/0.1.9/native-paste.log) verified all four
  address fields filled while the link field still had focus.

- [Packaged time entry checks](evidence/0.1.8/time-entry.log) cover all Overview
  times, shared editor fields, midnight and noon, invalid edits, persistence,
  24-hour behavior, and agreement between preview and exported PDF.
- [Packaged Maps address checks](evidence/0.1.8/maps-address.log) cover a live
  selected-place short link, explicit address URLs, manual values, delayed
  responses, and the saved address in the Daily Sheet preview after reopening.

- [Packaged shot association checks](evidence/0.1.7/shot-associations.log)
  cover shared PDF pages, exact numbered and suffixed scene links, preserving
  legacy and custom labels, scene and day filters, schedule variants, moving
  scenes, renumbering, linked lines, and CSV, Scenic and lined PDF exports.
  [Local tests](evidence/0.1.7/local-suite.log) cover ambiguous legacy links,
  occupied numbers, and several day memberships.

- [Packaged availability and stripboard checks](evidence/0.1.6/availability.log)
  cover seven-day views across New Year, typed and calendar date jumps,
  backdrop and nested editor behavior, chart and text undo and redo, filming
  dates after a stripboard move, natural scene ordering, search, and real drag
  and drop.
- [Packaged Production Info checks](evidence/0.1.6/production-info.log)
  cover grouped clock fields, walkie channel editing, legacy content, daily
  overrides, preview and export, reopening, and preserved issued PDF bytes.
- [Packaged workflow regression](evidence/0.1.6/bundle-regression.log).

- [Packaged Production Info checks](evidence/0.1.5/production-info.log)
  cover Company through export and reopening, the responsive time row,
  12-hour and 24-hour editors, omitted short-day lunch, exact-six-hour and
  overnight estimates, manual lunch, live preview/PDF agreement, and preserved
  issued PDF bytes. [Local tests](evidence/0.1.5/local-suite.log) include DST
  boundaries and clock format round trips.

- [Packaged One Scene checks](evidence/0.1.4/format.log) compare original PDF
  cue, dialogue, parenthetical, action and montage positions with Full Page.
  They also cover cross-page crops, live tagging, manual edits, and typed
  roles from Final Draft and native Fade In. [Unit tests](evidence/0.1.4/unit.log)
  cover identical scene matching and safety fallbacks.

- [Packaged breakdown checks](evidence/0.1.3/selection.log) cover pointer
  selection and category buttons in One Scene, Page, and Continuous Scroll,
  including the original PDF text layer. They also cover manual and keyboard
  entry, navigation, stale selection, and pane sizing at two Mac window sizes.
  [Earlier workflow regression](evidence/0.1.3/regression.log) repeats the
  planning and screenplay import checks in the same signed bundle.

- [Packaged 0.1.2 verification](evidence/0.1.2/bundle-regression.log) covers
  the Sunday date picker and month grid, cross-year keyboard navigation,
  backdrop dismissal, day and scene drags, availability with person and time,
  and reverse stripboard sync. It also records live multi-page PDF agreement,
  caret and scroll retention, reopen, and unchanged issued PDF hashes.
- [Earlier UI regression checks](evidence/0.1.2/prior-ui-regression.log) cover
  titles, breakdown, lining, planning, and Scenic import on this build.
  [Local tests](evidence/0.1.2/local-suite.log) record 195 passes.
- Gemini reviewed scoped source and synthetic behavior. The sanitized review
  evidence is under evidence/0.1.2.

- `evidence/0.1.1/changes.log` covers the 0.1.1 packaged app, including title
  saves, the light and dark palette, fixed and extracted PDF modes, shared
  scheduling, the Lined Script inspector and widths, and all screenplay
  formats exercised with synthetic fixtures.
- The Scenic test ran the unmodified Scenic 1.4.34 build 38
  `parse`, `prepareImport`, `serialize`, and shot CSV importer against
  files generated by Production Station. The test did not operate Scenic’s
  native window or profile.
- `evidence/0.1.1/regression.log` covers packaged planning and call-sheet
  workflows, date propagation, and the immutable earlier PDF after a title
  change. `evidence/0.1.1/unit.log` records 46 passing tests.
- The Fade In import follows the [official Open Screenplay Format SDK](https://github.com/OpenScreenplayFormat/osf-sdk).
  The private PDF compatibility check used PDFKit on the existing attachment
  locally and compared scene counts and its checksum.
- Gemini reviewed a sanitized design packet and code snippets. Evidence is
  under `evidence/0.1.1/`.
- Earlier 0.1.0 evidence follows.

- `evidence/bundled-verification.txt` records the run through the signed QA
  bundle. It includes script import and editing, shot creation, drawing a
  lined-script mark, report and annotated PDF outputs, cast availability,
  the planning export/import round trip, and the call-sheet archive export.
  It also includes draft and preset persistence after reopening and the
  unchanged R1 PDF hash after the date move and R2 issue.
- `evidence/unit-tests.txt` records 46 passing tests, including day identity,
  linked-field ownership, and revision draft behavior.
- The signed installed bundle was launched with macOS LaunchServices. The
  Main breakdown start screen and both sidebar sections were observed.
- Email review showed the fictional Bcc address and the issued attachment.
  The handoff opened Apple Mail, but the editable compose draft was not
  verified. No email was sent. Live weather and Google Maps were outside
  the synthetic verification.
- Sanitized Gemini architecture, implementation, and transport reviews are
  in `evidence/gemini-architecture.md`, `evidence/gemini-code-schedule.md`,
  and `evidence/gemini-followup.md`.

## Source licensing

Squid Productions' original application code uses the existing MIT notices
in [Production Desk](desk/LICENSE) and [Script Call](script-call/LICENSE).
The macOS PDF text helper source is in [desk/tools/extract_pdf.swift](desk/tools/extract_pdf.swift)
and retains the Production Desk MIT license. The old Script Call build
tools restored for compatibility retain the Script Call MIT license.

Dependencies and fonts retain their own licenses. See the
[Production Desk notices](desk/THIRD_PARTY_NOTICES.md) and the
[Script Call notices](script-call/THIRD_PARTY_NOTICES.md). Squid Productions
names, logos and icons are branding. The code license grants no trademark
rights.
