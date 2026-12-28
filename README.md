# node-red-contrib-s7-rust

[![npm](https://img.shields.io/npm/v/node-red-contrib-s7-rust.svg)](https://www.npmjs.com/package/node-red-contrib-s7-rust)
[![CI](https://github.com/oriolrius/node-red-contrib-s7-rust/actions/workflows/ci.yml/badge.svg)](https://github.com/oriolrius/node-red-contrib-s7-rust/actions/workflows/ci.yml)
[![Security](https://github.com/oriolrius/node-red-contrib-s7-rust/actions/workflows/security.yml/badge.svg)](https://github.com/oriolrius/node-red-contrib-s7-rust/actions/workflows/security.yml)
[![CodeQL](https://github.com/oriolrius/node-red-contrib-s7-rust/actions/workflows/codeql.yml/badge.svg)](https://github.com/oriolrius/node-red-contrib-s7-rust/actions/workflows/codeql.yml)
[![Fuzz](https://github.com/oriolrius/node-red-contrib-s7-rust/actions/workflows/fuzz.yml/badge.svg)](https://github.com/oriolrius/node-red-contrib-s7-rust/actions/workflows/fuzz.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/oriolrius/node-red-contrib-s7-rust/badge)](https://scorecard.dev/viewer/?uri=github.com/oriolrius/node-red-contrib-s7-rust)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16456/badge)](https://www.bestpractices.dev/projects/16456)
[![License](https://img.shields.io/badge/license-LGPL--3.0-blue.svg)](LICENSE)

Read, write and watch Siemens S7 PLCs from [Node-RED](https://nodered.org): S7-1200, S7-1500, S7-300, S7-400, S7-200
and LOGO! 8.

**[Read the manual →](https://oriolrius.github.io/node-red-contrib-s7-rust/)**

![A Node-RED flow reads three symbols of an S7-1500 and the debug panel shows the values](https://raw.githubusercontent.com/oriolrius/node-red-contrib-s7-rust/main/site/src/assets/shots/flow-quick-start.png)

- **Names of the PLC**: `"Line1".speed` or `Motor_On` from optimized DBs of an S7-1200/1500, without PUT/GET.
- **Structures and whole DBs** as JavaScript objects.
- **Only the changes**: the addon compares the values, or the PLC sends them.
- **Alarms** with acknowledgement, **diagnostics**, and data blocks with `BSEND`/`BRCV` and `USEND`/`URCV`.
- **TLS 1.3**, access level password and a check of the PLC certificate (S7CommPlus).

The protocols are written in Rust and run inside Node-RED. The package has no runtime dependency, and the installation
needs no compiler.

## Requirements

| | |
|---|---|
| Computer | **Linux x64 only**: glibc ≥ 2.28 (Debian 10, Ubuntu 20.04, RHEL 8 or newer) or musl (Alpine, the official Docker image of Node-RED) |
| Node-RED | 4.0 or newer (tested with 4 and 5) |
| Node.js | 18 or newer (Node-RED 5 needs 22.9 or newer) |

Windows, macOS and ARM (for example a Raspberry Pi) are not supported.

## Install

In the Node-RED editor: **Menu → Manage palette → Install**, and search `node-red-contrib-s7-rust`. Or in the
Node-RED user directory (usually `~/.node-red`):

```sh
npm install node-red-contrib-s7-rust
```

After npm, restart Node-RED. The nodes are in the **network** category. [More about the installation](https://oriolrius.github.io/node-red-contrib-s7-rust/start/install/).

## Which protocol?

| Your PLC | Protocol | In the PLC |
|---|---|---|
| S7-1200, S7-1500 | **S7CommPlus**: names of the project, optimized DBs | nothing. Turn on TLS in the endpoint (S7-1500 V2.9 or newer, S7-1200 V4.5 or newer, each S7-1200 G2) |
| S7-1200, S7-1500, only addresses | **S7comm** | permit PUT/GET, and turn off *Optimized block access* of the DB |
| S7-300, S7-400, S7-200, LOGO! 8 | **S7comm**: addresses, or names that you give in the endpoint | S7-300: slot 2. S7-400: slot 3. LOGO! and S7-200: TSAPs |
| The program sends the data (`BSEND`, `USEND`) | **S7 partner** | an S7 connection |

[Choose a protocol](https://oriolrius.github.io/node-red-contrib-s7-rust/start/protocols/) and prepare the PLC:
[S7-1200/1500](https://oriolrius.github.io/node-red-contrib-s7-rust/plc/s7-1200-1500/),
[S7-300/400](https://oriolrius.github.io/node-red-contrib-s7-rust/plc/s7-300-400/),
[LOGO! 8 and S7-200](https://oriolrius.github.io/node-red-contrib-s7-rust/plc/logo-s7-200/).

## Read your first tag

1. Put an **inject**, an **s7 read** and a **debug** node in a flow, and connect them.
2. In **s7 read**, add an endpoint: the protocol, and the IP address of the PLC.
3. Write one tag in each line, for example `"Line1".speed` (S7CommPlus) or `DB1.DBW2:int` (S7comm).
4. Deploy. The status of the node becomes green.
5. Select the button of the inject node. The debug panel shows the value.

A bad tag gives `null` and a text in `msg.s7.errors`; the other tags continue. The
[first flow, step by step](https://oriolrius.github.io/node-red-contrib-s7-rust/start/quick-start/) has the images, and
**Menu → Import → Examples** has eight flows.

## Nodes

| Node | Function |
|---|---|
| [s7 endpoint](https://oriolrius.github.io/node-red-contrib-s7-rust/nodes/endpoint/) | The connection to one PLC. All nodes with the same endpoint share it |
| [s7 read](https://oriolrius.github.io/node-red-contrib-s7-rust/nodes/read/) | Reads tags when a message arrives |
| [s7 write](https://oriolrius.github.io/node-red-contrib-s7-rust/nodes/write/) | Writes one or more tags. The message continues only when all writes are good |
| [s7 watch](https://oriolrius.github.io/node-red-contrib-s7-rust/nodes/watch/) | Sends a message when a value changes |
| [s7 alarms](https://oriolrius.github.io/node-red-contrib-s7-rust/nodes/alarms/) | Sends the alarms of the PLC, and acknowledges them |
| [s7 info](https://oriolrius.github.io/node-red-contrib-s7-rust/nodes/info/) | Diagnostics, list of symbols, certificate, clock |
| [s7 bsend, s7 brcv](https://oriolrius.github.io/node-red-contrib-s7-rust/nodes/bsend-brcv/) | Data blocks to and from the PLC program, with acknowledgement |
| [s7 usend, s7 urcv](https://oriolrius.github.io/node-red-contrib-s7-rust/nodes/usend-urcv/) | Up to four areas to and from the PLC program, without acknowledgement |

## Addresses

```text
"Line1".speed   "Line1".values[2]   Motor_On     names: from the PLC (S7CommPlus) or from the endpoint (S7comm)
"Line1"   "Line1".motor                          a whole DB or a structure: an object
DB1.DBX0.3  DB1.DBW2:int  DB1.DBD4:real          a bit, an Int, a Real in a DB
M0.0  MW10:int  IB0  QW4                         flags, inputs, outputs
DB1.DBW10[3]:int   DB1.DBB20:string[20]          an array, a text
DB1,REAL4  DB1,X0.3  MI14                        the syntax of nodes7
```

All forms: [Addresses](https://oriolrius.github.io/node-red-contrib-s7-rust/reference/addresses/) and
[Data types](https://oriolrius.github.io/node-red-contrib-s7-rust/reference/data-types/). Names for an S7-300/400:
[Tag names for S7comm](https://oriolrius.github.io/node-red-contrib-s7-rust/guides/tag-names/).

## Safety

- **`s7 write` writes to the PLC at once.** Test on a simulator before you write to a machine.
- After a lost answer, the error starts with `not confirmed`: the PLC can have the new value. The node does not write it again.
- The nodes **cannot** stop or start the CPU, and cannot load or read program blocks.
- S7comm has no encryption. With S7CommPlus and TLS, the certificate of the PLC is not checked until you select a check.
  Keep the PLC in its own network.

Read [Security and safety](https://oriolrius.github.io/node-red-contrib-s7-rust/guides/security/) before you use it in production.
To tell us about a vulnerability: [SECURITY.md](SECURITY.md).

## More in the manual

| | |
|---|---|
| Something does not work | [Troubleshooting](https://oriolrius.github.io/node-red-contrib-s7-rust/help/troubleshooting/), [error messages](https://oriolrius.github.io/node-red-contrib-s7-rust/reference/error-messages/), [questions](https://oriolrius.github.io/node-red-contrib-s7-rust/help/faq/) |
| Was my CPU tested? | [Compatibility](https://oriolrius.github.io/node-red-contrib-s7-rust/help/compatibility/) |
| Which functions of the protocols are there? | [Protocol coverage](https://oriolrius.github.io/node-red-contrib-s7-rust/reference/coverage/) |
| Production | [Use it in production](https://oriolrius.github.io/node-red-contrib-s7-rust/guides/production/), [handle errors](https://oriolrius.github.io/node-red-contrib-s7-rust/guides/errors/) |
| What changed | [CHANGELOG.md](CHANGELOG.md), [releases](https://github.com/oriolrius/node-red-contrib-s7-rust/releases) |

## Migration from @oriolrius/node-red-contrib-s7

This package is the next generation of
[@oriolrius/node-red-contrib-s7](https://www.npmjs.com/package/@oriolrius/node-red-contrib-s7). You can install the two together,
and move one flow at a time. The [migration guide](https://oriolrius.github.io/node-red-contrib-s7-rust/guides/migration/) shows the new
node for each old one, and how to keep the variable names.

## Contribute

> [!TIP]
> **Reviewers wanted.** Each change needs an approval from someone who is not its author. If you know Siemens S7, Rust or
> Node-RED, [review an open pull request](https://github.com/oriolrius/node-red-contrib-s7-rust/pulls), or take a function
> that is missing in the [protocol coverage](https://oriolrius.github.io/node-red-contrib-s7-rust/reference/coverage/).

A report "it works, or not, with CPU x and firmware y" also helps:
[open an issue](https://github.com/oriolrius/node-red-contrib-s7-rust/issues). [CONTRIBUTING.md](CONTRIBUTING.md) explains the build
from source, the tests and the rules.

## Author

A personal project of [Oriol Rius](https://oriolrius.cat), without commercial interest. Blog:
[oriolrius.blog](https://oriolrius.blog). Work: [oriolrius.me](https://oriolrius.me).

## License

[GNU Lesser General Public License v3.0 only](LICENSE) (`LGPL-3.0-only`), which adds permissions to the
[GNU GPL v3.0](COPYING). See [NOTICE](NOTICE). You can use the package in closed-source flows and applications. If you
distribute a changed version of the Rust crates or of the addon, publish the source code of your changes with the same license.

Siemens, SIMATIC, S7-1200, S7-1500, LOGO! and TIA Portal are trademarks of Siemens AG. This project is not affiliated
with Siemens AG.
