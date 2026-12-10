# Editor Bridge

The dashboard and the Rivet editor run in separate browsing contexts:

- the dashboard is the top-level page at `/`
- the editor loads inside an `<iframe>` pointed at `/?editor`

They communicate through `window.postMessage`.

The separate owner-routed Node executor connection negotiates session v2 when
supported. Loss of diagnostic history marks details partial while the accepted
result can still arrive; recovery never resubmits the graph. Permanent connection
loss stops spinning node displays and shows **Outcome unknown** in Run Activity.
An already returned preview response is preserved if its background tail becomes
unobservable. Missing diagnostic values cannot be frozen or preloaded as complete
outputs. This transport does not change the dashboard `postMessage` bridge or
published web-app execution. See [executor recovery](editor-executor-recovery-plan.md).

For a long Text or Object result, check which editor connection delivered it.
A local Node executor can send ordinary WebSocket events while a production
Node executor uses resumable v2. Selecting **Node** in both editors does not
exercise the same delivery code. Test v2 with both a fitting value and one
that exceeds the diagnostic frame limit. A fitting value should survive the
trip unchanged. When an observation is omitted, the node output should say so.
For example, if an Expression receives a string but its input observation is
omitted, the editor can still show the recorded result of `typeof`. It must
not reconstruct `typeof(undefined)` from missing evidence. If a replay contains
only the finish or a stored input is no longer available, parsed-source previews
show **Recorded inputs are unavailable**. A captured empty input map still
represents a real observation.

To check what the caller received, inspect the reliable `graphOutputsReady`
or `done` reply. Node previews are diagnostic copies and can be omitted
independently. Published HTTP endpoints serialize the graph outputs directly
and do not use the editor's preview frames.

Hosted Node web-app previews use the same recording capability and editor toggle
as ordinary editor runs. Each accepted request owns its recording and correlation
identity, including overlapping preview actions. A returned chat answer does not
finalize a recording before the root terminal event. Later failure is retained
without withdrawing an already delivered answer; missing diagnostics remain
unavailable rather than being saved as a complete replay. Browser-mode recording
and published web-app recording retain their existing separate owners. See the
[recording persistence plan](recording-persistence-fix-plan.md).

## Contract

`EditorBridgeSession` is the dashboard's single delivery/acknowledgement owner;
`useEditorBridgeSession` binds its lifetime to React and the current iframe.
Admission clones validated commands and is bounded to 128 entries / 16 MiB.
Interactive requests expire before dispatch and cannot run later at readiness.
Deadlines use a monotonic clock and are checked at dispatch and acknowledgement,
not just by timeout callbacks: background-tab timer throttling cannot deliver an
expired interactive command or accept an expired reply.
After dispatch a missing acknowledgement is an unknown outcome, never an
automatic retry. Replies must match both request ID and reply kind; the bridge
event listener still validates origin, source window and editor instance.

Committed server notifications (move, delete, refresh) queued before readiness
retain their delivery obligation when an acknowledgement wait expires. Editor
replacement settles old dispatched requests without replaying them; undispatched
durable notifications survive. Disposal clears timers and settles waiters.
Rejected committed notifications (count/byte overload) and unconfirmed dispatched
notifications request authoritative reconciliation through the existing tree-sync
owner. Its single pending refresh and retry path recover bindings by project ID,
including when same-client tree events are ignored. There is no overflow command
queue, automatic mutation replay, or second reconciliation owner. Terminal
dashboard disposal must not request another React update.
Replacement project-open intents cancel an older undispatched interactive open.
Active-path suppression is presentation-only and has a bounded deadline even
before request admission. Immediate keyboard forwarding and development-refresh
handshakes retain their separate, narrow protocols.

Tests must wait for enabled project rows before native dragging, and verify the
selected committed workspace-recovery envelope before reload. Legacy independent
`graph`/`project` IndexedDB rows are no longer the recovery authority.

Tunnel development has a separate, development-only refresh handshake:
`prepare-development-refresh` / `cancel-development-refresh` carry a request ID;
the iframe responds with `development-refresh-prepared` and `ready`. Both sides
validate origin and window identity. The parent's final synchronous check calls
the iframe's request-scoped `__rivetDevelopmentRefreshReady` function, closing
the asynchronous message/navigation gap. This protocol is not available in
production builds and does not expose workspace atoms. Input locks expire even
if the parent disappears. Build generation/session changes cancel old requests.
The parent also retains its expiry until navigation unloads the old document;
cancelled or blocked navigation must release its shield and keyboard lock.
The editor tracks queued bridge commands as activity, not merely commands that
have started. Refresh never relies solely on the active-project dirty event.

Production message types live in `packages/studio-server-shared/editor-bridge.ts`.
The development-only refresh protocol is owned by `DevelopmentUpdates.tsx` and
`useDevelopmentRefreshBridge.ts`, with browser tests exercising both sides.
The same protocol now serves both supported dev storage commands. Its execution
fence checks the active project's live run atom plus inactive project snapshots;
switching tabs cannot conceal an ongoing Browser run. Ignore the active project's
retained snapshot (it can be stale), and do not introduce a second run registry
just for refresh admission. Unit and headless regression cases cover hidden runs
and stale active snapshots alongside existing dirty-tab/checkpoint protections.
It rejects active canvas gestures and focused inline inputs before setting inert,
then rechecks live activity and checkpoint revisions before navigation.

The dependency-free HTML shell owns bootstrap failure UI. It can notify the
dashboard with `editor-initialization-failed` even when the entry module cannot
load; `entry.tsx` delegates nested-import failures to the same surface. The
dashboard validates origin and iframe identity before revealing Retry. Retry
reloads only the failed document, never clears recovery records, and never runs
an automatic reload loop. Resource errors arriving after editor readiness do not
replace the working workspace.

`entry.tsx` must remain independent of React and CSS imports. It awaits the
explicit `bootstrapApp()` promise from `bootstrapApp.tsx`; that module owns
hosted CSS loading and dashboard/editor React initialization. Keep the seam
checks on both wrapper-owned modules so moving initialization cannot bypass the
failure surface. Wrapper contract tests must not read private App implementations;
shared activation and dirty-state behavior is exercised in App-owned hook tests.

### Dashboard-to-editor commands

| Type                                      | Payload                                                                                                                       | When sent                                                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `open-project`                            | `path`, `replaceCurrent`, optional `title`, `preview`, `reloadFromDisk`, `preferredGraphId`, `expectedProjectId`, `requestId` | User opens/activates a workflow or navigates to an external Subgraph target                                          |
| `open-recording`                          | `recordingId`, `replaceCurrent`, optional `requestId`                                                                         | User opens a stored workflow run from the recordings browser                                                         |
| `open-published-version-preview`          | `relativePath`, `versionId`, `replaceCurrent`                                                                                 | User previews a stored published workflow version from Project Settings                                              |
| `compare-open-project-with`               | `path`, optional `referencePath`, optional `labels.referenceLabel` / `labels.currentLabel`                                    | User starts Rivet compare mode from another project row or from the open project's current published version         |
| `refresh-open-project-from-disk`          | `path`                                                                                                                        | A server-side mutation changed a project that may already be open in the editor                                      |
| `save-project`                            | optional `source: "shortcut"`                                                                                                 | User saves from the dashboard surface or presses the save shortcut outside the iframe                                |
| `trigger-editor-duplicate-shortcut`       | `modifier`                                                                                                                    | Dashboard-focused `Ctrl+D` / `Cmd+D` should duplicate the selected Rivet node instead of opening browser bookmark UI |
| `trigger-editor-find-shortcut`            | `modifier`                                                                                                                    | Dashboard-focused `Ctrl+F` / `Cmd+F` should open Rivet search instead of browser find                                |
| `delete-workflow-project`                 | `path`, optional `projectId`                                                                                                  | User deletes a workflow project from the dashboard                                                                   |
| `workflow-paths-moved`                    | `moves[]`, optional `requestId`                                                                                               | A project or folder rename/move changed workflow project references                                                  |
| `capture-workflow-project-reconciliation` | `requestId`                                                                                                                   | Capture editor revision ownership before fetching the remote workflow tree                                           |
| `reconcile-workflow-project-bindings`     | authoritative `bindings[]`, captured `context`, optional `requestId`                                                          | Apply only bindings whose editor instance and project generation remain current                                      |
| `resolve-workflow-project-content-change` | `changeId`, `projectId`, `path`, `revisionId`, `resolution` (`reload` or `keep-local`), optional `requestId`                  | Resolve only the conflict identity the user actually chose                                                           |

### Editor-to-dashboard events

| Type                                       | Payload                                                                        | When sent                                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `editor-ready`                             | `editorInstanceId`                                                             | Editor iframe mounted; the dashboard fences previous iframe messages                                              |
| `editor-initialization-failed`             | none                                                                           | Bootstrap is blocked; dashboard reveals the iframe's retry/recovery controls instead of waiting forever for ready |
| `open-subgraph-target`                     | `projectId`, `graphId`                                                         | Navigate through the dashboard's current workflow binding to a graph in another project                           |
| `workflow-project-reconciliation-captured` | `context`, `requestId`                                                         | The editor supplied a pre-fetch observation context                                                               |
| `workflow-project-conflicts`               | `snapshot`                                                                     | Authoritative pending-conflict state for this editor instance                                                     |
| `project-opened`                           | `path`, optional `requestId`                                                   | A project or replay opened successfully                                                                           |
| `project-open-failed`                      | `path`, `error`, optional `requestId`                                          | Open failed for a project path or recording ID                                                                    |
| `active-project-path-changed`              | `path`                                                                         | User switched the active tab inside the editor                                                                    |
| `active-project-unsaved-changes-changed`   | `path`, `hasUnsavedChanges`                                                    | Rivet dirty-state atoms changed for the active editor project                                                     |
| `open-project-count-changed`               | `count`                                                                        | Number of open editor tabs changed                                                                                |
| `project-compare-failed`                   | `path`, `error`                                                                | A project-tree compare reference could not be loaded or deserialized                                              |
| `project-saved`                            | `path`, optional `hasNewerUnsavedChanges`                                      | Captured project write succeeded; newer edits may still require Save                                              |
| `workflow-paths-moved-applied`             | optional request id                                                            | The iframe finished applying a local move or rename                                                               |
| `workflow-project-bindings-reconciled`     | `changes[]`, `status`, optional `requestId`                                    | The iframe applied current bindings or requested another fresh pass                                               |
| `workflow-project-content-change-resolved` | `projectId`, `revisionId`, `resolution`, `resolved`, optional error/request id | The iframe applied or rejected the user's reload/keep-mine choice                                                 |

## Bundle comparison ownership

