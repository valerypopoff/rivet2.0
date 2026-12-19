---
title: Data types
---

A port's type tells you what shape of data a node expects or produces.
Read the port labels and check a real output before choosing a conversion.

## Types

| Value | Example | Typical use |
| --- | --- | --- |
| `string` | `"42"` | Prompt or text |
| `number` | `42` | Arithmetic, limits and comparisons |
| `boolean` | `false` | Decide which branch runs |
| `object` | `{"name":"Ada"}` | Keep related fields together |
| `string[]` | `["red","blue"]` | Ordered list of strings |
| `chat-message` | A message with a role and content | Preserve user and assistant turns |
| `image`, `audio`, `binary` | File content | Pass media or bytes to a compatible node |
| `vector` | An embedding | Compare items by similarity |

An array is one value until you choose a [many-item run mode](./splitting.md)
or extract an item. A JSON string is still text. Parse it before reading
its fields. A file path is also text. Use a file-reading node when the
next step expects content.

## Preserve a value's type

Say an order has a numeric `total` of `42`. In a Text node,
`Total: {{order.total}}` produces text. In an [Object](../node-reference/object.mdx)
JSON template, `{"amount": {{order.total}}}` keeps the number.
Use [Extract Object Path](../node-reference/extract-object-path.mdx) to pass
just the selected value. See [Variables](./variables.md) for more examples.

## Empty and skipped values

A port typed `any` can carry different types, including `null` and explicit
`undefined`. These can be real outputs of a completed node. **Not Ran** means
the branch was excluded. See [Control flow](./control-flow.md) to handle
the difference.

For custom nodes and integrations, the [DataValue reference](../api-reference/core/DataValue.mdx)
describes how the runtime represents typed values.
