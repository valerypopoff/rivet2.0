# Published web-app browser storage

Published and latest Rivet web apps persist Chat-owned state and Stored Values in a dedicated IndexedDB database named `rivet-web-app-browser-storage`. This is browser-local application state. It is not a workflow artifact, a recording, an Evaluation dataset, or server-managed storage.

## Chat focus on load

When Chat is the only UI component, the hosted app and standalone preview focus the message field after restoring browser state. Typing continues at the end of a saved draft. Apply this once on initial load or reload, leaving focus alone if another control already has it. Mixed layouts and subsequent updates such as cross-tab sync do not request focus.

Skip initial focus when the editor handles component selection. Focusing the composer there would also select the component.

## Scope and privacy boundary

Rivet groups browser data by the app's origin, normalized pathname and UI graph ID. Published and latest-draft paths stay independent. **Omitting `storageScope` or passing an empty value preserves the original keys** in IndexedDB and legacy `localStorage`. Existing data requires no conversion.

For a separate conversation per story, load the iframe with a URL such as `/apps/chat-with-a-book?storageScope=story-42`. The renderer reads the first URL-decoded, case-sensitive value once at mount. The parent URL, unrelated query parameters and fragments have no effect. Navigate the iframe to switch scopes.

The [embedding guide](../../packages/docs/docs/user-guide/embed-web-apps.md#set-storagescope-on-an-iframe) includes static and dynamic iframe examples. Keep both renderers on the shared `UiGraphBrowserPersistence` adapter. It captures the scope once so queued writes and legacy imports still target the original story during navigation.

Each nonempty value adds a separately encoded key segment for Chat messages, drafts, pins, response traces and browser Stored Values. New scopes start empty. Stored Value snapshots, focus checks and legacy migration cleanup query only the current scope's IndexedDB key range.

Keep the ID stable and non-secret. Anyone who can change the URL can select another scope in the same browser profile. Access checks and host-provided storage remain independent of this parameter. Rivet does not add it to graph inputs.

Browser data stays local to the profile. It does not synchronize across devices. Clearing site data, closing a private session or browser eviction can remove it. Signing out or changing **Allow public access** leaves it in place. Use separate browser profiles for separate users on a shared device. The anonymous visitor cookie scopes server-side action replay and cancellation only.

Rivet does not request `navigator.storage.persist()`. Browser quota and eviction behavior remain browser decisions; inspect the live estimate rather than assuming a fixed capacity. See [MDN's storage quota and eviction reference](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria).

## IndexedDB record model

Core exposes one `WebAppBrowserStorage` contract for Chat and Stored Values. Its IndexedDB implementation has metadata, chunk, migration, and staging stores. Portable JSON is UTF-8 encoded and split into 256 KiB chunks.

Each write creates a new generation:

1. write the new generation's chunks and staging metadata;
2. reconstruct and validate its byte count and JSON payload;
3. atomically switch the active record metadata to that generation;
4. remove superseded chunks after the commit.

Each renderer queues changes in its original scope. Reads wait for previously accepted saves. A synchronous error while queuing writes aborts the entire batch so a reload cannot expose a partial patch. Unmounting detaches UI listeners immediately and closes the database after queued writes. Only a completed transaction guarantees durability if the browser terminates the page.

`BroadcastChannel` sends the scope, record identifiers and revision without the record contents. Tabs in the same scope reload the record after their own pending writes finish. Both renderers discard a refresh superseded by a newer Chat edit. A tab with an unsaved memory-only value keeps that live value. Focus-time revision checks use the same rule when `BroadcastChannel` is unavailable.

Only portable JSON is accepted. Cycles, functions, sparse arrays, non-finite numbers, and unsupported object or binary instances fail before the active generation changes.

## Recovery

Opening an existing database requires no schema write. A full disk or failed staging cleanup leaves readable data available. A failed Chat save keeps the live value in memory and warns that changes may disappear on reload. A failed durable workflow patch leaves the previous values visible. Quota exhaustion has its own warning. Warnings and diagnostics exclude Chat contents, Stored Value payloads and user-controlled key names.

If Chat history cannot be read, the app opens with a warning and keeps new messages and drafts in memory until reload. It leaves the saved history and associated traces untouched. A failed refresh also preserves the live conversation. Stored Values continue to work independently. Failure to save optional response details never discards a successful reply.

## Legacy `localStorage` migration

Runtime initialization enumerates only exact Rivet-owned legacy keys produced by the existing Chat, response-trace, and Stored Value key builders. It validates each payload with its current schema before importing it.

After a verified import, IndexedDB becomes authoritative immediately. The original `localStorage` value is retained, frozen and not dual-written, for 30 days so an older published renderer can be rolled back safely. A later initialization removes only successfully imported Rivet-owned keys whose cleanup deadline has passed. Unrelated host-site keys and invalid legacy values are never removed.

An unreadable or corrupt legacy record leaves its source untouched and raises a warning. Other records can still migrate, and the app can open and save to IndexedDB. After a successful migration check, ordinary edits skip the scan. A failed check retries on the next save.

Only a missing IndexedDB record may fall back to an unmigrated legacy value. The importer checks again inside the transaction that switches active records. An edit from another tab or a deletion marker always takes precedence. Clearing Chat therefore survives a late write from an older app. Rivet marks migration complete only after durable storage is confirmed. A memory-only write leaves the source eligible for retry.

When IndexedDB is available, new Chat saves and Set Stored Value writes always target IndexedDB, even after an interrupted migration. If IndexedDB cannot open, the page uses legacy storage for that session. It reads, merges and writes each Stored Value patch synchronously so concurrent actions in one renderer preserve disjoint keys. If the existing snapshot cannot be read safely, the patch fails and leaves it untouched.

## Chat state versus Stored Values

Chat persistence includes the existing bounded subset:

- messages;
- draft text;
- pin indexes;
- retained response-inspection traces in their separate bounded scope.

Response-trace insertions and pruning use the same write queue. Pruning skips unchanged records.

The renderer hydrates this state before presenting an empty conversation. It writes only when Chat-owned state changes, so unrelated graph/UI updates do not repeatedly serialize the history.

Stored Values are graph-visible portable JSON used by `Get Stored Value` and `Set Stored Value`. Expected browser capacity is larger than the old `localStorage` ceiling, but that does not make hundreds of megabytes of Chat messages practical to render or send to an LLM. Chat history, Stored Values, and the context selected for an LLM request remain separate concerns.

## Browser-storage RPC v2

The browser negotiates `browser-storage-rpc-v2` on the action WebSocket.
`Get Stored Value` checks pending writes and the action cache before asking
the browser for a single key. `Set Stored Value` makes a write visible to
later reads in the same action. The browser commits all changed keys in one
durable transaction after foreground success and reports any save failure.

JSON control frames identify the action and transfer. Binary frames carry
ordered UTF-8 chunks. Reject missing, duplicate, out-of-order, oversized,
cross-session and cross-action chunks.

Route binary frames by storage session and verify the initiating socket. Both
peers remember up to 64 recently abandoned session IDs per connection so late
replies after cancellation or timeout cannot disconnect unrelated actions.
Unknown sessions, frames from another socket and malformed framing still fail
validation. When aggregate capacity is exhausted, validate and drain the
rejected transfer without retaining its chunks.

An in-flight read may return the old value to its caller. A newer write to the
same key takes precedence for subsequent reads and the final patch. Transfer
IDs use UUIDs even on HTTP origins where only `crypto.getRandomValues` is
available. Exercise both binary writes and readback when testing the browser.

RPC, snapshot and editor preview patches share per-key ordering within a
browser scope. Serialize selection, persistence and ordering updates. A failed
durable commit leaves both the previous value and its ordering intact, even
in the memory cache. Separate tabs do not share action counters.

Check cancellation after waiting in the write queue and again immediately
before replacing active metadata. Cancellation, disconnect or RPC timeout
during staging discards the new chunks and leaves every previous value intact.
Once the metadata writes start, the atomic transaction can finish even if
the browser loses the acknowledgement.

On disconnect, discard the storage exchange and ignore late IndexedDB
results. The host remembers unsaved writes even if the connection failed
before the first commit frame. In that case the resumed action reports
`storage_unavailable`. Subsequent storage operations fail at the node.
A run with no unsaved writes or further storage needs can finish normally.

### Snapshot fallback

HTTP and older WebSocket peers send a full `storage` snapshot and receive
changed keys in `storagePatch`. Wait for `server.ready` before loading a
WebSocket snapshot so RPC runs skip that read entirely. Discard a read after
cancellation or socket replacement, including any changes to storage warnings.
Reject snapshots over 4 MiB before execution. The server's full request limit
can be lower.

### RPC limits

The default limits are:

| Setting                                             |               Default | Meaning                                                           |
| --------------------------------------------------- | --------------------: | ----------------------------------------------------------------- |
| `RIVET_WEB_APP_BROWSER_STORAGE_TRANSFER_TIMEOUT_MS` |               `60000` | Maximum lifetime of one storage transfer                          |
| `RIVET_WEB_APP_BROWSER_STORAGE_MAX_VALUE_BYTES`     | `268435456` (256 MiB) | Maximum encoded size of one value                                 |
| `RIVET_WEB_APP_BROWSER_STORAGE_MAX_ACTION_BYTES`    | `536870912` (512 MiB) | Maximum aggregate storage bytes transferred by one action         |
| `RIVET_WEB_APP_BROWSER_STORAGE_MAX_ACTIVE_BYTES`    | `536870912` (512 MiB) | Per-execution-replica reservation ceiling across active transfers |

Keep the value limit less than or equal to the action limit. Size the active ceiling with the published-execution admission limit and the real memory budget of each execution replica. Declared sizes reserve capacity, but actual bytes are counted independently. Capacity exhaustion is retryable; invalid or oversized payloads are not.

## Deployment and observability

The API action host alone receives the RPC limit settings. The browser receives the effective value, action, and transfer-timeout limits during capability negotiation and enforces them too. A browser-side timer fails a stalled inbound commit instead of waiting indefinitely for the action socket to close. Compose and Helm proxy paths for published and latest app action WebSockets must preserve upgrades, binary frames, long-lived reads, disabled buffering, and timeouts longer than the configured transfer timeout.

The API exposes privacy-safe metrics when metrics are enabled:

- `rivet_web_app_browser_storage_rpc_negotiations_total`;
- `rivet_web_app_browser_storage_rpc_transfers_total`;
- `rivet_web_app_browser_storage_rpc_transfer_bytes_total`;
- `rivet_web_app_browser_storage_rpc_transfer_size_buckets_total`;
- `rivet_web_app_browser_storage_rpc_transfer_duration_seconds`.

Negotiation metrics distinguish RPC v2 from the legacy snapshot fallback. Transfer labels contain only direction, outcome, and retryability. Outcomes distinguish completed, cancelled, capacity-rejected, invalid, too-large, and unavailable transfers. Browser diagnostics likewise report only operation/outcome and never values or user-controlled keys.

## Compatibility matrix

| Browser runtime        | Server                | Behavior                                                                    |
| ---------------------- | --------------------- | --------------------------------------------------------------------------- |
| New                    | New                   | IndexedDB plus on-demand RPC v2 over WebSocket                              |
| Old                    | New                   | Accepted legacy snapshot/patch protocol                                     |
| New                    | Old                   | Negotiates down; runs only while the legacy snapshot is at most 4 MiB       |
| HTTP-only action       | Any compatible server | Legacy snapshot/patch protocol with the same 4 MiB safety boundary          |
| Host storage callbacks | Any                   | Host remains authoritative; browser IndexedDB is bypassed for Stored Values |

A server that already offers RPC v2 but predates the timeout field may still advertise only value and action byte limits. The browser accepts that legacy shape and applies the safe 60-second default locally; it does not reject the entire action connection.

Editor-originated graph actions do not use the published-web-app RPC bridge. They use the editor/host storage boundary and must not be treated as public endpoint storage transfers.

## Verification

For compatibility checks, save a draft, a pinned reply and a Stored Value without a scope. Open two distinct scopes in the same browser profile and confirm that each starts empty and restores its own edits. Reopen the original link with `?storageScope=` and verify all three original values. Test with the same app path and UI graph ID throughout.

Relevant local gates include:

```text
yarn workspace @valerypopoff/rivet2-core run test:files test/model/WebAppBrowserStorage.test.ts test/model/UiGraphRuntimeModel.test.ts test/model/WebAppBrowserStorageRpc.test.ts test/model/UiGraphActionProtocol.test.ts
yarn workspace @valerypopoff/rivet2-node exec tsx --test test/webAppBrowserStorageRpc.test.ts test/webAppClientStorageRpc.test.ts test/webAppClientTransport.test.ts test/webAppSocketGateway.test.ts test/webAppHandler.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/browser-storage-deployment-contract.test.ts src/tests/metrics.test.ts
yarn workspace @valerypopoff/rivet-app run test:files src/components/rivetWebApps/RivetWebAppRenderer.test.tsx src/components/rivetWebApps/RivetWebAppRenderer.parity.test.tsx
```

The renderer parity suite checks initial focus in standalone and mixed layouts against both React and the generated hosted client. Wait for the hydrated surface before interacting with either renderer. The JSDOM harness supplies the text codecs that browsers provide.

In Playwright, reload with a saved draft and type through the page keyboard without clicking the composer. The second tab should receive the appended text while its own composer stays blurred. Check keyboard input after a cross-site iframe reload with a single embedded app so two frames cannot compete for focus.

After changing the browser runtime, regenerate the hosted client with `yarn workspace @valerypopoff/rivet2-node build:web-app-client`. Run `yarn studio-server:ui:observe rivet-web-app.spec.ts` with `PLAYWRIGHT_HEADLESS=1` and `PLAYWRIGHT_SLOW_MO=0` to check iframe scope switching, parent calls, overlapping writes, migration and cross-tab synchronization. A release touching the public WebSocket/proxy path should complete the managed Kubernetes rehearsal before promotion.
