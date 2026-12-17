# Editor performance and reproducible measurements

## Architecture and extension rules

### Presentation is not execution storage

`RunActivityRenderer` subscribes only to drawer visibility while closed. Opening
mounts the detailed presentation against the existing execution snapshot; closing
unmounts its output inspector, timer and detailed subscriptions. Execution event
collection, retention, root accounting and the compact status indicator continue
independently. No journal events are delayed, batched or discarded for performance.
The lightweight renderer retains only committed filters/search, filter-panel and
follow-live preferences and expanded activity keys. Reopening the same root keeps
those choices; a different root clears expansion through the original root-change
policy. This small UI snapshot contains no execution outputs, derived rows or
definition indexes, and does not subscribe to closed-view execution updates.

The open renderer owns one definition resolver and one row projector. They are
recreated when the project, unsaved graph or registry identity changes. Graph/node
indexes and definition metadata are weakly keyed by actual definition objects.
Invocation resolution includes exact process history, graph-run ancestry and
root labels. Foreign-project graph IDs cannot resolve against a local definition.
An unsaved current graph continues to override its saved version.

Derived rows are reused only while invocation, resolved output/definition and
ancestry references are unchanged. Switching roots resets the row cache; closing
the drawer releases the entire presentation. These are view-local caches, not a
second event store or a project-ID-only global cache. New projection fields must
include their dependencies in invalidation tests. The uncached view-model builder
remains the behavioral reference for lifecycle/accounting parity.

Ordinary rows use a cheap exact-identity response-inspector availability check.
The full model trace is constructed only when opening the existing inspector.
Memoized rows receive stable callbacks, so unrelated invocations do not rerender
completed expanded rows. Full-output actions still resolve retained values through
the original output owner; the resolver does not dereference output refs.

Core intentionally emits a fresh caller-metadata object on each event. The
journal compares its complete scalar field set before replacing the retained
executor descriptor. Otherwise Immer interprets every child-node event as an
ancestry change and invalidates all completed rows. Real changes to caller node,
parent graph, process or split index still replace the descriptor; unknown future
fields also participate in comparison rather than being silently ignored. No
event publication, journal ordering or execution ownership is changed.

### Heavy editors load at their feature boundary

The shared Code Editor and folding-code renderer use a small Suspense/error
boundary. Pending text and ownership stay in their existing parent. A failure
offers an explicit retry of the import, never a retry of a save, execution or
other application command. Existing Monaco models, workers, themes, languages,
search and diagnostics remain under their original owners.
Successful explicit recovery also becomes the loader for subsequent mounts;
closing and reopening must not resurrect React.lazy's original cached rejection.
Browsers can also cache the failed module fetch itself. Explicit retry recognizes
only network-import errors naming an asset in the current module's same-origin,
same-build directory. It keeps that exact pathname and adds a request key; it never
imports a different release or cache-busts module-evaluation errors. Pending retries
and successful modules are shared. Errors without a safe module URL retry the
original loader and remain visible if recovery is unavailable.
The shared promise is assigned before either loader callback is invoked, using
the promise chain itself as the exception boundary. Synchronous throws therefore
reject the same shared attempt rather than escaping or leaving retry stuck in a
pending state. Promise presence plus one failure flag cover pending/success/failure;
there is no separate four-state enum to keep synchronized.

Hosted editor startup opts out of eager Code Editor warming; standalone behavior
is preserved. Syntax-colorized text dynamically requests Monaco when actually
rendered. Opening a graph with visible prompt bodies can therefore legitimately
load Monaco even before opening a code-edit modal. The empty, fully bootstrapped
dashboard plus iframe must not request it.

Vite's preload helper has its own tiny chunk. Without that explicit assignment,
the helper was placed in Monaco's chunk and ordinary dynamic imports eagerly
pulled Monaco into startup. Do not globally disable module preloads or infer
module ownership from a generated shared-chunk name. Use emitted attribution and
whole-navigation requests, including iframe and workers.

### Direct labels, live authorization

Node display labels come directly from the registry's existing registration map;
there is no rebuilt all-types label map or new label cache. Late registration,
empty/missing names and duplicate-registration behavior are regression-tested.

Subgraph snapshots and access approvals have different lifetimes. The measured
chain's nine snapshot loads and 36 live access checks are retained. A deterministic
regression revokes a descendant's permission after discovery but before child
startup, and asserts no denied child work occurs. Reusing the processor restores
normal fresh loading and validation on the next run. Removing those checks safely
would require a broader admission-contract change; this implementation does not
silently replace them with cached approvals.

## Reproducing verification

See the repository-owned
[benchmark runner](../../scripts/benchmarks/editor-performance/README.md). It uses
production-built immutable assets, synthetic projects, real Browser/Node execution
and generated recordings. It records build identity separately from harness
identity and the compiled fixture runtime hash. Existing applications and ports
are never stopped or replaced.

Finish all commands that rebuild Core before running fixtures importing compiled
Core. For already verified compiled artifacts, `RIVET_APP_TEST_DEPENDENCIES=prebuilt`
uses the App runner's explicit export validation instead of rebuilding them.
Do not compare timings while builds or other suites compete for CPU. Keep raw
samples, cold versus cached resources and first-use costs separate; seven samples
support median/range comparison, not a production percentile or availability SLO.
