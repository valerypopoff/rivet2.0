---
title: Create a plugin
sidebar_label: Create a plugin
---

Build a plugin when you want a reusable node type across projects. For one
project, try a [Code node](../../node-reference/code-new.mdx) or a [library node](../adding-connecting-nodes.md#reusing-nodes-with-the-node-library)
first.

## Package a node

Create a folder containing the following two files. The example adds a
**Greeting** node with one editable message and a string output.

**package.json**

```json
{
  "name": "rivet-greeting-example",
  "version": "1.0.0",
  "type": "module",
  "main": "index.js"
}
```

**index.js**

```js
export default function greetingPlugin(rivet) {
  const greeting = rivet.pluginNodeDefinition({
    create() {
      return {
        id: rivet.newId(),
        type: 'exampleGreeting',
        title: 'Greeting',
        data: { message: 'Hello!' },
        visualData: { x: 0, y: 0, width: 240 }
      };
    },
    getUIData() {
      return {
        contextMenuTitle: 'Greeting',
        group: 'Examples',
        infoBoxTitle: 'Greeting',
        infoBoxBody: 'Returns the configured message.'
      };
    },
    getInputDefinitions() { return []; },
    getOutputDefinitions() {
      return [{ id: 'text', title: 'Text', dataType: 'string' }];
    },
    getEditors() {
      return [{ type: 'string', dataKey: 'message', label: 'Message' }];
    },
    getBody(data) { return data.message; },
    async process(data) {
      return { text: { type: 'string', value: data.message } };
    }
  }, 'Greeting');

  return {
    id: 'greeting-example',
    name: 'Greeting example',
    register(registerNode) { registerNode(greeting); }
  };
}
```

The default export receives the host's Rivet library. Bundle any runtime
dependencies into the single ESM file named by `main`. Rivet loads that file
from a data URL, so relative imports won't resolve. For TypeScript, use
type-only imports from `@valerypopoff/rivet2-core`. Keep top-level code and
editor definitions compatible with the browser.

## Test in the editor

For a published plugin, [install the package](../plugins.md#install-a-plugin)
in the Studio Server editor or desktop app.

To test this example from local files, use the desktop app. Open **Rivet
settings → Plugins**, choose **Add** beside **NPM Plugin** and leave the dialog open.

1. In the plugin directory shown in the dialog, create
   `rivet-greeting-example-latest/package/` and copy both files into it.
2. Run `git init` inside that **package** folder. Rivet can check npm for
   updates but skips reinstallation when it finds a Git checkout there.
   Ordinary installs can be replaced during an update.
3. Enter `rivet-greeting-example` in **Package Name**, leave **Version**
   blank for `latest` and select **Add**.

Add **Greeting**, change **Message** and run the graph. Check that **Text**
matches what you entered. Save and reopen the project to verify that the node
and its settings survive a reload.

## Configuration

Keep the plugin ID, node type and port IDs stable across releases so saved
graphs can still resolve them. Use `configSpec` for plugin settings and
`context.getPluginConfig(key)` inside `process` to read them. Use a secret
field for credentials. See the [plugin definitions](https://github.com/valerypopoff/rivet2.0/blob/main/packages/core/src/model/RivetPlugin.ts)
for the available options.
