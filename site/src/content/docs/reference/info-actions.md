---
title: Info actions
description: All actions of s7 info, with arguments, results and the CPUs that support them.
---

Arguments go in **Args (JSON)** or in `msg.payload`. The result is in `msg.payload`. See [s7 info](/node-red-contrib-s7-rust/nodes/info/) for the node.

**W** marks an action that writes to the PLC. The [admin API](/node-red-contrib-s7-rust/reference/admin-api/) refuses it.

## All protocols

### status

The state of the endpoint. It asks nothing of the PLC.

| Field | Content |
|---|---|
| `state`, `detail` | `connected`, `connecting`, `faulted` or `disconnected`; the PDU, the CPU or the error |
| `reconnects` | how many times the endpoint lost its connection and started to connect again. It counts also while the PLC is still offline |
| `requests`, `errors` | counters since the deploy (not with S7 partner) |
| `p50ms`, `p95ms`, `p99ms` | request times: 95 % of the requests are faster than `p95ms` (not with S7 partner) |
| `rate1m` | requests in each second, average of one minute (not with S7 partner) |
| `pdu` | the size of the PDU (only S7comm) |

S7 partner has other fields: `blocksReceived`, `blocksDropped`, `usendsReceived`, `usendsDropped` and `receivers`.

## S7comm and S7CommPlus

### cpuState

`{ "state": "RUN", "code": 8 }`. S7comm: `RUN`, `STOP`, `STARTUP` or `unknown`. S7CommPlus: only `RUN` or `unknown`.

### alarms

The active alarms, as in [s7 alarms](/node-red-contrib-s7-rust/nodes/alarms/). S7CommPlus: `{"all": true}` asks for more alarm types. S7comm: only an S7-300/400.

### acknowledge (W)

`{"ids": ["0x…"]}` or `{"all": true}`. Gives `{ "sent": […] }`, and with an S7-300/400 also `failed`. With S7CommPlus the result comes from an s7 alarms node.

## S7CommPlus

| Action | Arguments | Result |
|---|---|---|
| `info` | | `paom` (order number and firmware), `protocolVersion`, `tls`, `initSslRefused`, `session`, `limits`, `certificateCheck`, `certificateFingerprint` |
| `browse` | | a list of variables: `name`, `type`, `softdatatype`, `address`, `maxLen`, offsets (`optOffset`, `optBit`, `stdOffset`, `stdBit`). A large project gives thousands of rows |
| `dbs` | | the DBs: `name`, `number`, `optimized`, `vars` (number of variables), `rid` |
| `certificate` | | `subject`, `issuer`, `notBefore`, `notAfter`, `altNames`, `fingerprint`, `selfSigned`, `ca`, `check`, `refused`, `pem`; `error` when the check refused it |
| `limits` | | `tagsPerReadMax`, `tagsPerWriteMax`, and `…Max` / `…Free` for `subscriptions`, `attributes` and `subMemory` |
| `resolve` | `{"name": "Line1"}` or `{"path": "ASRoot.PLCProgram"}` | `{ "path", "rid" }`. `rid` is `null` when the object does not exist. A variable in a DB is not an object |
| `links` | `{"rid": 8, "aid": 2667}` | the objects that a relation points to. For analysis of the protocol |

`browse` gives the variables that the PLC shows. A variable that is not there can still exist: it can be hidden for HMI devices, or have no type information.

A row, without all its fields:

```json
[ { "name": "\"TestOpt\".rTemp", "type": "Real", "optOffset": 8, "stdOffset": 6, "maxLen": 0 } ]
```

## S7comm

### Identification and state

| Action | CPUs | Result |
|---|---|---|
| `identify` | all with SZL | `modules` (order number, firmware), `components` (names, serial number), `cpuState` |
| `diagnostics` | complete with S7-300/400 | see below |
| `diagBuffer` | S7-300/400 | the last entries, the newest first. Argument `{"count": 1 to 500}`, default 10 |
| `szlList` | all with SZL | the IDs of the system status lists |
| `szl` | all with SZL | raw data in hexadecimal. Arguments `{"id": "0x0011", "index": 0}` |
| `names` | all | the [tag names](/node-red-contrib-s7-rust/guides/tag-names/) of the endpoint and their addresses, up to 5000 |

`diagnostics` of an S7-300:

```json
{
  "state": "RUN",
  "leds": { "SF": "off", "BUS1F": "off", "FRCE": "off", "RUN": "on", "STOP": "off" },
  "cycleTime": { "lastMs": 10, "minMs": 10, "maxMs": 18 },
  "protection": { "level": 1, "configuredLevel": 1, "modeSelector": "RUN" },
  "memory": [ { "name": "work memory", "size": 2147483647, "used": 104692, "largestFree": 2147378955 } ]
}
```

A part that the CPU does not have is `null`. An S7-1500 has only `state` and `leds`. Protection level: 1 none, 2 write protection, 3 read and write protection. The LED `BUS2F/BUS5F` has one name of the two: `BUS5F` with a CPU 414-3, 416-3 or 416F-3 PN/DP, and `BUS2F` with the others.

An entry of `diagBuffer`:

```json
{
  "time": "2026-12-27T20:08:36.773+01:00", "id": "0x4302", "class": "mode transition",
  "text": "STARTUP to RUN", "ob": null, "priority": null, "data": "c700000000237723"
}
```

`text` is `null` for an event that the node does not know: look for the `id` in the help of STEP 7.

### Blocks

S7-300/400. Block types: `OB`, `DB`, `SDB`, `FC`, `SFC`, `FB`, `SFB`.

| Action | Arguments | Result |
|---|---|---|
| `blocks` | | the number of blocks of each type |
| `listBlocks` | `{"type": "DB"}`: also the default | `number`, `language`, `flags` |
| `blockInfo` | `{"type": "DB", "number": 200}` | `type`, `number`, `language`, `flags`, `author`, `family`, `name`, `version`, `loadSize`, `mc7Size`, `localData`, `checksum`, `codeDate`, `interfaceDate` |

### Clock

S7-300/400. The clock of the PLC is read and written in the time zone of the Node-RED host.

| Action | Arguments | Result |
|---|---|---|
| `clock` | | `{ "time" }` |
| `setClock` (W) | `{"time": "2026-12-28T10:00:00+01:00"}`. Without `time`: the time of the host | `{ "time" }` |
| `syncClock` (W) | `{"thresholdMs": 500}` | `{ "offsetMs", "synced" }`. It writes only when the difference is 500 ms or more. Without the argument it always writes |

### Memory

S7-300/400, and only when **Allow compress and copy RAM to ROM** is on in the endpoint. Read [Copy RAM to ROM](/node-red-contrib-s7-rust/guides/security/#copy-ram-to-rom) first.

| Action | What it does |
|---|---|
| `compress` (W) | moves the blocks together, so that the free memory is one area |
| `copyRamToRom` (W) | copies the work memory to the load memory. The actual values replace the start values |

Both give `{ "done": true }` when the CPU answered without an error. The node waits 15 seconds, or the timeout of the endpoint when it is longer.

## S7 partner

`bsend` (W) and `usend` (W) send data, as the nodes [s7 bsend](/node-red-contrib-s7-rust/nodes/bsend-brcv/) and [s7 usend](/node-red-contrib-s7-rust/nodes/usend-urcv/). Use the nodes.
