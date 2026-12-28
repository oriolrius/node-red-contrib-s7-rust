---
title: Error messages
description: The exact error texts of the S7 nodes, what they mean and what to do.
---

Search this page for a part of your text. The texts are in English in all languages of Node-RED.

## Configuration

| Text | Meaning | Do this |
|---|---|---|
| `no S7 endpoint configured` | The node has no endpoint, or it is disabled | Select a **PLC** and deploy |
| `no tags: set them in the node, in msg.tags or in msg.topic` | s7 read does not know what to read | Fill in **Tags** |
| `nothing to write: set a tag, msg.topic, or send msg.payload = {tag: value}` | s7 write has a value but no tag | Fill in **Tag**, or use an object |
| `cannot parse address "…"` | The text is not an address, and S7comm has no such name | See [Addresses](/node-red-contrib-s7-rust/reference/addresses/) |
| `tag names, line 12: …` | An error in the field **Tag names** | Correct this line of the text |
| `… has no S7 timers/counters`, `… does not support DTL` | The CPU of the endpoint does not have it | Correct the field **CPU**, or the type |
| `S7 partner: local TSAP is required …` | An S7 partner endpoint needs both TSAPs | See [S7 connection](/node-red-contrib-s7-rust/plc/s7-connection/) |
| `an S7 partner endpoint has no tags …` | A read, write or watch node uses an S7 partner endpoint | Use a second endpoint |

## Connection

| Text | Meaning | Do this |
|---|---|---|
| `Connection refused` | The device answers, but port 102 is closed | Is it the address of the PLC? With a CP: is it configured? |
| `timeout`, `timed out` | Nothing answers | Address, network, firewall, the PLC is off |
| `recv CC (check rack/slot/TSAP): …`, `not a Connect Confirm: …` | The device answers, but refuses the S7 connection. Usual cause: a wrong rack, slot or TSAP, or no free connection | Correct the field **CPU**, and the slot from the hardware configuration |
| `Connection reset by peer` with S7CommPlus | The PLC closed the connection. Usual cause: it accepts only TLS | Turn on **TLS 1.3** |
| `the PLC refused the session without TLS …` | The CPU accepts only TLS | Turn on **TLS 1.3** |
| `the check of the PLC certificate needs TLS: turn on TLS` | The certificate check is set, but TLS is off | Turn on TLS, or set *not checked* |
| `the PLC certificate (…) does not match the fingerprint in the endpoint` | The PLC has another certificate, or another device answers | See [a new certificate](/node-red-contrib-s7-rust/guides/certificate/#when-the-plc-gets-a-new-certificate) |
| `the PLC certificate (…) is not signed by a trusted certificate` | The certificate or the CA in the endpoint is not the correct one | Export it again from TIA Portal |
| `the PLC certificate (…) is not valid for this name (name …)` | The certificate does not contain the host, for example with NAT | Fill in **Certificate name** with a name or an IP address of the certificate |
| `legitimation refused (access denied)` | Wrong password or user | Correct them in the endpoint |
| `the new legitimation needs a TLS session` | This firmware accepts a login only with TLS | Turn on **TLS 1.3** |
| `legitimation not supported for …` | The firmware is too old for the login | Remove the password, and use an access level that needs none |
| `CPU password: userdata error 0xd602: password not correct` | S7-300/400: wrong password | Correct it. The next try is after 30 seconds |

## Tags

| Text | Meaning | Do this |
|---|---|---|
| `item return code 0x05: invalid address` | The DB is optimized, or the address is after its end | Clear *Optimized block access*, or correct the offset |
| `item return code 0x0a: object does not exist or length error` | The DB does not exist, or it is too short | Is the DB in the PLC? Is the number correct? |
| `item return code 0x03: illegal object access` | The CPU does not permit the access | PUT/GET, access level |
| `item return code 0x04: protection error` | The variable or the CPU is protected | Access level, password |
| `S7 error class 0x81 (application relationship) code 0x04 …` | The CPU does not support this function. On a read or write of an S7-1200/1500 with S7comm, the usual cause is that PUT/GET is not permitted | Look at the PUT/GET option and the access level in TIA Portal before you change them. S7CommPlus does not need PUT/GET. For another function: the CPU does not have it |
| `item return code 0x06: data type not supported` | The CPU does not have this area or type | Use another address |
| `symbol not found: …` | The PLC has no such name, or does not show it | Copy the name from `browse`. Is *Accessible from HMI* on? |
| `unbalanced quote in "…"` | A quotation mark is missing in the name | Write `"DB name".member` |
| `bit writes are not supported by byte-area access` | S7CommPlus cannot write a bit by its address | Use the name of the PLC tag |
| `S5 timers/counters are not reachable over S7CommPlus` | | Use S7comm, or copy the value to a DB |

## Services of the CPU

| Text | Meaning |
|---|---|
| `userdata error 0x8104: function not supported by this CPU` | An S7-1200/1500 does not have this service of S7comm: clock, blocks, alarms, cyclic data |
| `userdata error 0xd401: SZL ID or index not available on this CPU` | The CPU does not have this list. For `diagBuffer`: use an S7-300/400 |
| `userdata error 0x8304: service not allowed in this CPU state` | For example, only in STOP |
| `userdata error 0xd805: no free cyclic job in the CPU` | Too many subscriptions. The watch reads cyclically |
| `the memory functions are off in the endpoint` | Turn on **Allow compress and copy RAM to ROM** first |
| `wait … s more: the memory card has a limited number of writes` | Pause of 60 seconds between two copies |
| `PLC subscription refused (…); the tags are read cyclically` | A warning. The watch works, but Node-RED asks for the values |

## Writes

| Text | Meaning | Do this |
|---|---|---|
| `write failed: <tag>: …` | These tags failed. The other tags were written. A part of a failed array or structure can also be written | Look at the text after the tag. Read all the values before you write again |
| `… is not a Latin-1 character (use WSTRING or WCHAR)`, `STRING is Latin-1, use WSTRING` | The text has a character that a String cannot hold, for example `€` | Remove it, or use a WString in the PLC |
| `not confirmed (the PLC can have done it; not sent again)` | The result is not known: the connection was lost, before or after the PLC got the write | Read the tag, then decide: [Handle errors](/node-red-contrib-s7-rust/guides/errors/#a-write-that-is-not-confirmed) |

## Installation

| Text | Meaning | Do this |
|---|---|---|
| `EBADPLATFORM` | npm: not Linux x64 | See [Requirements](/node-red-contrib-s7-rust/start/install/#requirements) |
| `supports Linux x64 only (this host: …)` | The flows moved to another platform | The same |
| `s7napi addon not found` | The binary is not in the package | Install the package again. From the source: `npm run build` |

A text that is not here? Set **Log** to `debug`, do it again, and
[open an issue](https://github.com/oriolrius/node-red-contrib-s7-rust/issues) with the log.
