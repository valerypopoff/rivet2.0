# Decision AI node family (internal Classifier contract)

## Inline and profile token pricing

Decision AI run in **Inline** mode and Decision AI Profile share the LLM **Token pricing** editor: local system
rates plus an optional flat USD-per-million-token override (`tokenPricing`). Input
and output rates are mandatory when enabled; zero is valid, missing/negative/
nonfinite values fail configuration. Cached-read and cache-write rates are optional.
OpenAI Decisions reports cache reads/writes under `usage.input_tokens_details`
([API guide](https://developers.openai.com/api/docs/guides/decisions#reuse-shared-input-with-prompt-caching)).
Its provider opts into `cacheTokenUsageSupported`: `cached_tokens` and
`cache_write_tokens` are subsets of `input_tokens`. The shared cost calculator
prices `(input - read - write) * inputRate + read * readRate + write * writeRate`
plus output usage, divided by one million. Explicit prices replace automatic
rates and tiers; omitted cache prices fall back to that override's input rate.
Catalog Luna rates, verified 2026-10-30, are $0.10 input, $0.01 cache read,
$0.125 cache write and $0 output per million tokens. Above 272,000 total input
tokens, automatic input/cache rates double for the whole request. The UI's
default-rate action uses the shared pricing normalizer to copy known cache rates
while excluding automatic tier metadata from flat overrides.
Legacy receipts without details retain aggregate input pricing. When a breakdown
is present, both counters must be reported, including explicit zeros. Partial or
malformed details, negative/fractional/unsafe counts or cache subsets exceeding
total input leave cost unknown while preserving valid answers
and raw native Usage/Response Body. Other providers do not opt in and continue
using their aggregate contract, regardless of unrecognized extra metadata.
Both inline and Profile results and physical-attempt receipts use this one cost
function. Failed answer validation retains valid paid usage, so fallback/run
statistics include those estimates. Receipt and recording schemas are unchanged;
raw cache counters remain in native Usage rather than being copied into traces.
For local HTTP verification:

```sh
postman simulation run postman/simulations/rivet-openai-cache.sim.yaml --port 4934 --no-history --output ndjson
yarn workspace @valerypopoff/rivet2-core exec tsx scripts/check-openai-cache-simulation.mts
```

Run both in the same network context and stop the listener afterwards. The
[simulation evidence](../postman/simulations/rivet-openai-cache.context.yaml)
separates the verified client behavior from untested live-provider assumptions.
The pricing editor explains when Rivet prices total input and output tokens
without cache rates. Providers may still report a modality breakdown. Core catalog
entries use optional `aggregateTokenUsageOnly` metadata for the verified Jev,
Liquid, Microsoft Decision-1, Gemini Decision 2, Perplexity, SubQ and Baseten models. Only a matched
static model shows the notice; absent/blank Model resolves to its provider
default. OpenAI and unverified custom models do not show that claim. Model input
ports hide it because the actual model is determined at runtime. This metadata
controls explanatory text only, not execution, pricing rates or saved model IDs.
Pricing lives in its own initially collapsed **Token pricing** settings group,
shared with LLM nodes via `getTokenPricingEditor`. Folding is presentation-only
and preserves settings. The panel labels stored rates **Default rates**, offers
**Use default rates**, and states that manual overrides are optional.
In **From profile** mode the inline editor is hidden and only the selected
profile owns pricing, even if the node retains old/invalid inline values. Inline
prices are validated and detached before dispatch, then that same snapshot is
passed to attempt accounting and the successful Cost/Usage projection. Invalid
active rates fail before HTTP. Mode switches retain saved inline settings;
export-to-profile copies rates without sharing the source object's identity.

`getClassifierSystemTokenPricing` displays the selected model's catalog entry,
including its long-context tier where present. Unknown custom models stay unknown
unless explicitly priced. Manual rates replace automatic context tiers and model
alias pricing checks for that profile, not the request's model selection. They
never alter API payloads. `profileExecution.ts` passes each candidate's detached
prices to the provider's physical-attempt accounting and the successful node output.
Rejected answer batches with usable usage retain that attempt's estimate. Run
statistics include all observed attempts, not just the successful fallback output.
Missing usage stays unknown. Changing prices does not reset suspension identity
or recalculate retained recordings; no database/schema change is required.
Authored profile resolution canonicalizes optional price fields before the strict
JSON snapshot: clearing a cache field must omit it, not leave nested `undefined`
that fails until save/reload. This does not relax JSON validation on incoming
programmatic/serialized profile values. The editor patches the latest owning
node, removes cleared keys, and ignores delayed field edits after an override is
disabled. Regression tests cover batched sibling edits and clearing both caches.
Normalized profile values must also omit absent `sourceNodeId`/`profileName`
properties rather than emit `undefined`. An individually valid value must remain
valid when composed into an Array fallback chain; blank authored titles are
absent display metadata, not a malformed nested JSON field. Keep strict rejection
of accessors, sparse arrays and non-JSON external values unchanged.

See `tokenPricing.test.ts`, `ClassifierProfiles.test.ts` and the shared profile UI
regressions in `llm-credential-names.spec.ts`.

Decision AI is the visible name of the first-party Classifier family, not a new
runtime primitive or plugin. The palette group is **Decision AI**; nodes are
**Decision AI Question**, **Decision AI Profile** and **Decision AI run**.
Settings, port labels, profile suspension, Run Activity and the Response Inspector
use the same terminology. The editor's fixed `addContextMenuGroups` list must
include that group: registration alone does not make a node discoverable.

This is a presentation-only rename. Keep `classifierQuestion`, `classifierProfile`,
`classifierEvaluate`, `classifier-config`, port/data keys, provider settings,
`classifier-settings`, health families, API paths, events and documentation URLs
unchanged. No project or database migration is required. New nodes use the new
default titles; the editor aliases exact old default titles by node type without
rewriting saved projects. Custom titles are never renamed, and editing a title
still edits the actual stored value. Legacy Jev migration retains its existing
serialized behavior. User documentation keeps its existing `classifier-*` IDs
and links while using Decision AI labels.

The canvas, node-settings read view and Run Activity use the same exact-default
display aliases. Run Activity search sees the displayed name; journals retain
their original titles. The hosted suspension screen also aliases exact default
profile names, including retained health records whose node is unavailable.
Custom names (including whitespace-padded titles) and other node/family names
are not rebranded. Reading labels never changes project contents or health keys.

Newly emitted first-party validation, credential, preparation, provider and
profile-chain diagnostics also use Decision AI terminology at their source.
The exported `ClassifierProfileExhaustedError` and `ClassifierProviderError`
classes keep their names and `instanceof` behavior; their human-visible `name`
prefixes are `DecisionAIProfileExhaustedError` and `DecisionAIProviderError`.
Failure kinds, HTTP status, serialized family/port keys and error-cause behavior
are unchanged. Default/unnamed profile labels use Decision AI in summaries and
attempt details without rewriting recorded profile identities; authored names
such as `My Classifier route` remain authored names. Never globally replace text
in provider responses, custom titles, or saved recordings to achieve branding.
Old recordings retain their original diagnostic text and remain replayable.

`getProfileDisplayName` is the shared family-aware alias for profile summaries,
Response Inspector, web-app traces and Run Activity labels/search. Alias only an
exact `Classifier Profile` name in the `classifier` family. Preserve nonblank
authored names during configuration normalization, including surrounding spaces;
trimming before the alias check would incorrectly rebrand a custom title. Layout
may trim after that check. Search includes both raw and displayed names without
mutating journals, provider diagnostics or health identities.

The missing-credential regression exercises the real Profile-chain failure:
`Decision AI profile chain exhausted.` and `Decision AI Profile API key is not set.`
must agree in the summary and attempt details, make no HTTP call and preserve
internal class/family identity. The Node-hosted web-app inspector uses the same
Decision AI request labels as the editor; rebuild/check its generated client after
presentation changes. Browser replay covers both current and legacy errors,
including full output, Response Inspector and Run Activity, while preserving
authored profile names and raw diagnostic bodies.

After changing provider model labels or authoring documentation, regenerate both
Graph Builder catalogs with `yarn check:graph-builder-node-specs --write` and run
the same check without `--write`. CI validates the help and specification files
together; updating the visible node labels alone leaves stale generated help.

Regression coverage checks registered types, port IDs and configuration keys in
Core, exact-title aliases and unchanged recorded journals in App, and retained
profile names/health identities in the hosted UI. The headless node and recording
observers exercise those labels through actual menus, settings and playback.

## Built-in type and documentation integration

Evaluate's **Outputs** settings use concise labels: **Usage details**, **Request
body**, **Response body**, **Decision AI attempts**, and **Decision AI profile
summary**. The section already communicates output intent; stored `output...`
setting keys, visibility conditions and port IDs are unchanged. Newly added
Decision AI run nodes use the same header-only default palette color as LLM
Chat (`--node-color-6`) through the shared node-creation color map. Saved node
colors and the editor's default-color opt-out are preserved; this does not recolor
existing projects.

Adding a profile family must also update the global-variable codec, the complete
coercion compatibility matrix, and the editor's node-documentation URL map.
Scalar/array `classifier-config` ports remain incompatible with `llm-config`.
Deferred ports retain the existing permissive wiring policy, but resolving their
values still rejects conversion between profile families. Object conversion is permitted, with provider-specific validation
at Evaluate's bounded boundary. Project global variables accept version-1
profile envelopes using the same structural rules as LLM profiles. The codec
preserves values rather than resolving credentials; explicitly persisting a
resolved profile also persists its credential, so use Profile nodes for secrets.

The Classifier Profile reference page must be registered in the editor Help map,
Node Reference index and documentation sidebar. `GlobalVariables.test.ts`,
`coerceType.test.ts` and `nodeDocumentation.test.ts` enforce these contracts;
include them when validating a new built-in type, not only the node's own tests.

## Profiles and ordered fallback

### Timeout ownership

Decision AI run has no configurable or implicit overall execution deadline.
`timeoutMs` and `profileChainTimeoutMs` are no longer read, defaulted or exposed
by the node, even if old project data still contains them. There is no legacy
timeout migration or fallback. Extracting a Profile no longer converts an old
run timeout into its response timeout; new profiles keep their own 500 ms default.
Only an enabled, host-backed Profile response timeout bounds a provider attempt,
including its retries and waits. Inline calls and profiles without active
suspension wait until completion, provider failure or explicit caller cancellation.
Byte/work/depth limits, bounded health operations and the diagnostic-body cap
remain independent safety mechanisms. Direct programmatic provider/fallback APIs
may still receive an explicit deadline; the run node does not supply one.

Unbounded requests still honor the complete configured retry cooldown or provider
`Retry-After` delay. Waits longer than JavaScript's 2,147,483,647 ms timer limit
use cancellable chunks; never clamp the requested wait or overflow it into an
immediate retry. Active Profile response deadlines continue to bound retry waits.
Regression coverage advances mock timers across the chunk boundary and verifies
both exact retry admission and cancellation without contacting a provider.

The Profile inspector mirrors the LLM Profile's collapsible suspension section:
host-capability notice and enable toggle, followed by response timeout, failure
threshold, rolling failure window and suspension duration only when enabled.
Each setting retains the corresponding LLM hint, adapted for classifiers. With
suspension disabled, only the notice and toggle appear inside the section, just
like LLM profiles.
Classifiers are non-streaming, so there is no stream-inactivity field. Their
response deadline sits inside the section, immediately after the toggle. The
entire suspension policy, including response deadlines, is inert when disabled
or without an executing project and host-supplied health store, matching LLM
profiles. Saved profile values remain intact when disabled. Do not describe response deadlines as
independent of suspension, or suspension itself as merely skipping a profile.

Both families import the same concise notice, toggle and failure-policy hints
from `model/profileSuspensionHints.ts`; do not maintain family-specific copies.
Classifier batch deadlines and LLM first-output/stream deadlines retain short,
execution-specific hints. Presentation tests compare the actual shared editor
hints across both families to prevent wording drift.

Timing editor defaults, bounds and steps use **stored milliseconds**, with
`storageMultiplier: 1_000` converting to displayed seconds. Profile defaults
come from the same constants as runtime resolution: 0.5 seconds for response,
three failures, 300 seconds for the rolling window and suspension.
Reading defaults never writes them to the node or reinterprets explicit
saved values. The 500 ms response default applies to new profiles and absent
settings; explicit saved timeouts remain unchanged. The profile response timeout
accepts fractional seconds with millisecond precision (minimum and step: 0.001
seconds); for example, 0.25 seconds stores 250 ms. The failure window and suspension
duration retain a one-second editing step. Tests cover native definitions and
rendered defaults, fractional response deadlines, constraints, hints and toggle
behavior.

`ClassifierProfileNode` produces a version-1 sensitive `classifier-config` value containing resolved provider/model/credentials and optional suspension policy. `classifier/profile.ts` owns selection, validation, cumulative chain limits (1–128 candidates), timing and route identity. Classifier and LLM configuration types are intentionally distinct. Missing credentials make a candidate unavailable; invalid authored configuration fails instead of being hidden by fallback.

Evaluate keeps legacy Inline mode as the default. From profile hides inline configuration inputs and accepts one profile or a preserved ordered array (including Array's `any[]` output). It has no total chain deadline and ignores old run-node timeout values. When hosted suspension is enabled, profile response budgets default to 0.5 seconds and include retries and their waits. These are repeated requests to the same provider (automatic transport/rate-limit retries and Evaluate's opt-in non-200 retries), not attempts of subsequent profiles. Each candidate gets one budget, not a fresh timeout per retry; a short budget may expire before a retry can occur. When suspension is inactive, no response timeout is applied; caller cancellation remains active. Profiles use one cumulative cancellation-aware validation/snapshot traversal, rather than a whole-chain scan plus fresh per-candidate scans. Shared State/questions are validated and detached before health or provider calls. A candidate's unsupported evidence fails that candidate without discarding content; malformed shared evidence fails the node before attempts. The first validated response wins. There is no cross-candidate answer merging, numerical reinterpretation or stream timing.

`classifier/profileExecution.ts` runs classifier-specific fallback while reusing bounded health operations and atomic permits from the LLM reliability infrastructure. Transport/timeouts/408/429/5XX count once per failed candidate, not per physical retry. Non-cancellation response-body read failures are transport failures; invalid UTF-8/JSON is response parsing, while an invalid answer shape is response validation. Authentication, input/capability failures, malformed responses and cancellation finish permits as ignored. Suspension is opt-in and requires an injected `llmProfileHealthStore`; its absence disables durable suspension, not fallback. Health-service errors fail open with bounded diagnostics, and stale completions cannot resurrect cleared entries. Classifier keys use a separate namespace and `family: classifier`; legacy entries without a family are LLM. Provider/model/credential and project/source-node identity determine health; display-name/policy edits do not reset it.

The non-2XX suppression switch applies only when all attempted candidates ended in HTTP rejection. Mixed configuration, transport, timeout or response-validation failures still throw unless Catch all exceptions is enabled. Classify terminal candidate errors rather than physical retries, and never infer the entire chain's failure category from its last diagnostic cause.

Graph runs have no overall deadline to expire during health completion. Profile-owned provider response timeouts remain enforced through response validation. Direct programmatic fallback callers may still supply a deadline, which is checked after provider/health completion and cannot become a late successful result. Health-service failures remain fail-open, with fixed safe diagnostics rather than potentially sensitive service exceptions. Fully suspended chains make no provider calls; concurrent expired suspensions admit only one recovery probe.

For direct callers that supply an explicit deadline, failed-request health cleanup observes that deadline: expiration overrides HTTP-only suppression, even on the final candidate, and records a timeout decision. Cancellation during admission or completion must never become caught outputs or advance fallback; a late admitted permit is finished as ignored without calling the provider. Regression tests cover these races using controlled clocks and promise gates, rather than timing-dependent sleeps.

The existing `llmProfileAttempt` event gains an optional family discriminator and non-streaming `response` timeout kind. Existing recording/debugger/activity paths carry it without a second event bus. Provider-internal failure classifications are mapped to these public fields, not spread into strict recording events. Optional `classifierAttempts` and `classifierProfileSummary` outputs contain sanitized decisions, not bodies or credentials; caught exhaustion retains them. Summaries use the terminal execution outcome and its safe failure explanation, ignoring health-service observations: an earlier successful receipt cannot hide a later deadline failure, and a health-update failure cannot relabel a successful candidate. Successful native bodies and Evaluate's Usage/Cost outputs remain from the winner.

Failed calls retain enabled request/response diagnostics through the existing
`setFailureOutputs` terminal channel (including split invocations, debugger
delivery and recordings), not graph-semantic partial results. Catch all exceptions
and HTTP-only suppression also retain this evidence, while Answers/Usage/Cost
remain excluded. Provider callbacks are opt-in and separate from attempt events;
disabled body diagnostics do not parse a second request representation or read
rejected response bodies. Bodies belong to the last prepared physical attempt;
request capture proves construction, not remote delivery. Starting an attempt
clears its predecessor's response. A later configuration-only candidate does not
invent an HTTP exchange. Missing credentials before preparation produce no
request body. Successful fallback still projects only the winner's bodies.

Classifier chain errors include every failed physical attempt's category, attempt
number, profile name (when present), HTTP status and safe explanation even when
the optional Attempts output is disabled. Attempt details keep the one-based
profile index to distinguish duplicate names; older/unnamed attempts keep the
`Profile N` fallback. The compact profile summary reports retry counts, suspension recovery
time and reliability-service warnings without changing the terminal provider
outcome. Preparation and pre-dispatch deadline failures must also have a visible
reason; explanations are bounded and redact the candidate's API key. Shared Run
Activity and Response Inspector preserve classifier timeout reasons as they do
LLM failures. None of these projections embeds captured response bodies or
traverses arbitrary error causes; full error causes and opt-in bodies remain
potentially sensitive diagnostic evidence.

Rejected HTTP bodies are read only on the terminal physical attempt, using the
existing 8 MiB/JSON work limits and at most one additional second (never beyond
the current deadline). A stalled/missing/oversized body cannot replace the HTTP
failure or delay fallback indefinitely. Parsed objects retain their native
shape; non-JSON text and non-object JSON use an object envelope `{ raw: value }`.
Interrupted/over-limit bodies are unavailable, not fabricated or truncated.
Response-body observers receive a detached copy of bounded decoded JSON. They
cannot repair an invalid response, alter successful answers/usage, or affect
pricing. This extra copy exists only for opted-in body diagnostics; request and
response work remains bounded by the existing limits. Check the operation again
after diagnostic collection: caller cancellation and active profile or explicit provider deadline expiry
must not be converted into suppressible HTTP-only failures. The diagnostic-only
one-second cap does not change the original HTTP failure while the overall
operation remains active. Use the same retry decision for both diagnostic
collection and dispatch so their policies cannot drift.
Recheck admission after the request observer too: cancellation or deadline
expiry there must prevent dispatch, not merely reject a response afterward.
Retained attempt histories and observer payloads have separate ownership,
including their small usage receipts. Pass detached attempt metadata to
observers so they cannot rewrite a chain's failure explanation or accounting
history. This does not copy projects, request bodies or runtime state.
Caller cancellation during transport or successful-response body receipt emits
one physical `outcome: aborted` event without a provider-failure category;
preserve the original cancellation reason, do not retry/fall back, and finish
health permits as ignored. Do not also manufacture a configuration failure for that same
physical abort. Recording/activity consumers already support this common
outcome; no new event bus or storage format is required.
Preparation cancellation likewise has no configuration-failure category, and
must release an acquired health permit without dispatching a request.
Bodies may contain sensitive authored/provider content and are explicit opt-in
outputs; authentication headers are never captured. Safe attempt explanations
redact the current API key, are bounded, and never incorporate raw transport
causes or rejected provider bodies. Failure-output observers cannot replace the
original failure. Regression coverage includes inline/profile throw/catch/status
suppression, invalid JSON/answers, candidate body pairing, opt-out, split terminal
recordings and browser playback of classifier diagnostics.

Physical request events retain an optional `classifierUsage` receipt containing only safe nonnegative integer input/output token counts and, when pricing recognizes the requested/returned model pair, `estimatedCostUsd`. A decoded response with invalid answers can still carry usable usage; malformed JSON, unsafe counts and unread receipts cannot. No raw model string, response body or credential is copied into receipts. Attempts, debugger/recording replay and Response Inspector expose those receipts; the inspector's aggregate token/cost summary includes known failed-attempt receipts and marks unpriced or unavailable request costs **partial**/**unknown**, never free. Health observations, configuration failures, suspension skips and unreached candidates are not additional physical requests. Estimates do not claim to represent the provider's invoice.

The shared Configuration editor offers undoable extraction to a Profile. It moves active model/key wires (including midpoints), partitions recoverable connections, preserves State/question wires, copies response timing and retains Evaluate-owned retry/output controls. Extraction uses the editor's ordinary node-creation path and preferences; undo/redo preserve the generated node identity and wiring. Profile and Evaluate obtain provider/model/credential settings from the same definition helper, without constructing temporary nodes. Studio Server's separate Classifier profile suspension tab uses the same durable JSON-backed store and recording contributor links, with family-filtered list/reset operations; clearing classifier history cannot clear LLM history. No new health database/schema version is required. All existing host injection paths also support classifier identities.

Regression coverage lives in `ClassifierProfiles.test.ts`, the extraction domain tests, durable-store family tests and `jev-nodes.spec.ts`. Mock HTTP checks assert inline/profile parity across all registered providers; they do not prove live credentials or provider availability. Run Activity and Response Inspector preserve classifier-family events and use non-streaming response-timeout labels. Regenerate the graph-builder catalog and the Node package's hosted web-app client after changing built-in node metadata or trace validation contracts.

Response Inspector uses family-neutral **Profile fallbacks** and **Profile attempts** labels because a trace can include LLMs, classifiers, or both; the shared counters must not imply that classifier fallback was an LLM call. Classifier failures include optional typed `failureKind` diagnostics: configuration, capability, authentication, transport, HTTP, timeout, response parsing or response validation. The inspector renders this category; old recordings without it remain valid. HTTP 401/403 retain HTTP failure-control semantics but are classified as authentication in diagnostics. Categories and sanitized errors never depend on matching provider error text.

### Editor response inspection and activity

Classifier Evaluate uses the same eye action and `AgentResponseInspector` as LLM
Chat, in both inline and fullscreen output, including failed executions. The
shared `buildModelInvocationTrace` selects one exact root/graph/node/process;
the additive `classifier-invocation` scope uses recorded whole-node duration
on replay. Old/frozen executions without trace evidence show **Trace
unavailable**, not fabricated requests. Inspection does not depend on enabling
Classifier Attempts, Profile Summary, or body outputs.

Classifier inspectors show status, duration, physical request count, retries,
fallbacks, safe token receipts and estimated cost. **Classifier requests** lists
each physical attempt with profile name, provider/model, HTTP status, failure
category/reason, duration and reported usage. **Profile attempts** retains
configuration, suspension, recovery, fail-open and unreached decisions. Chat
rounds, tools and reasoning-token metrics are omitted from classifier-only views.
Cache counters stay in native Usage; classifier receipts carry the adjusted
cost rather than adding separate cache metrics to the trace. Decision AI requests
group adjacent retries from the same profile invocation beneath one profile name
and provider/model heading. Numbered attempts retain bold stage labels, failure
categories, HTTP status, timing, usage, cost and original error text. The shared
Profile attempts section groups LLM and Decision AI decisions in the same way;
chat-round headings apply to LLM evidence. Mixed response traces retain both
families. Per-request duration covers transport, reading and validation, not
retry waits; the whole-node duration includes preparation and waits.

Core's renderer-independent `AgentResponseTracePresentation` owns profile-row
labels and legacy classifier-request counting for the editor, Run Activity,
React web-app preview and generated Node web-app client. A physical request
without a receipt explicitly shows **usage not reported** and **cost unknown**;
older requests without timing show **duration unavailable** rather than zero.
Health/configuration rows do not imply a billable request. Hosted mixed traces
also expose classifier requests and profile decisions, without duplicating the
physical classifier rows in both sections. Keep the generated client checked
after changing this presentation contract.

Run Activity categorizes Evaluate as model activity even when it fails before
HTTP, previews **Answers**, exposes **Inspect response**, and includes it in
**Models and tools**. Profile names and classifier family are searchable;
expanded rows preserve HTTP status, reasons, timing and usage, with the same
presentation helper as the inspector. The root header accounts for classifier
requests and failed-attempt receipts through Core's
`summarizeAgentResponseCalls`, not another accounting implementation. Health and
unreached decisions do not count as physical requests. Capped journal evidence
is labelled **retained evidence only**, with unknown/partial cost rather than
a complete total. Bodies remain in existing opt-in outputs, never copied into
trace metadata or the journal. Recording/debugger paths preserve additive
`durationMs` attempt metadata; no new event bus or recording version is needed.
Legacy redelivery of an identified attempt retains its observed request
identity, timing and safe usage receipt; it never increments the request count.
An open Run Activity inspector follows that exact invocation's live evidence
through completion. Whole-invocation journal caps also make root accounting
incomplete, not just per-request caps.
Profile-attempt row caps cover both requests and decisions. The inspector uses
a combined notice rather than claiming all omissions were decisions. Legacy
request counts inferred from capped rows are labelled **retained evidence only**;
explicit summary counts continue to represent the pre-cap total.

The end-to-end Core graph regression runs the real Profile → Array → Evaluate path in normal and split modes, and after serialization, prefab resolution, bundle validation and cross-project profile loading. Only node settings are serialized; resolved credentials are runtime-only. `helpers/classifier-health-contract.ts` exercises competing stores, single recovery ownership, renewal, stale-result/reset fencing and recording contributor links against independent PostgreSQL pools in `test:async-managed`.

Successful chains emit `outcome: skipped, skipReason: unreached` for remaining profiles. These events appear as **not reached**, not as suspension, and do not inflate the Response Inspector fallback counter. Run Activity retains both `failureKind` and `skipReason` during live execution and replay; neither carries provider bodies or credentials.

Managed health transitions use PostgreSQL's clock. Recovery contract tests wait
the duration between the store's `updatedAt` and `openUntil`, not the difference
between a database timestamp and the test host's clock; Docker/remote clock skew
must not turn a still-open circuit into a false recovery-ownership failure.

## Perplexity Decisions

Provider `perplexity` calls the fixed native `https://api.perplexity.ai/v1/decisions`
endpoint using Bearer authentication. Default model is `pplx-decider-v1.1-27b`;
`pplx-decider-v1-27b` is also recognized for images and pricing. Default credentials
are `perplexityApiKey` / `PERPLEXITY_API_KEY`; saved Classifier settings and API Key
input follow the ordinary provider-scoped precedence. Node execution is required.
There is no Sonar/chat fallback, SDK, endpoint setting or separate host adapter.

`classifier/perplexity.ts` preserves JSON State and maps shared ordered image
evidence to native `image_url` parts **inside State**, not a top-level `images`
field. Text-only messages retain the shared newline format. The internal
`checkRequest` hook validates already-detached State/questions without another
project-sized copy. Requests have at most 128 questions. Images must be inline
PNG/JPEG/WebP with at most 2,048 32-by-32 tiles per image (conservative round-up);
GIF, URL images and null Score levels fail before network IO. Native
top-level image parts in structured State receive the same checks and 128-image
cap; arbitrary nested JSON evidence is not recursively reinterpreted. Unsupported
capabilities may advance fallback but do not count toward suspension. Never split
the batch, resize or silently discard evidence.

The shared 32 MiB request bound still applies. Perplexity's input-token limit
(under 262,144) remains provider-enforced: Rivet has no exact provider tokenizer.
Cost uses the recognized requested/returned model pair and reported input tokens
once, at $0.02/MTok input and free output; unknown models remain unpriced. Physical
attempt receipts, retries, deadlines, credentials and health remain shared.
See the [native API contract](https://docs.perplexity.ai/docs/decisions/quickstart).

`PerplexityDecisions.test.ts` checks native mixed batches, inline/profile parity,
ordered evidence, dimensions/formats, raw image-part bypass prevention, complete
batch fallback and receipt pricing. The shared saved Profile → Array → Evaluate
fixture runs Perplexity in normal/split Node modes. `jev-nodes.spec.ts` verifies
provider/model/key defaults, extraction and saved key controls. Mock HTTP tests
do not prove live account access or model availability.

## Ownership and provider contract

### Model selection UI

The provider registry owns curated `modelOptions` (ID/label pairs), separate from
pricing groups and image capabilities. Every built-in provider supplies at least
its default; multi-model providers expose all currently supported catalog entries.
These are suggestions, not a runtime allowlist. Custom model names continue to
use the existing string field and ordinary provider validation.

`getClassifierModelEditor()` supplies one `ClassifierModel` custom editor to both
Evaluate and Profile nodes. The app implementation is shared by desktop and
Studio Server; it does not fetch catalogs or credentials. It reuses the normal
dropdown, text field and input-port toggle. An absent or blank saved Model shows
the provider's default model as selected. There is no separate Default menu
entry. Rendering this implicit selection does not write to the graph; choosing
a listed model pins its exact ID. Blank saved models continue to follow the
provider default at runtime and when switching providers.
Known parameter counts appear once after the model name in parentheses with a
lowercase `b`, e.g. **Joey-1 (2b)** or **pplx-decider-v1.1 (27b)**. Perplexity's
verified `-27b` ID suffix becomes the display suffix rather than repeating it;
other model IDs do not automatically inherit that size. Labels are shared by
inline and Profile inspectors; saved IDs, input-port values and request bodies
stay unchanged. Catalog tests check the exact ID/label pairs, including Joey-1.
The verified sizes (2026-10-30) are Baseten Joey-1 2B, Elephant-1 9B and
Mammoth-1 27B ([Baseten model card](https://huggingface.co/baselabs/joey-1)),
Microsoft Decision-1 9B ([Microsoft announcement](https://commandline.microsoft.com/microsoft-decision-1-model-foundry/)),
and both curated Perplexity models 27B ([Perplexity model names](https://docs.perplexity.ai/docs/decisions/quickstart#model-names)).
Jev, hosted Liquid models, GPT-6 Luna and SubQ Snap retain labels without a size
because no parameter count was verified for those exact models. Do not infer a
hosted model's size from a similarly named open-weight sibling.
**Custom model…** reveals a text field while preserving the current model until
the user edits it. Unlisted saved models automatically show as Custom, including
an old provider's model retained after switching providers. Opening settings
does not normalize, clear or migrate authored values. The Custom sentinel and
display mode are UI-only and never enter serialized projects or HTTP payloads.
Editing an implicitly selected saved Custom value latches Custom mode too:
clearing the text or typing through an exact known-model prefix must not unmount
the input or lose focus. An explicit listed-model selection leaves that editing
mode. Changing provider retires the old provider's transient editing state;
switching away and back cannot resurrect an empty Custom field. The model field
component is keyed by node/provider, with a local editing flag rather than a
remembered previous-provider scope. Saved custom names remain intact and reopen
as Custom when unlisted. Reopening settings derives the mode from the saved value.

The custom field patches the latest owning node through the editor session,
preserving neighboring field edits and rejecting writes from retired/read-only
sessions. Model-from-input remains authoritative at runtime without deleting the
static model; the input connection survives menu changes. Disabled/read-only
controls remain non-editable. Escape dismisses an open model menu first; with
the menu closed it closes node settings, preserving the former text field's
keyboard behavior. Provider changes retain the existing default,
explicit-model and provider-scoped credential behavior.

The hosted observer checks both absent and blank saved Model values across all
providers and inline/Profile inspectors, without duplicate Default entries or
changes when opening settings. It exercises every built-in catalog, Custom
preservation after closing/reopening settings, clearing saved custom text,
sequential typing through known aliases, listed-model selection, Model-input
toggling and Profile extraction. Provider round trips cover both cleared and
authored custom names in inline/Profile editors. The Joey-1 save/reload check
deserializes the saved project and checks exact model IDs on both nodes, then
verifies their displayed selections after reload; labels and the UI sentinel
must not enter saved model fields.
Core tests check catalog uniqueness/default membership and unchanged execution,
pricing and image boundaries. Adding a catalog entry does not imply a new price
or capability: update those separately only when verified.

### Provider ownership

- `ClassifierQuestionNode` is a pure definition builder. It has Choice, Score, Noul and Bounding Box modes but never reads credentials or calls a provider.
- `ClassifierEvaluateNode` owns active-port reads, bounded variadic flattening, API-key source selection, executor policy, and output projection. Providers own the shared preparation boundary for graph and direct calls. Its always-on output contract is **Answers**, **Usage**, and **Cost**; do not restore a Model port. The provider's resolved model remains available only in the opt-in raw response-body diagnostic.
- `classifier/providers.ts` owns the ordered provider registry. A provider has a stable ID, label, default model, default credential names, browser policy, optional static token pricing, and an `evaluate` adapter. Its successful result carries the aggregate response plus the exact JSON request and response bodies at the provider boundary. Use `createApiCompatibleClassifierProvider` for future System One-compatible providers; fixed endpoints remain Core-owned. New Evaluate nodes keep Model empty and resolve the selected provider's default at runtime; explicit existing models stay authored contracts.
- Jev is the first provider. Its specification owns the fixed TypeSafe System One endpoint and protocol mapping. All providers use one shared runner for preparation, retry/backoff, abort cleanup and high-level error summaries with preserved diagnostic causes. Its Core-owned default pricing is **$0.042 / MTok input** and **$0 / MTok output**. Authored `tokenPricing` overrides those estimates; an unpriced future provider is not assumed free.
- Liquid AI uses stable provider ID `liquid`, default model `d1`, and the fixed `https://api.liquid.ai/decisions/v1/systemone` endpoint through the same System One adapter. Existing Choice, Score and Noul questions (including structured entries, legacy criteria and exact IDs) require no migration or rewriting. Its default credentials are `liquidApiKey` / `LIQUID_API_KEY`; saved credentials use `settings.classifierProviders.liquid.apiKey`. Liquid never reads Jev's legacy plugin credential. Both desktop and hosted Settings → Classifier enumerate the registry, as do both hosts' environment loaders. Node execution is required for both providers.

Liquid d1's Core-owned accounting rate is **$0.02 / MTok input** and **$0 / MTok output**, rechecked against [Liquid's pricing page](https://www.liquid.ai/pricing) on 2026-10-26 rather than the older launch price. The [decision-model API documentation](https://docs.liquid.ai/lfm/models/d1) defines the compatible question/response protocol. The implicit Model selection and canvas default follow the selected provider. Switching providers does not overwrite an explicit authored or input-supplied model: select the new provider's default. Calibrated thresholds may need reevaluation when changing models, even though the question format is compatible.

#### Liquid d1.3 Ultra

Select `d1.3-ultra` inline, in a Profile or via the Model input. The
[hosted model guide](https://docs.liquid.ai/lfm/models/d1) lists $0.042 per
million input tokens including images, with zero output tokens. Require an
exact request and response model match for this rate. Keep legacy `d1` pricing
separate and leave `d1.1` unpriced. Liquid deprecated both older IDs. Rivet
retains the `d1` default to preserve calibrated workflows.

The picker and image admission share the same Liquid model list. All three
use ordered top-level `images` and numbered State references with the existing
eight-image, 4.5 MB request, 10,000-patch and 100:1 aspect-ratio limits.
Liquid accepts PNG, JPEG and WebP. GIF fails before HTTP.
Other IDs remain text-only. Rivet exposes Choice, Score and Noul with shared
State images. Ultra also supports [Bounding Box](#bounding-box-questions).
Audio, question images and additional Liquid question types
are outside this adapter's contract.

Local real-HTTP verification (no provider credentials or paid inference):

```sh
postman simulation run postman/simulations/rivet-liquid-decisions.sim.yaml --port 4933 --no-history --output ndjson
yarn workspace @valerypopoff/rivet2-core exec tsx scripts/check-liquid-simulation.mts
```

The [simulation](../postman/simulations/rivet-liquid-decisions.context.md) sends
one request per model. Legacy IDs run inline. Ultra uses the Profile's Model
input with a mixed batch including Box. Keep the inline settings distinct from
the Profile so ignoring the Profile cannot accidentally pass. Stop the listener
afterwards.

### Gemini Decision 2

Decision AI run and Decision AI Profile share two explicit routes. Both use
the Node executor and the existing model, key-source, custom pricing and
fallback controls. Selecting one route never sends credentials to the other.

| Provider | Model ID | Automatic credential names | HTTP request |
| --- | --- | --- | --- |
| Google (provider ID `google`) | `gemini-decision-2` (default) | `googleApiKey` / `GOOGLE_GENERATIVE_AI_API_KEY` | `POST https://generativelanguage.googleapis.com/v1beta/decisions` with `x-goog-api-key` |
| OpenRouter | `google/gemini-decision-2` | `openRouterApiKey` / `OPENROUTER_API_KEY` | OpenRouter Decisions v1 with Bearer authentication |

The Google key follows the same naming convention as Google LLM Chat.
**Decision AI settings** reads only `settings.classifierProviders.google.apiKey`.
For an API key stored under a different environment variable such as
`GEMINI_API_KEY`, set that name in Automatic mode.

`classifier/gemini.ts` maps Rivet questions to the
[Gemini Decisions API](https://ai.google.dev/gemini-api/docs/decisions) and
[OpenRouter multimodal Decisions](https://openrouter.ai/docs/guides/community/multimodal-decisions).
Google uses `input`, typed text blocks, inline image bytes and MIME types, and
`true_description` / `false_description` for Noul criteria. OpenRouter uses
`state` and `true` / `false`. Its multimodal arrays contain plain strings
interleaved with `image_url` parts, just like Perplexity. Keep caption and
message separators in `inlineDecisionMessages`. Both routes serialize structured
entries as JSON text and keep explicit JSON State inert. Only shared State
accepts images. Empty State, invalid keys, empty Score levels, image instructions
and Bounding Box questions fail locally as capability errors so a compatible
profile can still run. Keep the original question IDs and answer probabilities.

Google omits the model in its documented response. Use the submitted ID when
absent and map `usage.total_input_tokens` / `total_output_tokens` once for
validation, Usage and attempt accounting, including rejected answers. Preserve
the original Response Body with its modality counts. Both
[Google](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/)
and [OpenRouter](https://openrouter.ai/google/gemini-decision-2) list $0.10 per
million input tokens and free output. Accept both `google/gemini-decision-2`
and `google/gemini-decision-2-20261215` on OpenRouter for requests and receipts.
Verify exact IDs against the [OpenRouter Decisions catalog](https://openrouter.ai/api/v1/models?endpoints=/api/v1/decisions)
before adding aliases. Unknown IDs keep automatic cost unknown.

#### Verifying Gemini integration

Run the classifier suite from the repository root with the pinned Node version.
The tests mock HTTP and require no provider credentials.

```sh
yarn workspace @valerypopoff/rivet2-core run test:files "test/model/classifier/*.test.ts"
```

Check both routes when changing the request format. `GeminiDecisions.test.ts`
checks the actual JSON bodies, authentication headers and cost estimates.
`ClassifierProfiles.test.ts` distinguishes local rejection before HTTP from
a billed request with invalid answers. Only the latter contributes a usage
receipt when the next profile succeeds.

Use the Studio Server Playwright observer with `jev-nodes.spec.ts` and
`llm-credential-names.spec.ts` to check saved credentials, profile extraction,
model selection and default pricing in both editors. These checks verify the
editor and request contracts. Live access depends on the executor's provider
account.

### Microsoft Decision-1 through OpenRouter

`openrouter` is the fourth built-in provider. Its default model is
`microsoft/microsoft-decision-1`; explicit authored models and Model input
wiring are preserved when switching providers. It uses OpenRouter's native
`POST https://openrouter.ai/api/v1/decisions` with Bearer authentication
through the shared bounded System One runner, not chat completions or a prompt
that asks a generative model to imitate classifier answers. See the
[Decisions API reference](https://openrouter.ai/docs/guides/features/decisions).

Configured credentials are `openRouterApiKey` / `OPENROUTER_API_KEY`; saved
Classifier settings use `settings.classifierProviders.openrouter.apiKey`.
The existing input-key and custom credential-name modes also apply. Both
desktop and hosted environment loaders enumerate the registry. Set the key on
the execution host; do not expose it through browser environment variables.
No Azure deployment, resource endpoint, Entra sign-in or new SDK is needed.
All classifier providers still require Node execution.

Microsoft Decision-1 is text-only. JSON State and ordered User-text messages
retain existing mapping; image evidence fails before IO instead of being
silently dropped. Choice, Score and Noul IDs, criteria and answer shapes use
the existing exact validation. Native response fields such as `id`,
`provider` and `usage.cost` remain available in Response Body. The Cost output
and physical-attempt receipts estimate $0.042/MTok input and free output
when both IDs match `microsoft/microsoft-decision-1` or its canonical
`microsoft/microsoft-decision-1-20261009` slug. Unknown or mismatched models
keep cost unknown. Inspect the raw response for OpenRouter's actual charge.
[Model rates](https://openrouter.ai/microsoft/microsoft-decision-1).

`OpenRouter.test.ts` covers native batch/Bearer headers, inline/profile parity,
credential precedence, image rejection, retry/cancellation, missing-key
fallback, secret-free health identity and saved Profile → Array → Evaluate
execution in normal/split modes. `jev-nodes.spec.ts` covers selection, extraction
and saved-key UI. These mocked checks do not prove live OpenRouter access.

### OpenAI Decisions and image evidence

For multiple multimodal messages, connect each Assemble Message's ordered text/image Part inputs, set Type to **User** (or supply `user` through Type's input toggle), then connect their Message outputs to Assemble Prompt and its Prompt output directly to Evaluate's State, or to Question Instructions for question-local content on compatible providers. Array's Output is also supported. Assemble Prompt produces one ordered `chat-message[]` list, not a flattened message; each Message input accepts either a scalar message or an existing message array. Its numeric port order is preserved. Its optional empty-message filter retains image-only evidence; Anthropic cache-breakpoint metadata is ignored and never forwarded to decision providers. Keep arrays of messages distinct from arrays of content parts: OpenAI emits one native `input` message per shared-State message, retaining boundaries and order. Rivet deliberately accepts only User messages as portable decision evidence; the current [OpenAI Decisions input schema](https://developers.openai.com/api/reference/resources/decisions) supports additional conversation roles that Rivet does not expose here. System/developer/assistant/function messages are rejected before HTTP rather than silently relabeled. Liquid/System One has no chat-role field and flattens accepted user-message content with blank-line boundaries and numbered shared-image references. The real GraphProcessor regression uses two Assemble Message nodes, a dynamic Type input and both Array and Assemble Prompt combiners, and verifies native payloads plus rejected assembled roles. Additional real-node coverage checks mixed scalar/array message inputs, numeric port ordering, filtered empty prompts, image-only messages and cache metadata. New role support needs a separate intentional Rivet contract change, not merely a provider schema change.

OpenAI has stable provider ID `openai`, default model `gpt-6-luna`, fixed endpoint `https://api.openai.com/v1/decisions`, and credentials `openAiApiKey` / `OPENAI_API_KEY`. Default configured lookup also accepts legacy `openAiKey`; custom credential names do not activate that alias. Saved classifier keys and input-key mode remain provider-scoped. All providers require Node execution. No SDK upgrade or Chat/Responses fallback is involved.

`classifier/openai.ts` maps the [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions) to the existing Rivet contract: exact IDs become ordered question names; Choice criteria become typed string choices; ordered Score criteria become levels; Noul becomes predicate, with optional paired criteria appended as labeled true/false instructions. Text entries remain text; list/object entries and JSON State become JSON strings without dropping fields. Native probability arrays become exact-key maps, Score labels become the provider-owned legend, and predicate probability becomes `noul`. Shape-only numeric validation remains unchanged. Refusals fail with the question ID through ordinary failure controls; no fabricated probability or partial successful Answers is returned. Native response diagnostics remain untouched. Base USD accounting is $0.10 / MTok input and free output; provider premiums are not included.

Classifier Evaluate has one optional multimodal **State** input, not a separate Images input. `classifier/state.ts` normalizes `string`, `string[]`, `image`, `image[]`, `chat-message`, `chat-message[]`, and mixed `any[]` containing native images or user messages. Assemble Message and Array nodes retain content order and message boundaries. Ordinary `object`/`object[]` inputs always remain structured JSON; pure JSON `any`/`any[]` arrays keep their legacy meaning. Use typed `string[]` or Assemble Message for an explicit sequence of text parts. Image data URLs and recognizable bare image base64 strings become image parts; ordinary base64-compatible text stays text. No recursive search of JSON fields or new conversation semantics is introduced. Non-user messages, documents, audio, tool calls and explicit URL parts fail rather than being silently flattened or dropped. URL/path strings are ordinary text, never fetched or read. The intermediate unreleased Images port is removed; a supplied old port fails with guidance to reconnect to State.

`classifier/images.ts` validates base64 syntax, supported image headers and matching media type; native bytes are encoded synchronously. OpenAI maps shared messages/parts to `input` user messages containing `input_text` and `input_image`; plain text and JSON retain the string request format. Liquid maps ordered parts to text with numbered `[Image N]` placeholders and a top-level ordered `images` array. Text-only message sequences are joined with newlines for System One. State images remain shared evidence for every question. Jev uses its native assets protocol described below. Liquid `d1:free` rejects images before IO. Rivet allows at most 128 images across State and question Instructions together; Liquid `d1` allows 8 shared images, a complete UTF-8 JSON body below 4.5 MB, at most 10,000 32-by-32 pixel patches, and aspect ratios at most 100:1. These are provider-boundary checks; never silently resize, discard, or split evidence. Header inspection is not a full image decoder; providers still validate encoded image content. Classifier Question accepts images through Instructions as described below, not through a separate Images port; ordinary `{{images}}` interpolation is unchanged.

### SubQ Snap Decisions

`subq` keeps its existing provider ID and registry position.
Its default decision model is `subq-snap-1.3` (Snap 1.3 in the picker),
using `POST https://api.subq.ai/v1/systemone` with Bearer authentication. Do not
send it to Chat Completions, or list `subq-preview` as a decision model: that
model is early-access chat. The public preview may require account credits/access.
The picker retains `subq-snap-1.2` and `subq-snap-1.1` with deprecated labels for
explicit saved selections; opening an existing node does not rewrite its model.
Both inline and Profile editors use this shared catalog. New or unset SubQ models use 1.3.
Both pickers also offer `subq-snap-latest` (Snap latest). It uses the documented
1.3 image, question, option and request-byte limits. Its preview prices stay
unknown because the alias can move; completed calls can use a recognized returned
version's rates without assuming a future version has the same price.
`subq.ts` owns the one model catalog, with the default first. Picker labels and
the known IDs used for image support and documented pricing redirects derive from it.
Recheck capabilities and rates before adding another model to this catalog.
Sources checked 2026-12-10: [release notes](https://docs.subq.ai/using-the-api/release-notes/),
[API](https://docs.subq.ai/endpoints/decisions-api/),
[models](https://docs.subq.ai/using-the-api/models/).

Credential defaults are `subqApiKey` / `SUBQ_API_KEY`; strict saved settings use
`settings.classifierProviders.subq.apiKey`. Existing registry-driven settings,
environment loading, node editors, extraction and profile fallback require no new
host-specific branch. Node execution is required; credentials remain executor-owned.

The native response matches the shared Choice/Score/Noul validator. `subq.ts`
owns its request mapping and capabilities. Explicit 1.3 allows 1–256 questions,
2–2,500 options per Choice, at most 16 images and 23 MiB decoded images in total;
its JSON body is at most 32 MiB. Legacy IDs retain 128 questions, 255 options,
4 images, 8 MiB decoded total and a JSON body at most 13 MiB. All versions allow
PNG/JPEG/WebP only, 4 MiB decoded per image and question names at most 100 Unicode
code points. Shared question preparation and the Question node's authored/input
criteria use `CLASSIFIER_LIMITS.choiceOptions` (2,500 options) so Profile
snapshots can reach 1.3; each provider enforces its own limit (255 for other built-in providers).
The provider checks the
393,216-token context limit; Rivet does not estimate it from character count or
truncate/split evidence. Unsupported images fail as a capability error before
HTTP and can select the next profile, not damage the whole bundle.
Provider byte limits measure the serialized UTF-8 body, not JavaScript string
length. SubQ opts into `maxRequestBytesInclusive`; existing strict provider caps
(including Liquid's body below 4.5 MB) keep their boundary behavior. Expanded
preparation work remains independently bounded by the shared Core safety limits.

Rivet-native images and User-message sequences use the shared numbered `[Image N]`
text mapping, preserving captions and message boundaries. SubQ's `images` entries
are `{ mediaType, base64 }`, not data URLs, bare string entries, Jev assets or
OpenAI image parts. The base64 bytes are not inserted into textual State. Explicit
JSON State remains unchanged, including fields that happen to look like images.
No remote URLs/files are fetched. All existing cancellation, request snapshot,
retry, redaction and opt-in body diagnostics remain shared.

Standard pricing is **$0.04 / million text input tokens**, **$0.08 / million image
input tokens** for 1.3, with free output. Legacy 1.2/1.1 receipts use $0.04 for all
input tokens and free output. The release notes document retired IDs redirecting
to 1.3: match the exact requested/returned model pair and apply the returned model's
rates. A request through `subq-snap-latest` is priced only when the response names
a recognized pinned version; an alias-valued or future-model response stays
unknown. Never infer pricing from a prefix or assume the alias stays on 1.3.
The model page currently shows a free promotion; these are the standard rates
specified in the release notes, not a claim about account-specific discounts.

The documented API receipt exposes aggregate `input_tokens`, not a text/image
breakdown. Text-only 1.3 calls can therefore calculate Cost; image calls keep Cost
unknown unless total input is zero. Preserve their raw Usage without `totalCost`;
never charge all input at either rate or estimate image tokens from bytes/pixels.
Prepared evidence metadata supplies this distinction without eagerly creating
request diagnostics or interpreting ordinary JSON fields as images. Physical
attempt costs follow the same rule. Explicit authored flat-rate Token Pricing
overrides retain their existing semantics. Both pricing editors show the separate
text/image default rates and explain that manual overrides apply one Input rate
to all input tokens; copying defaults does not create a modality-aware override.
Usage is aggregate: do not multiply by questions or add image tokens again.
Unknown model pairs have unknown Cost. SubQ's documented
400/401/402/403/413/422 statuses remain permanent per-request failures; 429 respects
Retry-After, while 503 uses the explicit non-200 retry policy. Malformed 2XX
responses fail validation without a retry. Existing profile fallback still applies.
HTTP 401 keeps the invalid-credentials guidance; HTTP 403 instead explains denied
access and points to key permissions/model access. Attempt traces and terminal
errors use the same 403 message. Its `http` kind, status, no-retry policy and
authentication failure classification remain unchanged; this is not an outage
or a reason to suspend the profile. Do not infer errors by parsing provider bodies.

SubQ stores Decisions inputs/outputs, including images, under its
[retention policy](https://docs.subq.ai/using-the-api/data-retention/). Per-request
`store: false` is documented for chat/Responses, not Decisions; do not invent that
field or promise zero retention. Organization-level ZDR is provider-managed.

`SubQDecisions.test.ts` owns the provider-specific wire format, model IDs, pricing
pairs, image formats/limits and Unicode names. Its four inline/Profile cases cover
image messages and explicit JSON containing valid image text; the shared pricing
suite owns the Usage on/off matrix. One end-to-end fallback case carries an actual
Question node's expanded criteria from a legacy Profile to the latest alias and
checks structured attempt outcomes. Question construction boundaries belong in
`ClassifierPreparation.test.ts`, independently of the provider.

Shared credential, response-shape and transport suites own key precedence,
diagnostic privacy, retries, permanent HTTP errors and cancellation, including
SubQ's registry entry. The permanent-error table checks both thrown and observed
401/403 guidance. Keep these policies out of provider-specific test copies. The
SubQ preflight table verifies the rejection reason and an independent zero-HTTP
counter; errors thrown inside a mock fetch must not stand in for preflight success.
Large rejection fixtures are created per case; repeated images reuse fixture bytes
while still counting every occurrence toward the decoded total. Keep the real
23 MiB/one-byte-overflow test; byte-limit strictness itself uses a tiny UTF-8 fixture
in `ClassifierExecutionPreparation.test.ts`.

`jev-nodes.spec.ts` owns selection, extraction and saved credentials, with one
representative retired-model editing flow. Core catalog/wire cases cover every
curated ID, including both retired versions. `llm-credential-names.spec.ts` owns
the rendered current/retired/alias prices and aggregate-usage notice in both editors.
Do not repeat those price-panel round trips in the provider-selection flow.
The local HTTP smoke test below deliberately keeps both inline and Profile failure
wrappers: it verifies actual transport/parsing at a separate boundary from fetch spies.
Local real-HTTP verification (no provider key or credits):

```sh
postman simulation run postman/simulations/rivet-subq-decisions.sim.yaml --port 4922 --no-history --output ndjson
yarn workspace @valerypopoff/rivet2-core exec tsx scripts/check-subq-simulation.mts
```

The local mock is derived from the published contract; owner-mock search requires
Postman sign-in and was unavailable. The API discovery index had no matching SubQ
resource. Check its thirteen request receipts: four successful node calls (text and images),
two resolved-alias calls (text and images), two 402s,
two 403s, 429 then success, and a slow response after the caller's timeout. This exercises
real HTTP/client parsing, not live model quality/access. Stop the simulation after
verification. No mock or service publication is required.

### Baseten Elephant-1 and Mammoth-1

The registry provider `baseten` uses `POST https://inference.baseten.co/v1/systemone`
with Bearer authentication, following the [API reference](https://docs.baseten.co/reference/inference-api/system-one)
and [model guide](https://docs.baseten.co/inference/model-apis/decision-models), verified 2026-10-26.
The model IDs are `decision-models/baseten-elephant-9b-latest` (default),
`decision-models/baseten-mammoth-27b-latest`, and
`decision-models/baseten-joey-2b-latest`. Joey-1's 2B size, text/image inputs and
Model API slug were verified 2026-10-30 against the
[Baseten listing](https://www.baseten.co/library/joey-1/).
Both inline and Profile modes use
the same adapter. Credentials use saved Baseten settings, `BASETEN_API_KEY`,
programmatic `basetenApiKey`, or the existing credential inputs/overrides.
Browser execution remains disabled; credentials resolve on the Node executor.

Choice, Score and Noul use the native question/answer maps. Score is ordinal,
not restricted to 0–1; fractional values are preserved. Structured State stays
structured. Multimodal State becomes ordered user-message text/image_url parts,
not top-level images or base64 text. All three known models accept at most four
PNG/JPEG/WebP images in shared State. Question images and Bounding Box are
rejected before HTTP. Explicit JSON conversations receive the same role,
format, image-count and capability checks; they cannot bypass the inline-only
image policy. Native roles must be literal `user`/`assistant` strings; arrays
that stringify to a role are rejected before HTTP, not coerced. Although
Baseten documents selected cloud URLs, Rivet does not
fetch or forward remote image URLs. Assistant images and non-auto detail fail.

Preflight checks 512 total options (each Noul counts as two) and 50,000 Unicode
characters of rendered State text. Baseten enforces its 16,384-token context
budget, including provider formatting overhead; the character check is not a
tokenizer. Shared payload, response, cancellation and retry limits still apply.
No permanent price has been verified: Cost stays unknown/excluded rather than
turning a temporary free promotion into a permanent zero-price assumption.
The response model ID may differ from the requested public slug.

`BasetenDecisions.test.ts` covers model/Profile parity, credentials, ordered
images, structured questions/answers and preflight rejection without HTTP.
Each refusal asserts its specific reason and zero requests; valid native JSON
user/assistant conversations remain unchanged. The real-HTTP client checks all
three answer types and prototype-like question IDs, not just a successful status.
`jev-nodes.spec.ts` checks the sized model labels, all three Baseten model IDs,
Joey-1 selection in inline/Profile inspectors, extraction and saved credentials.
For real local HTTP verification without a provider key or paid inference:

```sh
postman simulation run postman/simulations/rivet-baseten-decisions.sim.yaml --port 4932 --no-history --output ndjson
yarn workspace @valerypopoff/rivet2-core exec tsx scripts/check-baseten-simulation.mts
```

The [simulation context](../postman/simulations/rivet-baseten-decisions.context.md)
records discovery limits, failure scenarios and what these local checks prove.
Stop the simulation afterwards. No live model quality/access claim is implied.

### Experimental Jev images

[TypeSafe's image contract](https://docs.typesafe.ai/images), verified 2026-10-24,
supports `jev-1.13.0`, `jev-1.14.0`, `jev-latest` and `jev-preview`. It is explicitly
experimental, not a provider production-readiness guarantee. The shared Model
inspector in run/Profile nodes displays this warning. Unknown models remain
image-incapable until their contract is verified.

`classifier/jev.ts` adapts shared State and question Instructions: native images, inline
base64 and assembled user text/image messages. It creates per-request UUID asset
references in the original part/message order, with one `assets` entry per distinct
image. Each entry contains `type: image`, `format: png|jpg` and raw `data_base64`
without a data-URL prefix. The HTTP runner adds `TypeSafe-Danger-Zone-Images: true`
only for image requests, through a provider-owned header hook; no graph-authored
headers or endpoints are accepted. Text-only JSON/message behavior stays unchanged.
Build the wire once, so retries reuse identical asset references and bytes.

Preflight accepts PNG/JPEG, 280–1568 pixels on each side and at most 16 MiB decoded
per image. The shared 32 MiB request and resource limits still apply. Jev validates
full image content (including animated PNG rejection), processed/expanded image
size and token/context limits; Rivet's header inspection is not a decoder. No
automatic resizing, format conversion or experimental long-context header is added.
Usage already includes image input tokens: charge the ordinary Jev input rate once.
For Jev, Bounding Box requires the verified 1.14 models described below. Question-local
Instructions use the same image contract.

`JevImages.test.ts` covers inline/Profile use, aliases, ordered/repeated images,
PNG/JPEG assets, retry stability, Cost, unchanged text requests and local limits.
Its shared input matrix exercises ten State forms across Jev, Liquid, OpenAI and
Perplexity, in inline mode and using actual Profile-node outputs (80 cases).
It checks bytes, text/image order, decoded protocol shape, answers and numeric
Cost, not just request counts. Native images/arrays, data URLs, bare base64,
String Array, Assemble Message, message arrays, Any images and mixed Any Array
are supported uniformly. Ordinary Object values keep image-looking strings as
literal JSON. Provider-specific image limits and wire encodings remain intentional.
`ClassifierState.test.ts` also runs real GraphProcessor graphs through Array and
Assemble Prompt for all four providers, retaining unsupported-role and removed-port
rejections. For a repeatable real-HTTP check using a synthetic, complete 280×280 PNG:

```sh
postman simulation run postman/simulations/rivet-jev-images.sim.yaml --port 4921 --no-history --output ndjson
yarn workspace @valerypopoff/rivet2-core exec tsx scripts/check-jev-image-simulation.mts
```

Run the second command in another terminal. It uses only the loopback mock, fixture
credentials and actual fetch/parser paths; it never calls Jev. The repo-owned mock
models the verified Noul/Box/image subset and rejects missing opt-in headers; unmatched
paths/types return 501. The owner-mock lookup required unavailable Postman login,
and Orbit discovery was unavailable, so this uses the primary documentation rather
than claiming upstream-mock or live-account qualification. Check simulation request
events for sixteen 200s (Jev shared State, Jev/OpenAI question Instructions and
Jev Bounding Box with shared/local images in both modes) and two deliberate
missing-header 400s. Stop the simulation afterward. The simulation also has an
OpenAI member; its narrow handler supports the predicate/image contract exercised
here and returns 501 for unmodeled operations. See its sibling context document.

The provider boundary snapshots all State/questions/images before IO and submits the complete question batch in one request per candidate, subject to the existing retry policy. There is no image-based grouping, repeated State for different question scopes, usage aggregation, or multi-request diagnostic envelope. Inline mode has one candidate; profile mode advances only after the previous candidate fails or is suspended. Request/response diagnostics retain the winning native single-call JSON shape and can contain full image data, so they must be treated as sensitive. The obsolete question `images` field is still rejected, with guidance to use Question Instructions for local evidence or run State for shared evidence; never silently discard images or promote question evidence to shared State.

### Images in question Instructions

Verified 2026-10-25 against [Jev image placement](https://docs.typesafe.ai/images)
and [OpenAI question instructions](https://developers.openai.com/api/docs/guides/decisions#include-images-in-question-instructions).
The Question Instructions port preserves arrays and accepts native Image/Image Array,
inline image data, mixed parts, Assemble Message (User), and Assemble Prompt's User-message list.
Recommended wiring is **Image + Text → Assemble Message (User) → Question Instructions**.
Assemble Prompt combines already assembled messages; raw Image/Text cannot feed its Message ports.
One image can connect straight to Instructions. Existing authored text/list/JSON, ordinary Object
inputs (including image-looking fields), criteria and saved node primitives keep their meanings.
User messages retain their meaning through Any wrappers and Array, even without images;
do not fall back to serializing message envelopes just because a picture was removed.
Typed Image Array and User-message array inputs must not be empty (including an
Assemble Prompt that filtered out every message). Ordinary String Array/JSON lists
keep their legacy structured-entry interpretation. Reuse the normalizer's detached
JSON result instead of reading and validating the raw structured input again.

Multimodal Instructions serialize as `instructions: ''` plus optional `instructionsMessages`,
using the same ordered `{ parts: [{ type: 'text', text } | { type: 'image', dataUrl }] }`
message contract as State. It is an explicit envelope, not recursive image detection in JSON.
The two fields are mutually exclusive; message shapes, nonempty content, getters, serialization
hooks, depth/byte/part budgets and image headers are validated before transport.
Typed image bytes are normalized before the Question's JSON snapshot. Non-User roles,
documents, tool calls, remote-image parts and URLs-as-attachments are not supported.
No files/URLs are read or fetched by this adapter.

`supportsQuestionImages` is a provider-owned, exact-model capability separate from shared
State support. Only verified Jev image models and OpenAI `gpt-6-luna` enable it.
Unsupported profile candidates fail with `capability` and may advance without removing
evidence. Jev uses one request-scoped UUID asset registry across State and all questions,
preserving placement while deduplicating uploaded bytes. A question-only image also enables
the experimental header. OpenAI uses native content parts directly in each question's
instructions (no role wrapper); Noul criteria append a text part, never stringify/drop images.
Multiple messages flatten in order with a blank-line boundary. Other providers can consume
text-only message Instructions but cannot receive question images. Criteria remain text/JSON;
native Jev image-valued criteria are not implemented here. Bounding Box uses the
same Instructions contract and has no criteria.

`ClassifierQuestionImages.test.ts` exercises real nodes and complete GraphProcessor paths,
all question types, inline/Profile parity, scope isolation, exact bytes/order, aggregate
image limits, incompatible-profile fallback, snapshots, retry UUID stability and invalid
content with zero HTTP. Adjacent-envelope regressions also check distinct images in
two questions and subsequent independent requests, hidden/accessor-backed message
fields, sparse parts, serialization hooks, message/part limits and pre-dispatch
cancellation. Rejecting invalid evidence must invoke neither getters/hooks nor HTTP.
`decision-question-images.spec.ts` runs Message, Message→Prompt
and text-only Message→Array graphs in the actual editor, checking successful nodes
and the recorded Question output.
The local simulation above additionally runs real HTTP/parser paths for both providers;
it does not establish model accuracy, live account access or production qualification.

Focused local verification (run from the repository root):

```sh
yarn workspace @valerypopoff/rivet2-core exec tsx --test test/model/classifier/*.test.ts test/model/nodes/AssembleMessageNode.test.ts test/model/nodes/AssemblePromptNode.test.ts
PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0 yarn studio-server:ui:observe decision-question-images.spec.ts
```

For PowerShell, set the two Playwright environment variables with `$env:` before
running the command. Point `PLAYWRIGHT_BASE_URL` at a local editor server; the
browser fixture intercepts API requests and checks actual recorded graph outputs.
No live provider key is needed. Keep browser/HTTP artifacts out of source control.

### Bounding Box questions

The Question editor labels native `type: 'box'` as **Bounding Box**. The
[Jev Box contract](https://docs.typesafe.ai/primitives/box) requires 1.14;
`JEV_BOX_MODELS` allows only `jev-1.14.0`, `jev-latest` and `jev-preview`.
`supportsBoxQuestions` is separate from image capability (Jev 1.13 has images
but no Box). Liquid enables Box only for `d1.3-ultra`. Other models fail as `capability` before
HTTP; ordered Profile fallback preserves the complete mixed question batch.

Box takes Instructions and no Criteria. The editor hides criteria controls,
ports and inactive interpolation references without deleting saved settings;
the node never reads hidden Criteria inputs. Direct definitions with non-undefined
criteria fail validation. Each Jev Box needs an image in shared State or its own
Instructions; another question's private image does not satisfy it. Jev requests
retain native Box shape and enable the experimental image header.

Jev answers contain `{ type: 'box', box: { top, bottom, left, right }, confidence }`.
The four documented edges are fractions of image dimensions from the top-left.
Response validation requires exactly four own finite-number edges and an own
finite confidence; it preserves provider values without range/order checks,
clamping, rounding or conversion to pixels, consistent with the existing numeric
trust contract. Missing/wrong-type fields remain malformed responses. Jev always
returns one box. Use a separate Noul visibility check.

Liquid requires exactly one shared image for the whole batch and sends no Jev
header. Its answers also require a finite `found` probability. Liquid can return
an explicit `box: null` for an absent target. Preserve this distinction from a
missing field and validate non-null coordinates as for Jev.
There is no automatic image cropping or overlay. Jev output usage is retained;
the documented output-token price remains free.

`ClassifierBoundingBox.test.ts` checks Jev image placement, Profile fallback
and Liquid's found and absent targets in one billed request. It checks malformed
answers directly and verifies that unsupported batches fail before HTTP.
`ClassifierState.test.ts` covers the eight-image boundary for ordinary Liquid
questions. The browser fixture switches Choice→Box→Choice→Box and executes
the resulting Question graph. Local fixtures do not measure live model accuracy.

`OpenAIDecisions.test.ts` runs real Question/Evaluate nodes and mocked HTTP boundaries for mixed/legacy/structured definitions, special keys, native diagnostics, shared image bytes, snapshots, unsupported question image fields, capability rejection, refusals, retry payloads and response shape. `ClassifierState.test.ts` exercises real Assemble Message/Array/Evaluate chains, ordered native provider payloads, structured-state compatibility, bare base64 detection, rejected content and provider limits. The headless observer covers OpenAI selection, model/credential defaults, the State port and absence of separate Images/Question image controls. Live calls require an operator-supplied key; mock contract tests do not prove account/model access.

Inline image validation checks the base64 alphabet and padding geometry separately, rather than a repeated four-character regexp group that can exhaust regexp stack space on normal large images. PNG/GIF/WebP inspection decodes only the first 36 bytes while checking the complete base64 string. JPEG shares one segment parser for native bytes and base64, skipping metadata bodies and decoding a small cached byte window instead of the complete image; the cache also bounds decoder calls for repeated fill bytes. Coverage includes 4 MiB payloads, large JPEG metadata, bounded header decoding, truncated segments, malformed padding, MIME mismatches and PNG/JPEG/GIF/WebP dimension layouts.

Evaluation captures credentials, model, retry settings and transport once, alongside the detached evidence. There is no node-wide deadline. Caller cancellation and resource checks cover State normalization/image encoding; an active Profile or explicit direct-provider deadline covers provider preparation, serialization, retries and response validation. Inline-image arrays must be dense and match their declared Rivet data type; scalar string/image/message inputs and array inputs reject mismatched containers rather than silently reinterpreting them. The 128-item limit is checked before native image encoding. A complete GraphProcessor fixture connects Graph Input → Assemble Message → Array → Evaluate → Graph Output through both providers and proves one request without array splitting. Runtime validation checks old Images connections in the executing graph as well as supplied inputs: GraphProcessor omits unknown input ports, so a value-only check would silently lose that evidence. The shared HTTP boundary disallows redirects and initiates best-effort, non-blocking body cleanup when JSON reading fails or is cancelled.

Mixed arrays and user-message parts stop at the global image limit before encoding an excess native image, not just after constructing the complete State. Structured State and internal normalized messages reject callable `toJSON` hooks, including non-enumerable hooks and array hooks: serialization must not replace already-validated evidence. The provider checks unsupported question `images` fields before serialization, so undefined/function-valued fields cannot disappear and bypass the error. Ordinary JSON string fields named `toJSON` remain data.

Provider IDs are serialized graph contracts. Add future API-compatible providers to the registry; do not add another evaluator node, a user-configurable endpoint, or provider selection from an input port without a separate security review.

### Simplified execution ownership

Provider specifications contain metadata, a fixed endpoint, request construction,
response decoding/validation and an optional evidence-policy check. The System One
compatibility factory is a thin adapter to the same runner as OpenAI. Liquid's
image limits belong to its specification; shared execution must not branch on
provider IDs. `validateClassifierEvaluationResponse` validates the common Rivet
result, independently of the native protocol. The exported
`validateApiCompatibleClassifierResponse` remains a compatibility entry point.

First-party providers expose `evaluateInput` for graph-owned Rivet State wrappers
and `evaluate` for existing provider arguments; both reference the same runner.
The node uses the former when available. Custom descriptors that implement only
`evaluate` still receive the existing normalized `state`/`stateMessages` shape.
Their preparation remains node-owned and uses one cumulative budget for Model,
original State preparation and all active Question ports. Pass that budget into
State normalization; recounting only the normalized result loses the work and
bytes charged for omitted fields. The node checks its original deadline after any
provider returns, even with diagnostics disabled. Custom providers remain
responsible for bounding asynchronous waits and honoring the passed signal/deadline.
Do not add trusted-input flags, private-brand registries or validation bypasses.
The optional `stateInput` wrapper cannot be combined with nonempty provider State
or `stateMessages`.

`ClassifierValueBudget` shares cumulative byte/value accounting across Model, State
and questions. Direct provider calls require a nonblank string Model and API Key;
API keys containing line breaks fail before HTTP. Invalid scalar arguments cannot
execute JSON or string-coercion hooks, and these errors never echo credentials.
Model is bounded before whitespace validation or protocol serialization.
Its descriptor-based traversal can measure, validate plain JSON and
copy it simultaneously. Explicit structured State and each question are detached
in that single traversal, before IO. Internal `PreparedClassifierQuestion` and
`PreparedClassifierState` unions distinguish question criteria and JSON versus
message evidence; public compatibility definitions remain unchanged. Question-node
interpolation uses the same traversal to validate and copy referenced values.
It retains one budget for the complete Question preparation instead of rebuilding
it per value, so expanded work as well as bytes accumulates across active inputs.
The 100,000 expanded-value cap applies to the whole preparation, not to each field.
Interpolation expansion checks use that budget's remaining bytes directly.
Allowed root-level undefined fields remain present in template snapshots so typed
missing values retain their meaning; ordinary JSON wire serialization still omits them.
Omitted fields still consume the expanded-work and conservative byte budgets:
scan/copy cost does not disappear just because JSON omits a value. Raw multimodal
preflight also counts sparse/accessor slots without invoking their getters, and
checks cancellation during these scans. JSON snapshot validation still rejects
sparse arrays and accessors outright.
Direct provider calls reject the removed top-level `images` field before copying
arguments, including inherited/non-enumerable fields and getters. Unsupported
evidence must not disappear during argument capture or execute an accessor.

Multimodal/ambiguous Rivet inputs still need an early resource preflight before
image encoding. Normalization constructs owned message/part arrays directly and
keeps inspected image dimensions beside them for provider policy checks, not in
the wire body. Recognized image strings reuse inspection results within this
preparation only; no cross-evaluation cache exists. Ambiguous pure-JSON `any` inputs
also require plain-data validation after classification. Do not force a nominal
single-pass design by weakening either boundary.

One operation-local deadline/check is reused by preparation, provider policy,
wire measurement, attempts and response receipt. HTTP owns attempt timers and
abort-listener cleanup, retaining bounded waits and disposal of late responses.
Direct callers' effective timeout must fit the platform timer range (2,147,483,647
ms); overflow fails before HTTP rather than becoming Node's unexpected 1 ms timer.
An earlier absolute deadline can still bound a larger declared relative timeout.
The final transformed request is independently measured because native protocol
conversion can expand content, especially escaped structured JSON for OpenAI.
Serialize the wire once and reuse it for every retry. There is no JSON round-trip
to create the input snapshot. `requestBody` is an enumerable, lazy result getter:
first access parses the exact wire, later accesses return the same object. A setter
preserves the public contract for callers that replace/redact their diagnostic;
replacement never changes the immutable wire or the private validation snapshot.
This preserves direct-provider result behavior while disabled graph diagnostics incur
no reconstruction. Enabled graph reconstruction checks the original deadline
before and after parsing. Response-validation questions remain private and detached.

Built-in descriptors use `modelPricing` only. The public cost helper normalizes
legacy `pricing` at its entry point for each call, not through a persistent cache;
caller-owned mutable metadata and unknown/invalid pricing keep their old behavior.

`ClassifierExecutionPreparation.test.ts` checks actual nodes for a single raw-State
walk, the separate transformed-wire measurement, no pre-HTTP parse, opt-in diagnostics,
special keys, cumulative budgets, scalar arguments, timer bounds, diagnostic
deadlines, late custom-provider results, compatibility and ID-independent evidence
policy. Existing protocol, snapshot, resource and GraphProcessor tests
remain the behavioral contract, not implementation-source assertions.

### Optional preparation benchmark

From the repository root:

```sh
yarn workspace @valerypopoff/rivet2-core exec node --expose-gc --import tsx scripts/benchmark-classifier-preparation.mts --runs=30
```

Use `--source=<source-directory-or-compiled-core.mjs>` to compare the identical
fixture against an isolated baseline. Run variants sequentially with the same
Node/runtime, dependency set and compiled/source mode. The harness exercises real
Evaluate nodes, synthetic 64/524,288-character Unicode-and-quote structured State,
all three providers and diagnostics on/off. Five warmups precede measured runs;
HTTP is mocked and no actual credentials are read. Explicit GC is outside each
timed sample. It reports p50/p95, maximum observed post-run heap growth and sampled
process RSS; these samples are not a proof of transient allocation high-water or
production server capacity. Module/loader initialization also affects process RSS.

A local Windows/Node 22.22.3 comparison against `dfa655590`, using separately
compiled Core bundles and 30 sequential samples per case, produced the following
large-input results with request diagnostics disabled:

| Provider | p50 before/after (ms) | p95 before/after (ms) | Observed heap growth before/after (MiB) |
| -------- | --------------------- | --------------------- | --------------------------------------- |
| Jev      | 16.51 / 11.26         | 17.33 / 12.14         | 2.60 / 0.83                             |
| Liquid   | 16.75 / 11.91         | 17.72 / 12.34         | 2.60 / 0.83                             |
| OpenAI   | 17.53 / 12.19         | 18.31 / 13.22         | 4.10 / 2.08                             |

Small-input medians remained roughly 0.5 ms. Process RSS ranges were approximately
531–538 MiB before and 536–542 MiB after, dominated by loading the complete Core
bundle/dependencies; do not claim a process-RSS reduction. These are mocked local
execution measurements, not an improvement in external model inference latency.

### Card presentation

Classifier Evaluate begins with the shared collapsible **Model** group containing Provider, Model (including its input-source toggle), API key source and the conditional configured-key-name editor. It is initially expanded like LLM Chat; `defaultOpen` is only the fallback until a section preference is stored. Folding must not write node data or mark the project dirty. Serialized settings, connections and execution behavior are unchanged. UI preferences use the existing debounced, best-effort storage: an immediate reload can lose a recent fold/unfold choice, not project data.

Core coverage checks the editor hierarchy and preservation of authored settings/input connections; App coverage checks preference isolation from Outputs and LLM Chat. The hosted `jev-nodes.spec.ts` and `model-error-behavior.spec.ts` regressions cover folding, Model/API Key input modes, retained credential names, saved data, reload persistence and absence of false dirty indicators. Preference reload coverage waits for its database commit separately from the project save.

Classifier Question and Classifier Evaluate cards must use the shared `LLMNodeBody` React component, never a Markdown approximation. Its 3 px within-section field rhythm and 8 px bordered section boundary are the LLM Chat card contract. `getClassifierQuestionBodySections` and `getClassifierEvaluateBodySections` are Core-owned presentation models consumed by those cards. Keep the Markdown fallback generated from the same fields and section boundaries.

Concatenate fallback block markup directly: a newline between block tags becomes a visible blank row because node bodies use `white-space: pre-wrap`. Do not rely on inline styles or Markdown backslash escaping: the sanitizer removes inline styles and literal backslashes visibly leak into card text. The React card must preserve authored punctuation, including `{{subject}}`, dots, and hyphens, as literal text.

### Structured question authoring

`ClassifierQuestionNode` exposes TypeSafe `EntryType` values without executing user code. Its card has three sections: dimmed **Type** then **ID**, the literal authored question summary, then dimmed **Criteria**. Its **Question type** is the shared `segmented` editor—not a dropdown—with **Noul**, **Choice**, and **Score** in that order and no wrapping; **Question ID** remains its own ordinary field. **Instructions** and **Criteria** are then non-collapsible section headings. Each section begins directly with its type selector, followed by the active value editor—neither carries a duplicate visual label. The selectors remain accessible as **Instructions type** and **Criteria type**. Instructions retain independent Text, List of lines, and Object fields; only the selected field participates in interpolation ports and runtime output. Object fields use the same interpolation and JSON parsing semantics as the Object node and must resolve to a non-array object.

Every Question has one shared **Criteria type** selector immediately before **Criteria**: Text, List of lines, or Object. It chooses the representation for every authored criterion in the active Question type; it is not a per-Score-level setting. Choice keeps compatibility `options: { key, value }[]` storage for Text, while its List and Object forms retain named `choiceCriteria` entries. Names are exact response keys. Score stores ordered `scoreCriteria` entries and applies the shared selector to all of them, producing an ordered 2–10 element provider array. Noul uses the same selected representation for both `true` and `false` criteria and keeps their independent input-port toggles. All inactive representations remain saved, so switching selector types is non-destructive. Old Score criteria with no shared selector retain their per-entry type at execution for backwards compatibility. JSON-template editors provide `defaultValue: '{}'` only for display when legacy data is absent; never write that fallback merely because the editor mounted. Their default height is the shared editor minimum (200 px), not the normal full-height code-editor default.

Choice and Score's complete **Criteria** input-source toggle belongs in the trailing grid column, including for List of lines and Object forms. Their custom editors must not span both columns: doing so makes the toggle wrap onto a new left-aligned row. Noul's individual `true` and `false` toggles are separate controls and retain their local placement.

List-of-lines editors that represent required authored data, including **Instructions**, set `minimumItems: 1` and `reorderable: true`. The generic `StringListEditor` must render a blank first line for older empty data, must not let its final line be deleted, and must not make an initialization write merely to normalize an old graph. Add/edit/delete/reorder are the only persistence events. Criteria lists follow the same minimum-row rule where an empty provider entry would otherwise be invalid.

Noul's List-of-lines criteria stay inside its single **Criteria** group as two plain labeled line editors, `true` and `false`. Do not set `boxed` on those nested string lists: their own static panels make the settings unnecessarily nested while the outer group already supplies the visible boundary.

`EditorDefinitionGroup.presentation: 'section'` renders a semantic, non-collapsible heading with an unboxed child layout; use it when a settings hierarchy needs a title but no persistent panel. Its root styles must use `&.editor-section`, not `.editor-section`: the Emotion stylesheet is attached to that root, so the latter means a descendant selector and silently drops layout and spacing. Sections add a small scaled top margin before their heading, but no extra gap between the heading, type picker, and active editor. Choice and Score must not introduce another outer panel around their criterion lists: the section heading supplies the grouping, while the individual reorderable criterion cards retain their own framing. Score's Text form is the intentional exception: it is a compact sortable list of `Name` text fields rather than Monaco editors or cards. Object templates inside the richer cards likewise have no repeated `Criterion N` label; their card is the visible context. Both `EditorGroup` and top-level `DefaultNodeEditor` must apply a child's `hideIf` before creating a `CodeEditorAiAssistBridge`. The bridge is a real UI shell, so mounting it around an editor that `DefaultNodeEditorField` later hides leaves a parasitic blank row. `NodeCodeEditorWithAiAssist` and `NodeCodeEditorWithGenericAiAssist` repeat that guard at their own boundary so future callers cannot recreate the same defect. This is especially visible when the selected Instructions or Noul Criteria representation has inactive Text/Object code editors before the active form.

The Choice criteria editor is controlled by the current node data. It must commit only explicit add, edit, delete, and reorder actions; a conditional editor mounting after a Question type change must never emit an initialization write from stale local state. The Score criteria editor likewise ignores no-op Monaco callbacks and callbacks delivered after unmount, because submitting its captured full node would otherwise restore `questionType: "score"` after the user selected Choice. Keep the Choice Name and optional Description controls as equal-width, shrinkable columns. The hosted Playwright fixture switches away from Choice and back, then verifies that the persisted node type remains Choice and both columns retain comparable usable widths.

This rule also applies to the shared **Instructions type** control. The common Monaco wrapper must not invoke an outgoing callback merely because a conditionally rendered editor unmounts with unchanged text; that callback has the old node snapshot and can restore `instructionsType: "text"`. It may flush only a genuinely changed value. The debounced node-editor wrapper must cancel queued work and reject late editor callbacks after it unmounts. The hosted fixture verifies Text → List of lines → Object → List of lines without a type reverting.

Noul uses paired `noulTrueCriteria` and `noulFalseCriteria` fields with independent `useNoulTrueCriteriaInput` and `useNoulFalseCriteriaInput` ports. Both descriptions must be present when either is present; both blank omits the optional provider `criteria`. Continue reading `yesMeans`, `noMeans`, and the complete legacy `useCriteriaInput` object so old graphs and their existing `criteria` wires remain executable, but never expose the old **Yes means**/**No means** UI on new editors.

`Classifier Evaluate` follows LLM Chat's opt-in `Outputs` contract: `outputUsage` adds a calculated `totalCost` field to its existing Usage object when the selected provider has static pricing; `outputRequestBody` adds `Request body`, and `outputResponseBody` adds `Response body`. Only the display labels are shortened: port IDs remain `requestBody` and `responseBody`, preserving existing graph connections. For Jev, `totalCost` is USD input tokens × `$0.042 / 1,000,000` plus free output tokens. Keep that accounting projection separate from the response-body diagnostic: the adapter must return the exact post-serialization request JSON it sends and the complete parsed JSON response it validates; it must never return headers, resolved Rivet-managed API keys, or a Rivet-projected substitute for either body. Authored State or question content remains visible by design and must be treated as sensitive when appropriate. The API-compatible adapter serializes once before retrying so every retry sends the same immutable payload and the diagnostic cannot disagree with the wire request. The response-body output represents the successful response, without Rivet's calculated `totalCost`; transport and validation failures remain ordinary node failures rather than manufacturing a successful output.

The final **Error behavior** group mirrors LLM Chat's serialized fields and editor layout: `retryOnNon200`, `retryOnNon200RepeatTimes` (default `1`), and `retryOnNon200CooldownMs` (default `0`). Its opt-in policy retries other non-authentication, non-validation HTTP statuses after the requested fixed cooldown. It does not retry authentication (`401`/`403`), validation (`400`/`422`), insufficient-credit (`402`) or oversized-request (`413`) failures. These remain typed HTTP failures for ordinary catch controls and profile fallback, but do not count as provider outages. Cancel rejected bodies without including them in attempt diagnostics. Transport failures and `429`/`529` share an independent budget of two automatic retries; configured retries for other statuses do not replenish it. Mixed error sequences may exceed three requests, but both budgets remain bounded by one Evaluate timeout. Preserve the one serialized request payload across every retry.

Classifier Evaluate exposes **Run failed** and **Run error** only when
`catchRequestFailed` (**Catch all exceptions**) is explicitly enabled, independently
of `errorOnNon200` (**Throw exception on non-2XX status code**). Disabling the HTTP-status
failure setting suppresses rejected HTTP requests after retries and excludes
unavailable normal outputs through the standard node-exclusion helper; it does
not create failure ports or format diagnostics that will be discarded. With Catch all
failures enabled, success emits `Run failed: false` and an excluded Run error;
caught failures emit `Run failed: true` and the error text. Explicit graph
cancellation remains uncaught. Keep this classifier-specific port policy separate
from the shared legacy LLM Chat helper defaults. Core tests cover all three
providers and legacy/missing settings; the headless observer toggles both controls
and verifies the live canvas ports.

## Credentials and execution hosts

First-party saved credentials live at `settings.classifierProviders.<providerId>.apiKey`. The app exposes them at **Settings → Classifier**. The node still supports a graph-local API Key input and configurable programmatic/environment names.

**API key source** has three explicit modes. **Automatic** keeps serialized `configured` (and missing-source) behavior for existing graphs: named programmatic values and named environment values take precedence over saved classifier keys. OpenAI's legacy general `openAiKey` is checked after its modern programmatic key and before environment values. **Classifier settings** serializes `classifier-settings` and uses only the selected provider's saved first-party key; missing/blank keys fail without any environment, general OpenAI, input-port, custom-name or legacy-plugin fallback. **Input port** remains strict to the API Key input. Custom credential names are visible only in Automatic and remain saved when another source is selected. UI helper text explains executor-side precedence without displaying secrets or claiming the editor knows a remote executor's environment. Never silently migrate existing graphs to strict saved-key mode.

For Jev, configured lookup order is: named programmatic setting, named `pluginEnv` value, host environment, first-party saved key, then the legacy `pluginSettings.typesafe.typesafeApiKey` compatibility fallback. The fallback must remain read-only compatibility support; new code must not restore a TypeSafe plugin dependency.

Strict Classifier settings lookup requires own data properties at every step (`classifierProviders`, provider ID, and `apiKey`). Inherited keys and accessors fail without executing getters; null-prototype credential maps remain supported. Automatic retains its existing lookup semantics for compatibility.

Evaluate reads only active input ports through `classifierInputDataValue`: both the port and its Rivet `type`/`value` wrapper must use own data properties. Direct State normalization enforces the same wrapper rule. Reject accessors and inherited evidence without executing getters; do not eagerly enumerate input values or inspect unused Model/API Key ports. Check cancellation before resolving credentials.

Liquid uses the same lookup order through the saved first-party key, without a legacy fallback. Provider-scoped custom credential names remain independent when switching between Jev and Liquid.

`resolveProcessSettings` keeps an explicitly supplied `classifierProviders` map ahead of a host fallback map. Hosts can therefore provide a default credential for headless execution without overwriting a saved first-party credential.

Studio Server's hosted environment shim collects the default environment-variable
name of every built-in classifier provider and places any value in `pluginEnv`
before graph execution. This keeps Jev's `TYPESAFE_API_KEY` available in hosted
runs without restoring a plugin-specific environment path.

Both desktop and hosted environment loaders enumerate classifier-provider environment variables independently of plugins. Per-settings-load lookup deduplication ensures a shared name such as `OPENAI_API_KEY` is read once even with an uncached injected environment provider; chat/classifiers/plugins receive the same snapshot value. Hosted OpenAI key normalization keeps modern `openAiApiKey` and legacy `openAiKey` aliases consistent, preferring an explicitly saved modern key. Keep this path in sync with every provider descriptor so Node executor, desktop sidecar, CLI, Studio Server, and remote debugging resolve the same credentials. Browser execution is rejected by the provider policy before credentials or network access.

## Project migration

`normalizeClassifierProject` runs during project deserialization and transforms all graphs and node prefabs:

- `jevChoiceQuestion`, `jevScoreQuestion`, and `jevNoulQuestion` become `classifierQuestion` with `questionType` set to `choice`, `score`, or `noul`.
- `jevEvaluate` becomes `classifierEvaluate` with `provider: "jev"`.
- Default titles are renamed, custom titles are preserved, port IDs and node IDs do not change, and old API-key name overrides become provider-scoped. The same provider-scoping repair applies to the intermediate first-party `classifierEvaluate` format that stored `apiKeyNames` globally: it assigns those names to that node's selected provider (Jev when absent).
- Only the legacy `{ type: "built-in", id: "typesafe" }` project-plugin specification is removed; package or URI plugins with the same ID and all unrelated specifications remain.

The migration must remain idempotent. Apply it at every serialized project ingress and direct object-processing boundary before plugin resolution, including the remote-debugger `set-dynamic-data` upload, which carries an already-objectified project. The app also performs a clone-on-change migration before mounting the editor for browser-persisted `projectState`, the separately persisted active `graphState`, and every inactive-tab snapshot; workspace-host callbacks, their explicit `graphToLoad` override, and snapshot restoration use the same non-mutating helper. This prevents an upgraded app from reviving legacy node types from an old in-memory tab. Do not keep hidden legacy node registrations: the migration is the compatibility boundary.

## Safety and validation

Keep validation responsibilities in their owning modules: `json.ts` provides plain-data validation/snapshot helpers over the single budgeted traversal in `limits.ts`; `limits.ts` also bounds response receipt; `questions.ts` prepares the shared question shape; and `state.ts` normalizes evidence. Provider adapters consume these helpers directly; do not add forwarding exports or duplicate host-specific validators. Resource byte accounting is a conservative preparation budget, not a promised exact wire-size measurement.

`classifier/preparation.ts` owns one Question-node preparation budget, separate from the subsequent Evaluate request timeout: 30 seconds, 32 MiB cumulative authored templates/referenced values/resolved entries, 100,000 tokens per template, and 1,000,000 cooperative work checkpoints. Impossible active Choice/Score cardinalities are rejected before any instruction/criterion interpolation. Referenced JSON values are bounded and copied without invoking getters, iterators, serialization or string-conversion hooks. Text processors check expansion before allocating repeated prefixes; result fragments are bounded before concatenation. JSON templates undergo a quote-aware depth/token scan before `JSON.parse`. Active templates only participate; inactive authored representations stay saved. Ordinary Object/interpolation callers retain their old behavior; optional caller-owned guards are generic, and JSON template quote scanning now walks the authored prefix once instead of once per token. Native bounded operations remain synchronous, not hard-preemptible.

### Model-aware cost accounting

Runtime results preserve numeric `cost` and add `costBreakdown` (object DataValue)
for known costs: `{ llm, classifier, other }`, in USD. Evaluate contributes to
`classifier` independently of Usage visibility, including nested graph/tool calls.
See [execution data flow](./EXECUTION-DATA-FLOW.md) for ownership, early snapshots,
authored metric-name overrides, and incomplete-pricing semantics.

Rates were rechecked against the primary provider documentation on 2026-10-07. Charge the successful response's aggregate `usage.input_tokens` once: do not estimate tokens from text length/base64 bytes, multiply by question count, or add image tokens separately. [Liquid's usage contract](https://docs.liquid.ai/lfm/models/d1) includes shared images once per request, even with multiple questions. Jev reports request-level usage. OpenAI Decisions' cache-read, cache-write and output charges are zero; do not import Chat/Responses caching discounts or output rates even if those detail fields are present. Its long-context threshold uses `input_tokens`, not `total_tokens` or output tokens. `ClassifierCredentialsAndPricing.test.ts` exercises these rules through the calculator and real Evaluate nodes, with multi-question text/image evidence, diagnostics, Usage details on/off, tiny fractional USD costs, and both sides of the context threshold.

Core's provider registry owns exact model-pricing groups. Both requested and returned model IDs must belong to the same verified group; do not infer rates from prefixes or treat aliases as proof about a future returned version. [TypeSafe's models](https://docs.typesafe.ai/models), rechecked on 2026-10-24, document `jev-1.13.0` and `jev-1.14.0` at $0.042/MTok input with free output. Both `jev-latest` and `jev-preview` currently resolve to 1.14.0. All four IDs belong to the verified Jev pricing group; an unlisted future version remains unpriced. Regression tests cover explicit 1.14.0 and alias requests through both inline and profile modes, with Usage details on/off. Liquid `d1.3-ultra` costs $0.042/MTok input with free output. Liquid's documented paid `d1` rate is $0.02/MTok input, rechecked on 2026-10-26; `d1.1`, `d1:free` and unrecognized IDs have unknown pricing here, not assumed paid or zero. [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions) prices `gpt-6-luna` input at $0.10/MTok with free output, cached reads at $0.01/MTok and cache writes at $0.125/MTok; its [model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna) doubles input and cache rates for the entire request above 272,000 input tokens. Regional/account-specific premiums are not inferred from token usage.

`calculateClassifierUsageCost` receives requested/returned identities and safe successful-response usage. `modelPricing` supports explicit alias groups and long-context rates; the legacy descriptor `pricing` shorthand now applies only when both IDs exactly match `defaultModel`. No identities or unknown pricing returns `undefined`, excluding Cost and omitting Usage.totalCost while preserving Answers/Usage. The same result feeds both outputs and existing GraphProcessor accumulation. Tests cover strict credential selection with conflicting sources, new-node/legacy Automatic behavior, unpriced models, mismatched identities, aliases, threshold boundaries and real graph accounting.

Validate the entire matched pricing entry before choosing a tier: both base/tier rates must be finite and non-negative, and the threshold must be a non-negative safe integer. Invalid metadata produces unknown cost even for zero-token or below-threshold requests; it must not silently fall back to a seemingly valid base price.

Response chunks use intrinsic typed-array byte geometry too: an injected transport cannot underreport bytes through an overridden `byteLength` getter. Question validation applies recursive JSON/resource checks to the complete definition once, then only checks instruction/criterion root kinds instead of rescanning each structured entry. Standalone authored-entry validation still uses the full guard. Root entries remain text/null/objects/arrays, with non-null/nonblank instructions; numbers and booleans remain valid inside structured JSON entries.

`assertClassifierJson` returns its measured byte count and accepts an optional byte cap. Cumulative preparation uses `ClassifierValueBudget` directly across inputs. Validation and resource accounting share one traversal; snapshot preparation additionally copies within that walk, without JSON serialization. Provider JSON uses streaming, fatal UTF-8 decoding: malformed or truncated sequences fail as invalid JSON instead of silently replacing evidence. Malformed successful responses are not retried, including when the non-200 retry policy is enabled.

`classifier/limits.ts` owns Core safety budgets: 32 MiB of expanded request content, 8 MiB of decoded response bytes, depth 64, 100,000 expanded values, 1,000 questions, 1,024 messages, and 4,096 content parts. These are Rivet resource limits, not provider capacity claims. Existing provider/image caps remain stricter where applicable. Preflight inspects own descriptors without invoking getters, counts every repeated occurrence (including shared-reference expansion), accounts for UTF-8 JSON escaping and native-image base64 expansion, and stops before expensive encoding/cloning. Question array flattening has the same work/depth guard, including empty repeated arrays. Preparation checks cancellation and any explicitly supplied provider deadline inside traversal/string scanning and between normalization/serialization steps. Bounded native JSON/base64 operations remain synchronous and cannot be preempted mid-operation; do not claim a hard wall-clock interrupt.

Byte-limit overrides must be positive safe integers and cannot widen Core's cap; invalid limits fail closed. Native image preflight and encoding obtain real buffer/offset/length through intrinsic typed-array getters and use a plain byte view, not graph-authored accessors, methods or iterators. Ordinary Uint8Array and Node Buffer inputs remain supported. Long JPEG metadata/fill-byte scans check preparation deadlines and cancellation periodically, including during bare-base64 detection; those failures must propagate rather than being mistaken for unrecognized text or invalid image content.

Successful responses use a byte-limited stream reader, never `Response.json()`. Content-Length can reject early but cannot bypass the measured decoded-byte cap. UTF-8 decoding preserves chunk boundaries, coalesces tiny chunks, checks cancellation and any active per-request deadline on every read, and cancels failed/oversized streams without waiting for cleanup. A quote-aware structure scan bounds depth and parser allocation before `JSON.parse`; parsed responses also obey exact structural work/depth limits before adapter validation. Provider `maxRequestBytes` can tighten but never widen Core's cap; Liquid's stricter cap applies before native-image encoding. Never truncate content, drop questions, or split requests to fit these limits. `ClassifierResourceAndCost.test.ts` exercises real providers/nodes with bounded hostile fixtures and real GraphProcessor cost paths.

Every successful evaluation computes base estimated USD cost independently of `outputUsage` and emits numeric `cost` for GraphProcessor's existing accumulator. `outputUsage` still controls only the optional `Usage.totalCost` projection. Unsafe token counts or unavailable pricing exclude Cost rather than fabricate zero; actual zero-token evaluations emit zero. Graph totals remain the existing sum of available numeric costs, not a guarantee that unpriced activity was free. Retries without successful usage do not manufacture charges; cost reflects the final successful response, not an authoritative provider invoice. Caught failures exclude Cost alongside other normal outputs. Normal, split, mixed-provider and subgraph tests prove exactly-once accumulation, including a retry and both Usage settings.

`classifier/json.ts` supplies strict snapshots for instructions, criteria and
multimodal messages over the descriptor-based `ClassifierValueBudget` walker.
Reject accessors, sparse arrays, non-plain objects, cycles and callable/accessor
`toJSON` hooks without invoking them. String-valued `toJSON` fields remain data.
Question fields must be own and enumerable. Optional undefined envelope fields
(such as absent Noul criteria) remain supported; undefined structured entries
fail with a diagnostic identifying that value. Question batches use indexed
array reads and individually prepared definitions, so custom iterators and
batch-level serialization hooks cannot drop evidence.

Structured State alone opts into `normalizeUndefined` through `snapshotJsonState`
in `classifier/state.ts`: omit enumerable own undefined object properties
recursively, and replace explicit undefined array elements with `null`. Thus
`{ keep: 1, missing: undefined, items: [undefined] }` becomes
`{ keep: 1, items: [null] }`. Other JSON values and special property names retain
their values. The validating/copying walk detaches upstream data without mutation
or a stringify/parse round-trip. This applies to `object`/`object[]`, JSON inferred
from `any`/`any[]`, inline/profile execution and direct provider calls. Multimodal
snapshots stay strict. Question Instructions reuse parsing through
`ClassifierQuestionPreparation.normalizeInstructions`, which selects strict JSON
and shares the Question budget with Criteria.

All existing safety, byte, depth, expanded-value and cancellation checks remain.
Omitted fields, discarded message metadata and repeated references still consume
conservative byte/work budgets. Profile and legacy custom-provider execution pass
their cumulative budget into State normalization; recounting only the smaller
normalized result would lose those charges. Missing State charges its empty
string. Each attempted profile receives a separate validated State/Question
snapshot under its deadline and cancellation check, protecting later candidates
from a failed custom provider's mutations, including nested JSON and message parts.

Keep regression ownership focused: `ClassifierStateUndefined.test.ts` covers
wrappers, immutability, strict Question inputs, State limits and direct-provider
object/array wire bodies. `ClassifierProfiles.test.ts` combines normalized State,
exact diagnostics and cost in one registry-driven inline/profile parity check;
do not multiply it by wrappers already covered locally. It also keeps upstream
mutation and candidate mutation as distinct fallback cases.
`ClassifierExecutionPreparation.test.ts` covers the legacy provider budget,
`ClassifierPreparation.test.ts` covers cumulative Instructions/Criteria budgets,
and `ClassifierInputSnapshot.test.ts` checks strict boundaries through the registry.
Keep byte and value limits distinct. Assert captured wire bodies after stubbed
requests finish so assertion failures cannot become transport retries. One
State/diagnostics test covers ignored legacy node timeouts; active provider and
profile deadlines retain their separate tests.

Root JSON State must be a string, object or array in graph **and direct provider**
calls. Null, undefined, boolean and number roots fail shared preparation, before
HTTP/attempt observation; nested JSON primitives remain valid. Keep this rule in
`classifier/state.ts`, not a candidate capability hook. Provider-specific hooks
only inspect the detached snapshot for their stricter capabilities.
`ClassifierInputSnapshot.test.ts` enumerates the actual registry so new providers
inherit accessor/serialization-hook and exact-evidence safety coverage.
`ClassifierProviderBoundaries.test.ts` covers Microsoft/OpenRouter and Perplexity
permanent HTTP rejection, fallback without suspension and disposal of responses
arriving after cancellation. Multi-question pricing coverage includes all five
providers and their native image request shapes.
Inline/profile parity fixtures enable the serialized `outputUsage` field and
assert Usage.totalCost explicitly; an unknown setting name passed through
`Object.assign` can otherwise create a passing test that never enables it.
Question reference documentation and generated authoring help must list the
current provider family while retaining provider-specific limits.

Questions, state, request maps, and response maps accept exact authored IDs including `__proto__` and `constructor`. Use null-prototype maps, own-property checks, and `Object.defineProperty`; never assign provider-controlled keys through ordinary object assignment.

Multimodal State arrays and assembled-message content use the same indexed array reader as Question batches. Never use a caller-provided iterator or `some`/`forEach` method to decide which evidence or criteria exist: these could hide images or reorder captions. Normalize the actual own array entries, preserving order and rejecting holes/accessors. The reader is incremental and does not copy whole structured datasets just to validate them.

Multimodal message `type`/`message` and native-image `data`/`mediaType` fields also use the shared own-data-property reader in `classifier/json.ts`. Reject getters and inherited evidence fields without executing them. Read message content once; native image encoding captures its validated fields in locals for header inspection and base64 conversion. A getter must not be able to return one image or role during detection and a different value during encoding. Normal Assemble Message/Assemble Prompt outputs remain unchanged. Snapshot tests exercise scalar and mixed-array forms through every provider with zero getter reads and zero HTTP calls on rejection.

Classifier inputs use `splitRunBehavior: 'preserve-array'`. **State** is optional: an unconnected port resolves to `""`; explicitly supplied values pass the structured/multimodal normalization contract above. Flatten only Question values and preserve authored port/array order. All questions share one State in one provider request, apart from retries. High-level provider error summaries do not embed resolved API keys, authorization headers or captured bodies. Diagnostic causes remain intact by design and can contain transport/provider details or malformed-response fragments; do not describe the complete error chain or Run error as redacted. Treat persisted/shared error diagnostics as potentially sensitive.

All API-compatible classifier providers use shape-only response validation: required envelopes/fields, answer types and question IDs, known Choice options, exact probability/legend map keys, and finite JSON-compatible number types. Rivet trusts the provider's numerical contents. Never enforce probability sums or ranges, confidence/Noul ranges, Score bounds, token-count integrality/non-negativity, or numerical relationships; never round, clamp, normalize, or recompute answer values. Legend descriptions are provider-owned content and are not compared with the authored criteria. The response and optional raw diagnostic retain the exact parsed JSON values. Missing fields, wrong types, missing/extra mapped keys and non-representable JSON numbers remain malformed responses. `ClassifierResponseShape.test.ts` covers trusted non-normalized/out-of-range values, malformed shapes, special IDs, and real Evaluate HTTP/failure-control outputs. Optional USD accounting still requires safe non-negative integer token counts: if unavailable, omit `totalCost` without rejecting or altering the successful response or its Usage values.

Adapters derive response-validation questions from the private detached preparation snapshot, not the original graph inputs or public diagnostic. A concurrent branch may mutate shared question objects, IDs, or criteria while a request or retry is pending; these changes must not change the required response shape for the already-sent request. `ClassifierResponseSnapshot.test.ts` verifies both acceptance of the original response and rejection of responses for unsent options, with and without a retry, and preservation of the request diagnostic. The lazy request diagnostic parses the immutable wire separately and cannot mutate this validation snapshot.

Required response fields must be own properties, including envelope fields, answer type/value/maps, and Usage counts. A prototype-provided value cannot stand in for an absent JSON field. `ClassifierResponseShape.test.ts` covers every required field with a local inherited-property fixture (without polluting the global prototype), and checks specific numeric-field diagnostics for both Choice and Score maps. This is structural validation only; it must not restore numerical range or consistency checks.

The same test suite exercises trusted, non-normalized responses through the actual Evaluate node for all 32 combinations of failure controls and optional outputs, after a rate-limit retry and a successful non-200 2XX response. Malformed JSON, question mapping, Choice options, probability maps, Score legends and Usage types must still fail with either HTTP-status toggle setting; Catch all exceptions converts those failures into excluded normal outputs and Run error, while disabling it propagates the error. Malformed 2XX bodies must never enter the HTTP-status retry policy.

## Required verification

Run `yarn test:style` first, then focused Core classifier/migration tests, affected app tests and builds, and the required headless Studio Server Playwright observer. The browser fixture must load a legacy Jev project without a missing-plugin modal, show the migrated built-in nodes under **Decision AI**, and expose the Question type and Provider controls. Finish with documentation-link validation and `git diff --check`.

`ClassifierNodes.test.ts` exercises Liquid through real Question/Evaluate nodes with mixed Choice/Score/Noul batches, text/list/object entries, legacy criteria, the fixed endpoint and Bearer header, default/pinned/input models, isolated credentials and optional accounting/diagnostics. `jev-nodes.spec.ts` additionally switches the hosted inspector between providers, verifies d1's placeholder/default and retained custom credential names, and preserves the legacy project's explicit model until the author clears it. These tests mock the provider boundary; a live Liquid request requires an operator-supplied API key.
