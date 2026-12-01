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

On a single VM, the optional Compose TLS listener terminates public HTTPS and
forwards public HTTPS or private-host HTTP over loopback to this same nginx
gate. It overwrites forwarded host, protocol, client IP, and Rivet trust
headers before the inner gate signs API requests. The private hostname still
requires a network/firewall restriction; the hostname alone is not a trust
boundary. The Kubernetes production chart defaults to no in-chart proxy or
Ingress (`gateway.mode: external`); DevOps owns the replacement route and auth
boundary. The disposable local/release-gate overlays explicitly use the old
`gateway.mode: embedded` proxy. See [Kubernetes external gateway contract](./kubernetes.md#external-gateway-contract)
before exposing the cluster Services publicly.

### Future work: enforce private-host isolation on a single VM

The VM Compose proxy currently publishes HTTP on all host interfaces and uses
the request's `Host` header to select either the public redirect or the
private-host HTTP site. A caller who can reach the VM's origin port 80 can
choose the private hostname in that header; private DNS alone does not restrict
access. Whether this is externally reachable depends on the VM's actual
network/firewall rules and has not been established by the local or
Cloudflare-routed health checks. This is not, by itself, a bypass of Rivet's
existing UI or endpoint authentication, and the inner proxy still rejects
`/internal/` routes. The previous host-level nginx setup had the same
host-header boundary.

Before relying on the VM private hostname as internal-only, design and enforce
an actual network boundary: for example, a private-interface listener or a
source-address allowlist on the private server block. A port-only firewall rule
cannot distinguish the two sites when public HTTP redirects and private HTTP
share the same origin address and port. Preserve public HTTP-to-HTTPS redirects,
public HTTPS, existing auth, and trusted-header handling. Verify from outside
the trusted network that a forged private `Host` header is denied, while a
trusted internal client still works; cover IPv4 and IPv6 and add a behavioral
VM proxy regression test. This isolation change is deferred; current
deployments must not treat the private hostname itself as access control.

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

Legacy backup restore is a separate streaming route with a 10 GiB archive cap,
including both VM edge listeners. The internal UI-auth subrequest disables its
own body-size check because it inherits the parent's Content-Length but forwards
no body. It remains `internal`, with request-body forwarding off and upstream
Content-Length cleared. Never raise general public limits or bypass authentication
to work around large restore uploads.

The API does not install a catch-all body parser. Each body-consuming route owns its parser and places authentication or request preflight before it:

- control-plane routes authenticate the trusted proxy header before their route-local JSON parser. Their ordinary limit is `100 MiB`; local-editor recording uploads use `48 MiB`; evaluation recording uploads use `24 MiB`.
- published and latest workflow endpoints validate their bearer/trusted-client credential before JSON parsing. The private `/internal/workflows/*` and `/internal/workflows-latest/*` routes remain network-isolated intra-stack routes and have no bearer requirement.
- web-app actions resolve the app's existing gate, OAuth/session, origin, and project allowlist policy before parsing the action payload.
- the intentionally unauthenticated UI-key and dummy-OAuth forms accept only small (`64 KiB`) JSON or URL-encoded request bodies.

The process limits decoded JSON and URL-encoded reception to four simultaneous parsers and `1 GiB` of aggregate body reservations. A known uncompressed `Content-Length` reserves only that many bytes; unknown-length or compressed requests reserve the route's full decoded allowance because they can inflate during parsing. After successful parsing and temporary-buffer cleanup, the reservation shrinks to the verified decoded byte length. An async handler retains those bytes until its work settles—even when the client disconnects—while releasing the short-lived parser slot. A custom parser that does not report its decoded size retains its conservative reservation. This prevents graph duration or a durable save from becoming an unaccounted body-owner.

When only reader slots are occupied, up to `64` requests per process can wait for at most `1 second`. Uncontended admission stays synchronous. Waiting requests are paused without attaching a body accumulator or decoder, and own neither a reader nor a byte reservation. Admission attempts are FIFO; each grant rechecks byte capacity and deadlines. An insufficient byte budget rejects immediately, including at grant time, so long-running handlers cannot create a separate memory-wait queue. Queue overflow or expiry keeps the existing `503` contract. This queue is independent of **Concurrent runs per execution replica** and does not reserve a workflow execution slot. See the [implementation and validation record](http-body-admission-queue-plan.md).

The existing body-admission metrics now include `rivet_http_body_admission_queued_requests`, `rivet_http_body_admission_queue_limit`, and `rivet_http_body_admission_wait_seconds` (outcome: `admitted`, `capacity_exceeded`, `wait_expired`, `receive_timeout`, or `cancelled`). The rejection counter increases only when a request is actually rejected; an absorbed burst is not a rejection.

Web-app actions complete all gate/session/origin, project lookup, and OAuth allowlist work before their JSON parser examines even a declared size. The resulting action snapshot also captures the JSON size limit, so a concurrent Settings update cannot authorize an action under one limit and parse it under another. A maximum of `16` such preflights may resolve concurrently; a saturated preflight boundary returns `503`, `Retry-After: 1`, and `code: "web_app_action_preflight_capacity_exhausted"`. The client receives the same status and retry guidance with `code: "web_app_action_preflight_timeout"` after `15 seconds`; the unresolved storage operation retains its preflight permit until it settles, deliberately failing closed instead of allowing repeated timeouts to create unbounded backend work.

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
| `/internal/workflows/:endpointName`                                                                                                                  | JSON, including primitives | Network-isolated internal route; no bearer check                                        | `100 MiB`                                         |
| Published/latest web-app `/:slug/actions/run`                                                                                                        | JSON object                | Gate/session/origin, project resolution, and project OAuth allowlist; bounded preflight | Saved web-app button-data limit (`1 MiB`–`1 GiB`) |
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
writes or developer routes. Replicated/default proxies keep their old health and
configuration targets for mixed-image bridge compatibility. See the
[profile and ownership transfer](runtime-ha-singleton-control-plan.md).

All three shipped proxy templates route through named, shared-memory upstream
groups with background DNS refresh (30-second validity, five-second resolver
timeout). Known healthy peers remain usable through transient DNS outages, even
after the TTL and across a configuration reload. Cold proxies remain unready until
an API address resolves; authoritative NXDOMAIN removes obsolete peers. This is not
response caching or automatic replay of failed workflow requests. Container address
changes must recover without a launcher call; a dead backend or an unknown address
during DNS failure is not covered. Open-source Nginx `resolve` requires 1.27.3+;
the proxy Dockerfile and dev Compose pin 1.27.5. Do not replace group destinations
with request-time DNS URLs. The `/__rivet_auth/` prefix is explicitly rewritten to
`/ui-auth/` before variable-based forwarding, with redirect handling retained.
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

The wrapper authorizes an upgrade before resolving the project. It requires a same-origin `Origin` header even for `No gate` and trusted-client web apps, then applies the same UI-key or OAuth policy and per-app OAuth email allowlist as the HTML route. Its owner scope includes the route kind, app slug, pinned revision, and an HMAC-derived OAuth user key when OAuth is active. A socket can therefore resume or cancel only runs in its own authorization scope.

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
    - updates wrapper-owned allowed-email access lists for already-published web apps without republishing or changing the app's pinned snapshot/revision
  - `POST /api/workflows/projects/web-apps/unpublish`
    - all publication/access writes (including endpoint publish/unpublish/access and published-version restore) require `preconditions: { expectedProjectId, expectedPublicationVersion }` from that GET; endpoint/web-app publish and restore also require `expectedDraftRevisionId`. Endpoint publish sends only its endpoint name in `settings`; an older client's duplicate `settings.expectedRevisionId` is accepted only if it matches the draft precondition. Missing tokens return 400; stale identity, draft, or publication state returns 409 without changing publication. Clients must fetch, let the user review, then issue a new command rather than automatically retrying.
  - `GET /api/workflows/recordings/workflows`
  - `GET /api/workflows/recordings/workflows/:workflowId/runs?page=1&pageSize=20&status=all|failed`
    - optional input filter query: `inputPath=$.foo&inputOperator=%3D%3D&inputValue=bar&inputCursor=0`; modern continuations additionally send the opaque `inputAfter` returned as `nextInputAfter`
    - `$` is the captured graph input root from Rivet's `inputs.input.value`; recordings whose graph inputs do not include an `input` port fall back to an object of all captured graph input values keyed by port name
    - input-filtered responses scan newest-first through bounded metadata windows, probe the newest artifact by itself before concurrently checking older candidates, and may return `totalRunsExact: false`, `hasMore: true`, and an opaque `nextInputAfter` keyset continuation. That continuation is bound to the workflow, status, predicate, and final scanned `(created_at, recording_id)` pair, so it remains correct across concurrent history mutations and avoids deep `OFFSET` scans. When present, it takes precedence over the legacy numeric cursor, so a mixed old/new client request cannot skip a keyset page. `nextInputCursor` remains only for older dashboard clients. A non-exhaustive response may contain zero matches when the current scan window did not match. The filter extracts only the captured start input in a bounded worker pool, not the full recording, and may reuse the tiny extracted value from a short-lived process-local cache keyed by filesystem stat identity or managed-storage-owner-plus-immutable-blob identity; source artifacts remain authoritative and are never copied into a second store.
    - if the client aborts the request, the API stops the input-filter artifact scan after the current small read batch and removes any of its cold reads still waiting behind the process-wide extraction cap. An artifact absent in a normal filesystem deletion race is skipped; unexpected filesystem or object-store read errors fail the request instead of silently reporting a false negative.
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
  - guarded app-settings helper for workflow/runtime-library storage mode, filesystem artifact root, managed PostgreSQL settings, and managed object-storage settings; secret values are write-only from the browser
- `/api/app-settings/workflow-endpoint-auth`
  - guarded app-settings helper for the default-on workflow endpoint bearer-token requirement
- `/api/app-settings/web-app-auth`
  - guarded app-settings helper behind `Settings` -> `Web apps` auth mode, `Settings` -> `OAuth` provider/session settings, and `Settings` -> `Rivet Server UI access` admin settings

`routes/app-settings.ts` also registers the local-upgrade and VM-migration HTTP
modules on its existing router. Both require a signed-in operator independently
of trusted-client bypass; non-GET requests, including HEAD, retain migration
intent/origin checks. Setup and prepare have explicit setup guards before the
remaining local prefix guard; the VM prefix guard remains ahead of all routes.
They share the 16 KiB parser, except local preparation uses 1 MiB. Ordinary
settings retain their separate 100 MiB parser and do not require migration intent.
See the [HTTP separation record](app-settings-http-separation-plan.md).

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
- stats are cached as wrapper-owned metadata (`*.wrapper-stats.json` in filesystem mode, revision columns in managed mode), but publication status stays API-derived from settings/hash/revision state so save refreshes still show the correct `Published` or `Unpublished changes` state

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

The two OAuth surfaces share only mechanics in `oauth-browser-state.ts`
(signed envelopes and cookie parsing/serialization) and `oauth-provider-client.ts`
(external token/profile requests, JSON validation and email claims).
`server-ui-auth.ts` and `web-app-oauth.ts` retain their existing settings,
fingerprints, secret selection, state checks, origins, allowlists and responses.
The helpers receive operation inputs and never cache settings or register routes.
Both production HTTP routers retain the app's request settings snapshot;
long-lived authorization still leaves that snapshot to check current policy.
The [extraction record](oauth-mechanics-refactor-plan.md) describes compatibility
requirements, source/prebuilt checks and the owned browser/provider fixture.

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

The saved web-app callback URL remains the visitor-web-app callback, usually `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/auth/callback`. It is separate from the server UI callback above. Retired `RIVET_SERVER_UI_OAUTH_*` env values are ignored; the OAuth provider details and server UI admin allowlist live in the active `web-app-auth` settings domain (SQLite for fresh/upgraded local installations, `settings/web-app-auth.json` under `RIVET_APP_DATA_ROOT` for legacy file mode, or encrypted PostgreSQL in managed mode), but the UI shows them in separate `OAuth` and `Rivet Server UI access` tabs.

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

The `Endpoints` tab's `Routes` section controls the published/latest workflow endpoint URL slugs. The `Web apps` tab's `Routes` section controls the published/latest web-app URL slugs. Both sections update one typed `public-routes` settings domain. Fresh/upgraded single-host mode persists this domain in SQLite; legacy file mode uses `settings/public-routes.json` under `RIVET_APP_DATA_ROOT`, and Kubernetes uses PostgreSQL. Supported Compose and Kubernetes proxies poll the authenticated non-secret API projection; the JSON-file watcher remains a compatibility fallback for custom legacy deployments. The proxy regenerates the nginx public-route include, validates it with `nginx -t`, and reloads nginx, so changing these slugs does not require recreating/restarting the stack. If no saved value exists, deployment env defaults are used for first-run bootstrap: `RIVET_PUBLISHED_WORKFLOWS_BASE_PATH`, `RIVET_LATEST_WORKFLOWS_BASE_PATH`, `RIVET_PUBLISHED_APPS_BASE_PATH`, `RIVET_LATEST_APPS_BASE_PATH`, then the legacy web-app aliases, then `/workflows`, `/workflows-latest`, `/apps`, and `/apps-latest`. A malformed or invalid saved value fails loudly rather than silently switching top-level route families. The saved slugs must be single top-level URL segments, unique across all four route families, and cannot use reserved top-level routes such as `api`, `ws`, `internal`, `ui-auth`, `assets`, `node_modules`, or `__rivet_auth`.

The `Auth` section controls the API-owned web-app auth mode, not `.env`:

- `Key` is the default. Visitors enter the Rivet key before opening web apps.
- `OAuth` lets the API show a hosted sign-in page for app visitors before they leave for the configured OAuth provider. The default callback path is `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/auth/callback`, and logout is served from `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/auth/logout`, so the app slug `auth` is reserved.
- `No gate` leaves web-app route auth open at the API layer and should only be used behind an external access-control layer.

The proxy no longer reads a web-app auth mode env var or serves the web-app key prompt itself. It forwards the web-app route families to the API with the same trusted proxy metadata used elsewhere. Legacy `RIVET_WEB_APPS_AUTH_MODE` and `OAUTH_*` env values are ignored; changing the web-app auth mode is done through the `Auth` section, and changing shared provider/session settings is done through `Settings` -> `OAuth`. Neither change requires recreating containers.

Server Settings -> General -> Trusted clients allows only verified client IPs/networks to bypass built-in gates. Hostnames no longer grant access. See [Trusted clients](trusted-clients.md) for forwarding provenance, migration, and session revocation.

OAuth mode is intentionally vendor-neutral. The `OAuth` tab stores the provider authorize, token, and profile URLs; client ID; write-only client secret; optional callback URL; scopes; email claim path such as `data.email`; session lifetime; token endpoint client-auth method; write-only session signing secret; provider choice; local dummy-login options; and temporary profile debug logging. The `Rivet Server UI access` tab stores the server UI admin emails because that allowlist belongs to the editor/dashboard gate, while the gate mode itself remains controlled by `RIVET_SERVER_UI_AUTH_MODE` in deployment env. The default token exchange sends `client_id` and `client_secret` in the form body; `HTTP Basic` sends them through the `Authorization` header instead. External OAuth provider URLs must use `https`; plain `http` is accepted only for localhost development endpoints. For local testing only, `Local dummy` replaces the external provider with a local page at `/apps/auth/dummy`; it lets the tester submit an email, then completes the normal callback/session-cookie flow. Dummy OAuth requires deployment opt-in and an allowed verified development client, including when using its session cookies; see [Trusted clients](trusted-clients.md). Enable profile debug logging only temporarily while discovering the correct claim path, then turn it back off because the payload can contain user profile data. Unauthenticated HTML app requests render a `Sign in required` page; its `Sign in` button starts the OAuth redirect. Web-app HTML and OAuth redirect responses are sent with `Cache-Control: no-store` because they can carry auth prompts, sign-out links, revision keys, or short-lived state cookies. The temporary OAuth state cookie carries the sanitized original web-app path and the saved OAuth settings version, so provider-side errors that return without echoing the OAuth `state` parameter, token exchange failures, or missing-email profile responses can still redirect the browser back to the app with an `auth_error` query, but callbacks from an older OAuth policy cannot mint a session after settings change. If OAuth settings are cleared, disabled, rotated, or otherwise changed while an old provider callback is in flight, stale signed state is treated as an invalid sign-in state and does not mint a fresh OAuth session. Existing web-app OAuth session cookies are also bound to the saved OAuth auth settings version, so changing provider, mode, client credentials, scopes, email claim, admin emails, or session policy invalidates old app sessions even when the session signing secret itself did not change. HTML app requests that already have an OAuth `auth_error` render a sign-in failure page with a retry link instead of immediately starting another OAuth loop, even if a stale login trigger is also present. After callback, the API stores only a signed HTTP-only web-app session cookie and uses the email claim for per-web-app allowlists. Each OAuth-protected web app must explicitly list allowed emails; an empty allowlist denies all signed-in users. Non-empty allowlists are exact email matches, case-insensitive.

Because `ui-gate` and `oauth` modes use browser cookies, app JSON and action requests also enforce a same-origin browser request check before session lookup. This keeps the global API CORS policy from turning a user's web-app session into cross-site action credentials. HTML requests that fail this early origin check render a styled `Web app request blocked` page with `code: "origin_forbidden"` instead of raw browser boilerplate, which usually points to a proxy origin/host mismatch. By default, the Rivet proxy derives the browser-facing host from the request `Host` header, including its port, and passes that sanitized value to the API in `X-Forwarded-Host`; OAuth redirects, dummy-provider URLs, and `/api/config` browser URLs therefore stay on `localhost:8081` or whatever public host the user opened. The API only trusts `X-Forwarded-Host` and `X-Forwarded-Proto` from requests that carry the internal proxy-auth header, so directly exposed API ports cannot make spoofed forwarded headers look same-origin. Set `RIVET_TRUST_INCOMING_FORWARDED_HEADERS=true` only when a trusted ingress sits immediately in front of the Rivet proxy and strips/replaces client-supplied `X-Forwarded-Host` and `X-Forwarded-Proto`. Hostnames and ports remain routing/origin information only. Trusted-client bypass uses verified client IPs, never hostnames.

OAuth app HTML pages include a small wrapper-owned floating `Sign out` link after the generated Rivet renderer scripts. The wrapper inserts it at the document's final closing body tag, not at matching text inside packaged browser scripts. It calls `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/auth/logout` and returns to the app path so users can switch accounts. That logout clears the Rivet web-app session cookie, not the upstream provider's own session. The returned app path carries an internal account-selection marker, and the next OAuth authorization request sends `prompt=select_account`; providers that support that standard prompt should show an account chooser instead of silently reusing the previous identity. If a signed-in user is not in a web app's allowed-email list, the HTML route returns a styled `Web app access denied` page with that same sign-out action; JSON and action routes continue to return `403` with `code: "oauth_forbidden"`.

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

Each published web-app slug also exposes a latest-saved-draft route under `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}`:

- `GET ${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug`
  - renders the same UI graph from the current saved server-side project
- `GET ${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug/app.json`
  - returns the current saved UI graph JSON
- `POST ${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/:slug/actions/run`
  - runs the button action's target graph against the current saved server-side project

The route prefixes are owned by `Settings` -> `Endpoints` -> `Routes` for workflow endpoints and `Settings` -> `Web apps` -> `Routes` for web apps after an operator saves them. The env names `RIVET_PUBLISHED_WORKFLOWS_BASE_PATH`, `RIVET_LATEST_WORKFLOWS_BASE_PATH`, `RIVET_PUBLISHED_APPS_BASE_PATH`, and `RIVET_LATEST_APPS_BASE_PATH` remain first-run/deployment defaults, and `RIVET_WEB_APPS_BASE_PATH` / `RIVET_LATEST_WEB_APPS_BASE_PATH` remain supported aliases for older deployments until the active repository contains a saved `public-routes` value.

The wrapper intentionally uses the lower-level upstream web-app helpers instead of the single Fetch-style handler so route ownership, browser/session auth, timing headers, code-runner setup, dataset providers, project-reference loading, and response envelopes stay consistent with the existing endpoint execution stack.

`routes/workflows/web-app-http.ts` owns these HTML, JSON and HTTP-action routes,
including browser authorization and action preflight. Workflow endpoints remain
in `execution.ts`, which re-exports the same web-app router instances for existing
callers. The shared HTTP support module preserves the distinct workflow and
web-app error contracts; it does not wrap the handlers or add request work.
The app's dynamic path dispatch, OAuth callback ordering and profile mounts are
unchanged. See the [HTTP separation record](web-app-http-separation-plan.md).

Web-app action requests use the same `ManagedCodeRunner`, dataset provider, project path, project-reference loader, and browser request `context.headers` shape as published workflow execution, but the wrapper strips sensitive browser/session headers before graph execution. In particular, `cookie`, `authorization`, `proxy-authorization`, `x-forwarded-authorization`, `x-rivet-proxy-auth`, and `x-rivet-token-free-host` are not exposed to web-app action graphs or the Fetch-style action request. The wrapper does not pass `inputs` for web-app actions; Rivet maps the declarative UI state into graph inputs according to the clicked button's action definition.

The wrapper's legacy HTTP action adapter also preserves upstream web-app stored-value semantics: it validates the browser's `storage` snapshot, supplies a per-action snapshot store to `createProcessor`, and returns the resulting `storagePatch`. WebSocket actions use the same behavior through upstream `prepareRivetWebAppAction`. This browser-scoped storage is separate from project datasets and is never treated as trusted server-side state.

The slug segment resolves through published web-app state, not workflow endpoint state, so a project does not need to be published as a workflow endpoint before its web apps can be published. Saved project edits affect `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}` immediately, but do not affect `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}` until that web-app slug is republished. Unsaved in-browser editor edits are not visible to either server route until the project is saved. If the draft project later deletes a published UI graph, the old slug still serves the pinned snapshot/revision until the user explicitly unpublishes that app from Project Settings.

The HTML embeds an opaque published `revisionKey`. Action requests include that key and are rejected with `409` plus `code: "revision_mismatch"` when that slug is republished between page load and button click. The embedded Rivet web-app client uses that coded response to show a blocking reload modal, so stale open pages recover without an automatic refresh or action rerun.

Auth follows the persisted `Settings` -> `Web apps` -> `Auth` mode:

- `ui-gate` is shown as `Key` in Settings and protects the HTML, `app.json`, and action routes with the same signed key cookie machinery as the server UI key gate.
- `oauth` redirects page requests to the configured provider, returns to the originally requested web-app URL after callback, and enforces each app's allowed-email list after the project is resolved.
- `none` leaves web-app route auth open at the API layer.
- verified clients listed in `Settings` -> `General` -> `Trusted clients` bypass web-app auth for both web-app route families too
- workflow endpoint routes remain bearer/trusted-client routes and do not accept UI or OAuth web-app session cookies as a substitute for `Authorization`
- published web-app action routes do not attach the Remote Debugger; latest web-app action routes can attach it when latest debugging is enabled
- The proxy derives browser-facing host/protocol values itself unless `RIVET_TRUST_INCOMING_FORWARDED_HEADERS=true` is explicitly set for a trusted ingress that overwrites client-supplied forwarded headers. OAuth callback generation, web-app same-origin checks, client trust, UI-gate cookie security, and `/api/config` public URLs all use those effective browser-facing values.

## Workflow execution contract

All three workflow execution handlers are `POST`-only:

- `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH:-/workflows}/:endpointName`
- `${RIVET_LATEST_WORKFLOWS_BASE_PATH:-/workflows-latest}/:endpointName`
- `/internal/workflows/:endpointName`
- `/internal/workflows-latest/:endpointName`

Public route exposure rules:

- Workflow endpoint access is `public` by default, including all pre-existing publications. Project Settings → Endpoint shows the access control whenever a published version exists, even with unpublished draft changes. Switching to `internal` updates publication metadata immediately, without republishing the draft: both browser-facing `/workflows/:publishedEndpointName` and `/workflows-latest/:draftEndpointName` return 404. The published snapshot remains executable on `/internal/workflows/:publishedEndpointName`; the latest draft remains executable on `/internal/workflows-latest/:draftEndpointName` inside the private server network. Both deployment-specific internal URLs remain visible in the settings help when draft changes exist. Docker Compose defaults both to the `http://api` service alias; Helm supplies separate execution and control-plane Service URLs through the authenticated `/api/config` response. Switching back restores both public routes. Web-app routes are separate and unaffected.
- The internal routes have no bearer check because network isolation is their security boundary. The embedded proxy returns 404 for `/internal` and `/internal/*`; an external Kubernetes gateway must do the same. In Kubernetes, ClusterIP means cluster-internal, not restricted to a particular Pod or namespace; apply NetworkPolicy when other cluster workloads must not call these routes. The per-workflow access setting is enforced by both filesystem and managed execution lookups, not by a browser-only switch.
- Managed public workflow requests re-read the endpoint pointer from PostgreSQL before admission and do not join an older in-flight pointer lookup, so an execution replica cannot keep serving a newly internal-only endpoint while its cross-replica cache notification is in flight. Private routes continue using the cached pointer; immutable revision payloads remain cached on both paths. Requests already admitted before the access update may finish.

- `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}` resolves only the actively published endpoint identity
- `${RIVET_PUBLISHED_APPS_BASE_PATH}` resolves only actively published web-app slugs and serves their pinned UI graph from the frozen project snapshot/revision
- `${RIVET_LATEST_WORKFLOWS_BASE_PATH}` resolves the current draft endpoint identity only while the workflow still has active published lineage
- `${RIVET_LATEST_APPS_BASE_PATH}` resolves only actively published web-app slugs and serves the matching UI graph from the latest saved draft/current server-side project
- workflow unpublish closes only the workflow route families even though the saved draft `endpointName` remains in project settings for later republish convenience
- web-app route families stay open until each web-app publication is explicitly unpublished
- endpoint uniqueness follows those same active public identities; a fully unpublished saved draft endpoint does not block another workflow from publishing on that name

Filesystem settings sidecars normalize missing `endpointAccess` to `public` for compatibility and reject unknown values; managed schema migration 12 adds a checked `workflows.endpoint_access` column with a `public` default. Republish and published-version restore preserve an existing access choice. Changing access invalidates execution pointers so the next request uses the new policy. No project-file or published-snapshot format changes are required.

Current request/response behavior:

- the incoming JSON body becomes the workflow's `input` value
- an empty request body is treated as `{}`
- published, internal published, and latest execution routes inject the incoming request headers into `context.headers`
  - header names follow the normalized lowercase keys exposed by Node/Express
  - `context.headers` is always a plain JSON object with string values
  - duplicate or multi-value headers are joined with `, `
  - invalid header names, unsafe prototype keys, undefined values, and non-string internal values are omitted
- if the workflow's final `output` port is typed as `any`, the HTTP response body is that raw value
- otherwise the response body is the full outputs object
- every execution response sets `x-duration-ms`
- when `RIVET_WORKFLOW_EXECUTION_DEBUG_HEADERS=true`, execution responses also emit:
  - `x-workflow-resolve-ms`
    - in `filesystem` mode: endpoint-index freshness validation, possible lazy rebuild, and endpoint lookup
    - in `managed` mode: endpoint pointer resolution
  - `x-workflow-materialize-ms`
    - in `filesystem` mode: materialization-cache validation, possible project/dataset reload plus one-time reparsing, and per-request dataset-provider reconstruction
    - in `managed` mode: immutable revision materialization
  - `x-workflow-execute-ms`
  - `x-workflow-cache`
    - `hit`, `miss`, or degraded `bypass` in `filesystem` mode
    - `miss` or `hit` in `managed` mode
- if the success payload is an object and does not already include `durationMs`, the API injects `durationMs` into the JSON body
- failures return JSON shaped like `{ "error": { "name"?: string, "message": string }, "durationMs": number }`

Published HTTP endpoints perform their current access lookup before acquiring the
shared published execution permit. Revision/frozen-release loading and per-run
project construction happen only after admission. Full replicas therefore skip
that work for rejected requests, while authentication, private/not-found `404`s,
capacity `429`s and retry guidance are preserved. Preparation and the complete
background tail retain the permit and shutdown registration. Public managed
lookups still make one fresh metadata query; this is not a database-admission
limit. See the [implementation and verification contract](published-endpoint-admission-plan.md).

## Filesystem execution hot path

When `Settings` -> `Storage` uses `Local folders`, the published/latest routes keep a local derived warm path on the API process:

- a startup-warmed endpoint index for published/latest endpoint pointers
- an authoritative uncached filesystem execution source behind that cache, so degraded requests can still resolve through the real publication rules
- a lazy materialization cache for raw project and dataset contents plus the parsed `Project` and attached data for the current file signature
- per-request reconstruction of `NodeDatasetProvider`, while warm hits reuse the cached parsed workflow instead of reparsing YAML every time

Those caches are accelerators only:

- the filesystem tree remains authoritative
- out-of-band edits are still honored without restart
- freshness comes from validation against the filesystem rather than from a watcher
- global validation covers workflow-tree directories and workflow settings sidecars
- selected published endpoint pointers also validate the live-backed inputs that can change published eligibility without a settings edit

Current filesystem debug-header semantics are:

- `x-workflow-cache=hit`
  - the warmed endpoint index was still fresh and served the endpoint pointer directly
- `x-workflow-cache=miss`
  - the index had to rebuild because startup warmup had not happened yet or tracked filesystem state changed
- `x-workflow-cache=bypass`
  - the cache intentionally fell back to uncached filesystem resolution/materialization because cached state was uncertain
  - correctness wins over latency in that degraded mode, so the request should stay correct even though it is colder and slower

Operationally:

- the API warms endpoint pointers at startup, so the first request after a clean API start should already avoid the full recursive workflow-tree scan
- after a project-affecting mutation or an out-of-band tree-shape change, the next request can be a single rebuild `miss`, and the following request should be warm again
- latest-route saves that only change live project contents refresh materialization without needing to dirty the endpoint index
- referenced-project loading for published references still uses the existing compatibility path; this filesystem cache pass only accelerates published/latest endpoint execution

In local Docker, those reads still happen against `/workflows`, which is normally a bind mount of the host workflows directory. On Windows/Docker Desktop, that bind-mounted filesystem path can still add noticeable fixed overhead, but the warmed endpoint/materialization path removes the old full-scan-plus-full-reload cost from steady-state trivial requests.

## Managed execution hot path

When `Settings` -> `Storage` uses `Object storage`, workflow execution stays authoritative through Postgres plus object storage, but each API replica keeps local derived execution caches for the warm path:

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
`/api/workflow-events/{capabilities,fields,query}` routes are mounted only behind
the control-plane operator authentication boundary. Public endpoint callers
and published web-app visitors do not receive access to stored events.

The Server editor Node executor writes through `/internal/workflow-events`
using both existing executor and trusted-proxy credentials, checked before
body parsing. API-hosted runs use their bound service capability without an
HTTP round trip. Browser processors have no append capability. Event input
cannot choose server-owned source/provenance or replace authentication.

## Workflow execution auth

Hosted Subgraph project selection uses authenticated `GET /api/workflows/subgraph-projects/:projectId/preview?version=latest|published`; the response contains only graph names and the boundary IDs, types, and editor hints needed for the picker, never Graph Input defaults or other executable configuration. Execution uses the corresponding `/execution` route to obtain an exact saved artifact and dataset snapshot. The packaged Node editor executor alone may call `/execution` with its service credential; it cannot call the operator-only preview. Both endpoints reject a missing Published target and ambiguous filesystem project IDs. The control-plane route is not a public workflow endpoint. Editor child-run replays use `POST /api/workflows/local-editor-recordings/subgraph-run`; the executor's service credential is allowlisted only for this upload and the execution fetch. API-hosted endpoint and web-app child runs persist through the ordinary recording backend without an HTTP round trip. Cross-project Subgraph targets retain the caller's endpoint authentication boundary: choosing a project does not publish it as a separate public endpoint.

Workflow execution auth is separate from server UI auth:

- `Settings` -> `Endpoints` -> `Access control` enables or disables bearer-token checks on the public workflow routes; it is enabled by default
- `Authorization: Bearer <RIVET_KEY>` is required on `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}` and `${RIVET_LATEST_WORKFLOWS_BASE_PATH}` when enabled
- if bearer-token checks are enabled but `RIVET_KEY` is empty, public execution fails with `500`
- verified client IPs/networks listed in `Settings` -> `General` -> `Trusted clients` bypass public workflow bearer auth; the API checks the authenticated `X-Rivet-Client-IP` handoff, never the retired hostname flag

The internal published-only route:

- `POST /internal/workflows/:endpointName`

is mounted on the execution-plane API service, is not exposed through nginx, and intentionally skips bearer auth for trusted intra-stack callers.

## Execution-plane storage note

The current runtime split does not make `RIVET_APP_DATA_ROOT` authoritative for workflow contents during published execution:

- workflow truth remains Postgres plus object storage
- `Code` node package resolution comes from the managed runtime-library cache under `RIVET_RUNTIME_LIBRARIES_ROOT`
- execution-plane `app-data` is disposable cache/state in Kubernetes, not workflow blob storage or settings authority; each execution pod uses its own `emptyDir` and reads encrypted settings from PostgreSQL without deployment-storage or Node-proxy startup files

Important limitation:

- API-hosted published/latest execution does not currently register package plugins from local app-data
- package-plugin install/load remains a control-plane and editor/executor concern
- the execution-plane `app-data` contract is therefore intentionally minimal today; plugin-backed published endpoint execution is not something the current split newly enables
- App Settings -> `Storage`, `Run recordings`, `Web apps`, `Endpoints`, and `Node executor proxy` use the active settings repository. Fresh/upgraded single-host deployments persist these domains in private SQLite; legacy file mode persists private JSON files under app data. Kubernetes stores the same typed domains as encrypted, revisioned PostgreSQL rows; execution replicas read them directly and the co-located editor executor receives an authenticated loopback startup snapshot plus proxy-setting refreshes. Optional hosted executor/default-debugger websocket URL overrides remain blank by default, which keeps the normal request-host-derived websocket URLs.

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

Endpoint recording persistence is unaffected by debugger state. Latest workflow runs still persist normal recording history when recordings are enabled:

- in `filesystem` mode, as recording bundles under `RIVET_WORKFLOW_RECORDINGS_ROOT` plus SQLite index rows
- in `managed` mode, as Postgres metadata plus recording/replay blobs in object storage

Kubernetes support note:

- the supported Kubernetes topology keeps `/ws/latest-debugger`, `${RIVET_LATEST_WORKFLOWS_BASE_PATH:-/workflows-latest}`, and `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}` on the singleton control-plane backend
- execution-plane API replicas may scale independently for `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH:-/workflows}` and `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}`
- latest workflow endpoint runs and latest web-app action runs remain debuggable in that topology because both the latest execution route family and `/ws/latest-debugger` stay on the same backend process boundary
- published workflow endpoint runs and published web-app action runs remain non-debuggable
- manually scaling the backend outside the chart guardrails remains unsupported; the authenticated HA relay transports observations and scoped controls, while execution remains on its original owner

## Local dev note

`yarn studio-server:dev` preserves the nginx routing and auth model described above.

`yarn studio-server:dev:local` does not recreate that proxy boundary. It starts the services directly and serves the web app from Vite on `http://localhost:5174`.

Current Vite wiring in that mode:

- `/api/*` is proxied directly to `http://localhost:3100`
- `/ws/executor` and `/ws/executor/internal` are proxied directly to the local executor websocket service
- published/latest workflow endpoints, Rivet web app routes, `/ui-auth`, and `/ws/latest-debugger` are not recreated through a trusted proxy layer
- Vite does not inject nginx's trusted proxy headers when it proxies `/api/*`

That means browser-driven control-plane routes that depend on proxy trust, including `/api/*`, `/ui-auth`, and `/ws/latest-debugger`, are not representative in `dev:local` unless you add your own trusted proxy in front. Use Docker dev for full hosted-shell routing and auth validation.
