---
title: Use it in production
description: Connections of the PLC, performance, Docker, time zone, logs and monitoring for Node-RED with Siemens S7.
---

## Connections of the PLC

A CPU has a limited number of connections. HMI panels, TIA Portal and other clients use them too. This is what an endpoint uses:

| Endpoint | Connections |
|---|---|
| S7CommPlus | 1 |
| S7 partner | 1: the S7 connection of the project |
| S7comm | 1, plus 1 when a watch uses *PLC subscription*, plus 1 when there is an s7 alarms node |

The online view of the CPU in TIA Portal (**Diagnostics → Connection information**) shows how many are free. When there is none, the CPU refuses the endpoint.

- Use **one endpoint for each PLC**, and select it in all nodes.
- A copied flow with a second endpoint uses a second connection.

## Performance

The PLC is almost always the slow part. An answer takes some milliseconds on a local network, and more with a high cycle time or a high communication load.

1. **Put the tags in one node.** 100 tags in one s7 read need some requests; 100 nodes need 100.
2. **Put the tags of S7comm near each other** in one DB. The node reads near tags as one block (field **Gap**). A larger gap joins more tags: with small PDUs, values
   from 20 to 50 can help.
3. **Do not read faster than necessary.** For a value that changes seldom, use *PLC subscription* or a longer interval. *Fast while* gives a short interval only when a tag
   is true.
4. **Watch, do not poll.** An inject node and s7 read make a message each time; s7 watch only at a change.

The status action has the real times: look at `p95ms` in [s7 info](/node-red-contrib-s7-rust/nodes/info/#monitor-the-connection).

The package itself needs little time. In a test with a simulated CPU in the same process, one read took:

| 1 tag | 1000 tags | 10 000 tags | 100 000 tags |
|---|---|---|---|
| 0.12 ms | 0.70 ms | 5.8 ms | 64 ms |

These numbers have no network and no PLC. They show only that Node-RED is not the limit.

## Time zone

With S7comm, `DT`, `DTL` and the PLC clock are in the time zone of the **Node-RED host**. A container is usually in UTC. Set the variable `TZ`:

```yaml
services:
  node-red:
    image: my-node-red
    environment:
      TZ: Europe/Madrid
```

[Data types](/node-red-contrib-s7-rust/reference/data-types/#date-and-time) explains the rules of both protocols.

## Logs

The messages go to the log of Node-RED. The field **Log** of the endpoint sets the level:

| Level | Use |
|---|---|
| `warn` | normal operation |
| `info` | also connections and reconnections |
| `debug` | to find a problem |
| `trace` | the messages of the protocol. They contain process data: do not publish this log. The log gets large: use it for some minutes. The messages of the login are not shown, but **versions up to 1.9.0** show them with S7CommPlus: such a log can contain data of the password |

The log of the endpoint is **not** in the debug panel. It is in the log of Node-RED: the terminal, `journalctl -u nodered -f`, or `docker logs -f <container>`.

## Monitoring

- `GET /s7rs/status/<endpoint id>` gives the state, the errors and the times. See [Admin API](/node-red-contrib-s7-rust/reference/admin-api/).
- Make an alarm on "no good value for 60 seconds", not only on "disconnected". See [Handle errors](/node-red-contrib-s7-rust/guides/errors/#know-that-the-data-is-old).

## Memory and stability

The protocols run in the process of Node-RED, in their own threads (one for each endpoint, and one for each watch, alarms, brcv and urcv node). They do not block the event loop. A fatal error in native code would stop Node-RED, as with
each native addon: run Node-RED with a service manager that starts it again (systemd, or `restart: unless-stopped` in Docker).

## Before you go live

- [ ] The flow works with a simulator, and then with the real PLC in read only.
- [ ] Each write has its tag in the node, and the PLC program limits the value.
- [ ] A **catch** node handles the write errors, and `not confirmed` has its own way.
- [ ] The flow notices old data.
- [ ] S7CommPlus: TLS is on and the certificate is checked.
- [ ] The editor of Node-RED has a password.
- [ ] A copy of the flows **and** of `flows_cred.json` with its key is in the backup: the PLC passwords are there.
