---
title: s7 bsend and s7 brcv
description: Exchange data blocks up to 65534 bytes with BSEND and BRCV of a Siemens S7 PLC.
---

The PLC program decides when the data goes out, and all bytes of a block belong together. The PLC confirms each block.

You need an [S7 connection](/node-red-contrib-s7-rust/plc/s7-connection/) in the PLC project and an endpoint with the protocol **S7 partner**.

![A flow with the four partner nodes](../../../assets/shots/flow-partner.png)

| Node | Direction | Instruction in the PLC |
|---|---|---|
| s7 brcv | PLC → Node-RED | `BSEND` |
| s7 bsend | Node-RED → PLC | `BRCV` |

## Receive a block: s7 brcv

**R_ID**: only blocks with this number, in decimal. Empty: all blocks.

```js
// msg.payload: Buffer, msg.rid: 1, msg.topic: "1", msg.ts: time
const b = msg.payload;
msg.payload = {
    order: b.readInt32BE(0),        // DInt
    weight: b.readFloatBE(4),       // Real
    ready: (b[8] & 0x01) !== 0      // Bool, bit 0
};
return msg;
```

The bytes are the memory of the send area of the PLC: big endian, with the offsets of a **standard** (not optimized) structure.

- The PLC can send only while Node-RED is connected. If not, `BSEND` ends with `ERROR` and a `STATUS`: handle it in the program.
- Each brcv node of the endpoint gets each block that agrees with its R_ID.

## Send a block: s7 bsend

`msg.payload` is a `Buffer`, an array of bytes (0 to 255), or a text (sent as UTF-8). Length: 1 to 65534 bytes, and not more than the area of the `BRCV`.

```js
const b = Buffer.alloc(8);
b.writeInt32BE(1234, 0);
b.writeFloatBE(12.5, 4);
msg.payload = b;
delete msg.rid;          // use the R_ID of the node
return msg;
```

The message continues when the PLC confirmed all parts of the block. `msg.s7` is `{ "rid": 2, "bytes": 8, "ms": 69.4 }`.

In the PLC, `BRCV` must run with `EN_R = TRUE` and the same R_ID. If not, the PLC refuses the block, and a **catch** node gets the error.

:::danger[`msg.rid` always wins]
When the message has `msg.rid`, the node uses it and not the **R_ID** field. A message from s7 brcv has `msg.rid`: if you connect it to s7 bsend, the
answer goes to that R_ID. Delete `msg.rid` before the send node.
:::

## In the PLC program

```text
"BSEND_DB"(REQ  := #send,
           R_ID := DW#16#1,
           ID   := W#16#100,
           SD_1 := "SendData".buffer,
           LEN  := #length);

"BRCV_DB"(EN_R := TRUE,
          R_ID := DW#16#2,
          ID   := W#16#100,
          RD_1 := "RecvData".buffer,
          LEN  := #received);
```

`BSEND` starts at a rising edge of `REQ`. Look at `DONE`, `ERROR` and `STATUS`. For `BRCV`, `NDR` is true for one call when a new block is there.
