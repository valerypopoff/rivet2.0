---
title: Variables
---

In a field that supports interpolation, write `{{name}}` to insert a value.
Rivet creates an input for the name so you can supply it from another node.

## Interpolation and input ports

Enter this template in a [Text](../node-reference/text.mdx) node.

```text
Hello {{name}}! Your order is {{order.id}}.
```

Connect `Ada` to **name** and the object `{"id":42}` to **order**.
Run the graph to get `Hello Ada! Your order is 42.` Reusing `{{order.id}}` or
adding `{{order.total}}` still gives you one **order** port.

## Select a field with JSONPath

| Expression | Selects |
| --- | --- |
| `{{customer.name}}` | The customer's name |
| `{{order.items[0].price}}` | The first item's price |
| `{{order["delivery.address"].city}}` | A property whose literal name contains a dot, then its city |
| `{{order.items[*].name}}` | Every item's name |
| `{{orders[?(@.paid)].id}}` | IDs from orders matching the filter |
| `{{order..price}}` | Prices found recursively beneath the order |

Indexes start at zero. A query with no matches yields a missing value,
one match yields that value, and several matches yield an array. Use
[Extract Object Path](../node-reference/extract-object-path.mdx) to test a path.
Inside a filter, `@` refers to the item being tested.

## Runtime variables

These names read from the current run without adding ports.

| Root | Source | Example |
| --- | --- | --- |
| `@graphInputs` | Values resolved by Graph Input nodes in this execution | `{{@graphInputs.order.id}}` |
| `@context` | Context values supplied by the execution caller | `{{@context.session.user.name}}` |
| `@globals` | The run's global-value store | `{{@globals.environment}}` |

A graph input becomes available when its Graph Input node resolves, including
any default. Context comes from the caller. It doesn't automatically include
environment variables.

### Globals and execution order

Reading `{{@globals.status}}` reads the value at the moment the node starts.
It cannot make [Set Global](../node-reference/set-global.mdx) run first.
Add a wire dependency if order matters. If the value is already available
upstream, connecting it directly is usually simpler.

## Text formatting

Formatters run from left to right. Separate numeric arguments with a space.

```text
Hello {{customer.name | trim | uppercase}}!
{{article.summary | truncate 120}}
```

| Formatter | Effect and default argument |
| --- | --- |
| `uppercase`, `lowercase` | Change letter case |
| `trim` | Remove surrounding whitespace |
| `indent 4` | Prefix each line with spaces, default 0 |
| `dedent` | Remove common indentation |
| `quote 1` | Prefix each line with Markdown quote markers, default 1 |
| `list 1` | Format lines as Markdown bullets, default nesting level 1 |
| `sort` | Sort newline-separated lines lexicographically |
| `truncate 50` | Keep this many characters, adding `...` if shortened, default 50 |
| `wrap 80` | Wrap words to a target line width, default 80 |

## Text versus typed values

- **Text and prompts** turn values into text. A missing or undefined value becomes an empty string.
- **Object** preserves a value's JSON type when the token is unquoted, as in `{"price": {{item.price}}}`. A token inside a string inserts escaped text.
- **Expression and Code** use JavaScript values. For example, `{{item.price}} * 2` multiplies the number. Handle missing values explicitly.

## Literal braces and troubleshooting

Write `{{{name}}}` to output literal `{{name}}` without creating an input.
If a value is missing, check spelling and case, connect the full object to
the base port and test the path on a real example. A dot inside a property
name needs brackets and quotes.

[Practice with the variables tutorial](../tutorial/variables.md).
