---
title: s7 write
description: Write one tag, more tags or a structure of a Siemens S7 PLC, and know if the PLC took the value.
---

Writes values to the PLC.

:::danger[A write acts at once]
A wrong address can start or stop a machine. Test on a simulator first. Limit in the PLC program what a value from outside can do.
:::

![The form of s7 write](../../../assets/shots/node-write.png)

## Three ways to say what to write

The node uses the first one that applies.

### 1. The tag is in the node

`msg.payload` is the value. This is the safest way: a message cannot change the target.

| Tag | `msg.payload` |
|---|---|
| `"Line1".setpoint` | `50` |
| `DB1.DBW10[3]:int` | `[1, 2, 3]` |
| `"Line1".motor` | `{ "speed": 12.5 }` |

Without code: connect an **inject** node. At `msg.payload`, select the type *number*, *boolean* or *string*, and write the value.

### 2. The payload is an object

With an empty tag and a payload with names and values, each property is a tag and its value. Arrays, a `Buffer`, a `Uint8Array` (and the other typed
arrays) and a `Date` are values, not a list of tags: see way 3.

```js
msg.payload = {
    '"Line1".setpoint': 50,
    'M20.0': true          // S7comm only
};
return msg;
```

### 3. The tag is in the topic

With an empty tag and a payload that is one value (a number, a text, true or false, an array, a `Buffer`, a typed array or a `Date`), `msg.topic` is the tag:

```js
msg.topic = 'MW10:int';
msg.payload = 123;
return msg;
```

:::caution
With ways 2 and 3, the message decides the address. Do not connect them to data from outside (HTTP, MQTT) without a check.
:::

## Output

The message continues only when **all** writes are good. `msg.payload` stays the same, and `msg.s7` has the result:

```json
{ "results": [ { "tag": "\"Line1\".setpoint" } ], "ms": 12.4 }
```

When one write is bad, there is **no output message**. A **catch** node gets the error, for example:

```text
write failed: DB99.DBW0: item return code 0x0a: object does not exist or length error
```

## Is it written, or not?

![What s7 write does with a value that does not fit, a lost answer and a refused tag](../../../assets/diagrams/write-result.svg)

- **More tags are not one transaction.** When the PLC refuses one tag, the others are written. Of a refused structure or a long array, a part can be written. The node does not put the old values back.
- **`not confirmed`**: the result is not known. The connection was lost, and the PLC can have the new value or the old one. The node does not send it again, because a
  repeated command can do damage. Read the tag, then decide.
- A large write, or one with names **and** addresses (S7CommPlus), can need more than one request. The PLC program can run between them.

To give more values that belong together, write the values first. Then write a bit that says "new data" with a second node, after the
first one was good.

## Values that you can write

| Tag | Accepted |
|---|---|
| BOOL | `true`, `false`, `1`, `0` |
| Integers | a number, a text with a number, `BigInt` |
| REAL, LREAL | a number |
| STRING, WSTRING, CHAR | a text. It must fit in the declared length |
| Date and time | a `Date` or an ISO 8601 text |
| TIME, S5TIME | a number in ms, or a text as `T#1m30s` |
| Arrays | an array with all the elements; `Buffer` for bytes |
| Structures | an object with all members or some members |

[Data types](/node-red-contrib-s7-rust/reference/data-types/) has all types and their limits. Take care with `LTIME` and `LTOD`: the unit is not the same in both protocols.

:::note[One bit with S7CommPlus]
S7CommPlus cannot write a bit by its address (`M20.1`). Write it with the name of the PLC tag.
:::
