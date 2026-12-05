REDACTED SOURCE BUNDLE — OFFLINE REVIEW ONLY

Purpose
  Review room routing, WebSocket lifecycle, renewal, protocol and accounting.
  These are retained source snapshots and passive sanitized reports.
  Current deployed production code, public routes, storage, and live flags are unknown.
  No Cloudflare query, application launch, new test, telemetry retrieval or production edit was used.

What is in this archive
  reviewed-qa/ contains two archived Worker build snapshots used for scoped QA review:
  the two-role gated QA build and the seven-seat role/room-gated QA build.
  Both are redacted review copies, not byte-identical build artifacts.
  Their initial bytes matched the previously reviewed artifact pins before redaction.

  worker-reference/ contains the retained readable underlying implementation:
  Worker/DO room router, WebSocket relay, production-policy candidate, parked entrypoint,
  active leases, install enrollment, request quotas and archived QA wrapper.
  The production-policy module is source evidence only, not a claim that this module was deployed.
  The archived production-config candidate itself selects the parked closure entrypoint.
  The reference source and built bundles are separate retained representations; do not infer exact build equivalence or present live state from the references.

  client-reference/ includes the WebSocket and renewal paths, frame/payload bounds,
  proof format, presence scheduling and a redacted origin definition.
  Dependencies outside the feature scope are omitted. Imports and member names use review aliases.

  config/ holds the structural content of the actual retained Wrangler configurations.
  Account, route/host, migration labels, resource names and secret or identity configuration
  values were removed or replaced. Safe flags and configured quotas are retained where present.
  There was no separate dedicated seven-seat Wrangler file in the reviewed material.
  The seven-seat compiled source and its two-room/role gating are included; per-run identity
  maps, signed timestamps, credentials, deployed version/state, and provider controls are excluded.

  evidence/ holds a separate relative-time report from passive completed Mac QA summaries.
  It distinguishes a reported 1008, a deliberately destroyed local TCP socket with no
  observed close frame, and a pre-arm failure with no socket. Missing counters are explicit.

How to interpret redactions
  Domains use a reserved invalid hostname. Redacted names replace deployment targets and absolute URLs.
  Placeholder identifiers are structural, while operation paths and protocol code stay readable.
  Protocol sizes, time intervals, quota comparisons and the order of security checks are preserved.
  Environment variable names that describe secret inputs are retained as symbols; values are absent.
  No production documents, project filenames, protected install data, raw logs, invitation
  strings or deployment receipts are included. Every archive member is plain UTF-8 review text.
