# Contributing to Rivet

Use Node.js 24 and the checked-in Yarn version. Run commands from the repository
root. The [README](README.md#getting-started-with-local-development) lists the
native prerequisites for desktop builds.

```sh
yarn install --immutable
```

| To work on | Start here |
| --- | --- |
| Desktop editor | `yarn dev` |
| Studio Server | Follow the [Docker setup](deploy/studio-server/README.md) and run `yarn studio-server:dev:local-storage` |
| Engine, CLI or Node integration | Find the owning workspace in the [package guide](developer-docs/PACKAGES.md) |
| User documentation | Edit `packages/docs/docs/` and preview with `yarn workspace docs start` |

## Before opening a pull request

1. Make the smallest change that solves the problem. Include a regression test
   for a bug and update the relevant [developer guide](developer-docs/README.md).
2. Run the affected workspace tests. For browser changes, follow the
   [Studio Server Playwright instructions](developer-docs/studio-server/development.md#observable-playwright-flow).
   Use `yarn lint` for linting and `yarn node scripts/checks/check-doc-links.mjs`
   for local developer documentation links.
3. Explain the behavior change, how you verified it and any remaining limits.
   Keep secrets, local logs, generated reports and personal notes out of the diff.
   Wait for the required **Build** check on a pull request to `main`.

A normal contribution needs no cloud credentials or hosted deployment.
Maintainers use the [release guide](developer-docs/studio-server/release.md).
