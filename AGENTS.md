# Codex Workspace Instructions

## Before committing or pushing

- CI on the pull request must be green; run the affected tests locally. Studio Server releases use `developer-docs/studio-server/release.md`; the former mandatory Docker pre-push profile is retired.

- Read `developer-docs/studio-server/ci-pre-push.local.md` when it exists. It records repeatable CI pitfalls and the checks that prevent them; apply only entries relevant to the final diff.
- Check it during commit preparation and again before pushing if the changes or validation results have changed. Do not repeat already completed checks against unchanged code without a reason.
- Keep findings in that Git-ignored file. Add only repeatable causes with an actionable prevention check; distinguish confirmed fixes from unresolved findings. Never force-add it or store credentials in it.
- The local file is optional in other checkouts; its absence does not block normal repository checks.

## UI verification

- After any code change that affects or may affect UI behavior, run a Playwright check before finishing.
- Treat this as required for changes involving layout, focus, keyboard shortcuts, mouse interactions, drag/drop, modals, routing, iframe behavior, or other browser-visible behavior.
- Prefer headless verification for routine checks.
- Use the repo runner:
  - set `PLAYWRIGHT_HEADLESS=1`
  - set `PLAYWRIGHT_SLOW_MO=0`
  - if needed, set `PLAYWRIGHT_BASE_URL` to the current app URL
  - run `yarn studio-server:ui:observe`
- If the user wants to watch the browser live, use headed mode instead:
  - `yarn studio-server:ui:observe`
  - or `yarn studio-server:ui:observe:debug`
- On failure, inspect artifacts under `artifacts/playwright/` and summarize the failing UI step clearly.

## New features and significant changes

When adding Studio Server features or making significant changes, load the relevant Markdown docs under `developer-docs/studio-server/`.

After the feature is implemented or changes are made and tested, update the relevant Markdown docs under `developer-docs/studio-server/`.

## Documentation

Update the guide that owns the behavior when changing code. Keep public setup,
current contracts, reproducible checks, recovery steps and the reasons behind
important decisions. Put unresolved Studio Server work in the existing backlog.
Keep implementation plans, run logs and completed investigations out of tracked
docs. Git history preserves previous versions. When retiring a guide, update
its incoming links and check any repository or migration rules that name it.

## Kubernetes

Don't use the Kubernetes rehearsal for small UI changes and keep verification lighter unless the change is actually Kubernetes-related
