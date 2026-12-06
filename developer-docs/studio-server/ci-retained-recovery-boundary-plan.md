# Diagnose the post-idle recovery boundary

Main Build Images [47690757152](https://github.com/valerypopoff/rivet2.0/actions/runs/47690757152),
source `2b28b2165`, failed on December 6, 2026. It is not an approved release.
Continue the six-phase [release plan](ci-scheduler-isolation-plan.md) at phase 4;
staging recovery and production remain blocked on authoritative qualification.

## Confirmed evidence

- Develop Build `47688549383` and Verify Studio Server `47688549336` passed all
  40 jobs. Main Build `47690630374` passed all 17 jobs. PR #341's merged file
  tree exactly matches the tested develop tree.
- Main image builds, scans, candidate smoke, ordinary server verification and
  both lease-loss/lost-acknowledgement HA scenarios passed. The repaired real
  scheduler passed all six cases and removed its owned synthetic resources.
- The published actor passed the guarded upgrade and caller handoff, browser
  workflow, fixture settlement and return to idle. Its first failed phase was
  `verify-interrupted-maintenance`, after 7.8 seconds in that phase.
- The public diagnostic names a command failure and classifies it as a deadline.
  That classification also scans command arguments, including serialized code
  containing timeout words. The underlying failed operation is not established.
  This is not evidence that an observation deadline should be increased.
- The original actor reports accepted work settled. The independently downloaded
  artifact `16005739551`, SHA-256
  `c8ed3605d6862dade332490b47e0502bb1b83dda39a21f497ea46f50d0853345`,
  agrees with its original actor/cluster identities and records all four Kind
  containers removed. The direct upgrade failure caused the aggregate failure;
  the final run has 34 successful, two failed and five skipped jobs.
- No hosted staging reset, new hosted qualification or production deployment
  was started. Existing staging remains quarantined under `47573970450/1`.

## Bounded diagnostic, then a demonstrated repair

1. Preserve the original log, candidate manifest, failure, settlement and cluster
   receipts. Do not rerun the failed full qualification.
2. Add safe operation names to the existing recovery diagnostic. Serialized
   metadata readers may report only reader kind, error class and numeric source
   location, never row values, principals, credentials or raw error messages.
   Retain the first error and all current ownership/deadline checks.
3. Make the existing focused recovery case use the normal retained preparation,
   prime real fixture data, remove fixtures and verify idle
   before trying interrupted recovery. The old fresh-install-only case missed
   this transition. Keep its current 15-minute scenario and outer cleanup bounds.
4. Use the existing successful main application `47545042375/1` for this
   diagnostic. Its API/Core/Node source, production web server and chart match
   the failed candidate; the intervening application changes are the separately
   tested editor reconnection fix. No browser compatibility claim is made by
   this recovery diagnostic. Preserve the exact tooling SHA and image digests.
5. Reproduce the actual failed operation, add a regression and repair only its
   demonstrated cause. Require the focused real-dependency case and both cleanup
   layers to pass before another full main qualification. Diagnostic success
   cannot publish or approve a release.

The initial three local regressions reproduce missing operation identity,
missing serialized-reader error location and misleading timeout classification.
They pass with the diagnostic changes. These are diagnostic repairs; the root
recovery failure is still under investigation.
