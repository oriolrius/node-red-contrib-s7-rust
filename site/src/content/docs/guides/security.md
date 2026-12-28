---
title: Security and safety
description: What the S7 nodes can change in a PLC, how to limit it, and how to protect the connection.
---

## What the nodes can change

| Node or action | Changes in the PLC |
|---|---|
| s7 read, s7 watch, s7 brcv, s7 urcv | nothing |
| s7 write | the data that you name |
| s7 bsend, s7 usend, and s7 info → `bsend`, `usend` with an S7 partner endpoint | data to a `BRCV` or `URCV`: the PLC program decides what to do with it |
| s7 alarms with `msg.ack`, s7 info → `acknowledge` | the state of an alarm |
| s7 info → `setClock`, `syncClock` | the clock |
| s7 info → `compress`, `copyRamToRom` | the memory of an S7-300/400, only when the endpoint permits it |

The nodes **cannot** stop or start the CPU, and cannot read, load or delete program blocks. The addon does not have these functions.

:::danger[This is not a safety system]
Node-RED, the network and the PLC data are not fail-safe. Never use a flow for an emergency stop, a guard or another protection of persons. Do that in the hardware or in a
safety program.
:::

## Protect the machine from the flow

- In the PLC, give Node-RED its own DB. The program reads the values from there, checks the limits, and then uses them.
- Put the tag in the s7 write node. If the message has the tag, check it against a list.
- Use the attribute **Writable from HMI/OPC UA/Web API** of the variables (S7CommPlus): clear it for all that Node-RED must not write.
- Use an access level for the CPU that permits only what is necessary.

## Copy RAM to ROM

`copyRamToRom` copies the work memory of an S7-300/400 to the load memory.

- The **actual** values of the DBs replace their start values. You cannot undo it. Make a backup of the project and of the PLC first.
- A memory card has a limited number of writes. Never use this action in a cycle. An open endpoint refuses a second copy for 60 seconds; a deploy or a second endpoint starts its own time.
- `{ "done": true }` says that the CPU answered without an error. The node does not check the memory.
- The node waits 15 seconds, or the timeout of the endpoint when it is longer.
- It was tested only with a simulated S7-300, not with a real CPU.

## Protect the connection

| Protocol | Encryption | Who can connect |
|---|---|---|
| S7CommPlus with TLS and a [certificate check](/node-red-contrib-s7-rust/guides/certificate/) | yes | with the password of the access level, or a user |
| S7CommPlus with TLS, without the check | yes, but a device in the middle can read it | as above |
| S7CommPlus without TLS | no | as above |
| S7comm (PUT/GET) | no | each device that can reach port 102 |
| S7 partner | no | the partner address of the connection |

- Keep the PLCs in their own network. Permit port 102 only from the Node-RED host.
- Never forward port 102 to the internet. For access from outside, use a VPN.
- The password of an S7-300/400 is masked, not encrypted. A person who records the traffic can get it.

## Protect Node-RED

A person who can open the editor can write to the PLC. Set a password in `adminAuth` and use HTTPS: see
[Securing Node-RED](https://nodered.org/docs/user-guide/runtime/securing-node-red).

The PLC passwords are Node-RED credentials: they are in `flows_cred.json`, encrypted with the `credentialSecret`, and an export of the flow does not contain them. The
certificates and the fingerprints are normal fields.

## Report a vulnerability

Use the [private report on GitHub](https://github.com/oriolrius/node-red-contrib-s7-rust/security/advisories/new), not a public issue.
