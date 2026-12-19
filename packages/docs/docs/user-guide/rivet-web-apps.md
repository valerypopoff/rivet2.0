---
title: Build a web app
sidebar_label: Forms and chat
description: Create a form or chat, connect a graph, preview it and publish it with the right access settings.
---

Give people a form to run a workflow or a chat interface to talk to an
[agent](./ai-workflows.md#let-a-model-call-a-tool). When you [publish the app](#publishing-on-rivet-studio-server),
Studio Server runs the graph. Visitors use the app in their browser, either
directly or [embedded in another website](./embed-web-apps.md).

## Creating a web app

Run the graph once on the canvas. Give its [Graph Inputs and Outputs](./working-with-graphs.md#graph-inputs)
clear IDs. A **Button** or **Chat** can call a graph in the same project.
That graph can call [subgraphs](./subgraphs.md).

Choose **Web Apps → New web app** in the graph panel. Name the app. The
builder starts with Markdown, a Textarea, a Button and an Output. Choose a
component to edit it, drag to reorder it or add another from **Components**.
The project saves the layout and mappings.

## Build your first form app

Suppose your graph takes a `question` input and returns an `answer` output.

1. Select the starter **Textarea**. Set **Label** to `Your question` and **Data key** to `prompt`.
2. Select the **Button**, label it `Ask`, and choose the graph under **Graph to run**.
3. For **Graph input ID** `question`, choose `prompt` under **Data key to send**.
4. For **Graph output ID** `answer`, enter `result` under **Data key to save to**.
5. Select the **Output**. Choose `result` as its **Data key** and **Markdown** under **Render as**.
6. Type a question in the preview and click **Ask**. The output starts blank and displays the answer when the graph finishes.

### Understanding data keys

A **data key** names a value on the page. A **Graph Input** or **Graph Output**
ID names a port in the workflow. Here the mapping is
`prompt → question` on the way in and `answer → result` on the way out.

An Input, Textarea or Dropdown can supply a key. A Button can save a
result under another key for display or for the next Button. If two components
write the same key, the last write wins. Give every mapped output its own
key and return it on every successful path. Recheck mappings after replacing
nodes or switching graphs.

### Display results

Choose **Text** or **Markdown** for a written answer, **JSON** for structured
data users can copy or download, or **Image** for a supported image URL or
base64 image. Use **Text**, **Markdown** and **Gap** components to organize
instructions on the page.

## Building a chat app

Remove the starter form and add **Chat**. Choose the graph under **Graph to run**
and check the suggested mappings.

| Chat setting | Example graph ID | What the graph receives or returns |
| --- | --- | --- |
| **User message input** | `question` | The message just sent, as a `string`. |
| **Conversation history input** | `history` | Earlier messages, oldest first, as `chat-message[]`. The first turn has an empty history. |
| **Assistant response output** | `answer` | The reply to display. Strings appear directly. Rivet formats other values as readable text. |

Append the new question to the prior messages **once**. On the second turn,
`history` already contains the first question and reply. It excludes the new
question.

Use **Add input** to supply other values. For example, map a Dropdown's `book`
key to a Graph Input named `bookId`. Remove unfinished rows. Only mapped
values reach the graph.

### Using Chat

Send with **Enter** or start a new line with **Shift+Enter**. Use **Search chat**
to find a turn, pin a reply to keep it handy, or right-click for **Open in
reading view** and **Remove message**. Replies can include Markdown and fenced
code blocks.

### Inspect a response

Enable **Allow response inspection** to let visitors right-click a reply
and choose **Inspect response**. This can expose timing, model attempts,
tools, token counts and costs. It starts off. Older replies can show
**Trace unavailable** even when the text is still present.

## What the browser remembers

| Data | What happens on reload or reset |
| --- | --- |
| Form fields, Button results, errors, and progress | **Reset app** restores the initial page state and cancels active actions. A reload also starts a fresh page. |
| Chat messages, drafts, pins, and available response details | Rivet restores them from browser storage. **Reset app** keeps them. **New chat** clears the selected Chat's history and pins while keeping its draft. |
| Browser-backed Stored Values | Later actions in the same app and scope can read them. **Reset app** and **New chat** leave them in place. |

Use [Set Stored Value](../node-reference/set-stored-value.mdx) and
[Get Stored Value](../node-reference/get-stored-value.mdx) to share a value
such as `lastChapter` across actions in the same app and scope. Check **Found**
on the first visit. Each Chat has its own conversation.

Keep storage operations on the path that finishes before the response.
Background branches may outlive the browser connection. For simultaneous
actions on one page, the later-started successful write wins for each key.

Browser storage is local to the profile. Clearing site data or ending a
private session can remove it. Signing out leaves saved history on the device.
Avoid secrets and use separate profiles on shared computers. Follow-up messages
send the previous turns to the graph.

### Keeping separate chats per page

<span id="set-storagescope-on-an-iframe">[Set `?storageScope=story-42` on the iframe URL](./embed-web-apps.md#set-storagescope-on-an-iframe)</span>
to separate conversations and Stored Values. When the reader
<span id="switch-stories-without-reloading-the-parent-page">[switches stories](./embed-web-apps.md#switch-stories-without-reloading-the-parent-page)</span>,
change the scope. Omit it to keep the
<span id="how-rivet-chooses-the-history">[original shared history](./embed-web-apps.md#how-rivet-chooses-the-history)</span>.

### Request data from the parent website

To [ask the embedding page for data](./embed-web-apps.md#request-data-from-the-parent-website),
<span id="configure-the-workflow">[configure an External Call](./embed-web-apps.md#configure-the-workflow)</span>
with `callParent(method, params)`. The website
<span id="reply-from-the-parent-page">[replies on a dedicated port](./embed-web-apps.md#reply-from-the-parent-page)</span>.
The workflow can then
<span id="handle-replies-and-failures">[use the result or handle a failure](./embed-web-apps.md#handle-replies-and-failures)</span>.

## Previewing locally

Use the editor preview to test your mappings before publishing. It runs real
graphs and can call paid services or change data. Typing in the preview doesn't
edit the project. On desktop, **Run detached** opens a separate preview
window. It doesn't host the app for other users.

Use **Graph Input** to collect mapped values. **User Input** needs an interactive
handler and can fail in a hosted action.

## Publishing on Rivet Studio Server

Save the project. Each web app has its own URL, access settings and published
version. You can publish it independently of the [workflow endpoint](./workflow-endpoints.md).

1. In the server sidebar, right-click the project, click the **Project settings** gear and choose **Web apps**.
2. Enter a unique URL name such as `chat-with-a-book`. Use letters, numbers, and hyphens. Names are case-insensitive and `auth` is reserved.
3. If the server uses OAuth, [choose who can open the app](#choose-who-can-open-the-app).
4. Click **Publish** and open the link shown below the app. Test it in a separate browser profile as a visitor before sharing it.

Use the published link when [embedding the app in an iframe](./embed-web-apps.md).
Use [`callParent`](#request-data-from-the-parent-website) to request data from the embedding page.

### Choose who can open the app

The server administrator selects the authentication mode in **Settings →
Web apps → Auth**. **Key** follows the server UI's sign-in settings. Visitors
enter the Rivet key or sign in with an administrator account, depending on
the server configuration. If the server UI is open, the app is open too.
Choose **OAuth** to allow visitors by email without giving them server access.
**No gate** leaves web app routes open at the server and is intended for use
behind another access-control layer.

To test on the local development server, select **Local dummy** in
**Settings → OAuth** and save a session signing secret. Open the app on
`localhost` or `127.0.0.1` and enter a test email. Rivet checks the app's
allowed emails without verifying who owns the address. Keep this server
private and use an external provider for shared apps.

In **OAuth** mode, each app has its own controls in **Project settings → Web apps**.

- **Allowed emails** lets the listed visitors sign in. Separate addresses with line breaks, commas or semicolons. An empty private list denies all signed-in OAuth visitors.
- **Allow public access** lets anyone with the published link open the app and run its actions without signing in. The checkbox hides the email list and preserves its addresses. Clear the checkbox to restore the restrictions.
- For an existing publication, click **Save access** to apply access changes immediately without publishing any draft changes. For a new app, click **Publish**. Updating the app or its URL keeps the saved access settings unless you edit them.

Public access applies only to that app's published URL. Its latest saved draft
still requires an allowed email under OAuth. Other web apps, the workflow
endpoint, and the server dashboard keep their own access rules.

For a private [app embedded on another site](./embed-web-apps.md#sign-in-to-a-private-app),
visitors sign in through a popup and continue in the iframe.

Before making an app public, review the data it displays, progress messages,
response inspection details, and actions it can perform. Anyone with the link
can trigger those actions, including paid model calls, even outside the
embedding website. The iframe and `storageScope` add no access restrictions.

### Test, update, or unpublish

| Default URL | Which version runs |
| --- | --- |
| `/apps/chat-with-a-book` | The version captured by **Publish** or **Update**. |
| `/apps-latest/chat-with-a-book` | The latest saved draft. Unsaved changes stay in the editor. |

The two links have separate browser histories. If the app shows **Unpublished changes**,
save your work, test the latest draft link and click **Update** when ready.
The dialog shows the draft link when the app has unpublished changes and still
exists in the saved project. Use the links in the dialog if an administrator
customized the route prefixes under **Settings → Web apps → Routes**.
If another editor changed the project or publication, refresh and review the
new version before retrying.

Publishing captures the app's own project revision. Cross-project **Saved latest**
references still follow later saves, and **Published** references follow the
other project's publication. Changes to those dependencies can affect a live
app even inside a bundle. Rolling back a workflow endpoint leaves web apps
unchanged.

Use **Unpublish** to remove the app's routes while keeping its design in the
project. Deleting the design from the draft alone leaves the published version
live. You can still change its access or unpublish it. Restore the design to
update its URL or publish a new version.

When a visitor loses access or the app is unpublished, the server blocks new
starts, cancellations, and reconnects from that page. Already accepted work
can finish. If you update the same app, ask visitors to reload to pick up the
new version.

### Long-running actions

Use [Report Progress](../node-reference/report-progress.mdx) for a message or
percentage. The preview and WebSocket hosts can show intermediate updates.
HTTP-only actions return the final result.

Keep the page open during a temporary disconnect to let a resumable action
reconnect. Choose **Stop** in Chat or **Abort** on a Button to cancel.
Reloading or navigating away can leave work running on the server. Check
external effects and saved values before retrying.

## Serving locally

For the same publishing, recording and iframe features on localhost,
[start Studio Server locally](../studio-server.mdx#start-a-local-server) and
follow the [publishing steps](#publishing-on-rivet-studio-server).

For an HTTP-only test of a project file, run the CLI from the project directory.
It runs separately from the desktop app and doesn't support `callParent`.
Omit the app name if the project has only one web app.

```bash
npx @valerypopoff/rivet2-cli serve-app my-project.rivet-project "Book assistant" --host 127.0.0.1
```

Open `http://127.0.0.1:3000/` or try `http://127.0.0.1:3000/?storageScope=story-42`.
Use `--dev` to pick up saved edits on each request or `--base-path` to serve
the app under a different path. See the [serve-app reference](../cli/serve-app.md)
for datasets, provider credentials, and authentication.

## Serving from a wrapper

Use the [Node handler](../api-reference/node/createRivetWebAppHandler.mdx)
for custom routing and authentication or the [WebSocket gateway](../api-reference/node/createRivetWebAppWebSocketGateway.mdx)
for resumable actions.

## Troubleshooting

- **An action fails after publishing.** [Inspect the server recording](./recordings.md#finding-recordings-in-rivet-server).
  Check the input mappings and returned outputs. For a model authentication
  error, verify the [key source](../getting-started/setup.md) on the node or
  profile and the key's availability on the server.
- **History looks empty.** Check the app URL, scope and browser profile before clearing any data.
- **A storage warning appears.** Copy important drafts and messages before reloading. Changes can be held only in memory when storage is unavailable.
- **An update requires a reload.** Copy unsaved form values before selecting **Reload**.
