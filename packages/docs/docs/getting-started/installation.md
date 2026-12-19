---
title: Open Rivet in your browser or on desktop
sidebar_label: Installation
---

## Browser

**Rivet Studio Server is the primary way to build and run AI workflows and agents
in production.** If your team already runs a server, open its URL and sign in.
You can use the full editor in your browser without installing the desktop app.

You can also [start a local server](../studio-server.mdx#start-a-local-server)
on your computer and open it on `localhost`. You get the same tools for local
development and testing as on a shared server.

- [Publish a workflow as an HTTP endpoint](../user-guide/workflow-endpoints.md) for another application to call.
- [Serve a web app](../user-guide/rivet-web-apps.md) so people can use a form or chat in their browser.
- [Save and replay run recordings](../user-guide/recordings.md) to see what each node received and returned when something went wrong.
- [Track run statistics](../user-guide/run-statistics.md) to see how often a workflow runs, how long it takes and how often it fails.

## Desktop

Use the desktop app to experiment with an individual workflow, run it manually
and debug it on your computer. The app can't serve workflow endpoints or host
web apps. For those features, use Studio Server, even when working locally.

Open [Download Rivet](../download.mdx) and choose a **Stable** release for your computer.

- **Windows** — run the installer and follow the prompts.
- **macOS** — check **Apple menu → About This Mac**. Choose **Apple Silicon** for an Apple chip or **Intel** for an Intel processor. Open the disk image and drag Rivet to Applications.

Choose a **Developer** build only if you need changes that haven't reached the stable release.
To build Rivet yourself, follow the [source setup](https://github.com/valerypopoff/rivet2.0#getting-started-with-local-development).

## Next step

[Connect a model provider](./setup.md) or [run a text node](./first-ai-agent.md#run-a-text-node)
without credentials.
