# Execution routing regression checklist

Use this checklist when changing [coordination](EXECUTION-COORDINATION.md),
[snapshot identity](EXECUTION-IDENTITY-AND-SNAPSHOTS.md) or
[bundle loading](studio-server/project-bundles.md). Record the source revision,
modes exercised, results and gaps with the change. Keep adapter differences
visible in the assertions.

## Test setup

Use an explicit desktop bundle and a separate hosted bundle. Let A call B,
B call C and keep an unrelated project D open. Clone graph and node IDs
across projects to expose accidental identity matches. Gate the first child
and a later event so each ownership change has a deterministic boundary.

| Behavior | Focused tests under `packages/app/src` |
| --- | --- |
| Membership and tab activation | `hooks/remoteDebuggerBundle.test.ts`, `hooks/useLoadProject.test.tsx` |
| Preparation and source ownership | `hooks/preparedEditorRun.test.ts`, `hooks/editorRunSession.test.ts` |
| Passive delivery, conflicts and cleanup | `hooks/useBundleExecutionRouting.test.tsx`, `domain/execution/executionCoordination.test.ts`, `state/projectExecutionStore.test.ts` |
| Shared controls, waits and remote observation | `providers/ExecutorSessionContext.test.ts`, `hooks/remoteExecutionObservation.test.ts` |
| Resume and terminal outcomes | `hooks/executorSessionResume.test.ts`, `hooks/remoteExecutorHelpers.test.ts` |
| Playback and repeated invocations | `hooks/recordingPlaybackDisplay.test.ts` |

## Routing and ownership

1. Run A → B → C in Browser, desktop Node and hosted Node. Switch to B and C
   during execution and after completion. Check outputs and invocation selection.
   A owns prompts, cancellation, recording and terminal errors. D and unexecuted
   members keep their previous state.
2. Repeat B calls, enter a nested graph in B, fail in C and try an A → B → A
   call. Check that canvas navigation uses the receiving graph's context while
   [Run Activity](RUN-ACTIVITY.md) retains the original ancestry. Include a
   closed intermediate tab and an unsaved definition change in remote observation.
3. Give a receiving tab its own run, debugger or recording before admission,
   before the first child and between events. Test active and inactive tabs.
   Ending the conflict must never splice partial history into the old root.
   An eligible sibling continues receiving events. The next independent root
   can use the idle receiver.
4. Reopen or rebind B, leave and rejoin the bundle, then open C after admission.
   Old events cannot claim a new binding, even at the same path. Compare a
   verified file move with replacement. Losing the ordinary source binding ends
   its passive projection. Already admitted remote dependencies can keep observing
   after the source view closes.
5. Connect Remote Debugger from B. A/B/C share controls before any graph runs.
   Open details, inspect source/version/wait/pause/interruption labels, navigate to
   the actual source, and Stop from C. Stopping observation must not abort runtime
   work. Inspect retained values and restored own executor preferences afterward.
6. Interrupt and resume negotiated hosted/latest-debugger transport. Verify one
   logical run, no repeated run/upload/write commands, deduplicated evidence and
   explicit unknown/gap behavior. Test a non-resumable debugger separately.
7. Play root, child, nested child, legacy child and prompt-child recordings three
   times each. Canvas Execution n/n must not grow per click; genuine invocations
   remain. Switch tabs during preparation/playback, close/rebind the owner, unload
   and load another recording, and save the original artifact for equality checking.
8. Preserve frozen outputs, explicit process/LLM page selection, error outputs,
   historical durations, hidden prompts and Run Activity through tab changes.
   Save edited projects during ordinary observation and verify no false conflict
   dialog or loss of unsaved graph/data changes.
9. Keep one root running while many others start and finish. Check that
   eligible tabs keep receiving updates and blocked tabs stay blocked. Retire
   the sources and measure cleanup separately from retained visible history.
10. Run concurrent Evaluation trials. Completing one must leave the others
    running and must not grant control of ordinary bundle tabs.

## Browser verification

Follow the [headless runner instructions](studio-server/development.md#observable-playwright-flow).
Select the affected cases in `desktop-project-bundle.spec.ts`,
`hosted-subgraph-auth.spec.ts`, `remote-bundle-observation.spec.ts`,
`recording-playback-history.spec.ts`, `local-editor-recordings.spec.ts`,
`run-recordings-modal.spec.ts` and the relevant Evaluation and session specs.
Inspect failures under `artifacts/playwright/` and verify fixture cleanup.
Packaged desktop and deployed environments require separate checks.
