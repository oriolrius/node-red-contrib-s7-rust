---
title: Troubleshooting
description: From the symptom to the cause, for the connection, the tags, the watch and the alarms.
---

Start with the **status below the node**. It says if the problem is the connection or the tag.

## The endpoint does not connect

Do these steps in sequence:

1. **Is the PLC there?** From the Node-RED host (in the container, when you use Docker):

   ```sh
   nc -vz 192.168.0.1 102
   ```

   No answer: the address, the cable, the VLAN or a firewall. `refused`: it is another device, or the Ethernet module has no configuration.

2. **Is the protocol correct?** S7CommPlus is only for S7-1200/1500.

3. **S7CommPlus**: turn on **TLS 1.3**. New CPUs accept only TLS, and close the connection without a reason. An old firmware is the contrary: turn it off.

4. **S7comm**: is **CPU** correct? For an S7-400, is **Slot** the slot of the hardware configuration?

5. **Free connections**: close TIA Portal and old Node-RED instances. A CPU with no free connection refuses new ones.

6. Set **Log** to `debug`, deploy, and read the log of Node-RED. It is not in the debug panel: look in the terminal, or use
   `journalctl -u nodered -f` or `docker logs -f <container>`.

## It connects, but the tag is bad

| Cause | How to see it |
|---|---|
| The DB is optimized (S7comm) | `invalid address`. TIA Portal → DB → Properties → Attributes |
| PUT/GET is off (S7-1200/1500, S7comm) | all tags are bad, also `MW0` |
| The DB was not downloaded | the project has the DB, the PLC does not. Compare online |
| The name is not exact (S7CommPlus) | `symbol not found`. Copy it from `browse` |
| The variable is hidden (S7CommPlus) | not in `browse`. *Accessible from HMI/OPC UA/Web API* is off |
| New variable after a download (S7CommPlus) | deploy the endpoint again |

## The value is wrong

| You see | Cause |
|---|---|
| 65535 in place of -1 | a word has no sign: add `:int` |
| A very large or very small number | wrong offset, or a `Real` read as `DWord`: add `:real` |
| 256 times too large | the bytes are reversed. Is the offset correct? Is the data little endian? |
| The value of another variable | the DB changed: get the offsets again, or replace the source in **Tag names** |
| The time is wrong by one or two hours | the [time zone](/node-red-contrib-s7-rust/reference/data-types/#date-and-time) |
| LTime is a million times too large | [the unit](/node-red-contrib-s7-rust/reference/data-types/#ltime-and-ltod-the-unit-is-different) |
| Three values in place of one bit | `MW10.3` is an [array](/node-red-contrib-s7-rust/reference/addresses/#type-and-array) |

## The watch sends nothing

1. Nothing changed: that is normal. Clear **Send only values that changed** for a test (mode *read cyclically*).
2. The status is red: the connection.
3. Mode *PLC subscription* with S7CommPlus, and it worked for some minutes: an error of the versions up to 1.9.0. Use *read cyclically*, or a newer version.
4. The value changes and returns between two reads. The watch sees only what is there at the moment of the read. Make the pulse longer in the PLC, or use a counter.

## The write does nothing

1. Is there a **catch** node? The error can be there and you do not see it.
2. The PLC program writes the same variable in each cycle, and replaces your value. Use a DB that only Node-RED writes.
3. The address is an input (`I`), or an output that the program controls.

## The alarms do not arrive

- S7-1200/1500: the endpoint must be S7CommPlus. With S7comm, these CPUs have no alarms.
- S7-1500 and it worked before: see the versions up to 1.9.0 above. If it never worked: change **S7CommPlus** from *automatic* to the other layouts.
- The alarm has an id but no text: see [texts](/node-red-contrib-s7-rust/nodes/alarms/#alarm-of-an-s7-12001500).

## BSEND, USEND

- **The endpoint does not connect**: the hardware configuration of the PLC was not downloaded, or the TSAPs are exchanged. Local = partner. *Active connection establishment* must be off in the PLC.
- **s7 brcv gets nothing**: is `REQ` of `BSEND` a rising edge? Look at `STATUS`. Is the R_ID of the node in decimal?
- **s7 bsend fails**: does the PLC call `BRCV` with `EN_R = TRUE` in each cycle? Does the block fit in `RD_1`?
- **s7 usend is sent, but nothing arrives**: the length of each area must be exactly the length of `RD_i`.

## Ask for help

[Open an issue](https://github.com/oriolrius/node-red-contrib-s7-rust/issues) with:

- the CPU, with its order number and firmware (s7 info → `identify` or `info`),
- the protocol and the version of the package,
- the address or the name, and its type in the PLC,
- the log with the level `debug`.

Remove passwords, and the addresses that you do not want to publish.
