---
title: s7 watch
description: Get a message when a PLC value changes. Cyclic reads or a PLC subscription, output and limits.
---

Sends a message when a value changes. The node has no input: it starts at deploy.

![The form of s7 watch](../../../assets/shots/node-watch.png)

## Fields

| Field | Default | Description |
|---|---|---|
| PLC | | The [endpoint](/node-red-contrib-s7-rust/nodes/endpoint/): S7CommPlus or S7comm |
| Tags | | One [address or name](/node-red-contrib-s7-rust/reference/addresses/) in each line |
| Mode | read cyclically | Who starts: Node-RED or the PLC. See below |
| Interval (ms) | 1000 | Time between two reads, or the cycle of the subscription. A value below 10 becomes 1000 |
| Fast while | | A tag, and an interval (100 ms). While the tag is true or not zero, the node uses this interval. One simple variable, not a structure. An interval of 1 to 9 becomes 1000, and 0 becomes 100 |
| Send only values that changed | on | Off: a message after each read |
| Output | one message per tag | One message for each tag, or one message with all tags |
| Topic | name of the node, or `s7` | Topic of the message with all tags |

*Fast while* and *Send only values that changed* are for the mode *read cyclically*.

## The two modes

![Cyclic reads: Node-RED asks each interval. Subscription: the PLC sends the values](../../../assets/diagrams/watch-modes.svg)

| | Read cyclically | PLC subscription |
|---|---|---|
| CPUs | all | S7-1200/1500 with S7CommPlus; S7-300/400 with S7comm |
| Network traffic | one or more requests for each interval | only the changes (S7CommPlus), or all values each period (S7-300/400) |
| Shortest interval | 10 ms, but not less than the time of one read | S7CommPlus: 100 ms is a good minimum. S7-300/400: 100 ms |
| Uses in the PLC | nothing more | one subscription (S7CommPlus), or one more connection and one or more cyclic jobs (S7-300/400) |
| A bad connection gives `bad` values | yes | S7-300/400: yes. S7CommPlus: **no** |

Start with *read cyclically*. Change to *PLC subscription* for many tags that change seldom, or to decrease the load of the network.

:::caution[Versions up to 1.9.0: use *read cyclically* with S7CommPlus]
The subscription of S7CommPlus stops without an error after about 256 notifications. A tag that changes each second stops after about 4 minutes. The
correction is in the version after 1.9.0. See the
[changelog](https://github.com/oriolrius/node-red-contrib-s7-rust/blob/main/CHANGELOG.md).
:::

### Rules of the subscription

- After the start, each tag comes one time. Then the node sends only the changes: an S7-1200/1500 sends
  only these, and an S7-300/400 sends all values each period and the node compares them. The first values can come in more than one message: a flow that
  needs all tags must wait until each tag is there.
- **S7-300/400**: the CPU knows the periods 100 to 900 ms, 1 to 9 s and 10 to 90 s. Another interval becomes the next shorter one: 1500 ms becomes
  1 s. Below 100 ms it is 100 ms, and above 90 s it is 90 s.
- **The PLC refuses the subscription** (no free resources, another CPU family): the node writes a warning and reads cyclically until the next deploy. The same
  occurs with an S7-300/400 when the extra connection fails three times in sequence. It then uses the saved values of *Fast while* and *Send only values that changed*, although the form hides them.

## Output

### One message per tag

```json
{ "topic": "\"Line1\".speed", "payload": 12.5, "quality": "good", "ts": "2026-12-28T10:18:55.120Z" }
```

A bad tag has `payload: null`, `quality: "bad"` and the text in `msg.error`.

### One message with all tags

```json
{
  "topic": "line1",
  "payload": { "\"Line1\".speed": 12.5, "\"Line1\".state": 3 },
  "changed": ["\"Line1\".speed"],
  "quality": { "\"Line1\".speed": "good", "\"Line1\".state": "good" },
  "s7": { "values": [ { "tag": "\"Line1\".speed", "value": 12.5, "quality": "good" } ], "ms": 2.2 },
  "ts": "2026-12-28T10:18:55.120Z"
}
```

- `payload` and `quality` have the last known value of each tag that came until now. The values stay there when the connection is lost.
- `changed` and `s7.values` have only the tags of this message. Without *Send only values that changed*, these are all tags, also those with the same value. The error texts are in `s7.values`. There is no `msg.error`.
- `ts` is the time after the read. With a subscription, it is the time from the PLC when the PLC sends it.

## Is the value still current?

No message means "no change". It can also mean "no connection". When a flow must know the difference:

- Use a **status** node on the watch, or [s7 info](/node-red-contrib-s7-rust/nodes/info/) → `status` with an inject node.
- With S7CommPlus and a subscription, the node does **not** send `bad` when the connection is lost. The last value stays in your flow.
- For important values, let the PLC program count each second, and watch the counter. If it stops, the data is old.

See [Handle errors](/node-red-contrib-s7-rust/guides/errors/#know-that-the-data-is-old).

## Structures

The name of a structure or a DB gives one object. When one member changes, the node sends the complete object. See
[Structures and whole DBs](/node-red-contrib-s7-rust/guides/structures/).
