# Shared editor behavior across hosts

The desktop app and hosted editor share project activation, clipboard and
execution policies. A host supplies small adapters for its platform.

## Ownership

- `providers.projectActivation` supplies Evaluation-cache and executor-mode
  callbacks. The editor's existing activation coordinator retains cancellation,
  binding validation, live snapshots and saved-baseline ownership.
- `ui.contextMenu` supplies cross-surface dismissal/focus cleanup only. The
  shared editor hook retains menu state, target lookup, positioning and local
  dismissal. Existing dashboard/iframe subscription cleanup remains authoritative.
- Evaluation trials use shared result orchestration and write-once recording
  persistence. Browser owns its processor/listeners; Node owns request dispatch,
  socket recording settlement and cleanup. Both retain the common outer suite
  lifecycle and existing prepared-editor-run policies.

## Extension rules

Check the current binding before publishing the result of an asynchronous
read. A same-path replacement or bundle rebind invalidates the old read.
Ignore both successes and errors for that stale binding. Keep the new
snapshot, selection and any current error intact.

Clipboard operations must preserve the workspace, selection and identifiers
captured when the operation began. Coordinate project tabs through the
[shared workspace](../EDITOR-WORKSPACE-STATE.md). Keep authorization checks
at the point of use, including after a suspended browser resumes.

Add a narrow provider/UI callback when the host needs a platform difference.
Do not add another module-name alias or make a host mutate activation state.
Before centralizing executor code, separate product policy from transport
settlement: cancellation, recorder cleanup and accepted request accounting must
not become generic side effects of tab selection. Never replay an execution or
write to mask a connection/storage failure.

## Verification

Exercise same-path replacement, cross-frame focus and delayed project
activation with the current [editor fixtures](development.md#observable-playwright-flow).
Cover successful and failed recording persistence in both Browser and Node.
Use the [execution baseline](../EXECUTION-ROUTING-BEHAVIOR-BASELINE.md) to
check event ownership, cancellation and terminal outcomes. Measure startup
and playback with the [editor benchmark](editor-performance-results.md).
