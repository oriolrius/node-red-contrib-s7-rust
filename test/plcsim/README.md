# PLCSIM test program

The test program of the live tests against PLCSIM Advanced: the blocks, how to load them,
and eleven scripts. `npm test` does not use them (it uses the fake PLCs).

> **The scripts write to the PLC. Use them only with a simulator.** `live_cyclic.js`, `live_alarms300.js`,
> `live_alarms400.js` and `live_memory.js` take the address from the command line and ignore `PLC_HOST`. Without an
> address, three of them use 192.168.0.10: make sure that it is your simulator.
> `live_alarms300.js` does not check that the CPU is a simulator: it writes MB300 and MD310, and acknowledges **all** alarms.

## Setup

| | |
|---|---|
| Simulator | PLCSIM Advanced V8, one instance (`plcsim01`), PLCSIM Virtual Ethernet Adapter |
| CPU | CPU 1513-1 PN (6ES7513-1AM03-0AB0), FW V3.0 in TIA Portal V21; PLCSIM reports FW S4.1 |
| Address | 192.168.0.1 |
| Security | the CPU accepts only TLS sessions ("the PLC refused the session without TLS"); turn on TLS in the endpoint. TIA Portal asks for a password for the confidential PLC configuration data before the first compile. |
| PUT/GET | not needed (S7CommPlus); S7comm reads of `TestAbs` need it |

## Blocks (`blocks/`, SIMATIC SD documents, UTF-8 with BOM)

| Block | Purpose |
|---|---|
| DB1 `TestAbs` | standard DB (absolute addresses): `b0`, `b1`, `i2`, `di4`, `r8`, `x12` with start values |
| DB2 `TestOpt` | optimized DB: Bool, Int, DInt, Real, LReal, Word, String[32] with start values |
| DB3 `SimTimers` | `t100 : TON_TIME`, a timer that runs all the time |
| DB4 `TestSub` | values that change: `tick` (+1 every 100 ms), `toggle` (every 1 s), `slow` (every 5 s), `rSine`; `sp` / `echo` (the PLC copies `sp` to `echo`: a write shows in the next read or notification); `alarmReq`, `alarmVal` (alarm `alReq`) |
| FB1 `AlarmGen` | two Program_Alarm: `alReq` on `"TestSub".alarmReq` with SD_1 = `alarmVal`, alarm class "Acknowledgement" (needs acknowledgement, see below); `alAuto` comes and goes every 5 s with SD_1 = `tick`, default class (no acknowledgement) |
| DB5 `AlarmGen_DB` | instance DB of `AlarmGen` |
| DB6 `PartnerData` | BSEND/BRCV test data: `sendReq`, `sendSize` (bytes, 16 by default, up to 2000), `sendBuf` (0xAB, the send count, then `i MOD 251`), `sendCount`, `recvBuf` (2000 bytes), `recvCount`; USEND/URCV: `usendReq`, `usendBuf` (10 bytes: 0xCD, the count, 2..9), `usendInt` (the count * 3), `usendCount`, `urcvBuf` (100 bytes), `urcvCount`; status fields |
| FB2 `PartnerComm` / DB7 `PartnerComm_DB` | `BSEND` R_ID 1 when a client sets `sendReq`, `BRCV` R_ID 2 always ready, `USEND` R_ID 3 (SD_1 `usendBuf`, SD_2 `usendInt`) when a client sets `usendReq`, `URCV` R_ID 4 (RD_1 `urcvBuf`) always ready, over the S7 connection ID 16#100 |
| DB8 `TestStruct` | optimized DB with structures, arrays of structures, arrays with 2 and 3 dimensions, and arrays of String and DTL (for `live_struct.js`) |
| DB9 `TestStd` | standard DB with every type, arrays and structures (for `live_names.js`). Its source is `../fixtures/TestStd.db`: import it as an external source and generate the block |
| DB10 `TestInst`, FB `TestFb` and its FBs | standard instance DB with all sections, FBs in the FB (standard and optimized), IEC timers and counters (for `live_names.js`). Source: `../fixtures/TestInst.scl` |
| OB1 `Main` | one SCL network: the timer, the values of `TestSub`, the `sp` -> `echo` copy, the calls of `AlarmGen_DB` and `PartnerComm_DB` |

The alarms have no texts (the TIA Portal Openness API cannot write instance texts); add them in
the TIA Portal alarm editor to test the texts.

Notes:

- An S7-1500 IEC timer updates `Q` and `ET` when the program reads them, so the pulse pattern
  `t(IN := NOT t.Q, ...)` does not work in SCL: `tick` comes from `ET` of a timer that runs all
  the time.
- A Bool of an optimized DB has the softdatatype BBool on the wire.
- The S7comm of PLCSIM Advanced (S7-1500, S7-1200 G2) answers error 0x8104 (not supported) to
  the S7-300/400 services cyclic data (userdata group 2), message service / ALARM_S and alarm
  query (group 4) and the protection password (group 5): test those on an S7-300/400 (or
  S7-PLCSIM, not PLCSIM Advanced). USEND/URCV works.

