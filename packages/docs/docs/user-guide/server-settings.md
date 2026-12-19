---
title: Server settings and monitoring
sidebar_label: Server settings
description: Set up administrator access, manage run capacity, and inspect CPU and memory on Rivet Studio Server.
---

Open **Settings** in the Studio Server sidebar to manage the server. The
editor's **Menu → Rivet settings** controls editor preferences.

## Environment variables

Choose the [provider, model and API key source](../getting-started/setup.md)
in the AI node or profile. If it refers to a variable your server doesn't
already provide, an administrator can add it for server runs.

1. In **Settings → Environment variables**, choose **Add variable**.
2. Enter the exact **Name** used by the node, such as `OPENAI_API_KEY`,
   and put the provider key in **Value**.
3. Leave **Browser** unchecked for a server key and choose **Save**. Test the
   graph with the [Node executor](./executors.md#node).

These variables apply across projects. Saving a value overrides a deployment
variable of the same name for new Node, endpoint and web app runs. Check
which workflows use the name before replacing it. Enabling **Browser** makes
the value available to the browser executor. Using the editor in a browser
doesn't require that permission.

## Sign in with OAuth

Docker Compose starts in key mode by default. To switch the dashboard to OAuth
without locking yourself out, complete these steps in order.

1. Sign in with the Rivet key. Configure your provider in **Settings → OAuth**.
2. Open **Settings → Rivet Server UI access**, add your address to **Server UI admin emails** and save.
3. Set `RIVET_SERVER_UI_AUTH_MODE=oauth` in the private `.env` file. Restart
   the same [installation](../studio-server.mdx) and sign in with the allowed address.

OAuth denies access if the provider settings are incomplete or your email is
missing. To recover, set `RIVET_SERVER_UI_AUTH_MODE=key` and restart. Keep
`RIVET_KEY` in both modes for internal authentication.

[Web apps](./rivet-web-apps.md#choose-who-can-open-the-app) and
[workflow endpoints](./workflow-endpoints.md#control-access) have separate
access controls. [Trusted clients](./trusted-clients.mdx) bypass sign-in,
including for administrator features.

## Check storage

**Settings → Storage** shows the PostgreSQL and S3 connections with secrets
hidden. The panel is read-only. Select the [storage option](../studio-server.mdx#installation-options)
at deployment time.

## Limit concurrent runs

On supported replicated deployments, go to **Settings → Deployment** and set
**Concurrent runs per execution replica** (1–10,000). This limits published
endpoint, web app and scheduled runs per worker. Lowering it lets current
work finish. Workers pick up the change automatically.

A higher limit doesn't add CPU or memory. Check resource usage before raising
it. If uploads fail with `503 body_capacity_exhausted`, the server is busy
reading requests. Raising the execution limit won't help. Respect `Retry-After`.
If you lost the response after execution started, check the run before retrying.

## Monitor CPU and memory

Open **Settings → CPU and RAM monitoring**. Under **Resource view**, choose
execution or editor/dashboard replicas and a time range. Hover over the chart
to inspect values. **1000m** equals one CPU core.

History covers up to seven days of available measurements. Check whether memory
is measured for the process or the whole container. A restart begins a new
monitoring session, so session count can exceed the number of active replicas.

## Maintenance handover during server updates

On servers with overlapping upgrades, an editor run can finish on its original
server while the new one starts. If you see **Maintenance handover in progress**
during bundle preparation, wait and check the existing operation before retrying.
