---
title: Migrate from another S7 package
description: Move flows from @oriolrius/node-red-contrib-s7 or node-red-contrib-s7 to node-red-contrib-s7-rust.
---

The node types have other names, thus the old and the new package can be installed together. You can move one flow at a time.

## From @oriolrius/node-red-contrib-s7

| Old | New |
|---|---|
| s7 endpoint | s7 endpoint (S7comm) |
| Variable table of the endpoint | **Tag names** of the endpoint: `name = address` in each line |
| s7 in, *Single variable* | s7 watch with one tag |
| s7 in, *All variables, one per message* | s7 watch, output *one message per tag* |
| s7 in, *All variables* | s7 watch, output *one message with all tags* |
| *Emit only when value changes (diff)* | *Send only values that changed* (on by default) |
| s7 out | s7 write |
| s7 control, `cycletime` | the interval of the watch, or *Fast while* |
| s7 control, `trigger` | s7 read with an inject node |
| s7 control, `setvartable` | `msg.tags` of s7 read |
| s7 control, certificate and diagnostics | [s7 info](/node-red-contrib-s7-rust/nodes/info/) |
| s7 control, block upload and download | not available |

The original `node-red-contrib-s7` has the same main nodes and the same type of variable table.

## Step by step

1. Install this package. Do not remove the old one.
2. Make a new endpoint with the protocol S7comm. Copy the address, the rack and the slot.
3. Move the variable table to **Tag names**. Change each row to `name = address`:

   ```text
   Speed = DB1,REAL4
   Running = DB1,X0.1
   Batch = DB2,S10.20
   ```

   The addresses of nodes7 work without a change.
4. Replace s7 in with s7 watch, and use the same names as tags.
5. Compare the values of both flows for some time. Only then replace s7 out with s7 write.
6. Remove the old nodes, then the old package.

## What is different

| | Old packages | This package |
|---|---|---|
| Address `DB1,INT0.5` | 5 integers | the same |
| Text with `S`, for example `DB2,S10.20` | text with 20 characters | the same |
| A bad variable | can stop the group, or give `BAD 255` | gives `null` and an error for that tag |
| First cycle | all values | all values |
| Date and time (`DT`) | JavaScript `Date` | ISO 8601 text |
| Write: message | `{variable, payload}` | the tag in the node, `msg.topic`, or `payload: {tag: value}` |
| Write: check | reads the value again, and writes again if it is different | one write. The PLC confirms it, and the message continues |
| Platforms | all that Node.js supports | Linux x64 only |

A flow that uses the result of the old s7 out (`payload.bingo`, `payload.wrongValues`) must change: put an s7 read after the s7 write when you want to compare the value.

Date and time: `new Date(msg.payload)` gives the `Date`.

## Move to S7CommPlus later

With an S7-1200/1500, you can go one step further: a second endpoint with S7CommPlus, and the names of the PLC in place of addresses. The DBs can then have *Optimized block access*, and
PUT/GET can be turned off.
