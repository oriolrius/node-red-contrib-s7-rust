---
title: LOGO! 8 and S7-200
description: Connect Node-RED to a LOGO! 8 or an S7-200 with S7comm, TSAPs and V memory.
---

Use the protocol **S7comm**.

## LOGO! 8

1. In LOGO!Soft Comfort, open **Tools → Ethernet Connections**.
2. Add an **S7 server connection**. Permit connections from all HMI devices, or enter the address of Node-RED.
3. Download the program to the LOGO!.
4. In the endpoint, select the **CPU**:

   | CPU field | Local TSAP | Remote TSAP | Use |
   |---|---|---|---|
   | LOGO! 8 | `01.00` | `01.02` | the default |
   | LOGO! 8 (TSAP) | `10.00` | `20.00` | a server connection with these TSAPs |

   For other TSAPs, write them in **TSAP local / remote**. Local is the side of Node-RED: it is the *remote* TSAP in LOGO!Soft Comfort.

### Addresses

The variable memory of a LOGO! is DB1. These addresses are the same:

```text
VW10    DB1.DBW10
V10.3   DB1.DBX10.3
```

Map the blocks that you want to read to the variable memory: **Tools → Parameter VM Mapping**. The positions of inputs, outputs and flags in the
variable memory depend on the LOGO! version: see the help of LOGO!Soft Comfort.

## S7-200

Select the CPU **S7-200**. The default TSAPs are `4D.57` for both sides. The S7-200 has no Ethernet: use a CP 243-1. When the CP has
another configuration, write its TSAPs in the endpoint.

The V memory is DB1: `VB100`, `VW100`, `VD100`, `V100.0`. Timers (`T0`) and counters (`C0`) are available.

:::note[Not tested with hardware]
The LOGO! 8 and S7-200 settings are the known values of these families. If you use one of them, a
[compatibility report](https://github.com/oriolrius/node-red-contrib-s7-rust/issues) helps other users.
:::
