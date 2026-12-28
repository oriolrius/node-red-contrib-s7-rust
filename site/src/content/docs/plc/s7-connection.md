---
title: S7 connection for BSEND and USEND
description: Make an S7 connection to an unspecified partner in TIA Portal, and set the TSAPs in the endpoint.
---

`BSEND`, `BRCV`, `USEND` and `URCV` need an S7 connection in the PLC project. Node-RED is the **partner** of this connection and opens it.

![Node-RED opens the connection with the partner TSAP and the PLC TSAP; then BSEND and USEND go in both directions](../../../assets/diagrams/s7-connection.svg)

## In TIA Portal

1. Open **Devices & networks**, select **Connections**, then **S7 connection**.
2. On the CPU, select **Add new connection** → **Unspecified**.
3. In the properties of the connection, **General**: write the address of Node-RED as the partner address. It must be the address that the PLC
   sees (with NAT or Docker, usually the address of the host).
4. In **Special connection properties**, clear **Active connection establishment**. Node-RED opens the connection.
5. In **Address details**, clear **SIMATIC-ACC**, to get TSAPs with numbers. Write down both TSAPs.
6. Write down the **local ID** of the connection (for example `16#100`). The instructions use it at `ID`.
7. Compile and download the **hardware** configuration: the connection is part of it.

## In the endpoint

| Field | Value | Example |
|---|---|---|
| Protocol | S7 partner | |
| Host | the PLC | `192.168.0.1` |
| TSAP local | the TSAP of the **partner** | `03.00` |
| TSAP remote | the TSAP of the **PLC** | `10.01` |

You can write `03.00`, `0300` or `0x0300`.

## The two numbers that you must not mix

| Number | What it identifies | Where |
|---|---|---|
| Connection ID | the S7 connection in the PLC | `ID` of the instruction. Node-RED does not use it |
| R_ID | one pair of a sender and a receiver on that connection | `R_ID` of the instruction, and **R_ID** in the node |

The R_ID must be the same on both sides. One connection can have many R_IDs.

:::tip
TIA Portal shows the R_ID in hexadecimal (`DW#16#10`). The node uses decimal (`16`).
:::

Next: [s7 bsend and s7 brcv](/node-red-contrib-s7-rust/nodes/bsend-brcv/), [s7 usend and s7 urcv](/node-red-contrib-s7-rust/nodes/usend-urcv/).
