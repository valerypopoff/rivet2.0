# Studio Server Monorepo Migration

## Decision

Rivet Studio Server is maintained in the Rivet repository as five private Yarn
workspaces plus deployment and developer-documentation trees. Rivet packages
and Studio Server packages now share one commit, one workspace graph, one
`yarn.lock`, and one CI source checkout.

## History Preservation

The former Studio Server repository was imported with a non-squashed
`git subtree add` before files were moved with `git mv`. This preserves the
complete source history while placing current files at their owning monorepo
paths.

The final `git mv` is visible from each monorepo path. Git does not infer a
subtree prefix rewrite across a merge, so continue from the subtree merge's
second parent to inspect the earlier server history:

```powershell
git log --follow -- packages/studio-server-api/src/server.ts
git log --follow -- packages/studio-server-web/entry.tsx
git log --follow -- deploy/studio-server/helm/Chart.yaml

$importCommit = git log --grep="Add '_import/studio-server/'" --format=%H -n 1
git log --follow "$($importCommit)^2" -- wrapper/api/src/server.ts
git log --follow "$($importCommit)^2" -- wrapper/web/entry.tsx
git log --follow "$($importCommit)^2" -- charts/Chart.yaml
```

## New Ownership

| Former area            | Monorepo destination                                               |
| ---------------------- | ------------------------------------------------------------------ |
| API                    | `packages/studio-server-api/`                                      |
| Web/editor host        | `packages/studio-server-web/`                                      |
| Executor               | `packages/studio-server-executor/`                                 |
| Shared contracts       | `packages/studio-server-shared/`                                   |
| Runtime bootstrap      | `packages/studio-server-bootstrap/`                                |
| Images and Compose     | `deploy/studio-server/images/` and `deploy/studio-server/compose/` |
| Helm and release gates | `deploy/studio-server/helm/` and `deploy/studio-server/scripts/`   |
| Documentation          | `developer-docs/studio-server/`                                    |

## Removed Integration Layer

The migration removes the machinery that existed only because Studio Server
and Rivet were separate repositories:

- cloning or resolving an external Rivet source ref
- converting an embedded checkout's dependency layout
- generated `.rivet-package-links` overlays
- filtered secondary Docker build contexts
- nested npm lockfiles and dependency installations
- `RIVET_REPO_URL` and `RIVET_REPO_REF`
- image labels that attempted to record two independent Git revisions

Studio Server packages now depend on Rivet packages through `workspace:^`.
Docker images copy packages directly from the monorepo root and are labeled
from the single monorepo revision.

For setup and commands see the [server guide](../../deploy/studio-server/README.md).
Check the original import with `yarn studio-server:verify:migration-ledger`.
For a moved responsibility, record its current path and reason in
`currentDestinationSuccessors`, run `yarn studio-server:verify:migration-ledger:write`,
then review the diff. The original import paths and blobs must stay unchanged.
