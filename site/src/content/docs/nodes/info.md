---
title: s7 info
description: Diagnostics of a Siemens S7 PLC in Node-RED. CPU state, LEDs, symbols, clock, certificate and connection status.
---

Asks the PLC or the connection for information. One node does one **action**.

![Diagnostics of an S7-300: state, LEDs, cycle time, memory and protection](../../../assets/shots/flow-diagnostics.png)

## Fields

| Field | Default | Description |
|---|---|---|
| PLC | | The [endpoint](/node-red-contrib-s7-rust/nodes/endpoint/) |
| Action | cpuState | What to ask |
| Args (JSON) | | Arguments of the action, for example `{"count": 20}` |

## Input and output

A message starts the action. `msg.action` replaces the action of the node, and `msg.payload` replaces the arguments **when it is an object**.

```js
msg.action = 'diagBuffer';
msg.payload = { count: 20 };
return msg;
```

The result is in `msg.payload`. `msg.s7` has `action` and `ms`. An empty `msg.topic` gets the name of the action. When the action fails, a **catch** node gets the error.

:::caution
`msg.action` can also start an action that writes, for example `setClock`. Do not let data from outside set `msg.action`: delete it, or accept
only the actions that you want.
:::

## Which action do I need?

| Question | Action | Protocol |
|---|---|---|
| Is the connection good? How fast is it? | `status` | all |
| Is the CPU in RUN? | `cpuState` | S7comm, S7CommPlus |
| Which names has the PLC? | `browse`, `dbs` | S7CommPlus |
| Which addresses have my tag names? | `names` | S7comm |
| Which CPU is it? | `identify`, `info` | S7comm, S7CommPlus |
| Why did the CPU stop? | `diagBuffer` | S7-300/400 |
| LEDs, cycle time, memory | `diagnostics` | S7comm (complete with an S7-300/400) |
| What time is it in the PLC? | `clock` | S7-300/400 |
| Set the clock of the PLC (**writes**) | `setClock`, `syncClock` | S7-300/400 |
| Which certificate has the PLC? | `certificate` | S7CommPlus with TLS |
| Which alarms are active now? | `alarms` | S7CommPlus, S7-300/400 |

[Info actions](/node-red-contrib-s7-rust/reference/info-actions/) has all actions with their arguments and results.

## RUN or STOP?

`cpuState` gives `{ "state": "RUN", "code": 8 }`.

:::danger[With S7CommPlus, `unknown` does not mean STOP]
S7comm gives `RUN`, `STOP`, `STARTUP` or `unknown`. S7CommPlus gives only `RUN` or `unknown`, with the code. Make your flow test for `RUN`, and handle
all other answers as "not in RUN, or not known". Do not test for `STOP`.
:::

## Monitor the connection

`status` does not ask the PLC. It works also without a connection:

```json
{
  "state": "connected", "detail": "PDU 960", "addr": "192.168.0.1:102", "protocol": "s7",
  "requests": 1250, "errors": 0, "reconnects": 1,
  "p50ms": 2.1, "p95ms": 3.8, "p99ms": 6.0, "rate1m": 1.0, "pdu": 960
}
```

`state: "connected"` says that the connection is open. It does not prove that the PLC answered some seconds ago. For that, read a tag.