## S7-1200 G2

PLCSIM Advanced V8 also simulates the S7-1200 G2 (not the first S7-1200). Second instance: CPU type
`CPU1214C_DCDCDC`, address 192.168.0.2; TIA Portal project with 6ES7 214-1AH50-0XB0 FW V4.1.

- Access control off (`PlcAccessControlConfiguration` = `Disabled`): the CPU then answers the session
  request with the status 17 (no login necessary). PUT/GET on.
- DB1 `TestStruct`, DB2 `TestStd`, DB3 `TestInst`. This CPU has no `S5Time` and no `Date_And_Time`: delete
  those lines from the sources. Then `node test/plcsim/live_names.js 1200`.
- `TestSub`, `TestOpt`, `SimTimers`, `AlarmGen`, `AlarmGen_DB`, and `Main` without `PartnerComm_DB`:
  `PLC_HOST=192.168.0.2` with `live_struct.js`, `live_watch.js`, `live_alarms.js`, `live_cert.js`.
- Code blocks need the project option "Support simulation during block compilation". Openness can set it:
  service `PlcSimulationSettingsProvider` of the project.

## S7-300 with TIA Portal

TIA Portal V21 also loads an S7-300 into S7-PLCSIM V5.4: a project with the CPU 315-2 PN/DP
(6ES7 315-2EH14-0AB0 V3.2), the source `../fixtures/tia300.scl` (DB1 `TiaLayout`, DB2 `TiaInst`), the PG/PC
interface "PLCSIM" (it is there while S7-PLCSIM V5.4 runs), and the key switch of the simulator in RUN-P. Then
`node test/plcsim/live_names.js 300tia` (through NetToPLCsim).

## Load the program

With TIA Portal V21 and the TIA Portal Openness MCP server (or by hand in TIA Portal):

1. Open or create the project with the CPU above.
2. `ImportBlocksFromDocuments` with this `blocks/` directory (option `Override`). If the import of
   `AlarmGen` fails, import it as an SCL external source and generate the block
   (`ImportPlcExternalSource` + `GenerateBlocksFromExternalSource`), then create the instance DB
   (`CreateInstanceDB`).
3. Alarm class of `alReq` (the block source has no alarm class): with the project open in TIA
   Portal, `powershell -ExecutionPolicy Bypass -File test/plcsim/set-alarm-class.ps1 -ProjectPath
   <path>.ap21` (imports `alarm-classes.xlsx` with TIA Portal Openness; accept the Openness access
   dialog), or set it in TIA Portal (FB `AlarmGen`, alarm `alReq`, alarm class "Acknowledgement").
4. S7 connection for BSEND/BRCV (`S7_Connection_1`, ID 16#100, PLC TSAP 10.01, partner TSAP
   03.00, PLC passive): `powershell -ExecutionPolicy Bypass -File test/plcsim/add-s7-connection.ps1
   -ProjectPath <path>.ap21 -PartnerIp <PC address on the PLCSIM network>` (the TIA Portal MCP
   has no tool for connections). The PLC interface must be in a subnet (MCP `EnsureSubnet`).
5. `CompileAndDiagnosePlc`, `SaveProject`.
6. `DownloadToPlc` with `pgPcInterface = "PLCSIM"`: the automatic pick of the PG/PC interface can
   take another adapter (for example Hyper-V) and fail with "Connect to module failed". It loads
   the software only: after a change of the S7 connection or the network settings, use
   `test/plcsim/download-hw-sw.ps1 -ProjectPath <path>.ap21` (hardware and software).

To export the program again after a change: `ExportBlocksAsDocuments` to this directory.

## Scripts

Build the test addon first (`npm run test:node` builds `test/.bin/s7napi-test.node`). `live_watch.js`, `live_alarms.js`,
`live_usend.js`, `live_partner.js` and `live_cert.js` load the real nodes in a Node-RED runtime (node-red-node-test-helper).
The other scripts use the addon without Node-RED. `PLC_HOST` sets the PLC
address (default 192.168.0.1) of the scripts that have no `[host]` in the table. `live_names.js` has other defaults: 192.168.0.2 with `1200`, and
192.168.0.10 with `300` and `300tia`. `live_struct.js` and `live_names.js` find the test addon themselves.
`live_cyclic.js`, `live_memory.js`, `live_alarms300.js` and `live_alarms400.js` load the addon
of `npm run build`, or the one in `S7RS_NAPI`. That must be an absolute path. From the root of the repository:

```sh
S7RS_NAPI="$PWD/test/.bin/s7napi-test.node" node test/plcsim/live_cyclic.js 192.168.0.10
```


