# GitHub Actions

For the complete check matrix see [Build and CI](../BUILD-AND-CI.md#develop-staging-and-main).
Follow [Studio Server releases](release.md) for approval, deployment and rollback.

Pull requests run the applicable tests on the merge tree and require the
`build` summary. Developer Markdown needs only classification, link validation
and the PR summary. Studio-only changes skip unrelated workspace jobs.
Shared changes compile
Core, Node, Evaluations and the editor executor bundle once on Node 24.22.1.
Studio Server restores those outputs from the same Build. Standalone runs
compile the dependencies locally. Every main push builds all four images
so each successful image run provides the SHA-specific release manifest.

## Branch verification

Develop pushes keep the applicable compilation, desktop frontend, lint and
static checks. Developer desktop builds can publish before PR tests finish.
The push skips test suites, dependency audits and the PR summary.

Main pushes retain the summary. A depth-two checkout lets Build compare the
merge with both parents locally. The previous main SHA must be the first
parent, and the second parent must have exactly the merged tree. Only then
does main reuse PR verification. A direct or squash push, changed merge,
missing parent or unexpected commit range runs full verification. Keep
the [required PR ruleset](https://github.com/valerypopoff/rivet2.0/rules/29329084)
active with no bypass actors. Manual Build runs full verification.
Only a newer PR run cancels an earlier run for that PR.

## Deployment-only changes

Build selects `deploy-tooling` independently of the application suite.
A deployment-only PR runs classification, static validation, deployment tests
and the required `build` summary.

Static validation keeps dependency-map, repository and workflow policy on
deployment changes. Run the standalone policy with
`yarn node scripts/ci/verify-repository-policy.mjs` so its child checks
inherit Yarn's TypeScript resolution. The workspace or Studio selection enables
`test:product-style` (including desktop packaging, benchmarks and catalog
tests). Docs typechecking follows workspace selection. Local `yarn test:style`
still runs repository policy followed by the full product checks.
Classifier-only edits run the planning tests without publishing desktop
builds. Desktop release workflow, packaging and dependency inputs still trigger
their respective releases.

The [classifier](../../scripts/ci/ci-change-policy.mjs) ignores developer
Markdown and requires every other path to be one of the following.

- `deploy/studio-server/{deploy,smoke,images}.mjs` or its `.test.mjs` file
- `deploy/studio-server/installations/` or `deploy/studio-server/fixtures/`
- `.github/workflows/deploy-studio-server.yml` or `studio-server-images.yml`

A mixed release PR, empty diff or manual full run retains both dependency
audits and both application suites. Changes to the Build workflow and classifier
receive full PR verification. Image scanning still runs on main.

The deployment tests run from a clean checkout. Create temporary fixtures in the system temp directory. Do not assume an existing `artifacts/` directory.
