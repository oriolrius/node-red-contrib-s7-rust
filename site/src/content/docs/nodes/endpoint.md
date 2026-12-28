---
title: s7 endpoint
description: All fields of the connection to a Siemens S7 PLC, with their defaults, and how the connection works.
---

The endpoint is a configuration node for one PLC. All nodes with the same endpoint share its connection (S7comm opens one more for
subscriptions, and one for alarms: see [Connections](/node-red-contrib-s7-rust/guides/production/#connections-of-the-plc)). Make one endpoint for each PLC, not
one for each node.

:::note
A new endpoint connects when you **deploy** it. The nodes below then show the status.
:::

## Fields for all protocols

| Field | Default | Description |
|---|---|---|
| Name | | A label in the editor |
| Protocol | S7comm | S7comm, S7CommPlus or S7 partner. See [Choose a protocol](/node-red-contrib-s7-rust/start/protocols/) |
| Host | | IP address or DNS name of the PLC, without a port |
| Port | 102 | Change it only for a port redirection |
| Timeout (ms) | 5000 | Maximum time for one request |
| Attempts | 3 | How many times the node tries a request when the **connection** fails. Not used with S7 partner |
| Reconnect (ms) | 5000 | Time between two tries to connect |
| Log | warn | `error`, `warn`, `info`, `debug` or `trace`. `trace` writes the messages of the protocol (not with S7 partner). They contain process data, and with S7CommPlus in versions up to 1.9.0 also data of the login: do not publish this log |

## S7CommPlus

![The endpoint form for S7CommPlus with TLS](../../../assets/shots/endpoint-s7plus.png)

| Field | Default | Description |
|---|---|---|
| Remote TSAP | SIMATIC-ROOT-HMI | Use `SIMATIC-ROOT-ES` only when the HMI access does not work |
| TLS 1.3 | off | Turn it on for each CPU that has it |
| PLC certificate | not checked | *pinned fingerprint* or *trusted certificate*: see [Check the PLC certificate](/node-red-contrib-s7-rust/guides/certificate/) |
| SHA-256 | | One fingerprint or more, with a comma, a semicolon or a new line between them |
| Trusted (PEM) | | The certificate of the PLC, or the CA of the TIA Portal project |
| Certificate name | the host | Name or IP address that the certificate must contain |
| User | | Only for a CPU with user management |
| Password | | Password of the access level, or of the user |

## S7comm

![The endpoint form for S7comm](../../../assets/shots/endpoint-s7300.png)

| Field | Default | Description |
|---|---|---|
| CPU | S7-1200 | Selects the defaults below and the data types that the node accepts |
| Rack / Slot | from the CPU | Position of the CPU. Rack 0 to 7, slot 0 to 31 |
| Link type | from the CPU | PG, OP or S7 Basic: the type of connection that the CPU reserves |
| TSAP local / remote | from the CPU | Hexadecimal: `03.00`, `0300` or `0x0300`. A remote TSAP replaces rack, slot and link type |
| PDU | 960 | The size that the node asks for, in bytes. The PLC decides the real size |
| Gap (bytes) | 5 | Tags with a distance of 5 bytes or less go in one block, when the block fits in one PDU. `0`: only adjacent tags, or tags on the same bytes. `-1`: never |
| Byte order | Big endian | `Little endian` turns the bytes of integers, words, BCD and reals, but not of times. For programs that store data in this way |
| Tag names | | Names for the addresses. See [Tag names](/node-red-contrib-s7-rust/guides/tag-names/) |
| Password | | S7-300/400 only: password of the protection level, up to 8 characters |
| Allow compress and copy RAM to ROM | off | S7-300/400 only. See [Security and safety](/node-red-contrib-s7-rust/guides/security/) |

Defaults of each CPU:

| CPU | Slot | Link type | TSAP local → remote |
|---|---|---|---|
| S7-1200, S7-1500 | 1 | S7 Basic | `01.00` → `03.01` |
| S7-300 | 2 | PG | `01.00` → `01.02` |
| S7-400 | 3 | PG | `01.00` → `01.03` |
| S7-200 | | | `4D.57` → `4D.57` |
| LOGO! 8 | 2 | PG | `01.00` → `01.02` |
| LOGO! 8 (TSAP) | | | `10.00` → `20.00` |

## S7 partner

![The endpoint form for S7 partner](../../../assets/shots/endpoint-partner.png)

Both TSAPs are necessary. **Local** is the TSAP of the partner in the S7 connection, and **remote** is the TSAP of the PLC. See
[S7 connection](/node-red-contrib-s7-rust/plc/s7-connection/).

## Find and delete endpoints

Endpoints are not in the flow. Open the sidebar → **Configuration nodes** to see them, with the number of nodes that use each one. After an import or a
copy, look for a second endpoint with the same address: select the first one in all nodes, then delete the other.

## Status

| Status of a node | Meaning |
|---|---|
| Green dot, `PDU 960` or `S7CommPlus V2 TLS …` | Connected |
| Yellow ring, `connecting` | The node opens the connection |
| Red ring, with a text | The connection failed. The text is the first 60 characters of the reason; the complete text is in the log and in `s7 info` → `status` |
| Green dot, `S7 partner, PDU …`, `3 blocks` or `3 messages` | S7 partner: connected, and what a receive node got |
| Grey ring, `disconnected` | The endpoint is closed, for example during a deploy |
| Red ring, `no endpoint` | The node has no endpoint, or the endpoint is disabled |

## What happens when the connection is lost

1. The endpoint becomes red and tries again after each **Reconnect** time.
2. A read that has no answer is tried again, up to **Attempts** times.
3. A write that was sent is **never** repeated. It fails with `not confirmed`. See [Handle errors](/node-red-contrib-s7-rust/guides/errors/).
4. After the connection comes back, the watches and the alarms subscribe again. S7CommPlus also reads the symbols again.

## One queue for each endpoint

The requests of an endpoint go one after the other. A large read makes the next write wait. When that is a problem, use a second endpoint for
the same PLC: it has its own queue, but it also uses more [connections of the PLC](/node-red-contrib-s7-rust/guides/production/#connections-of-the-plc).
