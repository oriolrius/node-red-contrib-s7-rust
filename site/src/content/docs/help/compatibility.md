---
title: Compatibility
description: The CPUs and simulators that were used to test node-red-contrib-s7-rust, and the known errors by version.
---

Clear information is better than a long list. This page says what was tested, and with what.

## Tested

| CPU | Firmware | Protocol | With |
|---|---|---|---|
| CPU 1513-1 PN | V3.0 (reports S4.1) | S7CommPlus with TLS, S7comm, S7 partner | PLCSIM Advanced V8 |
| CPU 1214C G2 | V4.1 | S7CommPlus with TLS, S7comm | PLCSIM Advanced V8 |
| CPU 319-3 PN/DP | | S7comm, alarms, cyclic data | S7-PLCSIM V5.4 |
| CPU 414-3 PN/DP | | S7comm, alarms, cyclic data | S7-PLCSIM V5.4 |
| CPU 315-2 PN/DP | V3.2 | tag names from TIA Portal | S7-PLCSIM V5.4 |

:::note
The automatic tests use simulated PLCs, and the development uses the simulators of Siemens. A real CPU can behave in another way. LOGO! 8 and S7-200 have no simulator test.
:::

**Did it work, or not, with your CPU?** [Tell us](https://github.com/oriolrius/node-red-contrib-s7-rust/issues): the order number, the firmware and the protocol are enough.

## Functions by CPU

| | S7-200, LOGO! | S7-300 | S7-400 | S7-1200 | S7-1500 |
|---|---|---|---|---|---|
| Read, write, cyclic watch | S7comm | S7comm | S7comm | both | both |
| Names of the PLC | no | no | no | S7CommPlus | S7CommPlus |
| Tag names in the endpoint | S7comm | S7comm | S7comm | S7comm | S7comm |
| PLC subscription | no | S7comm | S7comm | S7CommPlus | S7CommPlus |
| Alarms | no | S7comm | S7comm | S7CommPlus | S7CommPlus |
| Diagnostic buffer, blocks, clock | no | S7comm | S7comm | no | no |
| TLS | no | no | no | V4.5 and newer, each G2 | V2.9 and newer |
| BSEND/BRCV, USEND/URCV | no | not tested | not tested | not tested | yes |

## Not tested with hardware

- The copy of RAM to ROM: the simulator does not show its load memory.
- The acknowledgement of `ALARM` and `ALARM_8` of an S7-400: the simulator refuses it.
- The password of an S7-300/400: only the refusal was seen on the simulator.

## Known errors

| Versions | Error | Do this |
|---|---|---|
| 1.1.0 to 1.9.0 | S7CommPlus: a *PLC subscription* of s7 watch, and s7 alarms with an S7-1500, stop without an error after about 256 notifications | Use 1.9.1 or later. If you cannot: use *read cyclically* in s7 watch. For s7 alarms there is no other way |
| 1.0.0 to 1.9.0 | s7 write: a text with leading zeros for an **integer** is octal: `"010"` writes 8 | Use 1.9.1 or later, or remove the leading zeros |
| 1.0.0 to 1.9.0 | s7 write: the same for the numeric code of a Char at an address | Use 1.9.1 or later, or write the code as `"0x08"`. Do not remove the zeros: `"8"` is the character 8, not the code 8 |
| 1.0.0 to 1.9.0 | s7 info: the block type `"010"` of `listBlocks` and `blockInfo` is octal: OB, not DB | Write the name of the type: `"OB"`, `"DB"` |
| 1.0.0 to 1.9.0 | s7 write without a tag: the indexes of a `Uint8Array` are taken for tags | Use 1.9.1 or later, write the tag in the node, or send a `Buffer` |
| 1.0.0 to 1.9.0 | S7CommPlus: the log level `trace` shows data of the login | Use 1.9.1 or later. If you published such a log, change the password of the PLC |

The [changelog](https://github.com/oriolrius/node-red-contrib-s7-rust/blob/main/CHANGELOG.md) has all changes.

## Versions of Node-RED and Node.js

Each change is tested with Node-RED 4 and 5, and with Node.js 20, 22 and 24, on glibc and musl. The minimum is Node.js 18.
