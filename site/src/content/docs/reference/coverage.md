---
title: Protocol coverage
description: Which functions of S7comm and S7CommPlus the package has, which are only in the Rust crates, and which are missing.
tableOfContents: false
---

For people who know the protocols, and for contributors. You do not need this page to use the nodes.

This map shows each protocol function and where it is available. It is strict: a function has
✅ only when a node uses it. The Rust tests run every ✅ and 🔒 function against the fake PLCs.

| Mark | Meaning |
|---|---|
| ✅ | Available in the nodes |
| 🔒 | In the Rust crate only. The nodes do not expose it (safety, or not needed) |
| ❌ | Not implemented |

## S7comm (crate `s7`)

| Function | Protocol detail | Status | Node / action |
|---|---|---|---|
| ISO-on-TCP connection | TPKT (RFC 1006) + COTP CR/CC, TCP port 102 | ✅ | `s7 endpoint` |
| Rack/slot addressing | remote TSAP `[link type, rack<<5 \| slot]`, link type PG/OP/S7 basic | ✅ | `s7 endpoint` |
| Explicit TSAPs | local and remote TSAP (S7-200, LOGO! 8) | ✅ | `s7 endpoint` |
| Setup Communication | job 0xF0, PDU size negotiation | ✅ | `s7 endpoint` |
| Read Var | job 0x04, multi-item, split at the PDU size, near tags merged ("gap") | ✅ | `s7 read`, `s7 watch` |
| Write Var | job 0x05, multi-item, split at the PDU size | ✅ | `s7 write` |
| Memory areas | I (0x81), Q (0x82), M (0x83), DB (0x84), peripheral PI/PQ (0x80), T (0x1D), C (0x1C), V (= DB1) | ✅ | all |
| Read SZL | userdata group 4 (CPU functions), multi-part replies | ✅ | `s7 info`: `szl`, `szlList`, `identify`, `cpuState`, `diagnostics` |
| Diagnostic buffer | SZL 0x01A0, with a text for the common events (S7-300/400; a simulated S7-1500 answers that it does not have it) | ✅ | `s7 info`: `diagBuffer` |
| Read clock | userdata group 7 (time functions) | ✅ | `s7 info`: `clock` |
| Set clock | userdata group 7 (time functions) | ✅ | `s7 info`: `setClock`, `syncClock` (refused by the admin API) |
| List blocks | userdata group 3 (block functions): count per type, list of one type | ✅ | `s7 info`: `blocks`, `listBlocks` |
| Block info | userdata group 3 (block functions) | ✅ | `s7 info`: `blockInfo` |
| Block upload | jobs 0x1D, 0x1E, 0x1F | 🔒 | — |
| PLC STOP | job 0x29, PI service `P_PROGRAM` | 🔒 | — |
| PLC hot / cold start | job 0x28, PI service `P_PROGRAM` | 🔒 | — |
| Block download, delete | jobs 0x1A, 0x1B, 0x1C, PI service `_DELE` | ❌ | — |
| Compress, copy RAM to ROM | job 0x28, PI services `_GARB`, `_MODU` (S7-300/400). A simulated S7-300 accepts both, but it does not show its load memory, so the result of the copy is not tested | ✅ | `s7 info`: `compress`, `copyRamToRom` (only when the endpoint allows them; refused by the admin API) |
| Cyclic data | userdata group 2, subfunctions 1 (subscribe) and 4 (unsubscribe), on its own connection; S7-300/400 only (an S7-1200/1500 answers 0x8104, not supported) | ✅ | `s7 watch` (mode "PLC subscription") |
| Change-driven data | userdata group 2, subfunction 5 (a simulated S7-300 and S7-400 answer 0x8104, not supported) | ❌ | — |
| Alarms and messages | userdata group 4: message service, alarm list, acknowledgement; ALARM_S/SQ/D/DQ, ALARM, ALARM_8, ALARM_8P, NOTIFY, NOTIFY_8P (an S7-1500 answers 0x8104: S7-300/400 only). Tested with a simulated S7-300 and S7-400. The simulated S7-400 refuses the acknowledgement of ALARM, ALARM_8 and ALARM_8P, so this one is not tested | ✅ | `s7 alarms`, `s7 info`: `alarms`, `acknowledge` (S7-1500: over S7CommPlus) |
| Protection level password | userdata group 5 (security), subfunction 1, on each connection (an S7-1500 answers 0x8104: S7-300/400 only). Tested with a fake CPU; the simulated S7-300 only confirmed the refusal of a password (0xD602) | ✅ | `s7 endpoint` (password) (S7-1500: S7CommPlus legitimation) |
| Programmer commands, force | userdata group 1 | ❌ | — |
| BSEND/BRCV | userdata group 6 (type/group 0x46 / 0x86), fragments of the PDU size, blocks up to 65534 bytes, over an S7 connection (Node-RED active, TSAPs of the connection) | ✅ | `s7 bsend`, `s7 brcv` (endpoint protocol "S7 partner") |
| USEND/URCV | userdata with the R_ID in the parameters (syntax id 0x13), one to four areas in one PDU, not acknowledged, on the same S7 connection | ✅ | `s7 usend`, `s7 urcv` (endpoint protocol "S7 partner") |
| S7 routing to other subnets | COTP with routing parameters | ❌ | — |

