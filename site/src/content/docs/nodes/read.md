---
title: s7 read
description: Read tags of a Siemens S7 PLC when a message arrives. Fields, input, output and examples.
---

Reads tags one time for each message. To get the changes without a message, use [s7 watch](/node-red-contrib-s7-rust/nodes/watch/).

![The form of s7 read](../../../assets/shots/node-read.png)

## Fields

| Field | Default | Description |
|---|---|---|
| PLC | | The [endpoint](/node-red-contrib-s7-rust/nodes/endpoint/) |
| Tags | | One [address or name](/node-red-contrib-s7-rust/reference/addresses/) in each line. A line that starts with `#` or `//` is a comment |
| Output | value (1 tag) or object | See below |

## Input

A message with any content starts the read. When **Tags** is empty, the tags come from the message. The node uses the first of these that exists:

1. `msg.tags`, an array
2. `msg.payload`, an array
3. `msg.topic`, a text with one tag

```js
msg.tags = ['"Line1".speed', '"Line1".state'];
return msg;
```

Tags in the node always win: `msg.tags` does not replace them.

## Output

| Output | `msg.payload` with one tag | `msg.payload` with more tags |
|---|---|---|
| value (1 tag) or object | the value | `{tag: value}` |
| object {tag: value} | `{tag: value}` | `{tag: value}` |
| array of values | `[value]` | `[value, value]`, in the sequence of the tags |

`msg.s7` has the details:

```json
{
  "values": [
    { "tag": "DB1.DBW2:int", "value": -42, "quality": "good" },
    { "tag": "DB99.DBW0", "value": null, "quality": "bad",
      "error": "item return code 0x0a: object does not exist or length error" }
  ],
  "errors": { "DB99.DBW0": "item return code 0x0a: object does not exist or length error" },
  "ms": 3.1
}
```

`errors` exists only when a tag is bad. The other properties of the message stay the same, with one exception: with one tag and the output *value*, an
empty `msg.topic` gets the tag. When an s7 write without a tag comes after it, it writes a single value or an array to that tag.

:::caution[A structure: write the tag in s7 write]
When s7 write has no tag and the payload is an object, the node uses the **names in the object** as tags, not `msg.topic`. A structure `{ speed: 12 }` thus
writes to the tag `speed`, which can be another variable. To write a structure, put its tag in the **Tag** field of s7 write.
:::

### Use a value from the object

The name of a property is the complete tag, with its quotation marks. Use square brackets:

```js
const temp = msg.payload['"TestOpt".rTemp'];
const level = msg.payload['DB1.DBW2:int'];
```

In a **change** or **switch** node, write the same: `payload["DB1.DBW2:int"]`. For short names, read the structure: the tag `"TestOpt"` gives
`msg.payload.rTemp`.

## When a tag is bad

A bad tag does not stop the other tags:

- its value is `null`,
- the text is in `msg.s7.errors`,
- the node writes a warning in the debug panel,
- the message **continues**.

`null` is thus not a value of the PLC. Before you use the values, look at `msg.s7.errors`:

```js
if (msg.s7.errors) {
    node.warn(msg.s7.errors);
    return null;            // do not use this message
}
return msg;
```

When the complete request fails (no connection, time-out), there is no output message. A **catch** node gets the error.

## Good to know

- The node puts many tags in few requests. One node with 50 tags is much faster than 50 nodes with one tag.
- The values of more than one request can come from different PLC cycles. See
  [Consistent data](/node-red-contrib-s7-rust/guides/structures/#consistent-data).
- The name of a structure or a DB gives an object: see [Structures and whole DBs](/node-red-contrib-s7-rust/guides/structures/).
