# Product backlog

These are open questions. Verify current behavior and ownership before starting work.

## Operations

- Separate Docker manifest readers and supervisor tests from historical release
  evidence before removing the remaining execution controller bundle from the API
  image. Preserve local launchers, manifest compatibility and recording readers.
- Reduce [recording gaps under sustained traffic](recording-durability.md#when-execution-outpaces-recording).
  Prioritize retaining the run's identity and outcome when its replay cannot
  be saved. Keep memory bounded, completed replies independent of storage and
  [execution permits](workflow-publication.md#endpoint-responses-and-async-completion)
  held for active async work. Compare [continuous and paced requests](resource-sizing.md#compare-recorded-endpoint-runs-locally)
  on the smallest profile, including recovery after storage stalls. Reconcile
  every request ID after drain. Track missing history, unavailable replays,
  HTTP 429s, worker wait time, memory and response p95 separately.
- Measure external wait saturation before enabling the optional
  [active-run metric](runtime-autoscaling.md).
- Check whether existing installations still need the optional Helm
  `appSettings.legacyImport.existingClaimName` mount before retiring it.
  Managed settings initialization does not import domains from that mount. Use the
  [offline import procedure](vm-to-managed-migration.md) for data transfers.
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
