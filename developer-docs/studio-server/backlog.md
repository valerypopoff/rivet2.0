# Product backlog

These are open questions. Verify current behavior and ownership before starting work.

## Operations

- Add [production execution smoke](release.md#production-execution-smoke)
  with one dedicated, permanently published echo workflow.
- Separate Docker manifest readers and supervisor tests from historical release
  evidence before removing the remaining execution controller bundle from the API
  image. Preserve local launchers, manifest compatibility and recording readers.
- Verify that `RIVET_RECORDINGS_MAX_PENDING_WRITES` bounds work per replica
  under load. Measure external wait saturation before enabling the optional
  [active-run metric](runtime-autoscaling.md).
- Check remaining gaps in transferring settings, libraries, recordings and
  evaluation history across installations using the [migration guide](vm-to-managed-migration.md).

## Workflow authoring and execution

- Evaluate independent captured releases and revision history for each web app.
  Protect live Saved latest dependencies across changes to referenced projects.
- Warn before deleting a runtime library used by a published workflow.
- Explore authenticated calls between internal workflows without hand-written
  routing and payload boilerplate. For per-request webhook functions, define
  destination restrictions, encoding and failure behavior before exposing URLs.
- Revisit HTTP callback capacity where callers and callees can consume each
  other's available workers. Keep admission bounded and distinguish upstream
  overload, transport failure and application errors in diagnostics.
- Review the deferred execution-error policy across editor, API and recordings.
  Preserve error identity, redaction and cancellation semantics.
- Check evaluation persistence under interruption, recovery of in-progress
  evaluations and the cost of transmitting full progress snapshots. Compare
  desktop persistence separately from [hosted storage](../EVALUATIONS.md).
