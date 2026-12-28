---
title: Admin API
description: Two read-only HTTP routes for the status and the diagnostics of an S7 endpoint.
---

The package adds two routes to the admin API of Node-RED, for the editor and for your monitoring.

| Route | Gives |
|---|---|
| `GET /s7rs/status/<id>` | the state of the endpoint, as the [status](/node-red-contrib-s7-rust/reference/info-actions/#status) action |
| `GET /s7rs/call/<id>/<action>` | the result of a read-only [info action](/node-red-contrib-s7-rust/reference/info-actions/) |

`<id>` is the id of the endpoint node. In the editor, open the endpoint and select the tab **Description**, or look for it in the exported flow (`"type": "s7rs-endpoint"`).

```sh
curl -H "Authorization: Bearer $TOKEN" http://localhost:1880/s7rs/status/4f1c2d3e4a5b6c7d
curl -H "Authorization: Bearer $TOKEN" 'http://localhost:1880/s7rs/call/4f1c2d3e4a5b6c7d/diagBuffer?count=5'
```

Arguments go in the query. When `httpAdminRoot` is set, put it before the path.

## Permission

The routes use `adminAuth` of Node-RED, with the permission `s7rs-endpoint.read`. **Without `adminAuth`, all who can reach Node-RED can use them**, as the editor itself. To get a token, see
[Admin API authentication](https://nodered.org/docs/api/admin/oauth).

## Permitted actions

`identify`, `cpuState`, `szl`, `szlList`, `clock`, `diagnostics`, `diagBuffer`, `blocks`, `listBlocks`, `blockInfo`, `info`, `certificate`, `limits`, `dbs`, `browse`, `alarms`, `links`, `resolve`, `names`.

An action that writes is refused. The query has only texts, thus `alarms?all=true` has no effect: use an s7 info node for that.

## Answers

| Status | Body |
|---|---|
| 200 | the result, JSON |
| 400 | `{"error": "action … not allowed here"}` |
| 401, 403 | no token, or no permission |
| 404 | `{"error": "endpoint not deployed"}` |
| 500 | `{"error": "…"}`: the action failed. See [Error messages](/node-red-contrib-s7-rust/reference/error-messages/) |
