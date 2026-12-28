---
title: Handle errors
description: Build Node-RED flows that notice a lost PLC connection, a bad tag or a write that is not confirmed.
---

A flow that works on your desk also needs an answer to three questions: is the tag good, is the PLC there, and is the value current?

## Where an error appears

| Situation | s7 read | s7 write | s7 watch |
|---|---|---|---|
| One tag is bad | the message continues with `null` and `msg.s7.errors` | no message; **catch** node | a message with `quality: "bad"` |
| No connection, time-out | no message; **catch** node | no message; **catch** node | see below |
| Wrong address in the node | as a bad tag | **catch** node | a warning at deploy, and `bad` |

s7 info, s7 bsend and s7 usend: an error always goes to the **catch** node.

## Do not use a bad value

After each s7 read, a function node can stop bad messages:

```js
const errors = msg.s7.errors;
if (errors) {
    node.status({ fill: 'red', shape: 'ring', text: Object.keys(errors).join(', ') });
    return null;
}
node.status({});
return msg;
```

:::danger
Do not calculate with a `null`. In JavaScript, `null + 5` is `5` and `null < 10` is `true`: a bad tag looks as the value 0.
:::

## Know that the PLC is not there

Add a **status** node for one S7 node. It sends a message at each change of the connection:

```js
// after the status node
msg.payload = msg.status.fill === 'green';
return msg;
```

Or ask regularly: inject (each 10 s) → s7 info `status` → switch on `msg.payload.state`.

## Know that the data is old

No message from a watch can mean that nothing changed, or that no data comes. In the PLC program, increase a counter each second and watch it. Then use a **trigger** node:

1. Connect the counter to a trigger node.
2. Set it to send nothing, wait 5 seconds, then send `stale`.
3. Turn on **extend delay if new message arrives**.

The trigger node sends `stale` only when the counter stops. This finds a lost connection, a CPU in STOP and a blocked flow.

## A write that is not confirmed

The error text has `not confirmed (the PLC can have done it; not sent again)`. The node sent the write, and the connection was lost before the answer. The PLC can have
the new value or the old one.

- **A setpoint**: read the tag. When it has the old value, write again.
- **A command** ("start", "add one"): never repeat it blindly. Give each command a number. The PLC program does the command only when the number is new, and copies it to a
  second tag. Read this second tag to know what the PLC did.

```js
// catch node -> function
if (msg.error.message.includes('not confirmed')) {
    return [null, msg];     // output 2: read the tag and decide
}
return [msg, null];         // output 1: the PLC refused it, or it was not sent
```

## Errors of the PLC and of the connection

The node repeats a read when the connection fails, not when the PLC refuses it: a second try gives the same answer. The exact texts are in
[Error messages](/node-red-contrib-s7-rust/reference/error-messages/).
