---
title: 'Rivet Web Apps'
description: 'Publish a form or chat assistant on Rivet Studio Server, separate iframe conversations with storageScope, and request data from the parent page with callParent.'
---

A Rivet web app gives people a way to run your graphs from a browser. You can
build a form that returns a result, a chat assistant that remembers a conversation,
or a page with several tools. Each **Button** or **Chat** runs a graph in the
same project.

- To build your first app, start with a [form](#build-your-first-form-app) or a [chat assistant](#building-a-chat-app).
- To share it, [publish it on Rivet Studio Server](#publishing-on-rivet-studio-server) or [serve it locally](#serving-locally).
- To put the same assistant on several pages, [embed it in an iframe with `storageScope`](#keeping-separate-chats-per-page).
- To ask the website for data during a run, [use `callParent`](#request-data-from-the-parent-website).
- To understand what survives a reload or **New chat**, see [what the browser remembers](#what-the-browser-remembers).

## Before You Build

Start with the workflow. Use [Graph Input](../node-reference/graph-input.mdx)
nodes for values the app sends and [Graph Output](../node-reference/graph-output.mdx)
nodes for results it receives. Give each one an ID you can recognize in the app
editor. Run the graph on the canvas once to check its inputs and outputs.

Rivet saves the app's layout and mappings in your `.rivet-project` file.
The app opens in a visual builder and cannot be the Main Graph. The graph tree
treats graphs called by Buttons and Chat as entry points, even if the Main Graph
never calls them.

## Creating a Web App

In the left graph panel, find **Web Apps** and choose **New web app**. Give
the app a **Name** and an optional **Description**. The builder shows settings
on the left and a live preview on the right.

Rivet starts you with a Markdown introduction, a Textarea, a Button, and an
Output. The Button uses the project's Main Graph when available. Edit these
components or remove the ones you don't need. To add another, click it in
**Components** or drag it into position in the preview.

| Component | What it does |
| --- | --- |
| **Text** and **Markdown** | Show a heading, instructions, links, or formatted examples. Markdown escapes raw HTML. |
| **Gap** | Add small, medium, or large vertical spacing. |
| **Input** and **Textarea** | Collect a single line or several lines of text under a **Data key**. |
| **Dropdown** | Let someone pick a **Label** and save its corresponding string **Value**. |
| **Button** | Run a graph with the current form values and save one or more results. |
| **Chat** | Send a message and prior conversation to a graph and display its reply. |
| **Output** | Display a value as text, JSON, Markdown, or an image. |

Click a component to find its settings, or focus a settings block to locate it
in the preview. Drag the handle on the right to reorder components. Hold
**Shift** and click components or drag a rectangle from blank space to select
several. Press **Delete** (**Backspace** on macOS) and confirm to remove them.
Right-click the app in **Web Apps** to duplicate or delete the entire app.

## Build Your First Form App

Suppose your graph takes a `question` input and returns an `answer` output.
Give the form fields different names so you can see how the mappings work.

1. Select the starter **Textarea**. Set **Label** to `Your question` and **Data key** to `prompt`.
2. Select the **Button**, label it `Ask`, and choose the graph under **Graph to run**.
3. For **Graph input ID** `question`, choose `prompt` under **Data key to send**.
4. For **Graph output ID** `answer`, enter `result` under **Data key to save to**.
5. Select the **Output**. Choose `result` as its **Data key** and **Markdown** under **Render as**.
6. Type a question in the preview and click **Ask**. The output starts blank and displays the answer when the graph finishes.

## Understanding Data Keys

A data key names a value on the current page. A Graph Input or Graph Output ID
names a connection to the workflow. In the form above, the Button sends the
value of `prompt` to `question` and saves the value of `answer` to `result`.
A second Button could send `result` to a different graph.

Inputs, Textareas, Dropdowns, and Button outputs can write keys. When two
components write the same key, the last write wins. Rivet warns about duplicate
keys and marks missing selections in red so you can repair a mapping. To keep a
value between visits, use [Stored Values](#what-the-browser-remembers).

### Display results

Use **Render as** to match the data your graph returns.

- **Text** works well for short answers. **Markdown** renders headings, lists, links, and code.
- **JSON** lets visitors copy the displayed value or download it as a `.json` file named for the app and the current date and time.
- **Image** accepts HTTP(S), relative, and `blob:` URLs, complete base64 image data URLs, and raw PNG, JPEG, or GIF base64. Unsupported values show a placeholder.

You can resize a large result vertically, scroll within it, or collapse the
card. A new displayable result expands a collapsed card. Collapsing a result
keeps its data available to other components.

## Binding a Button to a Graph

Choose **Graph to run** to see the graph's current inputs and outputs. The
graph supplies the read-only IDs. For each input, choose an existing data key.
Give each output row a distinct data key, even if you only display one result.
A graph can also perform work without returning a visible result.

- Rivet preserves mappings when you rename an input or output on the same graph node. Check the mappings after replacing a node or selecting a different graph.
- Strings, numbers, booleans, and objects keep their corresponding Rivet types. Uniform arrays become typed arrays. Mixed, empty, nested, or null-containing arrays become `any[]`.
- A mapped output saves its inner value. For example, `{ type: 'string', value: 'Hello' }` displays as `Hello`. If the graph omits a mapped output, the action reports an error.

## Building a Chat App

A **Chat** can be the only component on a page. For a book assistant, remove
the starter form, add **Chat**, and select a graph with two inputs and one
output under **Graph to run**. Check the three suggested mappings.

| Chat setting | Example graph ID | What the graph receives or returns |
| --- | --- | --- |
| **User message input** | `question` | The message just sent, as a `string`. |
| **Conversation history input** | `history` | Earlier messages, oldest first, as `chat-message[]`. The first turn has an empty history. |
| **Assistant response output** | `answer` | The reply to display. Strings appear directly. Rivet formats other values as readable text. |

Rivet suggests a `chat-message[]` input or a name such as `history` for the
conversation, a remaining input such as `question` for the message, and the first
output for the reply. **Append the current message only once** when building
the prompt for your model. The history excludes that message.

For example, send "Who found the letter?" and then "Where did they find it?"
On the second run, `history` contains the first question and the complete first
reply. Only `question` contains the follow-up.

Use **Add input** for other values the graph needs. For example, add a
**Dropdown** with data key `book`, add a Graph Input named `bookId`, and map
`bookId` to `book` in Chat. Complete or remove every extra row before sending.
Rivet keeps a row if you remove its Graph Input so you can repair it later.
Only explicitly mapped inputs go to the graph. Choosing a [storage scope](#keeping-separate-chats-per-page)
does not tell the graph which book to read.

### Using Chat

| To do this | Use |
| --- | --- |
| Send a message or start a new line | **Enter** to send, **Shift+Enter** for a new line. **Stop** cancels the current Chat action and keeps the messages already shown. |
| Find a phrase | **Search chat**, or **Ctrl+F** (**Cmd+F** on macOS) while focused in Chat. Use the arrows to move between matches. |
| Save an important answer | Hover over the reply and click its pin. Open the pin count to review each answer with its question. Select an entry to return to that turn. |
| Read a long answer | Right-click the reply and choose **Open in reading view**. Press **Escape** to close it. |
| Delete a message | Right-click it and choose **Remove message**. Deleting a pinned answer removes its pin. |
| Clear the conversation | Choose **New chat** or **Chat options → Flush chat history**. This removes messages and pins for that Chat and keeps the unsent draft. |

Chat keeps the composer visible as the conversation grows. It displays local
24-hour times and separates days when the conversation spans multiple dates.
Hover over a reply's time to see its UTC timestamp and elapsed time since the
preceding question, including workflow execution and delivery.

### Markdown and JSON replies

Both sides of the conversation render Markdown with raw HTML escaped. A fenced
code block labeled exactly `json` gets **Copy JSON** and **Download JSON** in
the conversation. The controls copy the block contents without the surrounding
prose or fences. They do not validate or reformat the JSON. Open the original
message to use these controls from a pinned reply.

For a tool that generates the final JSON itself, set **Result handling** to
**Return directly** and have the handler return complete Markdown like this.

````markdown
Your reading list

```json
{
  "books": ["The Secret Garden", "Treasure Island"]
}
```
````

When this is the only tool call in an auto-continued LLM Chat round, the handler
string becomes the assistant reply without another model request. A round with
multiple calls uses normal LLM continuation.

### Inspect a response

Enable **Allow response inspection** in Chat settings to add **Inspect response**
to the reply's context menu. It is off by default. The inspector shows timing,
model attempts, tool executions, token counts, and available costs. A provider
request retry repeats a failed request. An LLM profile fallback switches to the
next configured profile.

The inspector omits prompts, message content, reasoning, tool arguments and
results, retrieved documents, request bodies, headers, credentials, and internal
IDs. Rivet keeps up to 100 traces per Chat separately from the conversation and
excludes the traces from model history. An older host or unavailable trace can
produce **Trace unavailable**. The reply remains readable.

## What the Browser Remembers

| Data | What happens on reload or reset |
| --- | --- |
| Form fields, Button results, errors, and progress | **Reset app** restores the initial page state and cancels active actions. A reload also starts a fresh page. |
| Chat messages, drafts, pins, and available response details | Rivet restores them from browser storage. **Reset app** keeps them. **New chat** clears the selected Chat's history and pins while keeping its draft. |
| Browser-backed Stored Values | Later actions in the same app and scope can read them. **Reset app** and **New chat** leave them in place. |

For example, a graph can use [Set Stored Value](../node-reference/set-stored-value.mdx)
to remember a reader's `lastChapter`. On the next visit,
[Get Stored Value](../node-reference/get-stored-value.mdx) can read that key.
Use its **Found** output to choose a starting chapter for a new reader. Different
Buttons and Chat components in the same app can share a Stored Value. Each Chat
keeps its own conversation.

Keep browser-backed Stored Value nodes and `callParent` on the path that
finishes before the app returns its result. A **Start Async Branch** can
outlive the browser connection for that action.

Stored Values support strings, finite numbers, booleans, null, arrays, and plain
objects. Use the dedicated nodes in place of the older `setWebAppStorage` and
`getWebAppStorage` External Calls. An ordinary editor graph run shares values
only within that run. If a host supplies its own `storedValueStore`, the host
decides how to separate and retain those values.

Rivet normally uses IndexedDB in the browser. History stays in the browser
profile and can be lost when someone clears site data, the browser evicts it,
or a private session ends. Signing out leaves saved browser data in place. Use
separate browser profiles on a shared computer and keep secrets out of Stored
Values. A conversation stored locally still sends earlier turns to the graph
when you ask a follow-up.

## Keeping Separate Chats per Page

**Put the optional `storageScope` query parameter on the web app URL inside
the iframe.** If two story pages load the same app URL, changing the parent
page alone leaves them using the same conversation wherever the browser shares
site storage.

### Set `storageScope` on an iframe

Copy the published app link from **Project settings → Web apps**. On the page
for story 42, use the story's stable ID as the scope.

```html
<iframe
  id="assistant"
  title="Story assistant"
  src="https://rivet.example.com/apps/chat-with-a-book?storageScope=story-42"
  width="100%"
  height="600"
></iframe>
```

On the page for story 73, use the same app with `?storageScope=story-73`.
You can publish the assistant once and embed it on every story page.

| App URL in the iframe | What the same reader sees |
| --- | --- |
| `/apps/chat-with-a-book` | The original shared history, including messages saved before you added scopes. |
| `/apps/chat-with-a-book?storageScope=` | The same original history. |
| `/apps/chat-with-a-book?storageScope=story-42` | A separate history for story 42. A new scope starts empty. |
| `/apps/chat-with-a-book?storageScope=story-73` | A separate history for story 73. Returning to story 42 restores its conversation. |

Each scope separates messages, drafts, pins, response inspection data, and
browser-backed Stored Values. Adding a scope leaves the original history
intact. It does not copy existing messages into each story. Remove the
parameter to return to the original history.

### Switch stories without reloading the parent page

If the host site changes stories in place, update the iframe's `src` when the
selected story changes. Run this example on the **host website**. Replace the
example URL and pass your own story ID from the site's navigation code.

```html
<iframe id="assistant" title="Story assistant" width="100%" height="600"></iframe>
<script>
  const assistant = document.getElementById('assistant');

  function showStory(storyId) {
    const url = new URL('https://rivet.example.com/apps/chat-with-a-book');
    url.searchParams.set('storageScope', storyId);
    if (assistant.src !== url.href) assistant.src = url.href;
  }

  showStory('story-42');
</script>
```

Call `showStory('story-73')` when the next story opens. Use a stable, nonempty
ID so a return visit selects the same history. `searchParams.set` encodes the
value and preserves other query parameters on the app URL. Pass the original
ID without encoding it first.

### How Rivet chooses the history

- Rivet uses the app's origin (scheme, host, and port), URL path, web app ID, and optional scope. A trailing slash makes no difference. Published and latest-draft paths have separate histories.
- Rivet reads the first `storageScope` value when the app loads. Values are case-sensitive after URL decoding. Other query parameters and URL fragments have no effect.
- Two tabs or frames with the same app and scope can see each other's Chat edits when they share browser storage. Use different scopes for independent conversations. Browser privacy settings can limit storage inside iframes.
- The same parameter also works when you open the app directly. A different device or browser profile has its own local history.

:::caution[Keep access and storage separate]
Anyone who can edit the URL can select another scope available in that browser
profile. Use a non-secret ID. The parameter grants no permissions and supplies
no workflow input. If your graph needs a book ID, [map it separately](#building-a-chat-app)
and verify access to that book in the service that provides it.
:::

**Test the integration** by sending a message and leaving a draft on story 42.
Switch to story 73 and confirm that neither appears. Send a different message,
then return to story 42 and reload. Check that its first conversation and draft
return. Open the original URL without `storageScope` to check that its earlier
history is still available.

## Request data from the parent website

Use **`callParent(method, params)`** when a Button or Chat workflow needs
information from the page that embeds the app. For example, a book assistant
can ask the reader's website for chapter 5 and use the returned text in a
prompt. The workflow waits for the reply.

Run the app in an iframe with WebSocket actions, as provided by Studio Server.
The editor preview, a direct visit to the app URL, and HTTP-only `serve-app`
sessions have no parent connection. `storageScope` is optional and independent
of the request.

### Configure the workflow

Rivet provides the function automatically. Add an
[External Call](../node-reference/external-call.mdx) node and set
**Function Name** to just `callParent`. Use the single **Arguments** input
for the following values, in order.

| Position | Argument | What to send |
| --- | --- | --- |
| 1 | `method` (required) | A nonempty string your website recognizes, such as `getData`. You choose the name. |
| 2 | `params` (optional) | One JSON value. Group multiple fields in an object. The website receives `null` if you omit it. |

1. Add an [Object](../node-reference/object.mdx) node. Set **JSON Template** to the following array.

   ```json
   ["getData", { "chapter": 5 }]
   ```

2. Connect **Object → Output** to **External Call → Arguments**. Rivet passes
   the two array items as separate arguments. A Text node containing the
   entire JSON example would send one string. For a method with no parameters,
   use `["getData"]` or connect a Text node containing just `getData`.
3. Connect **Result** to the next node. For the reply below, use
   [Extract Object Path](../node-reference/extract-object-path.mdx) with
   **Path** set to `$.text`. Connect **Match** to your prompt.

### Reply from the parent page

Rivet creates a new `MessageChannel` for each call. The iframe calls
`window.parent.postMessage({ method, params }, '*', [channel.port2])`
automatically. The parent receives the request in `event.data` and a reply
port in `event.ports[0]`. **Send the reply with `port.postMessage(value)`.**
Returning a value from the listener or posting a message to the iframe
window leaves the workflow waiting.

Put this script on the parent website after the [iframe](#set-storagescope-on-an-iframe)
with `id="assistant"`. Replace `https://rivet.example.com` with the exact origin
of your Rivet app, including the port if needed and omitting the path.

```js
const frame = document.getElementById('assistant');
window.addEventListener('message', (event) => {
  if (event.origin !== 'https://rivet.example.com' || event.source !== frame.contentWindow) return;
  const port = event.ports[0];
  if (!port || event.data?.method !== 'getData') return;

  const chapter = event.data.params?.chapter ?? 1;
  try {
    if (!Number.isSafeInteger(chapter) || chapter < 1) throw new Error('Invalid chapter');
    const text = 'Sample text for chapter ' + chapter + '.';
    port.postMessage({ text });
  } catch {
    port.postMessage({ error: 'Chapter unavailable' });
  } finally {
    port.close();
  }
});
```

Run the embedded app. The parent receives `{"method":"getData","params":{"chapter":5}}`.
**Result** receives `{"text":"Sample text for chapter 5."}`. To fetch real
data, make the listener `async` and replace the sample text assignment with
`const text = await readAuthorizedChapter(chapter);`. Implement that lookup
on your site using the signed-in reader and the current story.

:::warning
Rivet sends the method and parameters to **any embedding parent**. Web app
sign-in authenticates the visitor. It does not authenticate the embedding
website. Keep secrets out of requests and treat replies as untrusted input.
The host must check permissions before disclosing data. An origin check alone
cannot distinguish different apps served from the same origin.
:::

### Handle replies and failures

- The first JSON-compatible reply on each port becomes **Result**. Concurrent
  calls can finish in any order. Each has its own port, so you can omit request IDs.
- A reply such as `{"error":"Chapter unavailable"}` is still a **Result**.
  Check `$.error` in the workflow if your website uses that format.
- Enable **Use Error Output** to handle an invalid reply, a lost connection,
  or a timeout on **Error**. Rivet waits up to 30 seconds. A reconnect never
  repeats the parent call. The website may already have acted on it.
- Each action can have up to 16 calls in progress. Keep each request and reply
  under 512 KiB including the message wrapper. The server may have a smaller
  limit for replies.

## Previewing Locally

The live preview runs real graphs with your editor's providers, settings, data,
plugins, and project references. Open the target graph to inspect node outputs,
run history, errors, and timing. In the desktop app, **Run detached** opens a
separate preview window. Its Stored Values belong to the parent editor.

Switching to another graph and returning preserves the in-editor preview and
any active action. To cancel a single action, use **Abort** on a Button or
**Stop** in Chat. **Reset app** in the upper-left corner resets the form and
cancels actions while preserving Chat. Closing the project, deleting the web
app, or closing the editor window ends its preview session. Editing the layout
or mappings changes the project. Typing into the preview does not.

## Publishing on Rivet Studio Server

1. Save the project. In **Project settings → Web apps**, find your app and give it a unique URL name such as `chat-with-a-book`.
2. Check who can use it. If your server uses OAuth, set **Allowed emails** or select **Allow public access**. A public link lets anyone who has it run the app's graphs, including calls to paid services.
3. Click **Publish**. Open the published link in a separate browser profile to test it as a visitor. Use this link in an iframe.
4. After editing, save again. If the row shows **Unpublished changes**, test the latest saved version, then click **Update** to publish it. Use **Save access** to change access alone.

| Default URL | Which version runs |
| --- | --- |
| `/apps/chat-with-a-book` | The saved version you last published or updated. |
| `/apps-latest/chat-with-a-book` | The latest saved draft. Unsaved editor changes stay in the editor. |

The two links have separate browser histories. Under OAuth, public access
applies only to the published link. The latest draft still uses the saved
email list. See [publishing and access settings](../studio-server.mdx#publish-a-web-app)
for other access modes, dependency updates, and unpublishing.

### Long-running actions

Use **Graph Input** to receive form fields and Chat messages. A **User Input**
node waits for a separate interactive prompt. Hosted actions fail at that
node if there is no handler or connected debugger to answer it. If the
last debugger viewer leaves while a prompt is waiting, the action fails
instead of waiting indefinitely.

Add a [Report Progress](../node-reference/report-progress.mdx) node to show a
temporary message, percentage, or both on the Button or Chat that started the
run. An [External Call](../node-reference/external-call.mdx#web-app-status-messages)
named `setWebAppStatus` can also send a message. The desktop preview and
WebSocket hosts can show intermediate status. A single HTTP response arrives
when the action finishes.

With resumable WebSocket actions, leave the page open through a temporary
disconnection. Rivet can reconnect to the same run. Use **Stop** or **Abort**
before leaving if you want to cancel. Reloading, closing the page, or switching
the iframe to another story can detach the page while server work continues.
Restoring chat history does not resume an in-flight action after a reload.

If you cancel while disconnected, Rivet tries to stop the original run on
reconnect. Cancellation cannot undo a write or parent operation already in
progress. A parent request interrupted by a disconnect is never replayed.
If the connection drops before the browser confirms a Stored Value write,
the action can report a save failure after reconnecting. Check the saved
value before retrying an action that also updates an external system.

For concurrent actions on the same page, the later-started action wins for
each Stored Value it successfully writes. Other keys are preserved.

## Serving Locally

To try a saved project in a browser on your own machine, run the CLI from the
project directory. Omit the app name if the project has only one web app.

```bash
npx @valerypopoff/rivet2-cli serve-app my-project.rivet-project "Book assistant" --host 127.0.0.1
```

Open `http://127.0.0.1:3000/` or try `http://127.0.0.1:3000/?storageScope=story-42`.
Use `--dev` to pick up saved edits on each request or `--base-path` to serve
the app under a different path. See the [serve-app reference](../cli/serve-app.md)
for datasets, provider credentials, and authentication.

## Serving From a Wrapper

If your site already has a Node server, [`createRivetWebAppHandler`](../api-reference/node/createRivetWebAppHandler.mdx)
serves an app from a loaded project. The host chooses the app and route,
authenticates visitors, and supplies runtime options such as context, datasets,
and project references. For resumable actions, use the
[WebSocket gateway](../api-reference/node/createRivetWebAppWebSocketGateway.mdx).

The built-in page includes its own renderer and Markdown libraries. A host can
serve these as separate cacheable assets and control which image sources the
page can display. For custom routing, HTTP error handling, revision keys, and
host-managed persistence, see the [Node handler reference](../api-reference/node/createRivetWebAppHandler.mdx).

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The graph runs on the canvas but a Button or Chat fails | Check **Graph to run**, the input and output IDs, and every data key. Remove unfinished additional inputs. Check that the graph returns the selected output on the path it took. |
| The model sees the same question twice | Send prior `history` and append the new `question` once. |
| Two pages share a conversation | Inspect the loaded iframe's `src`. Give each page a different nonempty `storageScope` and change the iframe URL when navigating. |
| History looks empty after a change | Compare the app host, path, app ID, scope spelling, and browser profile. Try the old link before clearing any site data. A renamed app URL or a draft link selects different storage. |
| A browser storage warning appears | Copy any irreplaceable messages or drafts before reloading. Check available space and site storage permissions. If saved Chat cannot be read, Rivet leaves it untouched and keeps new chat changes in memory until reload. |
| An iframe asks visitors to sign in | Open the published link directly and check the app's access settings. Under OAuth, an empty private list denies access. Confirm the iframe uses the published URL. |
| `callParent` times out | Check the parent listener's origin, iframe and method checks. Send the reply on the [port supplied with that request](#reply-from-the-parent-page). |
| The app says it was updated | Copy any unsaved form values and choose **Reload** to load the current version. |
| A manually edited project fails to open | Use the reported app, component index, and field to repair the file. Rivet repairs missing or duplicate legacy component IDs automatically. |

## V1 Limitations

Buttons and Chat target graphs in the same project. Those graphs can use
[subgraphs](./subgraphs.md) for further work. The builder provides a single
page of built-in components. Custom JavaScript, raw HTML components, custom
asset pipelines, reusable UI components, and page navigation are outside the
builder. Put iframe navigation code on the embedding site.
