---
title: s7 alarms
description: Get the alarms of a Siemens S7 PLC in Node-RED and acknowledge them.
---

Sends a message when a PLC alarm comes or goes. The PLC sends the alarms: there is no polling.

| CPU | Protocol | Alarms |
|---|---|---|
| S7-1200, S7-1500 | S7CommPlus | `Program_Alarm`, ProDiag and system alarms |
| S7-300, S7-400 | S7comm | `ALARM_S`, `ALARM_SQ`, `ALARM_D`, `ALARM_DQ`; with an S7-400 also `ALARM`, `ALARM_8`, `ALARM_8P`, `NOTIFY`, `NOTIFY_8P` |

![A flow with s7 alarms and an inject node that acknowledges all alarms](../../../assets/shots/flow-alarms.png)

## Fields

| Field | Default | Description |
|---|---|---|
| PLC | | The [endpoint](/node-red-contrib-s7-rust/nodes/endpoint/) |
| Send the active alarms at start | on | After a deploy or a new connection, a message for each alarm that is active, with `msg.initial = true` |
| S7CommPlus | automatic | Layout of the subscription. Change it only when no alarm arrives |

:::caution[Versions up to 1.9.0]
With an S7-1500, the alarms stop without an error after about 256 notifications of the PLC. The correction is in the version after 1.9.0.
:::

## Output

One message for each event:

| Property | Content |
|---|---|
| `msg.state` | `coming`, `going`, `acknowledged` or `ackFailed` |
| `msg.topic` | the id of the alarm, for example `0x8a0e000500020000` |
| `msg.payload` | the alarm |
| `msg.initial` | `true` for an alarm that was already active |
| `msg.ts` | the time when Node-RED got it |

### Alarm of an S7-1200/1500

```json
{
  "id": "0x8a0e000500010000",
  "name": "alReq",
  "state": "coming", "allStates": 1,
  "acknowledged": false,
  "coming": { "state": 1, "time": "2026-12-28T09:12:05.030Z", "ackTime": null, "values": [[4, 210]] },
  "going": null,
  "priority": 0, "alarmClass": 33, "seq": 12,
  "texts": [ { "lang": 1033, "id": 1, "text": "Pressure too high" } ]
}
```

- `coming.values`: the associated values as bytes. `[4, 210]` is the Int 1234 (`4 × 256 + 210`). The first list is `SD_1` of the Program_Alarm, the second is
  `SD_2`.
- `acknowledged`: `false` when the alarm waits for an acknowledgement. An alarm class without acknowledgement gives `true`. An alarm that went (`going`) can still wait: it stays in the list of the PLC until
  someone acknowledges it.
- `texts`: only when the project has texts. With an S7-1500, the node asks for the texts in English (1033): a project without English texts gives an
  empty list.

### Alarm of an S7-300/400

The payload has `id`, `state`, `kind`, `acknowledged`, `coming` and `going`. `kind` is `ALARM_S` (for ALARM_S, SQ, D and DQ), `ALARM_8` or `NOTIFY`. The CPU has no texts: they are only in the STEP 7 project. The id
is the message number, `0x60000001`. For `ALARM_8` it also has the signal, `0x00000005/3`.

## Acknowledge

Send a message with `msg.ack` to the node. Without code: an inject node with `msg.ack` = the text `all`. **This writes to the PLC.**

| `msg.ack` | Acknowledges |
|---|---|
| `"0x8a0e000500010000"` | this alarm: use the `msg.topic` of the alarm message |
| `["0x…", "0x…"]` | these alarms |
| `"all"` or `true` | all alarms that wait, also those that went |

The input message does not continue. The result comes as a new message for each alarm:

- `state: "acknowledged"`: done.
- `state: "ackFailed"`: the PLC refused it. `payload.ackResult` is the code. Usual cause: the class of the alarm needs no acknowledgement.

These messages have only `id`, `state` and `ackResult`. With an S7-300/400, a message `acknowledged` also has `kind`, `acknowledged` and `ackTime`.

## Status

| Status | Meaning |
|---|---|
| Green, `0 active` | no alarm |
| Yellow, `2 active` | active alarms, none waits |
| Red, `2 active, 1 to acknowledge` | one alarm waits for its acknowledgement |

## Good to know

- After a new connection the node sends the active alarms again with `msg.initial`. Do not count them two times: use the id as key.
- Alarms that came **and** went while the connection was lost are not sent.
- When the PLC refuses the subscription, the node tries again each 30 seconds.
- With an S7-300/400, all alarm nodes of an endpoint share one more connection of the CPU.
