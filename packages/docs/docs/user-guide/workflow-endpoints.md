---
title: Publish a workflow endpoint
sidebar_label: Workflow endpoints
description: Publish a saved graph on Rivet Studio Server, test a draft, control access, and restore a previous version.
---

Publish a workflow or agent so another application can call it even when
the editor is closed. You can test the same steps on a
[local Studio Server](../studio-server.mdx#start-a-local-server).

1. In the editor, choose **Project settings → General → Main Graph** and save the project.
2. In the server sidebar, right-click the project and click the gear. Under **Endpoint**, choose a name such as `orders` and select **Publish**.
3. Copy the published URL shown in the dialog. Check [who can call it](#control-access) before sharing it.

## Call the workflow

Send a JSON `POST` to the URL you copied. In this example, `RIVET_KEY`
authenticates the caller to Studio Server. If the graph calls a model,
configure its [provider key](../getting-started/setup.md) in the AI node
or profile. Keep that key out of the request.

Set `RIVET_KEY` in your shell and replace the example URL with your endpoint.

```sh
curl 'https://rivet.example.com/workflows/orders' \
  -H "Authorization: Bearer $RIVET_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"orderId":"A123"}'
```

- A [Graph Input](../node-reference/graph-input.mdx) with ID `input` receives
  the whole object. Sending `{}` overrides a default. Omit the body to use the default.
- Read request headers with a [Context](../node-reference/context.mdx) node
  with ID `headers`. Header names are lowercase. Keep credentials out of logs and replies.
- If the graph returns an `output` value of type `any`, Rivet sends its value.
  Otherwise you receive all named outputs. Object responses can include `durationMs`.

## Test and update a workflow

| Default route | What runs |
| --- | --- |
| `/workflows/orders` | The version captured by the last **Publish**, **Update** or restore. Use this URL for clients. |
| `/workflows-latest/orders` | The latest saved draft, including changes you have yet to publish. Use this URL for testing. |

The latest route is available while the project is published. The dialog shows
it when you have unpublished changes. If you change the draft endpoint name,
the two routes can have different names until you click **Update**. Moving or
renaming the project leaves its endpoint name and access policy in place.
Administrators can change the route prefixes in **Settings → Endpoints → Routes**.

A published endpoint captures its dependencies, including **Saved latest**
references. Editing, republishing or deleting a referenced project leaves that
capture intact. Older revisions marked **Project only** lack this protection.
Review the [referenced projects](./working-with-projects.md#project-status-and-relationships-in-studio-server)
and select **Update** to capture the current project and its dependencies.

After a test request, [inspect the recording](./recordings.md#finding-recordings-in-rivet-server)
to check the inputs and outputs. If the draft or publication changed while
the dialog was open, refresh and review the changes before retrying an update.

## Control access

**Endpoint access** changes both routes immediately without publishing the draft.

- **External** (default) makes the routes reachable through the external entry point.
- **Internal network only** removes both external routes. Use the internal addresses
  in Project settings. For example, Docker Compose uses `http://api/internal/workflows/orders`
  and `http://api/internal/workflows-latest/orders`. Kubernetes addresses depend on the service.

Keep **Bearer token requirement** enabled for external calls in
**Settings → Endpoints → Access control**. Internal URLs rely on network
isolation and accept requests without a token. Keep them private.

## Restore or unpublish

Open **Published endpoint revision history** to preview a revision read-only.
Select **Exit history preview** to return to the project tree. Restoring a captured
revision reactivates its retained dependencies. Saved drafts and separately
published web apps stay as they are. Deleted projects stay out of the tree.

**Unpublish** closes both routes and keeps the saved project. If you move the
endpoint name to another project, [Run statistics](./run-statistics.md)
can show retained runs across both projects. [Deleting the old project](./working-with-projects.md#delete-a-project)
removes its recordings.
