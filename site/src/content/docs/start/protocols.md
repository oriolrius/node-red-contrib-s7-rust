---
title: Choose a protocol
description: S7CommPlus, S7comm or S7 partner. Which one to use with each Siemens CPU.
---

The endpoint has three protocols. The CPU and the data decide.

![Decision diagram: S7CommPlus for an S7-1200/1500, S7comm for the other CPUs, S7 partner for BSEND and USEND](../../../assets/diagrams/protocol-choice.svg)

| | S7CommPlus | S7comm | S7 partner |
|---|---|---|---|
| CPUs | S7-1200, S7-1500 | S7-200, 300, 400, 1200, 1500, LOGO! 8 | CPUs with S7 connections and BSEND or USEND |
| You use | names of the PLC, and I/Q/M/DB addresses | addresses, or names that you give in the endpoint | R_ID and bytes |
| Optimized DBs | yes | no | the PLC program copies the data |
| PUT/GET in the CPU | not necessary | necessary with an S7-1200/1500 | not necessary |
| Encryption | TLS 1.3 (optional) | none | none |
| Password | access level of the CPU | protection level of an S7-300/400 | none |
| Alarms | S7-1200/1500 | S7-300/400 | no |
| The PLC sends the changes | yes | S7-300/400 | the program sends |

## Recommended choice

- **S7-1200 or S7-1500**: S7CommPlus with TLS. You use the names of the project and the DBs stay optimized.
- **S7-300, S7-400, S7-200, LOGO! 8**: S7comm.
- **The PLC program must decide when data goes out**, or you need more than some hundred bytes from one moment: S7 partner.

Use S7comm with an S7-1200/1500 when a firewall or an old firmware does not accept S7CommPlus, or when you already have a list of absolute
addresses.

## What S7CommPlus does not do

- It has no S7 timers, counters or peripheral addresses (`T0`, `C0`, `PIW0`).
- It cannot write one bit by its address (`M20.1`). Use the name of the tag.
- Date and time values have other rules than S7comm. See [Data types](/node-red-contrib-s7-rust/reference/data-types/).

:::note
S7CommPlus is not published by Siemens. This package implements it from analysis of the protocol. See
[Compatibility](/node-red-contrib-s7-rust/help/compatibility/) for the CPUs that were tested.
:::

## How the parts work together

![Several nodes share one endpoint; the addon in the Node-RED process has the connections to the PLC](../../../assets/diagrams/architecture.svg)

All nodes with the same endpoint share its connection. The requests go one after the other in a separate thread, thus a slow PLC does not
stop Node-RED.

## Ask the PLC programmer

When another person has the PLC project, ask for these points before you start:

- the CPU: order number and firmware,
- the IP address, and if port 102 is open from the Node-RED host,
- S7-1200/1500: is TLS possible, is there an access level with a password, may PUT/GET be on?
- the names of the variables, or the DB numbers with the offsets and the types,
- which variables Node-RED may **write**. The best answer is a DB only for Node-RED, with limits in the program.

Next: prepare the PLC ([S7-1200/1500](/node-red-contrib-s7-rust/plc/s7-1200-1500/), [S7-300/400](/node-red-contrib-s7-rust/plc/s7-300-400/), [LOGO! and S7-200](/node-red-contrib-s7-rust/plc/logo-s7-200/)), then make
[the first flow](/node-red-contrib-s7-rust/start/quick-start/).
