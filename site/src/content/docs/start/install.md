---
title: Install
description: Requirements and installation of node-red-contrib-s7-rust with the palette manager, npm or Docker.
---

## Requirements

| Part | Requirement |
|---|---|
| Operating system | Linux on x86-64 |
| C library | glibc 2.28 or newer (Debian 10, Ubuntu 20.04, RHEL 8 and newer), or musl (Alpine) |
| Node.js | 18 or newer. Node-RED 5 needs 22.9 or newer |
| Node-RED | 4.0 or newer |
| Network | TCP port 102 from Node-RED to the PLC |

The package has no dependencies and needs no compiler: the binaries are in it.

:::caution[Not supported]
Windows, macOS and ARM (Raspberry Pi) have no binary. npm refuses the installation there with `EBADPLATFORM`. On Windows, use
WSL2 or Docker.
:::

## Install the nodes

### In the editor

1. Open **Menu → Manage palette → Install**.
2. Search `node-red-contrib-s7-rust`.
3. Select **install**. The nodes are ready without a restart.

### On the command line

Run npm in the user directory of Node-RED, then restart Node-RED:

```sh
cd ~/.node-red
npm install node-red-contrib-s7-rust
```

### In Docker

The official image is Alpine Linux, which is supported. Add the package to your own image:

```dockerfile
FROM nodered/node-red:latest
RUN npm install node-red-contrib-s7-rust
```

A container on the default bridge network can usually reach a PLC: Node-RED opens the connection, also for S7 partner. No published port is
necessary for port 102.

### Without internet

On a computer with internet, get the package file. Then copy it to the Node-RED host and install it:

```sh
npm pack node-red-contrib-s7-rust          # with internet
cd ~/.node-red && npm install /path/to/node-red-contrib-s7-rust-X.Y.Z.tgz
```

## Check the installation

The nodes are in the category **network** of the palette. Write `s7` in the search field.

![The S7 nodes in the palette](../../../assets/shots/palette.png)

| Node | Function |
|---|---|
| [s7 read](/node-red-contrib-s7-rust/nodes/read/) | Reads tags when a message arrives |
| [s7 write](/node-red-contrib-s7-rust/nodes/write/) | Writes one tag or more |
| [s7 watch](/node-red-contrib-s7-rust/nodes/watch/) | Sends a message when a value changes |
| [s7 info](/node-red-contrib-s7-rust/nodes/info/) | Diagnostics, symbols, clock |
| [s7 alarms](/node-red-contrib-s7-rust/nodes/alarms/) | PLC alarms and their acknowledgement |
| [s7 bsend, s7 brcv](/node-red-contrib-s7-rust/nodes/bsend-brcv/) | Data blocks to and from the PLC program |
| [s7 usend, s7 urcv](/node-red-contrib-s7-rust/nodes/usend-urcv/) | Short data without acknowledgement |

The connection is a configuration node, the [s7 endpoint](/node-red-contrib-s7-rust/nodes/endpoint/). You make it from the field **PLC** of any of these nodes.

## Update

Update in **Manage palette**, or run `npm install node-red-contrib-s7-rust@latest`. **Restart Node-RED after an update**: a native
addon stays loaded until the process ends. The
[releases](https://github.com/oriolrius/node-red-contrib-s7-rust/releases) have the upgrade notes.

Next: [choose a protocol](/node-red-contrib-s7-rust/start/protocols/).
