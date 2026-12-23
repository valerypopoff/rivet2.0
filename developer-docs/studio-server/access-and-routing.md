# Access And Routing

Managed latest peer envelopes are read as JSON independent of property order;
writers retain the historical event-ID-first form for mixed-version peers.
Every independent history loss produces an invalidation, even after a prior
warning. Channels, ownership checks and authentication are unchanged.
Managed lifecycle/diagnostic/control-result construction and admission use the
shared Core contract. Rejected controls, malformed replies, unavailable owners
and lost acknowledgements feed finite, sanitized existing logs/optional metrics;
no routing labels, execution IDs or contents are logged. Reporting cannot change
control outcomes or readiness.

This document describes the current external route families, the nginx gate, and the trust boundary between `proxy`, the control-plane API, the execution-plane API, and `executor`.

Recording and run-statistics handlers under `/api/workflows` are registered by
`routes/workflows/recording-http.ts` on the same workflow router. Control and
combined profiles expose them behind `requireOperatorAuth`; execution and
evaluation profiles do not. The parent's GET cache policy and shared middleware
instances still apply. Query-schema errors keep the existing general error
path, while statistics POST validation and invalid search filters retain their
400 responses. The local-editor recording upload router remains separate.

The thirteen project-publication and saved-version routes under `/api/workflows`
are registered by `routes/workflows/publication-http.ts`. Their existing control/
combined-only exposure, operator authentication, parent body parser and cache
policy are unchanged. History annotation changes keep their existing response
envelopes without an extra HTTP tree notification; restoration and publication
notify the existing tree owner after a successful command. Storage adapters keep
their independent invalidations and commit safeguards.