## S7CommPlus (crate `s7plus`)

| Function | Protocol detail | Status | Node / action |
|---|---|---|---|
| Connection | TPKT + COTP, remote TSAP `SIMATIC-ROOT-HMI` or `SIMATIC-ROOT-ES`, protocol version 1 for the session creation, version 2 after it | ✅ | `s7 endpoint` |
| Session | CreateObject 0x04CA (ClientSession), session setup with SetMultiVariables, DeleteObject 0x04D4 at close | ✅ | `s7 endpoint` |
| TLS 1.3 | InitSsl 0x05B3, TLS inside COTP | ✅ | `s7 endpoint` (option "TLS") |
| PLC certificate verification | pinned SHA-256 fingerprint, or chain to a trusted certificate (the PLC certificate or the TIA project CA) with validity and name (IP address or DNS name) | ✅ | `s7 endpoint` (option "PLC certificate"), `s7 info`: `certificate` |
| Legitimation (access level password) | challenge from GetVarSubStreamed 0x0586, legacy and new response | ✅ | `s7 endpoint` (password) |
| Read | GetMultiVariables 0x054C, symbolic and absolute addresses | ✅ | `s7 read`, `s7 watch` |
| Write | SetMultiVariables 0x0542, symbolic and absolute addresses | ✅ | `s7 write` |
| Absolute areas | I, Q, M, DB. Not timers, counters or peripheral addresses. A single bit can be read, not written | ✅ | `s7 read`, `s7 write`, `s7 watch` |
| Type information, DB list, browse | Explore 0x04BB, type info cache | ✅ | `s7 info`: `dbs`, `browse`; symbol resolution in all nodes |
| Structures, whole DBs, arrays of structures and with more dimensions | type information, one item for each variable in GetMultiVariables, SetMultiVariables and subscriptions | ✅ | `s7 read`, `s7 write`, `s7 watch` |
| Symbol to absolute address | from the type information (non-optimized DBs). `browse` gives the offsets | 🔒 | — |
| CPU operating state | read of the CPU execution unit object; only RUN is known | ✅ | `s7 info`: `cpuState` |
| Communication limits | read of the PLC limit attributes | ✅ | `s7 info`: `limits`, `info` |
| Active alarms | alarm objects and text libraries | ✅ | `s7 info`: `alarms` |
| Alarm subscription | CreateObject alarm subscription (TIA Portal or S7CommPlusDriver layout), DAI notifications | ✅ | `s7 alarms` |
| Alarm acknowledgement | CreateObject AckJob (class 3636) under the alarm subsystem, AcknowledgementList (dynamic array of struct 7604); the result comes back as an AckJob notification | ✅ | `s7 alarms` (`msg.ack`), `s7 info`: `acknowledge` |
| Variable subscription | CreateObject subscription with a cycle time, notifications, credit limit | ✅ | `s7 watch` (mode "PLC subscription") |
| Set CPU operating state (RUN/STOP) | SetVariable 0x04F2 | 🔒 | — |
| Block upload / download, program changes | BeginSequence 0x0556, EndSequence 0x0560, Invoke 0x056B | ❌ | — |
| Object relations (read) | GetLink 0x0524: object id, relation id → linked object ids | ✅ | `s7 info`: `links` |
| Object path resolution | GetVariablesAddress 0x0590: OMS object path (`ASRoot.PLCProgram.<name>`) → object id | ✅ | `s7 info`: `resolve` |
| Add / remove relations | AddLink 0x0506, RemoveLink 0x051A | ❌ | — (change the object model; no TIA Portal tool uses them) |
