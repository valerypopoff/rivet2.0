---
title: Embed a web app in an iframe
sidebar_label: Embed and call the parent
description: Sign visitors in to a private iframe, separate conversations with storageScope and use callParent to exchange data with the parent website.
---

[Publish the app on Studio Server](./rivet-web-apps.md#publishing-on-rivet-studio-server)
and copy its link from the server project's **Web apps** tab. The parent website
controls the iframe URL. Choose a separate history per page with `storageScope`
or [ask the parent for data](#request-data-from-the-parent-website) with `callParent`.
The two features work independently.

## Sign in to a private app

Choose **OAuth** in **Settings → Web apps → Auth**. Keep **Allow public access**
off and [list the allowed email addresses](./rivet-web-apps.md#choose-who-can-open-the-app).
Use the published URL as the iframe's `src`. The parent page needs no login
script, credentials or message listener.

1. Serve the website and Rivet over HTTPS. Allow popups for the website.
2. Select **Sign in** inside the iframe. Complete OAuth in the window that opens.
3. The iframe loads the app with its original URL parameters. If the provider
   disconnects the window, return to the iframe and select **Finish sign-in**
   within two minutes. If you selected **Finish sign-in** too early, complete
   the provider's steps and select it again. Use **Start over** if you closed
   the window before completing those steps.

If you use a sandbox, the iframe needs scripts, its own origin and permission
to open an unsandboxed sign-in window. For a trusted cross-site Rivet host,
the following example also permits forms.

```html
<iframe
  title="Private assistant"
  src="https://rivet.example.com/apps/assistant"
  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
  width="100%"
  height="600"
></iframe>
```

On a different site, Rivet uses a browser cookie partitioned by the embedding
site. A direct visit to Rivet and an embed on another site have separate
sessions. Signing out of the iframe signs you out of Rivet web apps in that
partition. If your browser blocks even partitioned cookies, use **Open in new
tab** to run the app directly. If you see **Web app access denied**, choose
another account or ask the app owner to check **Allowed emails**.

## Set `storageScope` on an iframe

Changing only the parent page URL can leave the same chat visible on every
page. Put the optional scope on the **iframe's URL**. Use a stable, non-secret
identifier for each page.

```html
<iframe
  id="assistant"
  title="Story assistant"
  src="https://rivet.example.com/apps/chat-with-a-book?storageScope=story-42"
  width="100%"
  height="600"
></iframe>
```

| App URL in the iframe | What the same reader sees |
| --- | --- |
| `/apps/chat-with-a-book` | The original shared history, including messages saved before you added scopes. |
| `/apps/chat-with-a-book?storageScope=` | The same original history. |
| `/apps/chat-with-a-book?storageScope=story-42` | A separate history for story 42. A new scope starts empty. |
| `/apps/chat-with-a-book?storageScope=story-73` | A separate history for story 73. Returning to story 42 restores its conversation. |

Each scope separates messages, drafts, pins, response details and browser-backed
Stored Values. Removing the parameter restores the original history. A new
scope starts empty.

## Switch stories without reloading the parent page

Update the iframe's `src` when the story changes. This example goes on the
host website. Replace the app URL with yours.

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
no workflow input. If your graph needs a book ID, [map it separately](./rivet-web-apps.md#building-a-chat-app)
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