Hosted production and disposable staging use an embedded proxy. A cluster
with an external gateway needs the [same access checks](kubernetes.md#external-gateway-contract).
Forward the trusted origin and client identity only after validating them at
the boundary. Private DNS and a Host header alone cannot restrict access to
an internal site. Enforce the boundary on the listener or network and test it
from both outside and inside the trusted network.

The current runtime split keeps:

- `control plane`
  - `/api/*`
  - `/ui-auth`
  - latest workflow execution
  - latest Rivet web apps
  - latest debugger websocket
  - runtime-library and plugin admin flows
- `execution plane`
  - published workflow execution
  - published Rivet web apps
  - internal published-only execution for trusted in-cluster callers

Those labels describe logical ownership. In `RIVET_API_PROFILE=combined`, the same API process serves both surfaces. In split deployments, `RIVET_API_PROFILE=control` and `RIVET_API_PROFILE=execution` separate them.

## Proxy-exposed routes

The Docker dev and production stacks expose these route families through nginx:

| Path                                                                   | Backing service                  | Purpose                                                                                               |
| ---------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `/`                                                                    | `web`                            | Wrapper dashboard shell                                                                               |
| `/?editor`                                                             | `web`                            | Hosted Rivet editor iframe                                                                            |
| `POST /__rivet_auth` and `/__rivet_auth/oauth/*`                       | control-plane `api` (`/ui-auth`) | Server UI key/OAuth exchange                                                                          |
| `/api/*`                                                               | control-plane `api`              | Wrapper API surface                                                                                   |
| `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH:-/workflows}/:endpointName`     | execution-plane `api`            | Execute frozen published workflow snapshot                                                            |
| `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH:-/workflows}/-/release-echo`    | execution-plane `api`            | Run the [built-in release check](release.md#production-execution-smoke)                               |
| `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/:slug`                       | execution-plane `api`            | Serve one published declarative Rivet web app from its frozen project snapshot                        |
| `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/:slug/actions/ws`            | execution-plane `api`            | Resumable WebSocket transport for published web-app graph actions                                     |
| `${RIVET_LATEST_WORKFLOWS_BASE_PATH:-/workflows-latest}/:endpointName` | control-plane `api`              | Execute the latest live draft for a still-published workflow, keyed by the current draft endpoint     |
| `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug`                   | control-plane `api`              | Serve one published declarative Rivet web app from the latest saved draft/current server-side project |
| `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug/actions/ws`        | control-plane `api`              | Resumable WebSocket transport for latest-draft web-app graph actions                                  |
| `/ws/latest-debugger`                                                  | control-plane `api`              | Latest workflow and latest web-app action remote debugger websocket                                   |
| `/ws/executor/internal`                                                | `executor`                       | Hosted editor execution websocket                                                                     |
| `/ws/executor`                                                         | `executor`                       | Upstream-compatible executor websocket path                                                           |

The nginx configs keep a `100 MiB` server-wide body limit for API/editor payloads. App Settings -> `Web apps` can independently change the maximum JSON data a web-app button action may send (default `100 MiB`); nginx hot-reloads that value as a location-specific `client_max_body_size` for the published and latest web-app route families, and the API enforces the same limit when it receives an HTTP action directly. The WebSocket server captures its message cap when the API process starts, so after changing this setting, gracefully restart/recreate the API process after any active actions finish. If an external ingress or host reverse proxy sits in front of Rivet, it must independently allow at least the same body size; the wrapper cannot reconfigure infrastructure outside its own proxy container.

### HTTP body admission and parsing

The internal UI-auth subrequest disables its own body-size check because it
inherits the parent's Content-Length but forwards no body. It stays internal
with upstream Content-Length cleared. The VM edge applies its standard body
limit to all API paths.

The API does not install a catch-all body parser. Each body-consuming route owns its parser and places authentication or request preflight before it:

- control-plane routes authenticate the trusted proxy header before their route-local JSON parser. Their ordinary limit is `100 MiB`; local-editor recording uploads use `48 MiB`; evaluation recording uploads use `24 MiB`.
- published and latest workflow endpoints validate their bearer/trusted-client credential before JSON parsing. The private `/internal/workflows/*` and `/internal/workflows-latest/*` routes remain network-isolated intra-stack routes and have no bearer requirement.
- web-app actions resolve the app's existing gate, OAuth/session, origin, and project allowlist policy before parsing the action payload.
- the intentionally unauthenticated UI-key and dummy-OAuth forms accept only small (`64 KiB`) JSON or URL-encoded request bodies.

The process limits decoded JSON and URL-encoded reception to four simultaneous parsers and `1 GiB` of aggregate body reservations. A known uncompressed `Content-Length` reserves only that many bytes; unknown-length or compressed requests reserve the route's full decoded allowance because they can inflate during parsing. After successful parsing and temporary-buffer cleanup, the reservation shrinks to the verified decoded byte length. An async handler retains those bytes until its work settles—even when the client disconnects—while releasing the short-lived parser slot. A custom parser that does not report its decoded size retains its conservative reservation. This prevents graph duration or a durable save from becoming an unaccounted body-owner.

When only reader slots are occupied, up to `64` requests per process can wait for at most `1 second`. Uncontended admission stays synchronous. Waiting requests are paused without attaching a body accumulator or decoder, and own neither a reader nor a byte reservation. Admission attempts are FIFO; each grant rechecks byte capacity and deadlines. An insufficient byte budget rejects immediately, including at grant time, so long-running handlers cannot create a separate memory-wait queue. Queue overflow or expiry keeps the existing `503` contract. This queue is independent of **Concurrent runs per execution replica** and does not reserve a workflow execution slot.

The existing body-admission metrics now include `rivet_http_body_admission_queued_requests`, `rivet_http_body_admission_queue_limit`, and `rivet_http_body_admission_wait_seconds` (outcome: `admitted`, `capacity_exceeded`, `wait_expired`, `receive_timeout`, or `cancelled`). The rejection counter increases only when a request is actually rejected; an absorbed burst is not a rejection.

Web-app HTTP actions check origin, credentials, project and access policy before
the parser examines the declared size. The request keeps its original body
limit through parsing. Before allocating an execution slot, every gate reads
the current publication binding and rechecks the opening identity outside the
request's settings snapshot. Enabling a gate, removing client trust, revoking
a grant or unpublishing the app can therefore stop an upload in progress.
Reload the app after `401 access_revoked` to sign in under the current gate.
An action admitted under public access keeps the restricted response shape
even if an allowed member finishes uploading after the app becomes private.

Both checks share a limit of 16 concurrent preflights. Saturation returns `503`, `Retry-After: 1` and `web_app_action_preflight_capacity_exhausted`. A 15-second timeout returns the same retry guidance with `web_app_action_preflight_timeout`. An unresolved storage operation keeps its slot until it settles so retries cannot create unbounded work.

Declared identity-encoded bodies that exceed a route limit are rejected by the admitted parser before decoding. A route-size violation returns `413` with `code: "body_too_large"`; admission saturation returns `503` with `code: "body_capacity_exhausted"` and `Retry-After: 1`. JSON routes reject a body-bearing request with another media type using `415` and `code: "unsupported_media_type"`; unsupported content encodings use `415` and `code: "unsupported_body_encoding"`. Every pre-body rejection produces a terminal (`Connection: close`) response, so an unparsed rejected upload cannot be reused. Closing is response-owned and idempotent because both a route boundary and final error formatting can observe the same rejection. For a larger or chunked upload, the parser's error path waits for bounded discard to finish before forwarding the error: either the request ends or the existing `250 ms` grace period expires. This avoids resetting an in-flight upload before the client receives its error, and does not wait indefinitely for EOF. Admission rejection is still decided immediately when the byte budget or queue is full. Node flushes the terminal response and owns connection closure; the API never calls `socket.end()` directly from a response event. nginx's own body-size, buffering, and receive limits remain a separate perimeter control. This API behavior applies even when nginx is bypassed. These values bound input buffering, not the full JavaScript heap cost of parsing a complex JSON object.

Each request has a `120 seconds` receive deadline starting at body middleware entry, including any admission wait. A stalled body returns `408` with `code: "body_receive_timeout"`; a shorter injected receive deadline takes precedence over the one-second queue deadline. Successful parsing ends that deadline before graph execution. The reader detaches from the request and closes any gzip/deflate decoder before releasing admission. Chunked and compressed decoded-size overflow returns `413` without waiting for the sender to finish. Express receives only a finite decoded stream, preserving JSON primitives, charset validation, and form parsing without its live-upload error-drain behavior. Parsing failures mark the connection non-reusable before returning the response. A disconnected or already-finished waiting request is removed immediately and never starts its parser. Waiting preserves the original request's settings snapshot and accepted-work shutdown ownership. WebSocket messages retain their own startup-captured message cap.

### Body-owning route inventory

This is the ownership boundary to preserve when adding a body-consuming route. Do not add a global parser or attach a parser before the listed pre-body policy.

| Route owner                                                                                                                                          | Accepted representation    | Pre-body policy                                                                         | Decoded limit                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `/api/native`, `/api/shell`, `/api/plugins`, `/api/projects`, `/api/runtime-libraries`, `/api/app-settings`, and ordinary `/api/workflows` mutations | JSON                       | Trusted proxy/operator authentication at `/api`                                         | `100 MiB`                                         |
| `/api/workflows/local-editor-recordings`                                                                                                             | JSON                       | Trusted proxy/operator authentication at `/api`                                         | `48 MiB`                                          |
| `/api/workflows/evaluation-runs` recording submission                                                                                                | JSON                       | Trusted proxy/operator authentication at `/api`                                         | `24 MiB`                                          |
| Published and latest workflow `POST /:endpointName`                                                                                                  | JSON, including primitives | Published/latest bearer or trusted-client policy                                        | `100 MiB`                                         |
| Published workflow `POST /-/release-echo`                                                                                                            | JSON object                | Shared bearer key required even for trusted clients                                     | `128 bytes`                                       |
| `/internal/workflows/:endpointName`                                                                                                                  | JSON, including primitives | Network-isolated internal route; no bearer check                                        | `100 MiB`                                         |
| Published/latest web-app `/:slug/actions/run`                                                                                                        | JSON object                | Gate/session/origin, project resolution, and project OAuth allowlist; bounded preflight | Saved web-app button-data limit (`1 MiB`–`1 GiB`) |
| Published/latest web-app `/:slug/dashboard` | JSON object | Same origin, session, project and allowlist checks as actions | 8 KiB |
| `/ui-auth` and dummy OAuth credential posts                                                                                                          | JSON or URL-encoded form   | Intentionally unauthenticated credential exchange                                       | `64 KiB`                                          |

Routes with no body, unknown paths, and unsupported methods never enter these parsers. A body-bearing request whose content type is not accepted by its row is rejected with `415`; a zero-length request continues to normal route validation so established `400` responses remain compatible.

Current proxy timeout behavior:

- `/api/*`, `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}`, `${RIVET_PUBLISHED_APPS_BASE_PATH}`, `${RIVET_LATEST_WORKFLOWS_BASE_PATH}`, and `${RIVET_LATEST_APPS_BASE_PATH}` use the App Settings -> `Endpoints` HTTP timeout, saved in seconds and defaulting to `180`; supported Compose and Kubernetes proxies poll the authenticated non-secret settings projection before rewriting its generated timeout include and reloading nginx
- websocket routes stay long-lived at `86400s`; the workflow-endpoint timeout is only for the standard HTTP upstream routes
- web-app action sockets use `Upgrade`/`Connection: upgrade`, disable proxy buffering, and stay on their route family: published actions reach execution and latest actions reach control
- this proxy timeout is separate from App Settings -> `Shell execution` command limits, which only apply to hosted shell execution under `/api/shell/exec`

Important local-Docker wiring note:

- the repo-local Docker stacks still run a single `api` container in `combined` mode
- nginx therefore proxies `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}`, `${RIVET_PUBLISHED_APPS_BASE_PATH}`, `${RIVET_LATEST_WORKFLOWS_BASE_PATH}`, and `${RIVET_LATEST_APPS_BASE_PATH}` to that same container there
- the control-plane vs execution-plane labels in the table describe the intended split topology and the route ownership enforced by `RIVET_API_PROFILE`, not a guarantee that local Docker physically runs two API services
- the executor websocket remains on port `21889`; it must not inherit the API `PORT` value from `.env`
- production and development Compose co-locate the API and executor processes in one backend container, and nginx reaches `api:21889`. Both bind the executor to `0.0.0.0` inside Docker so the separate proxy container can reach it. External clients use the proxy routes, never the executor port directly.

## Proxy address recovery and health

The opt-in runtime-HA/singleton-control profile routes public proxy health to
execution and cold-starts proxy configuration from execution's authenticated,
read-only `/internal/app-settings/proxy-config`. Execution exposes no settings
writes or developer routes. Verify both worker and control readiness during [releases](release.md).

All three shipped proxy templates route through named, shared-memory upstream
groups with background DNS refresh (30-second validity, five-second resolver
timeout). Known healthy peers remain usable through transient DNS outages, even
after the TTL and across a configuration reload. Cold proxies remain unready until
an API address resolves; authoritative NXDOMAIN removes obsolete peers. This is not
response caching or automatic replay of failed workflow requests. Container address
changes must recover without a launcher call; a dead backend or an unknown address
during DNS failure is not covered. Use the Nginx build pinned in the
[proxy Dockerfile](../../deploy/studio-server/images/proxy/Dockerfile) and
[development Compose file](../../deploy/studio-server/compose/docker-compose.dev.yml).
Keep the DNS verification fixture on that same image. Use named groups with
shared zones and `server ... resolve` for background refresh. Preserve the
explicit `/__rivet_auth/` to `/ui-auth/` rewrite and redirect handling.

The dev health check requires HTTP 200 through the normal UI auth route and from
the web upstream, so a working login page cannot conceal an unavailable dashboard.
See [proxy recovery verification](./development.md#proxy-dns-recovery-and-health)
for the disposable Docker fixture, timing bound, and browser check.

## Browser-side websocket ownership

The browser transport seams now match the backend route split more explicitly:

- `/?editor` prefers `/ws/executor/internal` for the hosted executor websocket and keeps `/ws/executor` only for upstream-compatible clients
- the editor loads `/api/config`, mounts through Rivet 2.0's `RivetAppHost`, and passes the runtime-configured executor websocket as `executor.internalExecutorUrl`
- upstream Rivet owns the executor session, upload, run, abort, pause/resume, internal-executor UI classification, and request-scoped websocket event handling; the wrapper only passes the configured executor websocket URL through `executor.internalExecutorUrl`
- wrapper code still owns dashboard/editor `window.postMessage` commands and hosted project IO

Those executor websocket responsibilities are separate from the dashboard/editor `window.postMessage` bridge. The bridge coordinates project-open/save/delete/path-move behavior between browsing contexts; the executor session talks to executor routes.

## Web-app action sockets

Newly rendered web-app pages use `${RIVET_PUBLISHED_APPS_BASE_PATH}/:slug/actions/ws` or `${RIVET_LATEST_APPS_BASE_PATH}/:slug/actions/ws`. The upstream client performs the protocol handshake, starts actions idempotently, streams `Report Progress` events, reconnects, resumes by durable sequence number, and can cancel an accepted run. The existing `POST .../actions/run` routes remain mounted for pages rendered by older Rivet builds; the generated client deliberately does not retry a WebSocket action through HTTP because that could duplicate side effects.

A cancellation or expired ownership lease can make an action terminal before
its JavaScript or asynchronous tail physically stops. The gateway acknowledges
cancellation promptly but retains its local scope slot, published-execution
permit and shutdown ownership until preparation, graph execution and terminal
callbacks settle. Deferred recorder attachment and cleanup remain owned too.
New actions may therefore receive the existing capacity rejection while cancelled
non-cooperative work is still running. Disposal joins these tasks before downstream
stores close; terminal outcomes do not authorize replay. Normal hosted server
composition now runs authored graphs in the shared execution-process runtime;
standalone Node callers retain their existing local processor. Process isolation
does not replace this transport and physical-ownership contract.
Concurrent disposal callers join one attempt. If persistence or cleanup fails,
admission stays fenced and a later disposal call can retry; a rejected attempt
must not permanently poison the server resource lifecycle.
An unsuccessful lease renewal now signals cancellation before expired-run
recovery or terminal callbacks can block. Explicit recovery likewise fences a
recovered local execution before notifying its observers. The durable terminal
event and physical settlement remain separate: signalling cancellation never
releases the execution permit early.

WebSocket upgrades require a same-origin `Origin` header even for public apps,
No gate and trusted clients. The [web-app access checks](#how-rivet-checks-access)
run before project loading. The API checks the binding and current access
policy again before accepting the socket so a grant withdrawn during loading
cannot open a connection. Run ownership includes the route kind, app slug
and pinned revision. Signed-in visitors use an HMAC-derived OAuth user key.

For isolated runs, `RunServices` exposes `parent.call` only when the accepted
action has an [iframe parent connection](../HOSTED-WEB-APP-CONTRACTS.md#parent-calls-from-an-iframe).
The worker exchanges arguments and results with the gateway. The gateway
owns the socket and pending calls, checks credentials before sending and
closes the bridge on revocation. A replacement socket can resume journal
events only. It cannot answer calls made on the original connection.

The gateway checks opening credentials on every frame. Start, cancel and
resume also require a fresh read of the current app policy. Idle connections
are rechecked every five seconds. Background checks may share an in-flight
lookup for the same binding. A command that overlaps a local invalidation
retries its lookup once and fails closed if the policy changes again.

The policy reader allows 16 concurrent lookups with a five-second timeout
and no wait queue. An unavailable check rejects the upgrade with HTTP 503
or closes an existing socket with code `1013`. See
[action lifetime and revocation](workflow-publication.md#action-lifetime-and-revocation)
for already accepted work.

For anonymous visitors under OAuth, the public HTML response sets a random `rivet_web_app_visitor` session cookie scoped to the published apps path. It is HttpOnly, SameSite=Lax and Secure on HTTPS. Its hash isolates retries, replay and cancellation between visitors. The cookie grants no access. Without it each connection gets a separate identity and cannot resume a previous connection’s runs. Removing public access revokes anonymous sockets through the same policy checks as email removal.

If a public deployment puts another nginx, load balancer, or CDN in front of the wrapper proxy, that outer layer must preserve HTTP/1.1 WebSocket upgrades for the web-app route families. The outer proxy must also allow long-lived idle connections; Cloudflare deployments must have WebSockets enabled. When the wrapper works at `localhost` but web-app buttons reconnect forever through a public hostname, inspect this outer hop before changing API or web-app code.

For an Ubuntu nginx host that forwards the public site to the Docker proxy on `127.0.0.1:8080`, add this dedicated location above its generic `location /` block:

```nginx
location ~ ^/[^/]+/[^/]+/actions/ws$ {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;

    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto https;

    proxy_read_timeout 86400s;
    proxy_send_timeout 86400s;
    proxy_buffering off;
}
```

The pattern deliberately accepts any one-segment published/latest route family and app slug, so it keeps working if App Settings changes `/apps` or `/apps-latest`. The dedicated location is necessary when the generic proxy block clears `Connection`, such as `proxy_set_header Connection "";`; without it, nginx strips the browser's upgrade request and the generated web-app client reconnects forever.

The outer proxy must set `Host`, `X-Forwarded-Host`, and `X-Forwarded-Proto` itself rather than passing browser-supplied forwarded headers through unchanged. This is required when `RIVET_TRUST_INCOMING_FORWARDED_HEADERS=true`: the wrapper then uses those headers for the browser origin, secure OAuth cookies, callback URLs, and same-origin action checks. Enable that setting only when the outer layer is trusted and overwrites the headers as in the example. Validate and apply the host configuration with `sudo nginx -t && sudo systemctl reload nginx`.

For a quick production diagnosis, open the failing `wss://.../:slug/actions/ws` request in browser DevTools and inspect the handshake status. A reconnect loop with no successful `101 Switching Protocols` response usually means the outer proxy/CDN is not forwarding `Upgrade` and `Connection`. A `403` with `origin_forbidden` points to a public host/protocol forwarding mismatch; a `401` or `403` with an auth code means the socket reached Rivet and the relevant key/OAuth/allowlist policy rejected it. Check both the outer proxy error log and `docker logs compose-proxy-1` / `docker logs compose-api-1` before changing application code.

Published sockets are routed to the execution plane; latest sockets are routed to the control plane and receive the same optional latest Remote Debugger attachment as latest HTTP actions. Both transports use the same project resolver, datasets, references, `ManagedCodeRunner`, request-header sanitization, and Run recordings metadata.

## `/api/*` route families

The wrapper API currently exposes these groups behind `/api`:

- `/api/workflows/*`
  - `GET /api/workflows/tree`
  - `GET /api/workflows/recordings` (compatibility alias for the workflow-list response)
  - `POST /api/workflows/move`
  - `POST|PATCH|DELETE /api/workflows/folders`
  - `POST|PATCH|DELETE /api/workflows/projects`
    - `DELETE /api/workflows/projects` returns `{ deleted: true, projectId }` so the hosted editor bridge can clear editor-owned state for that workflow id even when its tab is already closed.
  - `POST /api/workflows/projects/duplicate`
  - `POST /api/workflows/projects/upload`
  - `POST /api/workflows/projects/download`
  - `POST /api/workflows/projects/publish`
  - `POST /api/workflows/projects/unpublish`
  - `GET /api/workflows/projects/web-apps?relativePath=...`
    - returns one coherent project/settings and web-app publication snapshot, including `projectId`, `draftRevisionId`, and `publicationVersion`; current and still-published-missing web apps have per-row `Not published`, `Published`, or `Unpublished changes` status derived from the app's pinned `/apps` snapshot/revision versus the latest saved `/apps-latest` draft
  - `POST /api/workflows/projects/web-apps/publish`
  - `PATCH /api/workflows/projects/web-apps/access`
    - updates the [public flag and allowed emails](workflow-publication.md#web-app-publish-flow) for selected publications without changing their snapshots
  - `POST /api/workflows/projects/web-apps/unpublish`
    - all publication/access writes (including endpoint publish/unpublish/access and published-version restore) require `preconditions: { expectedProjectId, expectedPublicationVersion }` from that GET; endpoint/web-app publish and restore also require `expectedDraftRevisionId`. Endpoint publish sends only its endpoint name in `settings`; an older client's duplicate `settings.expectedRevisionId` is accepted only if it matches the draft precondition. Missing tokens return 400; stale identity, draft, or publication state returns 409 without changing publication. Clients must fetch, let the user review, then issue a new command rather than automatically retrying.
  - `GET /api/workflows/recordings/workflows`
  - `GET /api/workflows/recordings/workflows/:workflowId/runs?page=1&pageSize=20&status=all|failed`
    - optional input filter query: `inputPath=$.foo&inputOperator=%3D%3D&inputValue=bar&inputCursor=0`; modern continuations additionally send the opaque `inputAfter` returned as `nextInputAfter`
    - `$` is the captured graph input root from Rivet's `inputs.input.value`; recordings whose graph inputs do not include an `input` port fall back to an object of all captured graph input values keyed by port name
    - Input filters scan bounded windows of retained runs. Follow
      `nextInputAfter` while `hasMore` is true, even on a page with no matches.
      An opaque keyset cursor takes precedence over the legacy numeric cursor.
      See [input search](recording-search-performance.md) for ordering,
      extraction limits, cancellation and error handling.
  - `GET /api/workflows/recordings/:recordingId/recording`
  - `GET /api/workflows/recordings/:recordingId/summary` (display-only saved run metadata; ID lookup, no blob reads)
  - `GET /api/workflows/recordings/:recordingId/replay-project`
  - `GET /api/workflows/recordings/:recordingId/replay-dataset`
  - `DELETE /api/workflows/recordings/:recordingId`
- `/api/runtime-libraries/*`
  - `GET /api/runtime-libraries/`
  - `POST /api/runtime-libraries/install`
  - `POST /api/runtime-libraries/remove`
  - `POST /api/runtime-libraries/replicas/cleanup`
  - `GET /api/runtime-libraries/jobs/:jobId`
  - `POST /api/runtime-libraries/jobs/:jobId/cancel`
  - `GET /api/runtime-libraries/jobs/:jobId/stream`
- `/api/native/*`
  - hosted filesystem read/write/list/remove helpers used by the editor
- `/api/projects/*`
  - `GET /api/projects/list`
  - `POST /api/projects/open-dialog`
  - `POST /api/projects/load`
  - `POST /api/projects/save` - validates the hosted project payload and normalizes the saved `.rivet-project` title to the current workflow tree/file name before persisting
  - `GET /api/projects/workspace-root`
- `/api/plugins/*`
  - `POST /api/plugins/install-package`
  - `POST /api/plugins/load-package-main`
- `/api/shell/exec`
  - allowlisted shell execution
- `/api/config`, `/api/path/app-local-data-dir`, `/api/path/app-log-dir`, `/api/config/env/:name`
  - hosted env/config helpers
- `/api/app-settings/node-executor-proxy`
  - guarded app-settings helper for persisted internal Node executor `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` values
- `/api/app-settings/run-recordings`
  - guarded app-settings helper for recording queue depth, per-endpoint history length, and age-retention limits
- `/api/app-settings/deployment-storage`
  - returns deployment-owned PostgreSQL and object storage settings for the read-only Storage tab. The API reports whether secrets are configured and rejects browser updates.
- `/api/app-settings/workflow-endpoint-auth`
  - guarded app-settings helper for the default-on workflow endpoint bearer-token requirement
- `/api/app-settings/web-app-auth`
  - guarded app-settings helper behind `Settings` -> `Web apps` auth mode, `Settings` -> `OAuth` provider/session settings, and `Settings` -> `Rivet Server UI access` admin settings

For older installations, follow the [upgrade instructions](server-stack.md#upgrading-older-installations).

Current tree-response note:

- `GET /api/workflows/tree` is the dashboard's main workflow-library metadata source
- The root `+ New folder` action stays disabled while that tree is loading or has
  failed. Its capabilities select the guarded structural-mutation protocol;
  allowing creation before the initial response can send a legacy request that
  the managed backend correctly rejects. The hosted authoring browser regression
  holds the initial tree response until it verifies this startup boundary, then
  checks the existing lost-acknowledgement recovery against PostgreSQL/MinIO.
- each `WorkflowProjectItem` in that response carries the API-derived publication status used by the sidebar and Project Settings flows
- that same project item also carries per-project `stats` (`graphCount`, `totalNodeCount`), which remain available as catalog metadata but are not rendered in the project context-menu header
- stats are cached as revision columns in PostgreSQL, but publication status stays API-derived from settings/hash/revision state so save refreshes still show the correct `Published` or `Unpublished changes` state

API health routes live on the API service itself. `GET /livez` is shallow liveness, `GET /readyz` is cached required-dependency readiness, and `GET /healthz` remains a legacy liveness alias. The API starts listening only after App Settings, runtime libraries, workflow storage, web-app action coordination, and the first health refresh initialize. Docker healthchecks use `/readyz` with a long cold-start grace period and a stop grace longer than the default application drain window.

Current move-route behavior:

- `POST /api/workflows/move` accepts `{ "itemType": "project" | "folder", "sourceRelativePath": string, "destinationFolderRelativePath"?: string }`
- omitting or emptying `destinationFolderRelativePath` moves the item back to the workflow root
- it returns the moved `project` or `folder` plus `movedProjectPaths` for any affected open project references
- moving a folder into itself or one of its descendants is rejected
- the dashboard uses this route for workflow-library drag/drop and then applies `movedProjectPaths` through the editor bridge retargeting flow

Current duplicate-route behavior:

- `POST /api/workflows/projects/duplicate` accepts `{ "relativePath": string, "version"?: "live" | "published" }`
- it returns `201 { "project": WorkflowProjectItem }`
- it creates a sibling `.rivet-project` using the same saved-version tag model as downloads, for example `Name [unpublished] Copy`, `Name [published] Copy`, or `Name [unpublished changes] Copy`
- repeated duplicates of the same duplicate stem are numbered as `... Copy 1`, `... Copy 2`, and so on
- duplicating an already duplicated project stays literal, so `Name [unpublished] Copy` becomes `Name [unpublished] Copy [unpublished] Copy` before numbered variants are needed
- `version: "live"` duplicates the saved live workflow file
- `version: "published"` resolves the published snapshot through the publication model and returns `409` if no published version is available
- it writes only the new project file; dataset sidecars, wrapper settings, published snapshots, and recordings are intentionally not copied
- the dashboard calls this route directly from the project-row context menu: `unpublished` duplicates `live`, `published` duplicates `published`, and `unpublished_changes` opens a chooser for the user to pick which saved version to duplicate

Current create-project route behavior:

- `POST /api/workflows/projects` accepts `{ "folderRelativePath"?: string, "name": string }`
- it returns `201 { "project": WorkflowProjectItem }`
- it creates a new blank `.rivet-project` file in the target folder and uses the provided name for both the filename base and initial project title
- the dashboard currently calls this route from the folder-row context menu's `New project` action
- folder-level project creation currently exists only in that custom folder context menu, not in an inline row button
- if the target folder already contains that exact project name, the route returns `409`

Current rename-project route behavior:

- `PATCH /api/workflows/projects` accepts `{ "relativePath": string, "newName": string }`
- it returns `{ "project": WorkflowProjectItem, "movedProjectPaths": WorkflowProjectPathMove[] }`
- it changes only the project catalog name and path; it preserves saved project contents and managed draft/published revisions, so a published project remains published
- the dashboard calls this route from the project-row context menu; Project Settings does not expose a second rename control
- the project-row context-menu flow and selected-row `F2` shortcut edit inline in the workflow library, hide the edit field immediately on `Enter`, show a row preloader while the route is pending, retarget selected/open project paths through `movedProjectPaths`, and ask the hosted editor to apply the externally persisted title/path through `RivetWorkspaceHost.updateProjectMetadata(...)` when the renamed project is already open
- if the target sibling project name already exists, the route returns `409` and the inline preloader clears without leaving the edit field open

Current upload-route behavior:

- `POST /api/workflows/projects/upload` accepts `{ "folderRelativePath"?: string, "fileName": string, "contents": string }`
- it returns `201 { "project": WorkflowProjectItem }`
- it parses the uploaded `.rivet-project`, assigns a fresh workflow metadata ID, updates the stored title to the final saved filename base, and writes only a new project file into the selected folder
- name collisions are resolved as `Name`, then `Name 1`, `Name 2`, and so on
- the dashboard calls this route directly from the folder-row context menu after reading the selected local file in the browser
- browser file-picking is still validated client-side and server-side; some browsers do not reliably pre-filter Rivet's custom `.rivet-project` extension in the native picker
- uploads intentionally ignore unsaved editor changes, do not use the editor bridge, and never create sidecars, published snapshots, or recordings automatically
- invalid project files or wrong extensions return `400`; a missing target folder returns `404`

Current download-route behavior:

- `POST /api/workflows/projects/download` accepts `{ "relativePath": string, "version": "live" | "published" }`
- it returns the raw `.rivet-project` file body, not JSON
- it currently serves `application/x-yaml; charset=utf-8` with `Content-Disposition: attachment`
- it sets attachment headers so the browser downloads the file with a status tag such as `Name [published].rivet-project`
- `version: "live"` reads the saved live workflow file from the workflow tree
- `version: "published"` resolves the published snapshot through the publication model and returns `409` if no published version is available
- the dashboard calls this route directly from the project-row context menu: `unpublished` downloads `live`, `published` downloads `published`, and `unpublished_changes` opens a chooser for the user to pick which saved version to download
- downloads intentionally ignore unsaved editor changes and never include sidecars or recordings

## Server UI auth

The server UI and web apps share signed state and cookie handling in
`oauth-browser-state.ts`. For external sign-in, `oauth-provider-client.ts`
exchanges the authorization code and fetches the profile. Direct server UI
callbacks outside an HTTP request read the email claim again after token
exchange. If the provider or profile URL changed, sign-in stops before the
token can reach a different endpoint.
For [Local dummy](trusted-clients.md#dummy-oauth), `development-auth.ts` checks
the request again before reading the test email from the callback code.

`server-ui-auth.ts` and `web-app-oauth.ts` keep separate state checks,
session cookies, callback URLs and email lists. Both use the saved session
signing secret when configured. Each HTTP request uses a settings snapshot.
Long-lived connections check current policy outside that snapshot.

The browser/editor surface is protected by the proxy asking the API whether the current request is allowed. The bootstrap mode is intentionally deployment-owned and comes from `.env` or Kubernetes/Vault-provided env:

- `RIVET_SERVER_UI_AUTH_MODE=none` leaves the dashboard/editor ungated.
- `RIVET_SERVER_UI_AUTH_MODE=key` asks for `RIVET_KEY` in the browser and stores the signed `rivet_ui_token` cookie.
- `RIVET_SERVER_UI_AUTH_MODE=oauth` redirects users through the OAuth provider saved in `Settings` -> `OAuth` and allows only emails listed in `Settings` -> `Rivet Server UI access` -> `Server UI admin emails`.
- If `RIVET_SERVER_UI_AUTH_MODE` is unset, the legacy `RIVET_REQUIRE_UI_GATE_KEY=true` behaves like `key`; explicit `RIVET_SERVER_UI_AUTH_MODE` always wins.
- `Settings` -> `General` -> `Trusted clients` lists verified client IPs/networks that bypass the server UI gate, web-app auth, and public workflow bearer checks. Hostnames never authorize access; see [Trusted clients](trusted-clients.md).

When a request is not allowed, nginx uses `auth_request /__rivet_ui_auth_check` and then proxies to the API-rendered `/ui-auth/prompt` page. The prompt preserves the sanitized original local path in `return_to`, so successful key or OAuth sign-in returns to `/`, `/apps/my-tool/`, or whatever route the browser originally tried to open. Form or OAuth failures redirect back to the same local path with `auth_error` added so the prompt can explain the failure without losing the destination.

Server UI OAuth is a two-step bootstrap:

1. Start the server with `RIVET_SERVER_UI_AUTH_MODE=none` or `key`.
2. Open `Settings` -> `OAuth` and save the shared OAuth provider settings and session policy.
3. Open `Settings` -> `Rivet Server UI access` and save `Server UI admin emails`.
4. Register the server UI callback URL with the provider: `https://your-host/__rivet_auth/oauth/callback`.
5. Change `.env` / deployment env to `RIVET_SERVER_UI_AUTH_MODE=oauth` and recreate the API container or rollout the API pod so the mode env is re-read.

The visitor callback usually uses `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/auth/callback`.
The server UI callback uses the separate path above. The API ignores retired
`RIVET_SERVER_UI_OAUTH_*` variables. The OAuth provider details and server UI
admin allowlist share the encrypted `web-app-auth` settings in PostgreSQL.
The dashboard presents them in the `OAuth` and `Rivet Server UI access` tabs.

Server UI OAuth sessions are fail-closed. Empty admin email lists deny all OAuth users. State cookies and session cookies are bound to the active saved OAuth settings version, so changing provider URL, client credentials, scopes, email claim, admin emails, or session policy invalidates stale sign-ins without needing to rotate `RIVET_KEY`.

`Settings` -> `Rivet Server UI access` shows the signed-in OAuth email and a `Sign out`
link only when the current request has a valid, allowed server UI OAuth session.
The operator-authenticated, non-cacheable `GET /api/app-settings/server-ui-session`
projection returns only the active deployment auth mode and that email (otherwise
`null`); it never exposes cookies, tokens or provider secrets. Trusted-client bypass
alone does not count as an OAuth sign-in. Sign out navigates to
`/__rivet_auth/logout?return_to=%2F`, clears the server UI session/state and key
cookies, and returns to the dashboard (or its sign-in gate when authentication is
required). Trusted-client bypass still applies after sign-out. Pending settings
edits are not saved. This does not sign out of the external identity provider or clear separate
web-app OAuth sessions; with Local dummy the next sign-in can use another email.

`RIVET_KEY` is still required in proxy-fronted deployments even when `RIVET_SERVER_UI_AUTH_MODE=none` or `oauth`, because the proxy-to-API trust header is derived from that key.

## Web apps

Rivet web apps are browser surfaces with wrapper-owned route and auth policy. Web-app routes and auth live in `Settings` -> `Web apps`; workflow endpoint route families live in `Settings` -> `Endpoints`.

Both tabs show the dashboard's browser origin (scheme, host and optional port)
followed by `/` as a read-only prefix for published and latest routes. This
matches copied links when Rivet is behind a reverse proxy. Only the slug is
editable and saved, so opening the same server through another address updates
the prefix without changing route settings.

The four slugs share the `public-routes` settings in PostgreSQL. Each must be
a unique top-level segment of up to 64 characters. Rivet trims surrounding
slashes and lowercases the slug. It accepts letters, digits and interior
hyphens. Reserved paths include `api`, `ws`, `internal`, `ui-auth`, `assets`,
`node_modules` and `__rivet_auth`.

When a route has no saved value, Rivet uses the corresponding environment
variable, then any legacy web-app alias, then the default path.

| Route | Environment variable | Default |
| --- | --- | --- |
| Published workflows | `RIVET_PUBLISHED_WORKFLOWS_BASE_PATH` | `/workflows` |
| Latest workflows | `RIVET_LATEST_WORKFLOWS_BASE_PATH` | `/workflows-latest` |
| Published web apps | `RIVET_PUBLISHED_APPS_BASE_PATH` | `/apps` |
| Latest web apps | `RIVET_LATEST_APPS_BASE_PATH` | `/apps-latest` |

An invalid saved value causes a configuration error. Compose and Kubernetes
proxies poll the authenticated API for public routes. After a change the proxy
regenerates the route include, validates it with `nginx -t` and reloads nginx.
The stack can keep running during the change.

### How Rivet checks access

Choose a gate under **Settings → Web apps → Auth**. The API reads saved
settings on each request. Legacy `RIVET_WEB_APPS_AUTH_MODE` and `OAUTH_*`
environment values are ignored. Changing the gate or OAuth provider settings
does not require recreating containers.

| Gate | Published app | Latest draft |
| --- | --- | --- |
| Key (default) | Inherits the server UI gate (`ui-gate`) | Same as published |
| OAuth | Requires an allowed email unless **Allow public access** is saved | Always requires an allowed email |
| No gate | No built-in visitor authentication | Same as published |

In **Key** mode, `RIVET_SERVER_UI_AUTH_MODE` determines what visitors see.
`key` shows the access key form, `oauth` signs in against **Rivet Server UI
access → Server UI admin emails**, and `none` leaves the app open. Both the
dashboard and the app use `routes/ui-auth-presentation.ts` for this prompt.
A failed sign-in shows the error and retries with the original app URL
and query parameters, clearing the previous `auth_error`.

Choose **OAuth** under **Web apps** for a separate visitor allowlist or a
private cross-site embed. This mode uses the web-app callback and visitor
session even when the dashboard also uses OAuth. Keep **No gate** behind
external access controls. [Trusted clients](trusted-clients.md) can bypass
these gates based on a verified client IP or network.

`routes/workflows/web-app-access.ts` applies the same decisions to HTML,
`app.json`, HTTP actions and WebSocket upgrades. For OAuth visitors it reads
the live publication policy before loading a project, even for a signed-in
visitor. An anonymous request cannot distinguish a private app from a missing
slug. A grant must match the project, UI graph and publication binding. On
the published route it must also match the revision. Cached execution
pointers carry no email list. See [publication and public data exposure](workflow-publication.md#web-app-publish-flow).

`public-request-origin.ts` resolves the browser-facing host, port and
protocol for web-app requests, OAuth and CORS. Only the authenticated proxy
can supply `X-Forwarded-Host` and `X-Forwarded-Proto`. It must send the
protocol for WebSocket upgrades. Preserve the public port, for example
`localhost:8081`. Set `RIVET_TRUST_INCOMING_FORWARDED_HEADERS=true` only
behind an ingress that strips and replaces incoming forwarding headers.

Protected HTTP requests check any supplied `Origin` before checking trust or
credentials. Without that header, a cross-site navigation may load HTML.
A cross-site JSON or action request marked by Fetch Metadata is rejected.
All [action sockets](#web-app-action-sockets) require a matching origin.
Adding a site to the API CORS list does not change these rules. For
`origin_forbidden`, compare the browser's origin with the forwarded scheme,
host and port.

### Visitor OAuth

Configure the authorization, token and profile URLs, client ID, write-only
credentials and session signing secret, scopes, email claim (such as
`data.email`) and session lifetime in **Settings → OAuth**. The default
token exchange sends the client credentials in the form body. **HTTP Basic**
uses the `Authorization` header. Use HTTPS for provider URLs except during
loopback development. Enable profile logging only while discovering the claim
path because profiles can contain personal data.

The default callback is `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/auth/callback`.
The optional **Local dummy** provider uses `/auth/dummy` under that same
base. On the development server it works through the local proxy without
extra configuration. It accepts any email and still applies the app's
allowed list. See [Dummy OAuth](trusted-clients.md#dummy-oauth) for local
setup and restrictions on dummy sessions.

On a direct visit, **Sign in** starts a redirect. A signed state cookie
records the return path and settings version. A successful callback sets a
signed HTTP-only visitor cookie. Changes to the provider, credentials,
scopes, claim or session policy invalidate stale state and sessions.
Provider errors can use the saved return path even when the provider omits
`state`. The app shows a retry link for `auth_error` to prevent redirect
loops. HTML, `app.json` and OAuth responses use `Cache-Control: no-store`.

Private allowlists match exact email addresses case-insensitively. An empty
list denies all OAuth visitors. A public grant requires explicitly configured,
valid OAuth mode. Malformed settings cannot activate it.

| Visitor state | Private app HTML | JSON and HTTP actions |
| --- | --- | --- |
| No session | Sign in required | `401 oauth_required` |
| Signed in with an unlisted email | Web app access denied with a sign-out link | `403 oauth_forbidden` |

The wrapper inserts **Sign out** at the last closing body tag to avoid
matching text inside bundled scripts. Keep the fixed link 12px below the top
and 12px from the visible right edge of the app. Measure the content width
of `#app` and let CSS account for the viewport width. A resize can change
the scrollbar without changing the content width.
The link calls `/auth/logout` under the published apps base and returns to
the app. Logout clears the visitor cookie.
The next authorization sends `prompt=select_account` for providers that
offer account selection.

### OAuth inside a web-app iframe

Use the [private embed setup](../../packages/docs/docs/user-guide/embed-web-apps.md#sign-in-to-a-private-app)
for the iframe permissions. Both pages need a secure context. Localhost and
loopback HTTP are suitable for development. Keep the OAuth callback on the
Rivet origin and forward the browser-facing host and protocol. All handoff
routes live under the configured published apps base, including for latest
drafts. The provider uses the existing `/auth/callback` registration.

The ordinary visitor and operator cookies stay `SameSite=Lax`. A cross-site
iframe cannot rely on them or display a provider that refuses framing. The
sign-in prompt opens a popup on the visitor's click. The following exchange
requires no shared in-process state or replica affinity.

1. `POST /auth/embed/prepare` sets a random, HTTP-only verifier in the iframe's
   cookie partition. Only its SHA-256 challenge goes to the popup. The
   `/auth/embed/start` redirect binds that challenge to signed OAuth state
   and a separate first-party state cookie. It rejects requests marked as
   coming from another origin. The frame keeps its original URL.
2. The callback validates the state, provider and email as usual. It replaces
   the popup's state cookie with a signed result for at most two minutes,
   capped by session expiry. The popup at `/auth/embed/finish` claims and clears
   it with `POST /auth/embed/claim`, then posts it to its Rivet opener with an
   exact target origin. A provider that severs the opener leaves the result
   available for a second popup opened by **Finish sign-in**. An early claim
   returns `409` and keeps the pending state. Missing or expired results
   return `401` and require a fresh sign-in.
3. The frame checks the popup window and origin. `POST /auth/embed/session`
   verifies the result signature, expiry, settings version, initiating
   challenge and verifier cookie. It clears the verifier and sets a
   `Secure; HttpOnly; SameSite=None; Partitioned` host-only visitor cookie.
   When the first-party popup could already see the verifier, the server
   uses the ordinary Lax cookie to avoid creating a shared cross-site session
   in browsers that ignore partitioning. The frame calls `POST /auth/embed/check`
   before navigating back to the app. If the browser dropped the cookie,
   the prompt offers **Open in new tab** and avoids a login loop.

Each attempt uses its challenge in both temporary cookie names so overlapping
popups can finish independently. Each new attempt trims the visible cookies
of its kind to leave room for four attempts, including the new one. This
limits cookie header growth after abandoned sign-ins. Logout clears the
current partition's visitor session and pending verifiers. A late callback
cannot restore a session without its verifier.

All handoff POSTs require the exact Rivet origin, even where API CORS
allows other origins. A result cannot act as a session. The parent gets
no login message or credential. Each app still checks its current email list
for HTML, JSON, HTTP actions and WebSockets. The provider's own session may
remain active after logout.

### Verifying web-app access

Run the focused API checks from the repository root. They use in-memory settings
and a loopback OAuth provider. No live provider credentials are needed.

```sh
yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/web-app-oauth.test.ts src/tests/ui-auth.test.ts src/tests/oauth-http.test.ts src/tests/oauth-browser-state.test.ts src/tests/oauth-provider-client.test.ts src/tests/web-app-policy-lookup.test.ts
```

Keep redirect and email policy cases in `web-app-oauth.test.ts`. Exercise
callbacks, logout, settings rotation and popup handoff through the mounted
routes in `oauth-http.test.ts`. The shared provider records requests and can
pause a token or profile response while settings change. For publication,
uploads and live socket revocation, run the [API profile tests](development.md#choose-a-check)
with the managed storage fixtures.

Run `yarn studio-server:ui:observe oauth-mechanics.spec.ts rivet-web-app.spec.ts`
with the [headless settings](development.md#observable-playwright-flow).
Include `project-settings-modal.spec.ts` and `workflow-library-layout.spec.ts`
when changing the project or server access controls.
The OAuth browser fixture uses a loopback IP and `localhost` as different
sites and restricts third-party cookies.

For a deployed app, use a browser profile outside the trusted networks.

1. Keep **Allow public access** off. Sign in directly with an allowed email,
   then open the app on the embedding site. The cross-site iframe should
   still prompt for its own session.
2. Try an unlisted account. Switch to the allowed account, run an action
   and reload the parent. Verify the iframe retains its login and URL parameters.
3. On a test publication, remove the email with **Save access**. Check that
   the open app cannot start another action and a reload shows access denied.
   Restore the email and reload. Signing out in the iframe should leave the
   direct tab signed in.

For a blocked popup, check the sandbox and browser permissions. For a 403
from an embed POST, check the forwarded origin. If login succeeds in the
popup but the iframe cannot retain the session, check cookie partitioning.

### Diagnosing web-app OAuth connection failures

An `oauth_failed` page is not enough to identify a bad client secret or an
application defect. The callback also uses that code when the token/profile
request throws a network error. `oauth_state` identifies invalid or expired
sign-in state; `oauth_token` covers HTTP/response failures during token exchange;
`oauth_profile` identifies a missing configured email claim. A failed profile
HTTP request can also produce `oauth_failed`.

Before changing OAuth settings, compare credential-free HTTPS probes from every
serving backend to the configured provider and an unrelated HTTPS control. Use
an independent TLS client where available and retain certificate verification.
Keep probes low-rate and time-bounded; do not install tools or restart serving
pods just to diagnose connectivity. Record the probe method: a credential-free
GET to a token endpoint may correctly return `401` or `405` rather than `200`.
If connections reset before TLS completes, HTTP client credentials, form fields
and profile parsing have not yet been exercised. A successful browser request
from an operator's PC does not establish connectivity from the Kubernetes pods.
Cloudflare's `/cdn-cgi/rum` analytics requests are not Rivet's server-side token
or profile exchange.

Record sanitized timestamps, destination, transport error and each backend's
actual outbound address for the network/provider operator. Do not log cookies,
authorization codes, tokens, client secrets or raw profiles. Identify the
responsible policy or TLS endpoint before changing it; a reset alone does not
prove that a particular WAF or firewall blocked the request. Finding no explicit
VPC egress rule does not exclude hierarchical policies or other network layers.
Keep corrections narrowly scoped, with the previous configuration and rollback
recorded. Do not disable TLS verification, bypass the OAuth gate, retry one-time authorization
codes, or modify shared NAT/routing as a speculative workaround. Node external
addresses can change with autoscaling: a temporary allowlist is not a durable
egress design. Shared egress changes require separate impact review.

After connectivity is repaired, a fresh real sign-in must still verify token
exchange, the configured email claim, the app allowlist and session acceptance
across HA backends. Credential-free probes returning HTTP responses demonstrate
connectivity only, not a successful authenticated journey. Preserve existing
signing secrets and sessions unless rotation is explicitly required.

## Trusted proxy boundary

The intended access path is:

```text
browser -> nginx -> control-plane api / execution-plane api / executor
```

The API independently enforces that boundary:

- `/api/*` requires the trusted proxy header
- `/ui-auth` requires the trusted proxy header
- `/ws/latest-debugger` requires the trusted proxy header during websocket upgrade

nginx injects `X-Rivet-Proxy-Auth`, derived from `RIVET_KEY`, for those requests.
Direct access to the API container for `/api/*`, `/ui-auth`, or `/ws/latest-debugger` bypasses that header and is rejected.
Keep any diagnostic API port, such as the Compose `http://localhost:3100` binding, private to the host or trusted operators. Public browser traffic should enter through the Rivet proxy so route auth, verified client-address handoffs, forwarded host/protocol normalization, UI cookies, and web-app OAuth behavior all share one boundary.
Docker dev and local-docker managed-service diagnostic ports bind to `127.0.0.1` by default through `RIVET_LOCAL_BIND_HOST`; set it to `0.0.0.0` only on a trusted/firewalled network.

Operationally, that means `RIVET_KEY` is still mandatory anywhere nginx fronts the API, even if server UI auth is disabled or `Settings` -> `Endpoints` -> `Access control` disables bearer checks on public workflow routes. Those optional browser/public-workflow checks do not disable the proxy-to-API trust channel.

The public workflow execution routes are mounted outside `/api`, so they do not use the `requireAuth` middleware. They still rely on nginx to mediate access and, for trusted clients, inject the internal verified client-address handoff. Web-app routes are also mounted outside `/api`, but they are browser surfaces and use the persisted web-app auth setting rather than the workflow endpoint bearer-token setting.

Forwarded host/protocol headers are part of the same trust boundary. The proxy ignores incoming `X-Forwarded-Host` and `X-Forwarded-Proto` by default and derives its own effective values from the browser request. Only set `RIVET_TRUST_INCOMING_FORWARDED_HEADERS=true` when the proxy is behind a trusted load balancer or ingress that overwrites those headers. Do not enable it for a directly internet-facing proxy, because spoofed forwarded headers can affect OAuth callback construction, same-origin checks, cookie-security decisions, and client trust.

The API CORS policy is closed by default for cross-origin browser credentials. Same-origin browser requests are allowed automatically, and non-browser clients such as Postman or server-side callers do not need CORS. If an external browser application must call workflow or API routes directly, add only that exact origin to `RIVET_CORS_ALLOWED_ORIGINS`; do not use CORS as a substitute for bearer tokens, server UI auth, OAuth, or the proxy boundary.

## Published Rivet web app contract

Published Rivet web apps are published independently from workflow HTTP endpoints. A project can expose multiple web apps at the same time, each mapped to a distinct user-defined slug under `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}`. Each slug points at the frozen project snapshot/revision captured when that UI graph was published:

- `GET ${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/:slug`
  - renders the published UI graph attached to that slug as HTML
- `GET ${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/:slug/app.json`
  - returns the published UI graph JSON
- `POST ${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/:slug/actions/run`
  - runs the button action's target graph in the same published project
- `POST ${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/:slug/dashboard`
  - reads the saved output selected by a component of this published app

Each published web-app slug also exposes a latest-saved-draft route under `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}`:

- `GET ${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug`
  - renders the same UI graph from the current saved server-side project
- `GET ${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug/app.json`
  - returns the current saved UI graph JSON
- `POST ${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug/actions/run`
  - runs the button action's target graph against the current saved server-side project
- `POST ${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug/dashboard`
  - reads the component from the latest saved app

The route prefixes are owned by `Settings` -> `Endpoints` -> `Routes` for workflow endpoints and `Settings` -> `Web apps` -> `Routes` for web apps after an operator saves them. The env names `RIVET_PUBLISHED_WORKFLOWS_BASE_PATH`, `RIVET_LATEST_WORKFLOWS_BASE_PATH`, `RIVET_PUBLISHED_APPS_BASE_PATH`, and `RIVET_LATEST_APPS_BASE_PATH` remain first-run/deployment defaults, and `RIVET_WEB_APPS_BASE_PATH` / `RIVET_LATEST_WEB_APPS_BASE_PATH` remain supported aliases for older deployments until the active repository contains a saved `public-routes` value.

The wrapper intentionally uses the lower-level upstream web-app helpers instead of the single Fetch-style handler so route ownership, browser/session auth, timing headers, code-runner setup, dataset providers, project-reference loading, and response envelopes stay consistent with the existing endpoint execution stack.

`routes/workflows/web-app-http.ts` owns HTML, JSON, browser authorization and
action preflight. Add endpoints to the owning domain router. For a new mount,
use the role predicates from `runtime-profile.ts` in `app.ts`. Control serves
latest routes, execution serves published routes and combined serves both.
Each serving profile mounts web-app OAuth under the published app base before
slug dispatch. Keep dynamic base paths tied to the request's settings snapshot
so a saved change takes effect without restarting the server.

Web-app action upgrades use the same role predicates in
`web-app-action-websocket.ts`. The private housekeeping worker and evaluation
profile do not install these listeners.

Use `tests/helpers/api-routing.ts` to start the real API. Clear
`apiRoutingEnvKeys` before the first settings snapshot so a developer's route
defaults, maintenance flags and UI gate cannot change the fixture.

- Run `yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/app-settings.test.ts`
  without Docker for slug validation, saved settings and the legacy web-app
  update. Both settings endpoints share one row. An app-only update must
  preserve the saved workflow paths.
- Run `yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/api-profile.test.ts`
  with Docker for live dispatch. Check the shared operator guard per method
  and exercise each child route with credentials on each role. On one running
  combined API, save all four public bases and check both configuration
  responses and dispatch. Missing resources have a domain error and matching
  header and body durations. Unmounted paths return the generic 404 without
  timing. The internal workflow prefixes stay fixed.
  For management registration changes, start the suite in a fresh process
  with `RIVET_API_PROFILE=execution`. An authenticated malformed recovery
  request on an explicitly constructed control app must reach validation
  (400). Execution and evaluation must still return 404. A valid request
  requires the enabled control process before any inspection starts.

For upload rejection, use `requestBody` from `tests/helpers/http-server-harness.ts`
with `leaveOpen: true` to prove that a declared size alone triggers the limit.
When testing permit release, enable admission in the fixture and check the
count during execution as well as after rejection. Disabled admission always
reports zero.

The direct and hosted web-app
comparison in `scripts/hosted-isolation/candidate-web-apps.ts` uses the same
API mounts and verifies HTTP, action sockets, browser storage and recordings.
When simulating a key-authenticated session in this fixture, send the proxy
token and UI cookie together. Use the same browser origin for HTTP and socket
upgrades. The socket checks that origin against the proxy's
`X-Forwarded-Host` and `X-Forwarded-Proto`.

A web-app publication has its own slug and access rules. The
[web-app auth settings](#web-apps) apply to HTML, `app.json`, HTTP actions
and [action sockets](#web-app-action-sockets). A web-app cookie cannot
replace a workflow bearer token. Only latest actions can attach the debugger.

The browser sends the page's `revisionKey` on actions. A stale key returns
`409` with `revision_mismatch`. Reload and let the visitor decide whether to
try again. See [action lifetime](workflow-publication.md#action-lifetime-and-revocation)
for policy changes, [public data visibility](workflow-publication.md#web-app-publish-flow)
and [browser storage](web-app-browser-storage.md) for the compatibility path.

## Workflow execution contract

Workflow execution handlers accept only `POST` requests.

- `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH:-/workflows}/:endpointName`
- `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH:-/workflows}/-/release-echo`
- `${RIVET_LATEST_WORKFLOWS_BASE_PATH:-/workflows-latest}/:endpointName`
- `/internal/workflows/:endpointName`
- `/internal/workflows-latest/:endpointName`

Public route exposure rules:

- Workflow endpoint access is `public` by default, including all pre-existing publications. Project Settings → Endpoint shows the access control whenever a published version exists, even with unpublished draft changes. Switching to `internal` updates publication metadata immediately, without republishing the draft: both browser-facing `/workflows/:publishedEndpointName` and `/workflows-latest/:draftEndpointName` return 404. The published snapshot remains executable on `/internal/workflows/:publishedEndpointName`; the latest draft remains executable on `/internal/workflows-latest/:draftEndpointName` inside the private server network. Both deployment-specific internal URLs remain visible in the settings help when draft changes exist. Docker Compose defaults both to the `http://api` service alias; Helm supplies separate execution and control-plane Service URLs through the authenticated `/api/config` response. Switching back restores both public routes. Web-app routes are separate and unaffected.
- Internal routes rely on network isolation. The embedded proxy returns
  `404` for `/internal` and its children. Enforce that boundary at external
  gateways too. ClusterIP is reachable within the cluster. Apply NetworkPolicy
  to restrict callers. The API enforces per-workflow access on lookup.

- Managed public workflow requests re-read the endpoint pointer from PostgreSQL before admission and do not join an older in-flight pointer lookup, so an execution replica cannot keep serving a newly internal-only endpoint while its cross-replica cache notification is in flight. Private routes continue using the cached pointer; immutable revision payloads remain cached on both paths. Requests already admitted before the access update may finish.

- `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}/:endpointName` resolves only the actively published endpoint identity
- The separate two-segment `/-/release-echo` route always requires `Authorization: Bearer <RIVET_KEY>`, regardless of endpoint settings or trusted networks. It accepts only `{"input":"smoke-<UUID>"}` and runs a fixed graph without a project lookup.
- `${RIVET_PUBLISHED_APPS_BASE_PATH}` resolves only actively published web-app slugs and serves their pinned UI graph from the frozen project snapshot/revision
- `${RIVET_LATEST_WORKFLOWS_BASE_PATH}` resolves the current draft endpoint identity only while the workflow still has active published lineage
- `${RIVET_LATEST_APPS_BASE_PATH}` resolves only actively published web-app slugs and serves the matching UI graph from the latest saved draft/current server-side project
- workflow unpublish closes only the workflow route families even though the saved draft `endpointName` remains in project settings for later republish convenience
- web-app route families stay open until each web-app publication is explicitly unpublished
- endpoint uniqueness follows those same active public identities; a fully unpublished saved draft endpoint does not block another workflow from publishing on that name

PostgreSQL stores the exposure choice in `workflows.endpoint_access`.
It defaults to `public`. Republish and revision restore preserve the choice.
Changing it invalidates the cached pointer. Published requests check current
access before taking a slot or loading artifacts. Private or missing targets
return `404`. Exhausted capacity returns `429` with retry guidance.

See the [HTTP contract](workflow-publication.md#http-execution-contract)
for body and header mapping, output selection, errors and timing. The
[serving architecture](architecture.md#workflow-repositories-and-serving-composition)
describes how concurrent readers get a current pointer and when work can
release its slot.

## Managed execution hot path

PostgreSQL and object storage are authoritative. Each API replica maintains
derived caches for the execution path.

- endpoint-pointer cache entries map `runKind + endpointName` to workflow identity, relative path, and revision id
- revision-materialization cache entries store immutable raw project and dataset contents by revision id
- the first request after startup or after an invalidating mutation can still be a cold miss that reads Postgres/object storage
- repeated requests reuse immutable project/release artifacts; public endpoint requests still resolve current route/access metadata from Postgres on every request
- pointer-cache invalidation comes from same-process post-commit clearing plus Postgres `LISTEN/NOTIFY`
- if the invalidation listener is degraded, pointer caches are cleared and bypassed until listener health is restored

The refactor work kept that route and cache contract intact while making the ownership boundaries clearer: control-plane versus execution-plane routing still stays explicit at the API layer, and the hosted browser editor delegates executor session/run transport plus internal executor UI classification to upstream Rivet 2 hooks. Wrapper code passes the proxied internal executor URL into `RivetAppHost` and keeps dashboard/editor messages separate from websocket execution.

Managed runtime-library sync is part of that execution path too:

- `ManagedCodeRunner` calls `prepareRuntimeLibrariesForExecution()` lazily when Rivet enables `require(...)` for a code invocation
- plain JS Code/Expression invocations that do not receive `require(...)` skip runtime-library sync and use the compiled-function cache
- API replicas therefore reconcile the active managed runtime-library release through the same backend contract that the runtime-library admin surface exposes
- that keeps published/latest route behavior aligned with runtime-library activation without making endpoint execution depend on a shared mounted `node_modules` tree

## Workflow event access

The [Workflow events](workflow-events.md) explorer's
`/api/workflow-events/{capabilities,fields,query}` routes and the builder's
`GET` catalog and `POST` preview at `/api/workflow-events/dashboard` require
control-plane operator authentication.

For a [web app dashboard](workflow-events.md#web-app-dashboards), both app
prefixes serve the same static viewer module at `GET /:slug/dashboard.js`.
It contains no project, app or result data. All reads use
`POST /:slug/dashboard`. Check app access before parsing,
recheck after upload and require the page's revision key. The server resolves
the component ID against that app and reads its saved definition. The viewer
can supply a period, a validated viewing `timeZone` and an Events table cursor.
Reject overrides of the definition, output type, filters, columns, and time
split unit. The zone can only shift an existing split. Responses are
`no-store` and contain only the projected table or chart and display metadata.
App access grants no access to the catalog or the general query API.

The Server editor Node executor writes through `/internal/workflow-events`
and reads through `/internal/workflow-events/query`. Both require executor
and trusted-proxy credentials before parsing the body. API-hosted runs use
separate read and append capabilities without an HTTP round trip. Browser
processors have neither. Event input cannot choose write provenance.

[Query workflow events](workflow-events.md#query-workflow-events-node) runs
with the workflow's server access, including events from other projects.
The workflow author controls what an endpoint or app can retrieve. Keep
project and source restrictions in trusted graph logic, validate dynamic
values and return only the intended projection to callers.

## Workflow execution auth

Hosted Subgraph project selection uses authenticated `GET /api/workflows/subgraph-projects/:projectId/preview?version=latest|published`; the response contains only graph names and the boundary IDs, types, and editor hints needed for the picker, never Graph Input defaults or other executable configuration. Execution uses the corresponding `/execution` route to obtain an exact saved artifact and dataset snapshot. The packaged Node editor executor alone may call `/execution` with its service credential; it cannot call the operator-only preview. Both endpoints reject a missing Published target. The control-plane route is not a public workflow endpoint. Editor child-run replays use `POST /api/workflows/local-editor-recordings/subgraph-run`; the executor's service credential is allowlisted only for this upload and the execution fetch. API-hosted endpoint and web-app child runs persist through the ordinary recording backend without an HTTP round trip. Cross-project Subgraph targets retain the caller's endpoint authentication boundary: choosing a project does not publish it as a separate public endpoint.

Workflow execution auth is separate from server UI auth:

- `Settings` -> `Endpoints` -> `Access control` enables or disables bearer-token checks on the public workflow routes; it is enabled by default
- `Authorization: Bearer <RIVET_KEY>` is required on `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}` and `${RIVET_LATEST_WORKFLOWS_BASE_PATH}` when enabled
- if bearer-token checks are enabled but `RIVET_KEY` is empty, public execution fails with `500`
- verified client IPs/networks listed in `Settings` -> `General` -> `Trusted clients` bypass public workflow bearer auth; the API checks the authenticated `X-Rivet-Client-IP` handoff, never the retired hostname flag

The execution API also mounts `POST /internal/workflows/:endpointName`
for trusted callers inside the stack. This published-only route skips bearer
authentication and must stay outside nginx's public routes.

## Execution-plane storage note

The current runtime split does not make `RIVET_APP_DATA_ROOT` authoritative for workflow contents during published execution:

- workflow truth remains Postgres plus object storage
- `Code` node package resolution comes from the managed runtime-library cache under `RIVET_RUNTIME_LIBRARIES_ROOT`
- execution-plane `app-data` is disposable cache/state in Kubernetes, not workflow blob storage or settings authority; each execution pod uses its own `emptyDir` and reads encrypted settings from PostgreSQL without deployment-storage or Node-proxy startup files

Important limitation:

- API-hosted published/latest execution does not currently register package plugins from local app-data
- package-plugin install/load remains a control-plane and editor/executor concern
- the execution-plane `app-data` contract is therefore intentionally minimal today; plugin-backed published endpoint execution is not something the current split newly enables
- Compose and Kubernetes store settings in encrypted, revisioned PostgreSQL rows.
  Execution replicas read them directly. The co-located editor executor receives
  an authenticated loopback startup snapshot and proxy-setting refreshes.
  Blank hosted executor and debugger WebSocket URL overrides preserve the
  request-host defaults.

## Latest Debugger Model

### Channel isolation implementation status

The server and editor implement managed latest-debugger protocol v2. This is a
local implementation contract, not evidence of a production rollout. Older
clients can observe default-channel events, but their unscoped modifying commands
are rejected. Generic Node debuggers retain their legacy adapter and do not gain
an isolation guarantee merely by using the same project.
A managed handshake, not just an unsuffixed URL path, selects the managed adapter;
generic no-handshake servers retain their existing behavior. Named channels
always require a matching v2 handshake and never downgrade.
Named connections discard every pre-handshake frame, including legacy executor
messages. A logical session that verified v2 must keep v2 after reconnect, including
the default channel; unsupported versions or non-boolean capability claims close
observation rather than inheriting readiness. The two capability flags must both
be literal `true`.
Managed latest observation (including legacy default-channel observation) never
enables project upload or services dataset requests through the viewer's local
provider. A managed handshake clears any earlier generic upload permission.
Ordinary Node executors and no-handshake generic debuggers retain their bridges.

The new paired routes are `POST /workflows-latest/<endpoint>@<channel>` and
`/ws/latest-debugger@<channel>`. Codes are case-sensitive ASCII letters, digits,
underscores or hyphens, 1–32 characters; leading zeroes are significant. The
unsuffixed routes use a separate default channel. Codes are routing labels, not
credentials: normal API and UI authentication remain mandatory, and admins using
the same code intentionally share controls. No channel registration or database
migration is required. Published routes do not accept the suffix.

Latest endpoint parsing is captured once before authorization and reused during
lookup/execution. Only the base endpoint name reaches recording/statistics and
publication identity. Latest web-app actions remain in the default channel.

`LatestDebuggerPolicy` binds request-owned processors to channels and exact
root/owner-incarnation identities. Its prompt handles retain the original input
callback; replies never use the legacy node-ID fan-out. Handles are consumed
before invoking the callback and released at cancellation/terminal/disposal.
The Node debugger's opt-in `interceptMessage` hook consumes managed frames before
legacy handlers, leaving ordinary executor and generic debugger behavior unchanged.

Unregistered/contradictory event identities are dropped into a bounded 32-entry
policy diagnostic ring (event name/reason only, no graph payloads). They are never
assigned to a most-recent run. Already-paused, unpaused-resume and cancelling
execution controls are explicitly rejected. The editor distinguishes outputs
ready, abort requested, finishing and physically settled outcomes.
Physical settlement without a retained outcome is labelled settled/incomplete,
never converted to success.
Root outputs-ready status is attributed only to the root invocation. A called
graph becoming ready does not imply that its caller's outputs are ready.

The existing HA stream also runs without peers for standalone installations.
Channel filtering applies to both live and replay delivery; authenticated peers
transport scoped envelopes. Controls use `latest-control` with `commandId`,
`target` (channel, rootRunId, projectId, owner, incarnation), `action`, and optional
`promptId`/`answers`. Replies use `latest-control-result` with accepted, rejected,
or outcome-unknown status. Commands are never automatically replayed. Remote
commands require a v2-capable exact owner; this is not an arbitrary failover path.
Replay remains globally bounded to 32 MiB/8,192 events, not that amount per channel.

For interactive `/apps-latest` actions, a v2 owner advertises
`webAppViewerPresence: true` in `latest-peer`. Authenticated peers reply with
`latest-web-app-viewer` and a boolean `present` for their local default-channel
viewers, and update it on connection changes. This signal expires on disconnect,
is never replayed or forwarded, and grants no control rights. Named viewers,
peer sockets themselves and older peers cannot establish viewer availability.
During a rolling upgrade, a viewer behind an older peer may therefore be
invisible to a new owner.

Full managed HA transport requires authenticated `x-rivet-latest-protocol: 2`
peers. An authenticated predecessor omitting that header is admitted only through
the default-observation compatibility path; unknown header values are rejected.
Server-side live/replay filtering prevents named-channel history from reaching old
peers and their unfiltered browsers. Legacy root starts establish bounded root
provenance; missing/contradictory provenance produces a history diagnostic, never
another run's scope. Such imported frames carry `rivetLegacyOwner: true` and do
not promise private prompts or physical-settlement proof. The v2 peer hello and
event envelope must still agree on owner/incarnation, and a stream cannot switch
protocols in place. Legacy peer commands never execute on managed owners; a v2
command targeting an unsupported/changed owner is rejected, not broadcast or
resent. This permits mixed-version replacement readiness without relaxing named
channel isolation or claiming that legacy owners support managed controls.

The editor session owns at most eight run entries and one bounded serialized wire
history (32 MiB/8,192 events). A bundle shares selected-root state;
unrelated project groups do not. Immutable owner admission time, with local order
as a tie-breaker, chooses the newest relevant root even when another owner's older
start is replayed later. History selection is temporary: a strictly newer
relevant admission replaces it, even when the selected run is paused. Existing
outputs, terminal events and duplicate starts cannot steal selection. Switching
views sends no runtime controls and never resumes the old run. Selection
reconstructs a view through canonical snapshot reducers; it never dispatches
execution, records/uploads a run or substitutes another root's outputs. Eviction/gap notices make retained
views explicitly incomplete. The editor consumes `history-truncated` diagnostics
without a toast: the server-wide retention flag can describe old, unrelated
traffic. Typed and exact legacy notices still mark history incomplete and never
become graph-terminal errors. History-gap, oversized-event and owner-unavailable
warnings remain visible. Root `done`/`error` and physical `latest-settled`
remain separate; control ownership is removed only at physical settlement.

`useManagedLatestExecution` captures original tab binding tokens at root admission.
Reconstruction cannot adopt a reopened/rebound tab, bypass recording ownership or
replace authored graph definitions. Dependency provenance and original Run
Activity ancestry are preserved, including calls returning to the source project.
Passive members stay view-only; exact prompt handles remain at the root. An
explicit channel change retires selection/history. Unexpected reconnect retains
selection and disables controls until the matching handshake. Neither reconnect
nor Stop Remote Debugger replays or aborts accepted work.
Stopping observation settles its source and passive-member displays, preserving
received outputs but clearing running indicators and interactive prompts. A physical
settlement without a retained terminal does the same and remains incomplete, not
successful. These display-only changes retain original binding/root checks: they
cannot stop a new local run, replace a recording, or disconnect the remaining group
when only one bundle member leaves.

Focused server verification:

```sh
yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/latest-debugger-policy.test.ts src/tests/latest-debugger-channels-ha.test.ts src/tests/latest-workflow-remote-debugger.test.ts src/tests/ha-latest-relay.test.ts src/tests/ha-latest-replay.test.ts src/tests/ha-latest-peer-replay.test.ts src/tests/proxy-image-contract.test.ts
```

The API tests use disposable data and real loopback sockets. Channel API tests
execute actual workflows. Headless `managed-debugger-channels.spec.ts` uses two
independent contexts, real processors and the real policy/HA transport; hosted
tree/bootstrap responses are synthetic. Separate NGINX integration executes all
three actual template route blocks, authentication, suffix/query preservation and
a custom latest-workflow base. See [local debugger verification](development.md#isolated-latest-debugger-verification).

Latest remote debugging is enabled by default and separate from the executor websocket:

- it is enabled unless `RIVET_ENABLE_LATEST_REMOTE_DEBUGGER` is explicitly set to `false`, `0`, `no`, or `off`
- it applies to latest workflow endpoint runs and latest web-app action runs under `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug/actions/run`
- published workflow endpoint runs and published web-app action runs never attach the remote debugger
- the browser-facing websocket path is `/ws/latest-debugger`, optionally followed by `@<channel>`
- when disabled, websocket upgrades on `/ws/latest-debugger` are rejected with `404`

Debugger state does not affect recording persistence. When recording is enabled,
latest workflow runs save metadata in PostgreSQL and recording and replay blobs
in object storage.

Kubernetes support note:

- the supported Kubernetes topology keeps `/ws/latest-debugger`, `${RIVET_LATEST_WORKFLOWS_BASE_PATH:-/workflows-latest}`, and `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}` on the singleton control-plane backend
- execution-plane API replicas may scale independently for `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH:-/workflows}` and `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}`
- latest workflow endpoint runs and latest web-app action runs remain debuggable in that topology because both the latest execution route family and `/ws/latest-debugger` stay on the same backend process boundary
- published workflow endpoint runs and published web-app action runs remain non-debuggable
- manually scaling the backend outside the chart guardrails remains unsupported; the authenticated HA relay transports observations and scoped controls, while execution remains on its original owner

## Local dev note

`yarn studio-server:dev` preserves the nginx routing and auth model described above.

When debugging individual services through Vite, account for the missing trusted proxy.

Current Vite wiring in that mode:

- `/api/*` is proxied directly to `http://localhost:3100`
- `/ws/executor` and `/ws/executor/internal` are proxied directly to the local executor websocket service
- published/latest workflow endpoints, Rivet web app routes, `/ui-auth`, and `/ws/latest-debugger` are not recreated through a trusted proxy layer
- Vite does not inject nginx's trusted proxy headers when it proxies `/api/*`

That means browser-driven control-plane routes that depend on proxy trust, including `/api/*`, `/ui-auth`, and `/ws/latest-debugger`, are not representative in `dev:local` unless you add your own trusted proxy in front. Use Docker dev for full hosted-shell routing and auth validation.