| Script | What it does |
|---|---|
| `node test/plcsim/live_watch.js [push\|poll]` | `s7 watch` on `TestSub` and `TestOpt.sText` (interval 100 ms), writes `sp = 1001` and a String with `s7 write`, prints the messages |
| `node test/plcsim/live_alarms.js [auto\|tia\|reference]` | `s7 alarms`, writes `alarmReq = true` / `false` with `s7 write`, acknowledges `alReq` (and `alAuto`: refused) with `msg.ack`, then lets `alReq` go before its acknowledgement and acknowledges it with `"all"`; prints the alarm events and the node status |
| `node test/plcsim/live_usend.js` | S7 partner endpoint: `s7 urcv` gets the PLC USEND (two areas: 10 bytes and an Int), `s7 usend` sends 100 bytes to the PLC URCV; checks both against `PartnerData`; prints `RESULT ok` |
| `node test/plcsim/live_partner.js [bytes]` | S7 partner endpoint: `s7 brcv` gets the PLC BSEND (`sendSize` = bytes, default 1800: fragmented), `s7 bsend` sends a block to the PLC BRCV; checks both against `PartnerData` (read with S7CommPlus); prints `RESULT ok` |
| `node test/plcsim/live_names.js` | S7-1500: writes each variable of `TestStd` and `TestInst` by symbol (S7CommPlus) and reads it by tag name (S7comm), and the other way; then restores the DB; needs PUT/GET. With the argument `300`: reads DB200 and the instance DB201 of an S7-300 (sources `../fixtures/layout.awl` and `instance.awl`, compile them with STEP 7) and compares them with the start values. With the argument `1200` or `300tia`: see "S7-1200 G2" and "S7-300 with TIA Portal" above |
| `node test/plcsim/live_struct.js` | writes and reads the whole DB `TestStruct`, a structure with some members and single elements, with a PLC subscription; then restores the DB; prints `RESULT ok` |
| `node test/plcsim/live_cert.js` | reads the PLC certificate (`s7 info` `certificate`), then connects with a pinned fingerprint, with the certificate as trusted certificate, with a wrong fingerprint and with a wrong certificate name; prints the state of each and `RESULT ok` |
| `node test/plcsim/live_memory.js [host] [slot]` | `compress` and `copyRamToRom` with the S7-300 of S7-PLCSIM V5.4 (default 192.168.0.10). It sends them only when the CPU is S7-PLCSIM, and checks that DB200 (`../fixtures/layout.awl`) keeps its values; prints `RESULT ok` |
| `node test/plcsim/live_cyclic.js [host] [cpu] [slot]` | cyclic data (`s7 watch` push mode, S7comm) with the S7-300 of S7-PLCSIM V5.4 (default 192.168.0.10): two subscriptions, writes MW202 ten times and prints the time to the message, then restores it. With `192.168.0.1 1500 1` it shows the fallback to cyclic reads |
| `node test/plcsim/live_alarms300.js [host] [cpu] [slot] [seconds]` | alarms of an S7-300 (`s7 alarms`, S7comm) in S7-PLCSIM V5.4 (default 192.168.0.10), with OB35 of `step7/alarms.awl` in the CPU: ALARM_SQ/S/DQ/D come and go, acknowledgement, a list of 60 alarms; with `seconds` it waits for a STOP/RUN that you do in the simulator; prints `RESULT ok` |
| `node test/plcsim/live_alarms400.js <host> [slot]` | alarms of an S7-400 (`s7 alarms`, S7comm) in S7-PLCSIM V5.4, with `step7/alarms400.awl` in the CPU (tested with a CPU 414-3 PN/DP): ALARM, ALARM_8, ALARM_8P, NOTIFY, NOTIFY_8P and ALARM_SQ/S/DQ/D come and go. It writes only when the CPU is S7-PLCSIM with this program. PLCSIM refuses the acknowledgement of the SFB alarms (0x0A); prints `RESULT ok` |

`step7/alarms.awl` is an STL source for STEP 7 V5.x: put SFC17, SFC18, SFC107 and SFC108 of the Standard
Library in the block folder, compile it, load OB35 and use the scan mode "continuous" (in "single scan" OB35 does
not run). M300.0–M300.3 raise one alarm of each type, M300.4 raises 60 alarms.

`step7/alarms400.awl` is the source for an S7-400: also put SFB31 and SFB33 to SFB36 in the block folder and
download the instance DBs before OB35. STEP 7 does not take a constant EV_ID for the SFBs in a source; the
message number is written to the instance DB first (STEP 7 can replace it with its own number).

Expected: push mode sends all tags first, then `tick` / `rSine` every 100 ms and the writes about
100 ms later; `alReq` comes about 20 ms after the write of `alarmReq = true` with the value
`[4, 210]` (1234) and goes after `false`; `alAuto` comes and goes every 5 s. The PLC certificate
of PLCSIM is self-signed (CN `PLC-1/Communication-1`, `IP:192.168.0.1`). With "Use global security
settings for certificate manager" (TIA Portal, CPU properties, Protection & Security, Certificate
manager) the project CA ("Siemens TIA Project- <project>- (EC)-n") signs it; export the CA in
Security settings, Security features, Certificate manager, to test *trusted certificate or
project CA* with it. TIA Portal Openness V21 has no API for the global certificate manager, and
a download after a change of the PLC certificate needs the trust dialog of TIA Portal.
