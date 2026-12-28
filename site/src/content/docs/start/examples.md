---
title: Example flows
description: The eight example flows of the package, what each one needs and whether it writes to the PLC.
---

The examples are in the editor: **Menu → Import → Examples → node-red-contrib-s7-rust**.

:::danger[Change the addresses before you use a write]
The examples use the PLC address `192.168.0.1` and tags of a test project. The same address in your PLC can be another variable. Change
the endpoint and the tags, and use a simulator first.
:::

| Example | Protocol | It needs | Writes to the PLC |
|---|---|---|---|
| 01 - Read and write | S7comm | PUT/GET; a standard DB1 with 6 bytes; flags `M20.0`, `MW10`, `MD12` | when you select a write button |
| 02 - Watch with conditional rate | S7comm | PUT/GET; `M0.0`, `MW10`, `MD12`, a standard DB1 | no |
| 03 - S7CommPlus symbolic access | S7CommPlus | your own symbols: use `browse` to find them | no |
| 04 - PLC diagnostics | S7comm | nothing in the program. `diagBuffer` needs an S7-300/400 | no |
| 05 - S7CommPlus alarms | S7CommPlus, TLS | alarms in the program (Program_Alarm) | when you select the button "acknowledge all" |
| 06 - BSEND and BRCV | S7 partner | an [S7 connection](/node-red-contrib-s7-rust/plc/s7-connection/) and the instructions in the program | when you select the send button |
| 07 - USEND and URCV | S7 partner | the same connection; a `URCV` with an area of the same length | when you select the send button |
| 08 - S7comm tag names | S7comm | the DB of the example, or your own source in the endpoint | when you select the write button |

An endpoint of an example connects as soon as you deploy it. Disable the flow, or set the correct address first.