`bundle-comparison` is a serialized, acknowledged command with `requestId` and
`action: open | stop | state`. Open carries a session/generation owner, explicit
nullable Older/Newer descriptors, complete one-to-one pair array (up to 512),
side labels, and a bounded Older catalog. Project contents never cross this wire.
`bundle-comparison-state` replies/reporting contain the actual active project ID,
owner or null, optional located error, an optional `cancelled: true` when native
navigation supersedes a request, and request ID for acknowledgements. An optional
`exitedOwner` records an explicit editor Exit. Normal tab cleanup only releases
the reference owner; it must not end the Server's reviewed bundle session.
Runtime readers validate membership/uniqueness, labels, bounds and selected pair.
An unknown acknowledgement triggers one state read, never an automatic open replay.
Comparison side labels lead with Older/Newer and retain the actual bundle names;
the editor reuses them for its comparison notice and field inspector.

`editorBundleComparison.ts` prepares Older before normal Newer activation through
`handleOpenProjectCommand`. It validates Newer's live bundle/path again before
attaching or updating its bundle binding. The public `RivetWorkspaceHost` compare
API validates the actual current project and exact owner. It exposes comparison,
graph and activation state/subscriptions and an owner-checked reference-definition
update; the wrapper never writes App comparison atoms or implements another save
pipeline. Native selections cancel pending reads while retaining the reviewed bundles;
ordinary project-open/preview/compare commands cancel the pending read before
joining the activation queue. Command-owned activation does not recursively
restart itself. Superseded work settles its acknowledgement. Applying an empty
review keeps its pending owner until Stop acknowledges normal virtual-tab closure,
then records the actual selected project as its navigation baseline.
The Server tracks the actual acknowledged project ID for both real and virtual
views. A read error preserves a displayed selection only when its exact owner and
project still match. An unattached error retains its location for explicit retry,
and subsequent tab changes do not replay it or discard the reviewed bundle tree.
Only an explicit Exit ends that session; a generation-checked `exitedOwner`
distinguishes the editor's Exit button from owner loss during tab closure.
The sidebar has no Swap, rematch or refresh handlers: roles/matches and fresh
saved Older versions are chosen through a new setup after Exit. Iframe replacement
invalidates pending acknowledgements and detaches selection without replaying it
or removing the two-bundle view.
The contextual Retry check control only repeats the Server's saved-change read.
It sends no editor activation command and does not recapture Older references.
Starting a new native comparison also supersedes bundle work during project
activation, not just reference reads. Activation may clear an old reference as
part of closing its virtual tab; a newly installed reference instead cancels the
pending attachment. Cancellation cleanup never closes a document now claimed by
a different comparison owner. Both cases have bounded controller regressions.
The metadata-update result is also an admission boundary: a rejected binding
update cannot attach comparison, and a cancelled completion cannot proceed into
virtual-tab cleanup. Controller fixtures clone command payloads independently,
matching the bridge's structured-clone behavior across successive selections.

Stop invalidates pending work in that session and clears only an older/equal
confirmed owner. Stale exits cannot clear a later pair or a standalone comparison.
After awaiting Stop, cleanup checks its success and reads ownership again.
Virtual IDs are released only after close succeeds or the tab is already absent;
a rejected close remains tracked and reports an error for a later explicit action.
Exit uses the workspace's normal replacement selection without a second tab
activation, preserving newer native selections. Late cleanup errors cannot
overwrite a newer session's state.
The editor's Exit reports ownership loss so the Server restores its normal tree.
Temporary Older-only documents use the reserved `bundle-comparison:` namespace;
hosted writes reject them and recovery excludes them. Real project edits retain
normal save, conflict and recovery owners. See [Project bundles](project-bundles.md).

## Model-node error behavior

The Classifier family is branded **Decision AI** in the editor: **Decision AI run**,
**Decision AI Profile** and **Decision AI Question**, under the **Decision AI**
palette group and Rivet Settings page. This changes labels only; saved node types,
port IDs, credential keys, health families and API names remain `classifier*`.
Exact legacy default titles are aliased for display without modifying project
contents; authored titles remain untouched. See the
[presentation compatibility contract](../CLASSIFIER-NODES.md).

The shared Image file picker (`ImageBrowserEditor.tsx`) receives bytes and the
selected filename from the IO provider. Infer its Media Type from that filename,
not the editor's data-field key; `.jpg`/`.jpeg` files must be labeled `image/jpeg`.
This applies to hosted and desktop editors and leaves the selected bytes unchanged.
Unknown extensions retain the existing PNG fallback, and binary/base64 inputs
still use the authored Media Type. Existing saved images are not relabeled:
reselect the file or correct Media Type manually if an older import used PNG.
Classifier validation must continue rejecting mismatched headers/media types.
The headless classifier observer covers JPEG (including uppercase `.JPG`), PNG
and GIF selections through the real Image editor and browser file-input path.

