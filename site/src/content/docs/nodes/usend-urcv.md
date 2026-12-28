---
title: s7 usend and s7 urcv
description: Exchange short data without acknowledgement with USEND and URCV of a Siemens S7 PLC.
---

For short data that comes again: the last value is important, not each value. There is **no confirmation**. When each block is important, use
[s7 bsend and s7 brcv](/node-red-contrib-s7-rust/nodes/bsend-brcv/).

You need an [S7 connection](/node-red-contrib-s7-rust/plc/s7-connection/) and an endpoint with the protocol **S7 partner**. The same endpoint works for BSEND and USEND.

| Node | Direction | Instruction in the PLC |
|---|---|---|
| s7 urcv | PLC → Node-RED | `USEND` |
| s7 usend | Node-RED → PLC | `URCV` |

## Receive: s7 urcv

**R_ID**: only data with this number, in decimal. Empty: all.

| Property | Content |
|---|---|
| `msg.payload` | a `Buffer` for one area (`SD_1`); an array of Buffers for two to four areas |
| `msg.areas` | always an array of `{type, data}`. `type` is the S7 transport size: 3 bit, 4 byte/word/dword, 5 integer, 7 real, 9 octet string |
| `msg.rid`, `msg.topic` | the R_ID, as a number and as a text |
| `msg.ts` | the time when Node-RED got it |

More than 1000 messages that wait for a node are lost. Data that comes before a urcv node is ready goes to the first urcv node (at most 100 messages).

## Send: s7 usend

| `msg.payload` | Goes to |
|---|---|
| a `Buffer`, a text, or an array of bytes | `RD_1` |
| an array of one to four of them | `RD_1` to `RD_4` |

```js
delete msg.rid;                                  // use the R_ID of the node
msg.payload = [Buffer.alloc(100), Buffer.from([0, 7])];
return msg;
```

:::danger[`msg.rid` always wins]
As with s7 bsend, `msg.rid` replaces the **R_ID** field. Delete it when the message comes from a receive node.
:::

### The PLC drops the data without a message

The message continues when the data is **sent**. That does not prove that the PLC took it. The `URCV` takes it only when:

- `EN_R` is `TRUE`,
- the R_ID is the same,
- the number of areas is the same,
- **each area has exactly the length of its `RD_i`** (S7-1500). For `Array[0..99] of Byte`, send 100 bytes.

Look at `NDR` in the PLC, or count the received data there and read the counter.

### Maximum length

All areas must fit in one PDU. The limit is `PDU − 24 − 4 × areas` bytes, minus one byte for each area with an odd length that is not the last one. The PDU is
in the status of the node: with `PDU 960`, one area can have 932 bytes. An S7-300 often has `PDU 240`: 212 bytes.