Decision AI run's built-in providers are Jev, Liquid AI (`d1`), OpenAI
Decisions (`gpt-6-luna`), OpenRouter Microsoft Decision-1 and Perplexity Decisions. The hosted
editor uses Core's ordered registry for provider/model defaults and the shared
Settings → Decision AI credentials page; its environment shim enumerates the
registry's default names, including `LIQUID_API_KEY` and `OPENAI_API_KEY`, before Node execution.
Evaluate's single State port accepts text, native images, base64 image strings,
and assembled user messages or ordered mixed arrays. There is no separate Images
port. Question definitions remain text/JSON only; question-level image fields
fail with guidance to use Evaluate's State. Unsupported models reject images rather than
dropping them. OpenAI request/answer adaptation retains the existing node output
and error contracts without image-based batching or aggregate diagnostic envelopes.
Jev 1.13/1.14 and their verified aliases support experimental shared-State images.
The shared Model inspector warns about this status. Core encodes PNG/JPEG into
Jev-native assets with per-request UUID references, preserving order and retry
payloads. Only image requests enable `TypeSafe-Danger-Zone-Images: true`; text-only
requests and other providers are unchanged. Preflight enforces 280–1568 pixels per
side and 16 MiB decoded per file, within the shared 32 MiB request cap. Providers
still validate complete content and processed/context limits. See
[the adapter and local HTTP simulation](../CLASSIFIER-NODES.md#experimental-jev-images).
Cross-provider regressions verify identical accepted State forms in inline and
Profile modes, while retaining each provider's own wire format and limits. Real
GraphProcessor checks cover Graph Input → Assemble Message → Array/Assemble Prompt
→ Decision AI run → Graph Output for Jev, Liquid, OpenAI and Perplexity.
For a message array, wire text and image Parts into each Assemble Message, then
combine its Message outputs with Assemble Prompt and connect Prompt directly to
State (Array's Output is also supported). Assemble Prompt accepts scalar messages
and message arrays, preserving numeric port order and content/message boundaries;
its default-on empty-message filter retains image-only messages. An explicitly
disabled filter remains disabled. Passing histories through Array preserves
multipart messages and skips null/missing slots before assembling. Classifier State
ignores Anthropic cache-breakpoint metadata, not the message's evidence. Static
User Type and input-supplied `user` roles are supported. OpenAI Decisions accepts
only User messages (not the Chat/Responses role set); unsupported assembled roles
fail before HTTP. OpenAI retains each message boundary; System One flattens
accepted message content without pretending it supports chat roles.
Each evaluation captures its request configuration once. Decision AI run has no
overall timeout; enabled, hosted Profile response timeouts cover each provider
attempt's preparation, retries and response validation. Old node-wide timeout
fields are ignored, not migrated or retained as hidden safety deadlines.
Retry cooldowns and provider `Retry-After` waits remain cancellable even without
a deadline; Core chunks long waits instead of overflowing or shortening them.
Credentialed classifier requests never follow redirects.
Classifier credential UI presents Automatic (legacy `configured`), strict
Decision AI settings, and Input port. Preserve existing source values; do not
silently change old graphs' key precedence. Strict saved-key selection must not
fall back through the hosted environment shim or general OpenAI credentials.
The editor shows source policy, not secret values or guesses about remote state.
Core-emitted Decision AI errors and profile summaries use the visible brand,
including the displayed exception prefix. Internal Classifier class/node names,
family keys and credential settings stay unchanged. Recording replay does not
rewrite historical diagnostic text or authored profile names; current and legacy
errors use the same node/full-output/inspector/activity paths.
The shared family-aware profile display helper also keeps Run Activity search
aligned with its labels. Only the exact legacy default in the classifier family
is aliased; padded/custom names and raw recording metadata remain unchanged.
SubQ Snap uses the same registry-driven provider/settings/environment controls,
with `subqApiKey` / `SUBQ_API_KEY` on the executor and default model
`subq-snap-1.3`. Its shared picker retains Snap 1.2 and Snap 1.1 with deprecated labels without
rewriting saved models. Both run and Profile pickers also offer Snap latest;
that alias has unknown preview prices, with run Cost based on the recognized
resolved response model. Core owns the separate typed-base64 image mapping and limits;
hosted wrappers must not duplicate it. See [SubQ integration](../CLASSIFIER-NODES.md#subq-snap-decisions)
for pricing, retention and local verification boundaries.
Decision AI HTTP 403 diagnostics distinguish denied model/key access from HTTP
401's invalid-credentials message. The host displays Core's explanation without
rewriting recorded history; retry/fallback and failure categories are unchanged.
Question preparation uses its own bounded, cancellation-aware interpolation
path before JSON parsing. Hosted wrappers use the same Core behavior.
Estimated Cost is available only for verified requested/returned model pairs,
including documented context-dependent rates. Unknown pricing excludes Cost
without turning a successful evaluation into a failure or fabricating zero.
Classifier preparation and response receipt use Core's shared resource limits;
the wrapper must not duplicate them or bypass the bounded response stream reader.
Evaluate exposes an always-on numeric Cost port for the normal graph accumulator,
independent of its optional Usage details. Unknown cost is excluded, not zero.
The hosted observer verifies this port alongside the existing migrated outputs.
Core uses one bounded preparation runner for graph and direct provider inputs.
Validation, accounting and detached structured snapshots share one traversal;
the final transformed wire has its own size check. Optional request diagnostics
are reconstructed lazily only when accessed. Liquid's evidence policy belongs to
its specification, not a provider-ID branch in the common runner. Existing custom
descriptors still receive the normalized State contract, with one node-owned
resource budget across Model, State and Question ports and a deadline check on return.
The common runner rejects invalid Model/API Key scalar values before serialization
or HTTP; errors do not echo credentials. Structured
State and question entries must be plain JSON data: accessors, serialization
hooks and sparse arrays fail before HTTP rather than changing the captured request.
Multimodal message and native-image fields must likewise be own data properties;
their getters are rejected without execution rather than allowing evidence to
change between type detection and encoding.
The same own-data rule covers active input ports and their Rivet type/value
wrappers; unused ports are not read. Core rejects malformed UTF-8 provider JSON
instead of replacing characters, and never retries a malformed successful body.
Nested Question arrays are flattened by index with cycle detection, not custom iterators.
No wrapper-specific provider adapter or TypeSafe plugin is needed. The shared
question format, credential isolation and HTTP contract are documented in
[Classifier nodes](../CLASSIFIER-NODES.md).

LLM Chat and Classifier Evaluate expose `Throw exception on non-2XX status code` and
`Catch all exceptions` in their Error behavior group. The node-owned fields are
`errorOnNon200` (default true, including older nodes without this field) and
`catchRequestFailed` (default false). They are not LLM Profile fields.
Retries and profile fallback run first; catching does not bypass either policy.

When Catch all exceptions is enabled, or HTTP-status throwing is disabled, the
canvas exposes scalar `Run failed` (`runFailed`, boolean) and `Run error`
(`runError`, string) outputs. Success returns false and excludes Run error.
A handled failure returns true and the complete error/cause chain, excluding
normal response, answers, usage and tool-call outputs. Disabled status throwing
handles only typed non-2XX errors; malformed responses, credentials and other
errors still throw unless Catch all exceptions is enabled. A provider's rejected
response is not a usable generated answer, unlike an HTTP Call's raw body.
LLM opt-in request/response/attempt diagnostics remain available on handled
failures. Explicit graph cancellation escapes both controls, and caught errors
do not publish a terminal `nodeError` checkpoint or enter the editor response cache.

Catch all exceptions wraps the entire awaited node implementation: input and
credential validation, provider configuration, transport and provider timeouts,
response decoding/validation, LLM tool continuation, result projection and cache
processing. Only an aborted caller signal proves graph cancellation; a provider
`AbortError` while that signal is live is a catchable node failure. Observational
callbacks remain isolated rather than turning successful execution into failure.
The control cannot catch upstream-node errors, scheduler/setup failures before
the node runs, or process/browser termination. A scheduler-excluded node did not
run and does not emit a caught failure.

Caller cancellation is checked before preparation and after asynchronous work;
late successful LLM replies cannot publish successful activity or enter the cache.
Decision AI Profile response deadlines cover both headers and JSON receipt, including
injected transports that ignore abort signals. Waiting settles on cancellation;
late replies are discarded and late rejections consumed. Response-read errors
retain their underlying cause instead of reporting only an invalid-JSON summary.

HTTP and model nodes share error-text handling, so unusual thrown values cannot
make error formatting fail. Classifier releases rejected response bodies on both
retries and terminal failures, including when failures are caught and the graph continues.
Foreign-realm errors retain their stack/message and causal chain; they must not
be reduced to an empty JSON object merely because `instanceof Error` is false.
Cleanup is best-effort and cannot block the final failure or the next retry.
Synchronous cleanup errors cannot mask the original HTTP status either.

The body displays `Throw on non-2XX` and `Catch all exceptions` when enabled.
Valid 2XX provider results remain successful even when the status is not 200;
the separately named Retry on non-200 policy retains its existing repeat rule.
Split runs aggregate Run failed as boolean arrays. Mixed success/failure ports
infer their array type from a non-excluded item in either order, preserving
undefined slots at excluded indices; entirely excluded ports remain excluded.

## LLM numeric settings

LLM Chat and LLM Profile share optional Temperature semantics: blank means use
the provider default. The node body omits an unset Temperature and SDK request
construction omits the argument; explicit zero and finite decimals are preserved.
The creation default remains `0.5`, but profile normalization must not reintroduce
that default into a saved/recovered profile with a missing Temperature. Historical
`null` and `NaN` values are treated as unset at the node-specific deserialization,
profile and execution boundaries, including JSON recovery that bypasses project
deserialization. Compatibility reads do not automatically rewrite server files.
Normal Save/export repairs untouched legacy recovery data and saved variants
without mutating the live editor snapshot or its dirty baseline.
Compatibility project/graph reads also normalize saved variant payloads and
node-library source variants, before those values can be selected in the editor.
Malformed supplied inputs fail before making a provider request; absent inputs
retain the configured-value fallback when input mode is enabled.

The shared numeric editor commits optional blanks as `undefined`, keeps invalid
required-field drafts out of node data, and synchronizes external changes such as
Undo/Redo. Ordinary numbers retain fractional precision. Explicit display-unit
conversion (for example seconds to integer milliseconds via `storageMultiplier`)
continues to round the converted storage value. Temporary drafts belong to the
existing project/graph/node/field editor owner, not a shared cross-tab buffer.
Browser `badInput` is distinguished from a deliberate blank, so incomplete
numbers such as `1e` never clear an optional setting. Typing acknowledgements
preserve the local spelling (including trailing zeroes); authoritative external
changes still synchronize the draft.
The editor observes native input events: React change events can suppress an
incomplete number when the exposed value remains empty.
Blurring an invalid optional draft restores its authoritative value, including
an unset blank, rather than leaving an error on an otherwise valid setting.
All numeric fields synchronize to the actual stored value on blur, including
rounded unit conversions and parent-clamped/rejected edits that leave the stored
value unchanged. Typing retains its spelling until then; blur does not write
another edit. Prompt Designer reuses this numeric editor rather than maintaining a
second interpretation of blank Temperature; its settings remain an ephemeral
preview configuration, not edits to the attached graph node.
Preview attachment identity includes project, graph, node and run, so copied node
IDs cannot carry preview drafts or prompts into another project's attachment.
Preview requests are also scoped to that attachment and current request: retired
callbacks cannot publish partial/final responses, errors or completion state.

## Message flow

The bridge's dashboard command lane is ordered; it is not the shared App's
activation coordinator. Direct editor-tab selections can supersede pending
preparation independently. Normal opening of an already-open project activates
its existing snapshot, including unsaved content and saved baseline; double-click
promotion is not a reload. `reloadFromDisk` is the explicit replacement path.
`expectedProjectId` rejects a reused path now owned by another project, and
`preferredGraphId` selects the requested graph instead of restoring an unrelated
resource. See [workspace activation](../EDITOR-WORKSPACE-STATE.md#project-activation-and-content-replacement).

Hosted `providers.projectActivation` supplies only Evaluation-cache/executor-policy
callbacks to App's `useActivateOpenedProject`; there is no `useLoadProject` module override. Snapshot selection, saved
baselines and cancellation stay in that shared activation owner. Hosted
`providers.openedProjectSync` now configures App's shared tab synchronizer rather
than replacing it. The adapter supplies explicit-tab policy, title resolution
and open-ID cache pruning only. App's `useSyncProjectDirtyState` still owns dirty
comparison; neither recovery nor title synchronization marks restored edits clean.

Hosted preparation uses abortable fetch/worker deserialization with one overall
deadline (including deferred import). Dataset import and accepted revision binding
are deferred until the selection/tab is still current, then rechecked before
workspace publication. Inactive refresh never takes over the active dataset owner.
Recovery checkpoint failure after a completed open is separate from open failure.

1. The dashboard renders the iframe. The editor emits `editor-ready` with its runtime `editorInstanceId` once mounted. Missing or malformed IDs are rejected; a replacement iframe invalidates the previous instance's outstanding reconciliation requests and conflict snapshots.
2. Commands sent before `editor-ready` are validated, structured-cloned, buffered by `useEditorCommandQueue`, and flushed once the editor is ready. The clone snapshots queued commands against later mutation. `postMessageToEditor` repeats the same preparation so direct sends and queued flushes share the outbound guard.
3. Both sides validate message shape and origin before acting. Outbound preparation rejects malformed or non-cloneable commands before they reach `window.postMessage`; error messages identify only the command type and do not inspect or serialize the invalid payload.
4. Project open/delete, recording, published-version preview, refresh, project-compare, path-move and reconciliation commands share the existing FIFO queue inside the editor iframe. A confirmed deletion waits for an earlier project load before closing its returned project ID, so the late load cannot reopen a deleted tab. Deletion does not cancel a newer comparison intent; its normal tab close is handled by the workspace.
5. `open-project` uses the project reference supplied by the workflow tree. For a not-yet-open workflow project, the dashboard also sends the tree display `title`, and the iframe immediately calls `RivetWorkspaceHost.startOpeningProjectTab()` so Rivet shows a real transient tab and loading canvas before the project file is fetched. The wrapper then loads the snapshot through `HostedIOProvider` and completes the same tab with `finishOpeningProjectTab()`. If loading fails or the loaded project conflicts with an already-open project id, the bridge calls `cancelOpeningProjectTab()` and keeps the existing error/toast flow. The optional `preview` flag is used only for workflow-tree single-click opens: the bridge tracks one clean preview slot and closes that preview project only when another not-yet-open project needs the slot, like a VS Code preview tab. If the current active tab is the clean preview being evicted, the bridge replaces it in place with the opening tab instead of closing it first, so Rivet does not briefly activate a persistent tab between preview projects. Preview opening tabs and final opens pass `tabUi: { preview: true }` to Rivet so the editor tab is italic from first paint, and promotion clears that transient tab UI state through `setProjectTabUiState(..., { preview: false })`. Single-clicking an already-open persistent project only activates that editor tab and leaves the current preview slot intact. A preview project is promoted to a normal persistent tab when the same row is double-clicked, when the project becomes dirty, when the active preview starts a graph run, when the active preview activates Remote Debugger, or when save/refresh/path-move/delete flows make preview bookkeeping unsafe. Remote Debugger promotion keys off Rivet's `external-debugger` executor-session target only; `/ws/executor/internal` hosted Node executor connections are not treated as debugger activity. If the previous preview has unknown dirty flags, unsaved project/static-data changes, or cannot be closed, the bridge promotes it instead of replacing it. The optional `reloadFromDisk` flag is reserved for server-side mutations such as published-version restore; it forces an already-open project path to bypass the cached in-memory snapshot and reload the saved project from storage before replacing the current tab. The wrapper keeps only the hosted path lookup, duplicate-id guard, stale-empty-tab cleanup, opening-tab lifecycle, preview-tab bookkeeping, and replace-current confirmation around that upstream workspace handle. The opened-project sync also preserves an empty tab strip across reloads: it must not recreate a pathless `projectState` as a tab, and it normalizes stale persisted tab metadata by dropping missing entries, orphan metadata, duplicate project ids, legacy full-project payloads, and pathless entries with no active project or snapshot. It still mirrors upstream's saved-content digest comparison so the editor tab unsaved-changes dot is driven by `savedProjectContentDigestsState` and `projectUnsavedChangesState`. When damaged duplicate entries share an id, it keeps the file-backed one. A completed hosted open checkpoints its tab metadata and full project snapshot in the same persisted storage group. At restore time, snapshots are structurally validated against their tab project id: a valid pathless snapshot preserves an unsaved local project, while a malformed pathless snapshot is discarded as an unrecoverable orphan. A file-backed tab with a missing or malformed snapshot always reloads its saved project through `HostedIOProvider`; the evaluation session cache is never considered project content. After that recovery succeeds, the repaired snapshot is persisted without making a later storage-flush failure reject the already-open project. Every closable tab, including an inactive tab whose activation fails, exposes its close action on hover or keyboard focus. Closing the active tab skips unrecoverable replacement candidates and still closes it safely if none can be activated.
6. In `filesystem` mode that reference is a real server filesystem path. In `managed` mode it is a virtual managed path under `/managed/workflows/...`, even though the shared bridge type still uses the legacy field name `path`.
7. Hosted editor project tabs show only the project title because `HostedEditorApp` sets `RivetAppHostUiConfig.projectTabs.showFileNames` to `false`. The shared tab presentation model applies that policy to loaded and opening tabs; other hosts retain the bracketed backing filename by default. Keep this as an explicit host contract rather than a build-time source transform. Active and inactive tab boxes must retain identical horizontal layout geometry—including gap and padding—so switching tabs cannot redistribute widths across the flex-shrinking tab strip. Inactive tabs deliberately retain the strip's 5px lower inset, matching Menu; the selected tab alone meets the lower edge and owns the non-layout decoration: its two outward bottom-corner shoulders and suppression of the dividers on both adjacent edges. Its matching 5px bottom padding keeps the tab label and controls on the same vertical baseline while the tab background grows to the lower edge. A project transition updates `projectState`, `graphState`, and `loadedProjectState` separately, so the hosted opened-project synchronizer must accept a loaded path only when no other open tab owns it and must accept an opened graph only when the active project contains it. Reuse `resolveSyncedOpenedProjectFsPathOptions`; otherwise a transition frame can assign the previous tab's path-derived title to the new project id, briefly duplicate a tab label, and make every flex-shrunk tab resize.
8. `open-recording` first fetches the serialized recorder payload for the selected `recordingId`, extracts the preferred start graph, and asks the editor to open the virtual path `recording://<recordingId>/replay.rivet-project`. When the dashboard supplies a `requestId`, the editor returns it in the terminal `project-opened` or `project-open-failed` event. The selected recording row is the visible loading status until that acknowledgement arrives, while competing recording actions stay locked; the dashboard never downloads or deserializes the replay itself.
9. When that virtual path loads, `HostedIOProvider` prepares the replay project and optional replay dataset from the API. The guarded provider commit imports the dataset only while that replay selection is current.
10. `open-published-version-preview` asks the editor to open the virtual path `published-version-preview://<encodedRelativePath>/<encodedVersionId>/preview.rivet-project`. `HostedIOProvider` prepares the stored project and optional dataset, rewrites the project id to a fresh `published-version-preview:*` id, and imports datasets under that detached id only through the guarded commit. The dashboard closes Project Settings before opening the preview so the visible editor tab is not still coupled to the source workflow's publish controls.
11. Published-version previews are read-only and detached from the source workflow. Both prompt and no-prompt saves throw for preview projects, the dashboard has no active workflow project for the virtual path, and preview tabs cannot publish back into the workflow tree.
12. `refresh-open-project-from-disk` handles published-version restore and an explicit remote-content **Reload** choice. If that project is active, the bridge reloads it from storage with `replaceCurrent` and `reloadFromDisk`. If it is open in a hidden tab, `RivetWorkspaceHost.replaceProjectSnapshot()` installs the validated project, data, evaluation session, title, path, graph fallback, and clean baseline without changing focus. The prior hidden-tab snapshot and its cached evaluation session remain intact until replacement succeeds, so a failed fetch or snapshot replacement is a true no-op for that tab.
13. The bridge caches the loaded recorder by virtual replay path and restores or clears `loadedRecordingState` when the active tab path changes. Playback state carries both the replay project's ID and its exact loaded virtual path, and all recording-mode UI reads that shared current-tab selector. This keeps the yellow replay frame, playback controls, and disabled executor switcher on the one replay tab even if another tab has a reused legacy project ID or a stale transition is settling. Activating a replay, replacing a tab, or handling a failed replay restore updates both playback selection and its transient start state atomically; replacement and restore cleanup use the virtual path, never project ID alone. A replay tab receives its own local executor mode from the current Browser/Node selection without mutating the user's live selected executor; it shows `Not used during recording playback` until unload. If a replay tab is restored after an iframe/page reload, the bridge derives the recording ID from the virtual path, refetches the serialized recorder, and restores playback only for that same tab instead of treating it as a normal runnable project.
14. Replay projects are read-only. A plain save from a replay project throws and the user must use Save As to create a normal project file.
15. `delete-workflow-project` uses the project metadata id returned by the delete API to select the tab and clear its revision, context, dataset and session state. A delayed result can close that project at its new path, while preserving a different project that now occupies the old path. Commands from older callers without a project id resolve the current tab by normalized path. If the deleted tab was active, upstream Rivet owns the fallback-tab load and can fail safely without dropping the current tab. The dashboard relies on that actual editor transition when the command includes an id, preserving the active replacement's selection and dirty indicator. The hosted build keeps Rivet's editor-owned project context values durable across ordinary close/reopen under keys like `projectContext__"<projectId>"`. Confirmed workflow deletion clears that deleted project's local state even when its tab is already closed or its close transition cannot finish.
16. `workflow-paths-moved` rewrites wrapper revision/session caches and then calls `RivetWorkspaceHost.moveProjectPaths()` so open tabs, loaded-project state, and later saves keep pointing at the new location. It also rebinds a manually loaded recording from the exact old tab path to its new path, so a rename or move does not orphan its playback selection. In `managed` mode those `fromAbsolutePath` and `toAbsolutePath` fields contain managed virtual project paths rather than host filesystem paths.
17. Folder rename uses that same `workflow-paths-moved` path-rewrite flow for every affected project path under the folder.
18. Project rename also calls `RivetWorkspaceHost.updateProjectMetadata(projectId, { title }, { path, persistedExternally: true, changeSource: 'external-wrapper-rename' })` for already-open projects whose file name changed. That lets upstream Rivet update the tab title, live `projectState.metadata.title`, inactive opened snapshots, remembered path, and clean baseline without the wrapper importing dirty-state atoms or reloading the active graph. Folder moves use only the path-rewrite half of this flow because the project file name, and therefore the hosted title, did not change.
19. After every remote tree refetch, `reconcile-workflow-project-bindings` sends authoritative ID/path/title/revision records to the iframe. The iframe touches only open tabs with matching immutable project IDs, remaps session/revision/preview caches and paths, and applies `persistedExternally` metadata updates without reloading or merging graph content. Its acknowledgement lets the dashboard show a rename or move notification only when an open tab actually followed the remote change. A revision-only difference is returned separately as `contentChanges[]`: it never replaces the accepted revision or silently reloads a tab. The dashboard instead shows a persistent **Reload** / **Keep mine** notification for every affected open tab, including clean and inactive tabs. Reload discards that tab's in-memory version only after an explicit click; Keep mine accepts that exact remote revision as the one the next explicit Save may overwrite. The accepted/pending revision record is retained in browser local storage by immutable project ID, so reopening persisted tabs after a browser restart does not turn a current tree revision into permission to overwrite an older restored snapshot. A newer revision, a bridge reload, or an iframe reconnect reissues/keeps the decision rather than authorizing a stale save. The dashboard deliberately waits for the iframe bridge before issuing that acknowledgement-tracked command; a remote event stays forced through a concurrent local tree refresh, and the current tree state is replayed after readiness, so neither interleaving can silently leave an open tab bound to an obsolete path or suppress the notification. Managed storage uses its draft revision ID and filesystem storage uses a hash of project plus dataset bytes; both are guarded again by the API's in-place-save compare-and-swap.
20. Project duplication does not use the editor bridge. The dashboard calls `POST /api/workflows/projects/duplicate` directly, refreshes the workflow tree, and intentionally leaves selection and open tabs unchanged.
21. Project-tree compare uses `compare-open-project-with`. The dashboard sends the right-click target's hosted project path only when a normal workflow project is already open and the target is a different workflow project. When the right-click target is in `Unpublished changes`, the dashboard opens the saved-version chooser first; choosing `Unpublished changes` sends the saved live project path, while choosing `Published` sends a current-published-version preview virtual path. When the active/open project is in `Unpublished changes`, `Compare to the published version` also sends a published-version preview virtual path for its current published history row. The dashboard may include compare side labels: project-to-project compare labels the reference side with the right-clicked project, adding a version suffix when the chooser was needed, and the current side with the open project, while compare-to-published labels the sides `Published` and `Unpublished`. The iframe bridge loads only the reference `.rivet-project` payload, either through `/api/projects/load` for normal project paths or through the published-version preview API for those virtual paths, deserializes it, and calls `RivetWorkspaceHost.startProjectCompare(...)` for the current editor project. It does not import reference datasets, persist compare state, open a detached preview tab, or write wrapper project metadata.
22. Project uploading also does not use the editor bridge. The dashboard opens a browser file picker, posts the selected file to `POST /api/workflows/projects/upload`, refreshes the workflow tree, and leaves selection and open tabs unchanged.
23. Project downloading also does not use the editor bridge. The dashboard calls `POST /api/workflows/projects/download` directly and only downloads saved server-side project files.
24. Empty-folder deletion is API-only and does not need special bridge cleanup because no workflow project paths move; the dashboard just refreshes the tree after the delete succeeds.
25. On `project-saved`, the hosted editor reconciles the live editor title back to the saved file-tree name through `RivetWorkspaceHost.updateProjectMetadata(..., { persistedExternally: true })`, then the dashboard refreshes the workflow tree from the API and trusts the server-derived publication status. The wrapper does not import active project, opened snapshot, or dirty-state atoms after upstream marks the save clean; Rivet owns the in-memory digest used by the tab unsaved-changes dot. If a future wrapper-owned save flow must make active editor snapshot changes after backend save success, it should use `RivetWorkspaceHost.updateProjectMetadata(...)` for title/description changes and `markCurrentProjectClean()` or `markProjectClean()` for clean-baseline-only reconciliation. It does not locally force a `published -> unpublished_changes` status flip first, and the server now keeps published projects in `published` when the save was a true no-op.
26. On `project-opened`, both sides of the hosted bridge explicitly move focus to the editor iframe so keyboard shortcuts target the editor instead of the workflow-library row that triggered the open.
27. If the iframe reloads, `onLoad` resets `editorReady` to `false`, re-enabling the command buffer until `editor-ready` is sent again.

## Node full-output modal ownership

Full-output selection belongs to the editor's project tab. `state/fullscreenOutput.ts`
retains one graph/node selection per runtime project ID; the existing
`fullscreenOutputNodeState` export is an active-tab facade. Output data and process
pages continue to come from that project's execution snapshot. Opening a second
recording does not carry the first recording's modal into it, even when both
artifacts retain identical graph and node IDs. Returning to the first tab restores
its modal without another playback.

Only the active modal is mounted. Close callbacks capture their original selection;
late dismissal or cleanup cannot clear another tab or a newer selection. Missing-node
cleanup rechecks the live graph before clearing: Undo may already have
restored the node, or tab activation may have overtaken the effect. Tab close,
committed content replacement and a graph change invalidate the affected selection.
Same-document renames and failed/cancelled closes preserve it. Graph-builder
Undo/Redo still restores the active project's selection without modifying other
tabs. Resize bounds retain their shared preference; search, inspector and DOM
scroll state follow ordinary modal remount behavior. No modal state is written to
recordings, project files or the server. See the
[implementation plan](recording-output-modal-ownership-plan.md).

Run Activity's deferred full-output action captures the existing editor-session
revision, so leaving and returning to the same project/graph cannot revive an old
request. While its frame is pending, a newer full-output selection or dismissal
cancels it, including an open-and-close round trip. The temporary selection
subscription is released on completion, cancellation and disposal, before the
action publishes its own selection. Closing the activity drawer and ordinary
immutable output updates still allow an otherwise valid request to finish.
An obsolete modal selection is cleared before watching begins, so its delayed
automatic cleanup cannot be mistaken for a newer user choice and cancel the open.

## Project-tab keyboard navigation

App's `ProjectSelector` owns adjacent project-tab shortcuts on all platforms:
**Shift+Page Up selects the tab to the right; Shift+Page Down selects the tab to
the left.** These replace the previous Ctrl+Tab, Ctrl+Page, Command+Option+arrow
and Alt+Page bindings. Plain Page Up / Down retain graph navigation, and ordinary
Tab / Shift+Tab retain keyboard focus traversal. Navigation follows the visible project-tab order,
including opening placeholders, wraps at either end, and leaves workspace
navigation buttons (Settings, Plugins, etc.) outside the cycle. Selecting a
project closes the current workspace overlay through the normal tab-click path.
An enabled one-tab workspace consumes the shortcut without selecting anything;
an empty workspace does not. Modal dialogs (including
alert dialogs and native dialogs) and inert editor/host input locks block
switching; ordinary text fields do not. In particular, window-level capture
handling must not bypass the inert lock used by development-refresh preparation.

`useProjectTabHotkeys` installs one capture listener with current callbacks.
It prevents the default action and stops immediate propagation before requesting
activation, including other listeners on the same window. This only controls
events delivered to the document, not browser/OS-reserved shortcuts.
`projectTabHotkeys.ts` matches exact modifiers and tracks the last keyboard
selection only while its activation revision is pending. Mouse/host intents,
closed tabs and failed activations cannot leave a stale keyboard cursor. An
inactive close need not advance the activation revision, so a pending keyboard
target must also still exist in the current visible list before using that cursor.
Use the existing guarded `useLoadProject`/opening-tab selection paths: shortcuts
must not independently load project bytes, replace snapshots or mark edits clean.
Keyboard handling does not alter hosted Save shortcut ownership or native menus.

These shortcuts work when key events reach Rivet (including desktop webviews).
They require Shift alone, without Ctrl, Command or Alt, and do not claim browser
tab shortcuts. Focus must be within the editor document; no fullscreen or
keyboard-lock permissions are needed.
The headless `project-tab-shortcuts` observer exercises the real selector,
wraparound, edited snapshots, opening tabs and modal blocking. Synthetic events
cover platform variations and rapid activation sequences without claiming to
verify native Windows/Linux/macOS webviews.
The observer also sends real Shift+Page Up / Down key presses from a focused text
input and verifies project selection and same-window listener suppression.

## Project loading performance

Normal tree opens fetch the selected project/dataset pair once, then prepare both
in the existing deserialize worker. The worker imports Core's narrow public
`@valerypopoff/rivet2-core/serialization` entry, not the model/provider runtime
barrel. This entry re-exports the same parser and migrations, with ESM/CJS package
exports and shared browser source aliases kept aligned. `hostedProjectPayload.ts`
parses the sidecar once, returning ordinary datasets and legacy Evaluation datasets
together; the main thread must not reparse the same sidecar. Replay and publication-preview
opens use this same preparation path, retaining preview ID remapping and the
abortable deferred dataset/revision commit. Malformed ordinary or legacy Evaluation
dataset containers fail before commit.

Already-open tabs use the shared App activation owner and their live snapshots,
not a second hosted project cache. A server read is still required when restoring
a missing snapshot, saved baseline or legacy Evaluation session after a reload.
Cross-project **Go to subgraph** resolves the current path by stable project ID
and sends `preferredGraphId` through the bridge. Fresh opens and explicit reloads
must pass that graph as `graphToLoad`, not only as `openedGraph`: the latter is a
restore fallback that yields to remembered project navigation. Warm activation
uses the same explicit target, preserving unsaved content without another project
read. Ordinary tree/tab opens omit this override and retain their last workspace.
The shared `SubgraphTargetControl` renders selected project/graph paths with a
capital-height chevron SVG in both the canvas body and settings panel. Labels
remain plain strings for search/accessibility; path segments stay structured so
literal symbols in project or graph names are preserved. This is presentation
only: authored target IDs, scope and version selection are unchanged.
`cross-project-subgraph-loading.spec.ts` covers closing/reopening a target with a
different remembered graph, explicit saved-file reloads and warm navigation while
the target has unsaved edits. Missing target graphs fail before committing the
loaded snapshot, preserving the active graph and dirty edits. Both successful
and failed `open-project` replies must echo the supplied request ID so callers
can correlate completion without confusing separate opens of the same path.
Ordinary warm switches must not fetch project bytes or import saved datasets over
local edits. Browser dataset catalog v4 uses `[projectId, datasetId]` storage keys
and the `by-project` index. Upgrade migrates v2/v3 records atomically, one dataset
at a time, without changing runtime dataset IDs or resetting their data. Distinct
project owners, including copies and detached publication previews, cannot
overwrite each other's cached datasets even when they reuse dataset IDs. Imports
bind metadata to the receiving project's ID. Tab dataset reads, replacement and
deletion query that index instead of scanning unrelated projects.
Hosted cleanup reuses the same atomic replacement transaction and cached database
connection. It never activates its target or cancels a pending tab selection;
clearing live data is guarded by the unchanged dataset selection revision.

`node-editor-lifecycle.spec.ts` exercises tree opens and repeated tab switches with
two 350-node graphs and a roughly 2 MiB sidecar per project, asserting exactly one
project request per initial open, preserved dirty content and separately retained
datasets with deliberately reused IDs.
The loaded-tab locator excludes opening placeholders: an active placeholder is
an in-flight activation, not a usable warm snapshot. The scenario gates the second
load to verify this distinction before exercising warm switches. Selecting an
existing tab while another is still loading intentionally cancels the unfinished
activation and must continue to do so.
Its timing attachment is a synthetic local observation, not a VM latency promise.
Selected project bytes, dataset import, normalization, graph rendering and coherent
browser recovery remain proportional to the content actually needed; no automatic
reload, TTL project cache or relaxed revision checks are introduced.

## Reload persistence

A same-browser-tab page reload restores open editor tabs, their order, active tab,
and unsaved snapshots through App's coherent browser recovery checkpoint. The
dashboard must not maintain a second tab list, reopen recovered tabs from server
bytes, or save projects to the API merely because the page reloads. Browser
recovery must be durable before navigation; pending or failed recovery retains
App's existing unsaved-work navigation protection.

The left library selection is separate, document-local UI state, stored in
`sessionStorage` under `rivet-studio-workflow-selection-v1`. The first recovered
editor path supplies a fallback only when no sidebar selection exists. Subsequent
tab changes continue to select their matching tree row. Validate the restored
selection only against a successfully loaded tree: startup loading and API errors
must not discard it. A missing/deleted selection falls back to the active project
when it still exists in the tree, otherwise it clears. Selection restoration does
not issue an open command, and blocked browser storage does not break selection.

When the selected project is hidden by collapsed folders, `WorkflowFolderTree`
highlights the outermost closed ancestor with `contains-selection`. Only visible
folder rows participate; expanding that ancestor moves the highlight to the next
closed ancestor, or removes it when the project is visible. The match uses
normalized absolute paths with a slash boundary, so similarly named siblings do
not match. Its white background alpha is 0.04 (half the 0.08 hover highlight);
hover, rename and drag-over styling retain precedence. This is derived UI state:
it does not expand folders, alter selection or read project content.
`project-tree-activation.spec.ts` covers nested collapse/expansion, sibling paths,
selection changes and the computed hover/highlight colors.

`node-editor-lifecycle.spec.ts` covers a real page reload with multiple dirty tabs,
tab order, active tab and selected row, delayed/failed tree requests, a deleted
selection, and zero reload-triggered server saves. Missing runtime payloads may
still require the selected project read described above; they must never replace
recovered unsaved content.

## Save behavior

Save can be initiated from either context:

- inside the iframe, Rivet owns `Ctrl+S` / `Cmd+S` through `RivetAppHost.ui.keyboardShortcuts.saveProject: true`; the wrapper does not register a competing iframe save listener
- outside the iframe, the dashboard captures the save shortcut, consumes key repeats, and sends `save-project` with `source: "shortcut"`; `useEditorCommandBridge` handles that command through the public `RivetWorkspaceHost.saveCurrentProject()` API and contains unexpected promise rejections from the message-event boundary. When the Evaluations overlay is active, the editor consumes this shortcut command without saving the project because evaluation definitions persist independently. Explicit dashboard Save actions use a separate zero-argument callback, omit the source, and retain normal project-save behavior even while Evaluations is open. The button's DOM handler must explicitly consume the click event before calling that semantic callback; never pass an optional bridge-payload argument callback directly to `onClick`, because React supplies its event as the first runtime argument. Normal handled save failures still resolve `false` and keep Rivet's own failure notification behavior
- save completion is reported through `RivetAppHost.onProjectSaved`, which the wrapper forwards to the dashboard as `project-saved` and uses to promote a matching preview tab by project ID. `project-saved.hasNewerUnsavedChanges` means a newer local snapshot remains dirty, so the dashboard must retain that path's dirty marker. Cancelled and failed saves do not emit this callback and therefore cannot promote a preview
- the dashboard shows the left-card `Save` button only when the selected workflow is the active editor project and the iframe reports unsaved changes through `active-project-unsaved-changes-changed`; publication status such as `Published` or `Unpublished changes` must not drive save-button visibility
- the API validates the saved project payload before persistence and treats the workflow tree/file name as the hosted project title source of truth; if the editor changed `data.metadata.title`, the saved `.rivet-project` is rewritten back to the current tree name
- after a successful save, the hosted wrapper calls `RivetWorkspaceHost.updateProjectMetadata()` with `persistedExternally: true` so all Rivet title surfaces update to the file-tree name immediately without reopening the project, changing the active graph, or manually reseeding Rivet's dirty baseline
- wrapper-owned save code that bypasses Rivet's save command must call `RivetWorkspaceHost.markCurrentProjectClean()` or `markProjectClean()` only after the backend save succeeds, optionally with the exact snapshot that should become clean; do not read or mutate `savedProjectContentDigestsState`, `projectUnsavedChangesState`, or `projectDataUnsavedChangesState` directly
- same-project concurrent save requests are deduplicated by Rivet's workspace host; keep save ownership on this upstream contract instead of restoring wrapper hotkey or internal save-hook overrides
- a save is bound to the originating project ID and its remembered tab path before it crosses an asynchronous boundary. Switching to another tab while it is pending is supported; completion cannot replace the new active tab's path or snapshot, restore stale metadata on the originating tab, or discard newer inactive edits. If that same project is renamed or moved while saving, compare-and-set path updates preserve the newer binding, leave the project dirty, and report `onProjectSaved.pathChangedWhileSaving`; hosted title reconciliation must skip that stale save path
- the API rejects a save, including Save As to an existing path, when the incoming project ID does not match the existing target. The destination project and its dataset sidecar remain unchanged; users must reopen the target or choose a new path
- an in-place save also carries the last explicitly accepted content revision. A remote tree revision creates a persistent Reload/Keep mine decision before any save is sent, even if the local tab is clean. Keep mine changes only that precondition for the next explicit save; Reload replaces the selected tab with the saved version. Filesystem and managed API paths independently reject an old revision with a conflict, so a lost remote event or a later remote save cannot silently overwrite content
- the filesystem backend serializes saves by resolved target path, including simultaneous creates, so two project IDs cannot both pass an absent-target check and overwrite one another
- repeated Ctrl/Cmd+S requests for one project share the in-flight persistence operation. If edits occur after its captured snapshot, Rivet leaves them dirty and does not enqueue an implicit second write
- a successful backend Save remains successful if the later browser checkpoint fails. Recovery retries silently and warns only for unsaved work at risk; it must not suppress `project-saved` or claim the server lost an already-saved project. Download-only providers cannot confirm a durable Save. See [browser recovery](../EDITOR-WORKSPACE-STATE.md#browser-recovery).

That lets the hosted shell behave like a single app even though the editor lives in an iframe.

## Search shortcut behavior

Rivet owns editor-local find/search UIs, but `Ctrl+F` / `Cmd+F` can fire while focus is still on dashboard chrome.

Project-wide find indexes node IDs alongside names, descriptions, types and
configured content fields. Full IDs and partial IDs match case-insensitively,
including queries shorter than six characters. ID matches use the same result
navigation as other node matches, including nodes in another graph.

Search indexes the complete text of configured content fields, including Code,
Code (legacy) and Object JSON templates; the former 12,000-character prefix limit
does not apply to text. Structured non-text values still use the bounded,
cycle-safe serializer. The index is memoized between query edits. Result snippets
reuse its normalized text and collect at most five 300-character excerpts (plus
ellipsis markers), without constructing a range for every occurrence. Dense
matches cannot expand a preview to the entire document; occurrence totals still
count the full content. The shortcut browser suite also searches beyond the old
cutoff in all three node types and opens the matching node in another graph.
Snippet and highlight offsets share a source-position mapping for characters
that expand when lowercased, preserving the location of matches after them.
The mapping runs only when normalization changes the text length, walks the
needed prefix once, and retains only the requested range boundaries.
See the [completed implementation plan](project-wide-search-plan.md) for scope
and regression checks.

Subgraph nodes are also searchable by their referenced project title and graph
name in This project, Same bundle and Other projects modes. Results identify
and open the calling node, including calls in unopened graphs and the node
library. Current unsaved local graph names are indexed; external Saved latest
and Published names remain separate. Search uses the existing permission-checked
preview provider, with at most two concurrent reads, a ten-second read timeout
and one read per external project/version for an unchanged target selection.
Query edits and node reordering reuse the lookups; target discovery is memoized
so typing does not rescan the project. Explicitly closing search or replacing
the project cancels pending lookups. Hiding the panel preserves the session.
Clearing the query also clears its loading/unavailable status immediately.
Target discovery and result indexing share the same last-record-wins graph
selection, so superseded graph entries cannot request obsolete dependencies.
Only display metadata is retained by search, not referenced node payloads.
Loading and unavailable names are reported without hiding other matches. No
execution bindings or saved project data are modified. Recordings use captured
target names without live reads, and published-history lookups retain their
captured call-site context.

The focused App checks are `graphSearch.test.ts`, `subgraphSearch.test.ts` and
`graphBuilder.test.ts`. The headless `hosted-editor-search-shortcuts.spec.ts`
journey covers all three Subgraph modes, separate Saved latest/Published names,
lookup reuse while typing, and navigation to the calling node in another graph.

- inside the iframe, Rivet's normal handlers keep owning `Ctrl+F` / `Cmd+F` for graph search and fullscreen-output search, and the hosted bridge adds a capture-phase fallback that recognizes the physical `KeyF` shortcut before the browser find UI can open
- outside the iframe, the dashboard captures that find shortcut only when focus is not already in the iframe or in a real dashboard text input
- the dashboard prevents the browser find default, focuses the iframe, and sends `trigger-editor-find-shortcut` to `EditorMessageBridge`
- the iframe bridge replays the shortcut on the editor window so the currently relevant Rivet search handler wins, including fullscreen output search when that UI is mounted. If no upstream handler handles the event, the hosted fallback focuses an already-mounted visible editor search input first, then opens graph search only when focus is not in an editor text control and no Rivet overlay is open
- browser-reserved development shortcuts stay browser-owned; in particular the hosted Windows hotkey override must not bind `Ctrl+Shift+I` to graph import, because Chrome uses that shortcut for DevTools

## Copy/Paste behavior

Node copy/paste shortcuts do not cross the editor bridge. Dashboard-focused duplicate is the narrow exception because browsers reserve `Ctrl+D` / `Cmd+D` for bookmark UI before the iframe can see it.

- `Ctrl+C`, `Ctrl+X`, and `Ctrl+V` stay inside the iframe. The shared App `useCopyNodesHotkeys` owns shortcuts, admission and dispatch in both desktop and hosted editors; there is no hosted clipboard module replacement. Copy, paste and delete commands read the current provider store at event time, including consecutive events before a React render. Do not substitute the global default Jotai store or restore a wrapper command implementation.
- `ui.nodeClipboard` opts hosted editors into hovered-node fallback for copy/single-node duplicate (never cut) and capture-phase browser `copy`/`cut`/`paste` events. Omission retains standalone selection-only keyboard behavior. One window listener handles each enabled event type and unmount/policy changes remove it. Inputs, textareas, selects, content-editable targets, textbox roles, focused/targeted dialog controls, open editor overlays, node-edit mode, IME composition and already-consumed events keep ownership; no graph mutation runs behind them.
- Paste and single-node duplicate use the shared editor commands rather than rebuilding node/connection copies. Thus copied wire bends follow the same node offset in desktop and hosted editors, even if the bends were not selected; paste and Alt-drag select copied bends with their new nodes and participate in shared Undo/Redo. Cross-graph paste copies only links internal to the copied nodes. Paste uses current pan/zoom and the shared Data Bus client offset, not a hosted-only coordinate calculation.
- Data Bus channel ordering also uses shared editor commands: new items append, and label drag or Alt+Left/Right reorders existing items. Positions persist in node visual data and V4 project files without changing port identities or execution. Hosted and desktop editors share Undo/Redo and read-only guards. Native drops must match the originating bus/channel payload, even if an earlier drag's cleanup event was lost. Drag-leave distinguishes descendant Nodes from Window/null targets so iframe boundary cleanup cannot throw. See `CANVAS-INTERACTIONS.md` for ownership and regression coverage.
- Hosted node shortcuts reject Alt-modified/AltGr key combinations, matching the desktop shortcut policy. Both paste entry points ignore empty node clipboards rather than clearing selection and adding an empty history step. Paste commands clear stale node hover on Apply/Undo/Redo so overlapping originals cannot block the newly selected copies.
- Clipboard eligibility validates selection and hover against the current graph, including an immediate shortcut after cut/delete before React processes pointer cleanup. A missing target must not duplicate, add history or clear the existing clipboard. The shared copy operation applies the same filtering for context-menu callers and copies only connections internal to the actual copied nodes. Native `dialog[open]` controls retain clipboard keys even when they have no explicit ARIA role, just like role-based dialogs.
- `utils/editorInputLock` is the common global admission check for clipboard and project-tab shortcuts. An ARIA-modal dialog owns input even with `autoFocus=false` or a window-retargeted event; root/body/app `inert` locks also win before graph dispatch. Text-field and dialog-ancestor checks remain separate so a modeless native dialog does not globally disable clipboard commands outside its controls. These checks never move focus or synthesize a replacement write.
- Graph-input deletion confirmation carries a transient target: project ID, graph ID, existing binding-registry token and workspace token. Acceptance rechecks that target in the deletion command before touching nodes/history; switching graphs/projects, rebinding the same project or replacing the workspace makes the old confirmation inert. A current confirmation deletes only its captured IDs, not a newer selection, and keeps normal Undo. This is internal modal state, not a project/recording format or persisted-schema change.
- Isolated clipboard browser fixtures use `mockHostedEditorBootstrap` for configuration and the shared evaluation library, alongside their project API fixtures. They exercise real canvas interactions without relying on an ambient backend to initialize editor persistence.
- `Ctrl+D` / `Cmd+D` is editor-local when the iframe has focus. When an active project is open but focus is still on dashboard chrome, the dashboard prevents the browser bookmark default, focuses the iframe, and sends `trigger-editor-duplicate-shortcut`; the iframe then replays a normal `KeyD` shortcut so the existing Rivet node-duplicate handler owns selection, edit-state checks, and mutation.
- The dashboard does not relay copy/cut/paste shortcuts to the iframe. That approach was intentionally avoided because iframe-focused clipboard events are not reliable at the parent-page level.
- In hosted mode, shortcut reliability depends on editor focus, not dashboard focus. The hosted wrapper therefore explicitly focuses the iframe after `project-opened` and reclaims iframe focus on capture-phase pointer interactions inside `.node-canvas`.
- On those canvas interactions, the hosted editor bridge also focuses the canvas element itself unless the click is on a real form control, and blurs stale editor-local text inputs before keyboard node actions run.
- The shared context-menu hook consumes `ui.contextMenu.releaseFocus` so closing a hosted context menu clears any focused search input instead of leaving a hidden text field intercepting shortcuts. Its virtual pointer anchor and `setFloatingMenu` contract stay editor-owned; do not restore module replacements or DOM-positioning wrappers such as `graph-item-context-menu-pos` or `graph-list-context-menu-pos`.
- Open context menus treat the dashboard and its same-origin `.dashboard-editor-frame` as outside-click surfaces for each other. `useHostedSurfaceDismiss` subscribes to capture-phase `pointerdown` (mouse/touch/pen), `click` (including keyboard/assistive activation) and `contextmenu` on the opposite document only; editor graph/node menus subscribe through `ui.contextMenu.subscribeToExternalDismiss`, and dashboard project/folder/bundle menus use the same helper. Focus/Tab alone does not dismiss anything. It rebinds after iframe loads and removes listeners when menus close/unmount. It never synthesizes input, relays Escape, cancels the original event or moves focus. Ordinary click-away/menu-item behavior, inline text focus, canvas gestures, modal focus locks and desktop menus keep their existing owners. Unavailable/cross-origin or unrelated frames are ignored.
- Editor `pagehide` releases parent-document listeners even when iframe navigation does not run React effect cleanup; `pageshow` resumes a still-open menu restored from back/forward cache. Unmount removes both lifecycle listeners, preventing stale reattachment. Browser regressions verify keyboard activation in both directions and count listener removal through an actual editor reload.
- The production-build focus regression also alternates real project/folder and canvas right clicks: the old menu closes without dismissing the newly opened one. Hover alone must not dismiss a menu, and the first click on a node's edit control must both dismiss the dashboard menu and open the editor. Escape still closes that editor. Dismissal never requires an extra click or sends a server write.
- The hosted wrapper keeps the iframe and canvas focusable for keyboard reliability but suppresses their visible browser focus outline, so the editor does not show a white perimeter when focused.
- Save is still special: it crosses the bridge when initiated outside the iframe, duplicate crosses only for dashboard-focused browser-shortcut recovery, and iframe-focused save/duplicate behavior is handled directly inside the editor context.

## Adjacent hosted execution transport

The editor bridge is not the same thing as the executor/debugger websocket transport. In the Rivet 2.0 integration, the hosted shell loads runtime `/api/config`, mounts the editor through `RivetAppHost`, and passes the configured hosted executor websocket as `executor.internalExecutorUrl`. By default that URL is derived from the current public host as `/ws/executor/internal`; App Settings -> `Node executor proxy` can store an explicit override for deployments that need a different websocket target.

- the iframe app captures the upstream `RivetWorkspaceHost` through `RivetAppHost.onWorkspaceHostReady`, then renders `packages/studio-server-web/dashboard/EditorMessageBridge.tsx` with that handle. The component only composes the bridge domains: command validation and FIFO dispatch live in `useEditorCommandBridge.ts`, command implementations are grouped in the `editorProject*Commands.ts` modules, preview promotion/replacement lives in `usePreviewProjectLifecycle.ts`, recording restoration in `useWorkflowRecordingBridge.ts`, and keyboard/focus capture in `useEditorBridgeInteractions.ts`; executor UI classification stays in upstream Rivet's `useExecutorSession` / `useRemoteDebugger` flow through `executor.internalExecutorUrl`
- executor transport ownership stays in upstream Rivet app code (`useExecutorSession`, `useRemoteDebugger`, `useRemoteExecutor`, and the shared executor-session runtime); the wrapper passes the runtime-configured hosted executor URL and does not alias those transport/debugger hooks
- hosted wrapper code still owns project-open/delete/path-move messages, parent-page save relay, hosted IO adapters, and the hosted File menu visibility policy; upstream Rivet owns workspace transitions, tab close fallback, path moves, command behavior, and the actual save transition
- hosted UI policy uses the upstream `RivetAppHost.ui` seam. The wrapper exposes only `import_graph`, `export_graph`, `settings`, and `get_help` in the iframe File menu, preserving Rivet's command layer while hiding wrapper-owned project create/open/save commands. It sets `projectSettings.showProjectReferences: false` to remove the Project References editor from hosted Project settings; desktop hosts retain it by default. This is a UI restriction only: already saved references remain in project data and can still load or run, so it does not make published cross-project dependencies immutable. It also sets `webApps.desktopPreview: false` so the hosted web-app editor does not show the desktop-only `Run web app` preview action; hosted web apps are launched through published `/apps` and `/apps-latest` routes instead.
- hosted provider wiring is explicit in `hostedRivetProviders`: the wrapper passes `HostedIOProvider`, an injected import/export-capable `HostedDatasetProvider`, hosted environment lookup, and hosted path-policy reads into `RivetAppHost.providers`; stale `ioProvider` and `TauriIOProvider` module aliases should stay removed
- Context is editor-owned and remains keyed by `project.metadata.id` under `projectContext__"<projectId>"` in the existing `project` storage group. Closing/replacing tabs calls `releaseProjectContextState` and retains saved context. After confirmed server deletion, the dashboard invokes `workspace.deleteProjectContext(projectId)`, including for already-closed tabs. App resets live atoms, releases their family entry, removes only that project's key and awaits the recovery flush. The workspace method rejects a failed flush; the bridge reports local cleanup failures and continues independent dataset/session cleanup. Neither operation rewrites project files or deletes server data. No `savedGraphs` module replacement or wrapper-owned storage-key deletion remains.
- `HostedDatasetProvider` extends Rivet's browser dataset provider and prunes the previous IndexedDB dataset rows for the project before importing the authoritative dataset payload from the project load response, so deleted datasets do not reappear from stale app storage
- stale wrapper transport override files were removed after the Rivet 2 seam migration; do not restore `useExecutorSession`, `useRemoteDebugger`, `useGraphExecutor`, or `useRemoteExecutor` aliases unless the upstream seam is removed

Those execution websocket responsibilities are separate from the dashboard/editor `window.postMessage` bridge. The bridge moves open/save/delete/path-move intent between browsing contexts; the Rivet executor session talks to `/ws/executor*`.

### Hosted LLM profile suspension providers

LLM Profile suspension state also does not travel over `window.postMessage`. `hostedRivetProviders` supplies an HTTP-backed `llmProfileHealthStore` for Browser-mode graph runs. It intentionally does not inject `llmProfileHealthAdmin` into the embedded editor: the wrapper-owned Project Settings modal owns the **LLM profile suspension** tab and calls the authenticated `/api/workflows/llm-profile-health` API directly. Browser runs still share the same reliability history with published endpoints, web-app actions, and other server replicas.

For hosted Browser- and internal-Node-mode local graph runs, the same provider exposes an optional local-recording bridge. It is active only when the user enables **Record local graph executions** and the API advertises `GET /api/workflows/local-editor-recordings/capability`. Browser mode gives the generated correlation directly to Core. Internal Node mode includes it in the remote-run frame and attaches an `ExecutionRecorder` to the matching browser WebSocket request before sending that frame. Every captured live run uploads its recorder/project/dataset snapshot after completion, including successful runs without LLM nodes. Replay playback does not create a second recording. Parent and cross-project child recordings share the same correlation; neither persistence path depends on an unhealthy LLM-profile update. A remote executor socket that closes before a terminal frame, or a local snapshot/upload that cannot be retained, reports the correlation as unavailable for any pending health evidence. `POST /api/workflows/local-editor-recordings` is inside the normal authenticated `/api` boundary, resolves the current saved project by stable metadata ID, with an exact relative tree-path fallback for an older or temporarily unindexed client, before verifying its identity. It never reads a raw requested filesystem path, so a stale open-tab path after a rename or move cannot drop replay evidence; it caps the combined UTF-8 payload at 24 MiB, and persists the artifact through the normal Run recordings store as an `editor` run. Server recording configuration and retention still apply. The profile-health record retains only its opaque correlation and eventual recording ID. If capability is absent during a mixed-version rollout, hosted editor runs omit the correlation and retain the explicit `not recorded` explanation rather than a stale pending row. Desktop and external-debugger Node sessions are intentionally out of scope.
Node-mode editor runs reach the same state through `packages/studio-server-executor/src/executor.mts`. That wrapper entrypoint starts upstream `executorHost.mts` with `createProcessorOptions`, injecting an HTTP-backed `llmProfileHealthStore` and forwarding the validated replay correlation without forking the executor protocol. Compose points it at `http://api:80/api/workflows/llm-profile-health`; the Kubernetes backend sidecar uses the backend pod's loopback API. Both authenticate with the proxy token derived from `RIVET_KEY`.

The reliability API owns the clock and rejects caller timestamp fields. Every hosted runtime request must carry a project id. The outer Project Settings modal loads the list only while its **LLM profile suspension** tab is open, refreshes every five seconds, and can list and clear only the active project's entries. Active suspensions use the red operational treatment; profiles awaiting their one recovery attempt and those with a recovery attempt in progress use yellow. This keeps retained recovery state visible without presenting it as an active block. Even a single-profile clear carries that project id, and the HTTP surface exposes no unscoped list or clear operation. The runtime store exposes atomic begin/finish/renew operations; it is not a browser-local cache and does not fall back to local state when the server call fails.

### Subgraph context menus

Cross-project **Go to subgraph** (node header or context menu) extends the active
graph-history trail after a successful open. PgUp returns to the caller project
and graph; PgDn revisits the target. Ordinary graph visits extend the same trail,
and a new visit after going back discards the forward branch. Entries carry
project identity so equal graph IDs cannot select a graph in the wrong project.
History navigation activates existing tabs and restores their live content,
graph-view context and saved viewport; it never reloads an intact tab from disk.
Closed projects and removed graphs are skipped. Manual tab selection continues
to restore that project's own history; saved project history excludes foreign entries.
History actions expose void callbacks through the shared async-error wrapper, so
toolbar clicks and keyboard shortcuts report failures without unhandled rejections.

External Subgraph callers retain **Go to subgraph** and **Rearrange inputs/outputs**.
Port-reorder availability uses the caller's saved target boundary when present,
otherwise the loaded referenced project's exact latest/published version. Never
look up an external graph ID in the caller's project. Reordering stores port order
on the caller node; it does not edit the external graph or its connections.
The saved boundary remains authoritative even if empty or the target preview is
unavailable. The browser regression covers live latest ports and offline published
ports, including saved ordering, target identity and existing connection preservation.
Port ordering uses the stable caller `portId`, rather than the target's current
display name (`id`), so renaming an external input/output does not discard the
caller's order. Both input and output definitions follow this rule.

### Project tab overflow

The project selector reserves the right-hand workspace navigation width so
Evaluations and Data Studio stay at the right edge as projects open. Project
tabs shrink within the remaining space and scroll horizontally once their
minimum widths are reached. Keep that overflow on the project list, not on the
whole top bar, so workspace buttons remain visible and clickable.

### Hosted Evaluations providers

The hosted editor supplies one HTTP-backed `evaluationStore` through `hostedRivetProviders`. This is the complete current `@valerypopoff/rivet2-evaluations` persistence contract, not the deprecated run-only `evaluationRunStore`: it owns the reusable Evaluation library as well as run summaries, immutable dataset snapshots, replay recordings, baseline promotion, and incremental run events. When the managed, chart-owned hosted-Evaluation capability is enabled, the editor submits an immutable project plus normal `.rivet-data` sidecar snapshot and observes the durable run; it does not execute queued trials itself. PostgreSQL claims/leases/fencing drive Node `GraphProcessor` work only from the internal `evaluation` API profile. The public `execution` profile remains reserved for published workflow and web-app traffic. A quota refusal is an explicit `429 evaluation_batch_capacity_exceeded` response and never triggers a second browser/local execution; browser and ordinary remote execution remain the fallback only when hosted coordination is disabled or unavailable before submission. The `/api/workflows/evaluation-runs` surface is behind the global control-plane `requireAuth` boundary. Project predicates isolate operational evidence, but this remains an administrator-wide model rather than per-user project ACLs.

Suites, editable Evaluation datasets, compact baselines, and legacy-migration markers form one server-instance Evaluation library. They are no longer saved into `.rivet-project` or `.rivet-data`. Filesystem mode stores the revisioned singleton and import fingerprints in `evaluation-runs.sqlite` under the app-data root; managed and Kubernetes modes store the same state in PostgreSQL `evaluation_library` and `evaluation_library_imports`. Compare-and-swap revisions prevent two browser sessions from silently overwriting each other, unchanged writes do not advance the revision, and browser writes are serialized locally. Deployments that share one managed database also share this instance-level library and should be treated as one Rivet Server instance.

Hosted project-tab session caches may retain only the legacy Evaluation payload loaded with that project. They must never replace it with the active Evaluation library: upstream treats a supplied payload as a one-time project migration source, so caching the global library per tab could duplicate suites and datasets when a tab is reopened.

Older hosted releases split definitions between project attachments, `.rivet-data`, and browser IndexedDB. On first load, the hosted store reads that browser library and imports it idempotently using a normalized-content fingerprint; server resources win ID collisions and previously unseen resources are retained. Project loading also exposes legacy project/sidecar attachments to Rivet's one-way migration. A hosted project save explicitly flushes the current library before writing the project, then writes only normal Rivet datasets to the sidecar and no Evaluation definitions. A failed server import or library conflict blocks that save, preserving the last legacy copy instead of silently stripping it.

Run evidence remains project-scoped. A content-addressed dataset snapshot is retained before execution, `run-started`, `trial-settled`, and `run-finalized` events durably checkpoint progress, and terminal snapshots preserve user-assigned run names. SQLite uses immediate transactions; PostgreSQL uses transaction-scoped advisory/row locks and workflow foreign keys. Project deletion removes runs, snapshots, and recordings in the same ownership boundary while intentionally retaining the reusable instance library. Filesystem deletion writes a durable tombstone before cleanup to reject delayed writes; managed deletion relies on foreign-key serialization and cascades.

Failed and baseline recordings are pinned, successful candidate recordings expire after their temporary-retention deadline, and each recording is limited by serialized UTF-8 byte size. Listing or opening history reclaims expired temporary artifacts. Duplicate writes preserve existing retention, recording IDs cannot be reassigned to another run or trial, and only explicit retention operations may promote an artifact. Individual run deletion leaves its immutable dataset snapshot available for other historical or concurrently starting runs.

The hosted store still has an unbounded-total-policy gap for run summaries, distinct dataset snapshots, and durable failure recordings. The endpoint-oriented **Run recordings** limits cannot safely be reused for Evaluation suites. A future policy needs Evaluation-specific age, per-suite, and total-byte limits plus an atomic run/snapshot lease, while excluding baselines and manually retained artifacts. The hosted coordinator commits the dataset snapshot, visible run projection, parent scheduler record, and deterministic jobs atomically; It preserves completed work and automatically continues only never-accepted jobs; accepted worker loss is explicit interruption evidence and requires a privileged explicit retry. It does not add hidden retries: only a durable cancel request can produce canceled trial evidence, while heartbeat or fencing loss is interruption. Disabling the hosted capability stops submission and claims, but leaves retained runs inspectable/cancelable and prevents deletion of queued/running scheduler state, so a later re-enable cannot dispatch an orphaned job. The editor session rejects a second fallback/hosted start while a hosted run is active, so Stop always targets the execution it started.

New writes use the EvaluationRun version-2 envelope, separating execution state, quality status/reason, accounting completeness, and evaluation-versus-benchmark purpose. The HTTP boundary covers current scoring statuses such as `scored`, `scores-complete`, and `scores-incomplete`, and compile-time exhaustiveness guards fail the API build when upstream status unions expand. SQLite, PostgreSQL, and the HTTP client normalize older retained runs on read without rewriting historical rows. A normal evaluation needs a required quality criterion; an execution benchmark may intentionally remain `not-evaluated`, and missing provider pricing makes accounting partial unless a configured cost threshold requires it.

## Key files

- `packages/studio-server-shared/editor-bridge.ts` - shared message types, guards, and helpers
- `packages/studio-server-shared/workflow-types.ts` - workflow project types plus managed and published-version preview virtual path helpers
- `packages/studio-server-shared/workflow-recording-types.ts` - recording IDs and virtual replay path helpers
- `packages/studio-server-web/dashboard/DashboardPage.tsx` - dashboard composition root that wires the bridge, sidebar, and editor iframe together
- `packages/studio-server-web/dashboard/useEditorBridgeEvents.ts` - dashboard-side message listeners and outer-page save shortcut capture
- `packages/studio-server-web/dashboard/useEditorCommandQueue.ts` - pre-ready command buffering
- `packages/studio-server-web/dashboard/editorBridgeFocus.ts` - iframe/canvas focus helpers and save-shortcut detection
- `packages/studio-server-web/dashboard/EditorMessageBridge.tsx` - editor-side bridge composition and editor-state projection
- `packages/studio-server-web/dashboard/useEditorCommandBridge.ts` - serialized dashboard command validation, dispatch, and acknowledgement ordering
- `packages/studio-server-web/dashboard/editorProjectOpenCommands.ts` - normal project open, preview replacement, and disk refresh commands
- `packages/studio-server-web/dashboard/editorDetachedProjectCommands.ts` - recording, published-version preview, and compare commands
- `packages/studio-server-web/dashboard/editorProjectLifecycleCommands.ts` - project delete and path-move commands
- `packages/studio-server-web/io/hostedProjectRevisionTracker.ts` - accepted and pending remote revision state plus the local save gate
- `packages/studio-server-web/dashboard/usePreviewProjectLifecycle.ts` - preview-tab ownership, replacement safety, and promotion
- `packages/studio-server-web/dashboard/useWorkflowRecordingBridge.ts` - recording artifact load/cache and replay activation
- `packages/studio-server-web/dashboard/useEditorBridgeInteractions.ts` - editor-side save/find/duplicate focus and keyboard capture
- `packages/studio-server-web/dashboard/HostedEditorApp.tsx` - `RivetAppHost` UI policy, callback forwarding for active project, open project count, saved project events, and workspace-host readiness
- `packages/studio-server-web/dashboard/useReconcileHostedProjectTitleAfterSave.ts` - save-completion title reconciliation through `RivetWorkspaceHost.updateProjectMetadata`; do not mutate active project, opened snapshot, or dirty-state atoms from wrapper code
- `packages/studio-server-web/dashboard/hostedRivetProviders.ts` - explicit provider overrides passed into `RivetAppHost`
- `packages/studio-server-shared/llmProfileHealthHttpStore.ts` - authenticated runtime and Project Settings clients for durable LLM Profile health
- `packages/studio-server-executor/src/executor.mts` - wrapper executor entrypoint that injects the server-backed health store into Node-mode runs
- `packages/app/src/hooks/workspaceHost/useWorkspaceHostProjectCleanup.ts` - editor-owned close cleanup and explicit durable context deletion through the public workspace API
- `packages/studio-server-web/dashboard/useOpenWorkflowProject.ts` - hosted path loading, duplicate-id checks, and open/replace-current or opening-tab completion calls through the captured `RivetWorkspaceHost`
- `packages/app/src/hooks/workspaceHost/useWorkspaceHostReplaceProjectSnapshot.ts` - explicit active/inactive tab snapshot replacement for reloads
- `packages/studio-server-web/io/HostedDatasetProvider.ts` - abortable, guarded replacement of project datasets in one transaction, with separate explicit deletion cleanup
- `packages/studio-server-web/io/HostedIOProvider.ts` - API-backed project loading/saving plus replay and published-version preview loading
- `packages/app/src/hooks/useCopyNodesHotkeys.ts` - shared clipboard admission and event dispatch; hosted options come through the public UI config
- `packages/app/src/hooks/useContextMenu.ts` - shared menu lifecycle/positioning, with hosted focus release and external dismissal supplied through `HostedEditorApp`'s `ui.contextMenu` contract
- `packages/studio-server-web/dashboard/useHostedSurfaceDismiss.ts` - same-origin, cross-document context-menu dismissal without input forwarding; lifecycle regressions in `tests/editor-bridge-focus.test.ts`, browser focus/typing/menu checks in `playwright-observe/hosted-modal-focus.spec.ts`
- `packages/studio-server-web/hosted-editor.css` - hosted global CSS that suppresses visible canvas focus outlines
- `packages/studio-server-web/dashboard/HostedEditorApp.tsx` configures the shared host UI contract to show project titles without backing filenames in both loaded and opening editor tabs. Keep this behavior in `RivetAppHostUiConfig.projectTabs`; do not restore source-text transforms against App components.
- `packages/studio-server-web/vite-aliases.ts` - Vite alias wiring that redirects hosted builds to tracked wrapper overrides
- `packages/app/src/host.tsx` - upstream Rivet 2.0 host seam that provides the editor providers, storage bootstrap, and external executor URL wiring
