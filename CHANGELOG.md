# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.9.3] - 2026-12-29

No change in the behaviour of the nodes or in the editor.

### Changed

- The binaries are built with Rust 1.101.0 (before: 1.100.0). One line of `crates/s7napi/src/partner.rs` changed for a new
  clippy lint; the result is the same.

## [1.9.2] - 2026-12-29

No change in the nodes, in the Rust code or in the editor.

### Changed

- The binaries are built with cargo-zigbuild 0.25.1 (before: 0.24.1).
- CI: `actions/setup-node` 7.2.0 and CodeQL Action 4.39.7 (corrects GHSA-r4rr-x8p7-qv2x).
- Development dependencies: the tests use Node-RED 5.0.12 and 4.1.20, and an empty local package in place of `npm`;
  `tar` and `parse5` have security fixes, and `cheerio` is newer to work with `parse5` 8. The development dependencies
  still contain vulnerable versions of `domutils` and `css-what`, because the corrected versions break the HTML node of
  Node-RED. The published package has no runtime dependencies.

## [1.9.1] - 2026-12-29

### Added

- A manual: <https://oriolrius.github.io/node-red-contrib-s7-rust/>, with the preparation of each PLC family,
  a page for each node, guides, the error messages and the tested CPUs. The README is now short, and the help of each
  node has a link to its page.
- The example 05 (alarms) acknowledges the alarms and shows the result.

### Changed

- Editor help: corrected texts (`msg.rid` replaces the R_ID of the node, `cpuState` over S7CommPlus never says STOP, the
  default slot of an S7-400 is 3, a write of more tags is not one transaction, the messages of an acknowledgement).
- The example 03 (S7CommPlus) uses TLS.

### Fixed

- S7CommPlus: with the log level `trace`, the log does not show the messages of the login. Before, the log of a CPU with
  the old login had enough data to calculate the SHA-1 of the password. If you published such a log, change the password.
- `s7 write`: a `Uint8Array` (and the other typed arrays) is an array of values, also with the tag in `msg.topic`.
  Before, the node took its indexes for tags.
- `s7 write`: a text with leading zeros is a decimal number: `"010"` writes 10. Before it was octal and wrote 8, and
  `"08"` was an error. Use `0o`, `0x` or `0b` for another base. This is also for the numeric code of a `CHAR` at an address, and
  for a numeric block type of `s7 info` (`listBlocks`, `blockInfo`): `"010"` was OB (8) and is now DB (10).
- S7CommPlus: `s7 watch` in mode "PLC subscription" and `s7 alarms` (S7-1500) stopped without an error after
  about 256 notifications of the PLC, while the endpoint stayed connected: 26 seconds with changes every 100 ms.
  The PLC sends notifications up to a credit limit that the client renews. The limit goes from 250 to 0, and the
  client did not renew the limit 0. Now it does. Measured with a simulated S7-1500 (PLCSIM Advanced): 574
  notifications without a gap, before 256. A renewal that times out now also closes the connection, and the
  endpoint connects and subscribes again.

## [1.9.0] - 2026-12-28

### Fixed

- S7CommPlus: the endpoint connects to an S7-1200 G2 or S7-1500 whose access control is disabled
  in TIA Portal (an option of the newer firmware). Before, every connection failed with
  `CreateObject returned 0x60228000012b0011`: the PLC made the session and said that it needs no login,
  and the driver took this answer as an error. Checked with a simulated CPU 1214C G2 (FW V4.1) and a
  simulated CPU 1513 (FW V4.0).
- S7comm: the CPU family S7-1200 accepts `LINT`, `LWORD`, `LTIME`, `LTOD` and `LDT`. The S7-1200 G2 has
  these types. Before, these tags gave "s7-1200 does not support". A first generation S7-1200 has no
  variables of these types: a tag with such a type reads the 8 bytes at the address.
- S7comm tag names: sources of TIA Portal for an S7-300/400 with `TON`, `TP`, `TOF`, `CTU`, `CTD` or `CTUD` in
  an FB. Before, the instance DB gave "type TON is not supported".

### Changed

- S7comm tag names with an S7-300/400: a DB of `TON`, `TP`, `TOF`, `CTU`, `CTD` or `CTUD` gives an error when the
  symbol table gives this name to another block than the standard SFB.

### Tested

- An S7-300 (CPU 315-2 PN/DP) with a program of TIA Portal V21, in S7-PLCSIM V5.4: tag names of a DB and of
  an instance DB, read only.
- A simulated S7-1200 G2 (CPU 1214C, FW V4.1, PLCSIM Advanced V8): S7CommPlus read, write, watch,
  structures, alarms and certificate checks; S7comm tag names (264 variables of a standard DB and an
  instance DB, read and written in both directions). No test with a real S7-1200 G2.

## [1.8.0] - 2026-12-27

### Added

- `s7 info` with an S7-300/400: actions `compress` (compress the memory) and `copyRamToRom` (copy the
  work memory to the load memory). They are off by default: allow them in the endpoint. Tested with a
  simulated S7-300 (CPU 319, S7-PLCSIM V5.4), which accepts both but does not show its load memory: the
  result of the copy is not checked, and nothing was tested with a real CPU. Rust crate `s7`: `Conn::compress` and `Conn::copy_ram_to_rom`.

## [1.7.0] - 2026-12-27

### Added

- S7comm tag names: instance DBs. Add the source of the FB (`.scl`, `.awl`), and the endpoint
  calculates the addresses of its inputs, outputs and static variables, also of FBs, IEC timers and
  counters and SFB 0 to 5 in it. The addresses are checked with an S7-1500 (PLCSIM Advanced) and a
  CPU 319 (S7-PLCSIM V5.4).

### Fixed

- S7CommPlus: `s7 info` → `browse` lists the elements of an array of FB instances with their index
  (`"DB".pumps[1].speed`), and these symbols can be read and written. Before, the index was not there
  and the symbol did not work.
- S7CommPlus: `s7 info` → `browse` gives the correct `stdOffset` and `stdBit` in an instance DB after an
  FB with optimized access (`R_TRIG`, for example). The variables of such an FB have no `stdOffset`: they
  have no address. Before, all the addresses after it were wrong.
- S7comm tag names: a source of a DB or a type kept no member with the name `name`, `version`, `author` or
  `family` when `STRUCT` was in the first line, and the addresses after it were wrong. An attribute
  without its `}` is now an error. Before, the variables up to the next `}` were not there.
  A text that does not end in its line and an `S7_Optimized_Access` that is not readable are errors too.

## [1.6.0] - 2026-12-27

### Added

- S7comm: tag names. The new field "Tag names" of the endpoint takes `name = address` lines, the symbol
  table of STEP 7 (`.sdf`, `.asc`, `.seq`), rows of a PLC tag table of TIA Portal, and sources of DBs and
  types of both. `s7 read`, `s7 write` and `s7 watch` then take `Speed`, `"Motors".pump[2].speed`, a
  structure or a whole DB, as with S7CommPlus. `s7 info` → `names` lists them. The addresses are
  checked with an S7-1500 (PLCSIM Advanced) and a CPU 319 (S7-PLCSIM V5.4).
- S7CommPlus: `s7 read`, `s7 watch` and `s7 write` with a structure (`"DB".st`), a whole DB
  (`"DB"`), an array of structures and an array with more dimensions. The value is an object (or
  nested arrays). A write can have only some members of a structure. Before, these symbols gave the
  error "is a struct, give a member", "is a DB, give a member" or "needs an index".
- Rust crate `s7plus`: `Client::resolve_symbol`, module `tree` (`Symbol`, `Group`, `Shape`) and
  `encode_plc_items`. Rust crate `s7`: `Val::Obj`.
- `s7 info` with S7comm: action `diagnostics` (LEDs, cycle time of OB1, protection level, position
  of the mode selector, memory) and action `diagBuffer {count}` (the last entries of the diagnostic
  buffer of an S7-300/400, with a text for the common events, for example why the CPU is in STOP).
  Both only read, so the admin API permits them. Tested with a CPU 319-3 and a CPU 414-3 in
  S7-PLCSIM V5.4. A simulated S7-1500 gives only the state and the LEDs.
- S7comm: type `sint` (`DB1.DBB0:sint`), and writes of `s5time` (ms, or a text such as `S5T#2m`). The
  time base is the finest one that holds the value (10 ms to 9990 s).
- Rust crate `s7`: module `diag` (`Conn::diag_buffer`, `leds`, `cycle_time`, `protection`, `memory`).

### Fixed

- S7comm: `STRING` and `CHAR` are Latin-1, as in the PLC and in S7CommPlus. Before, a read of `ñ` gave
  `\uFFFD` and a write sent two UTF-8 bytes, which the PLC and an HMI show as `Ã±`. A character that is
  not in Latin-1 (`€`) gives an error: use `WSTRING`.
- S7comm: a write of a text keeps the spaces at its start and end, and an array of `CHAR` or `STRING`
  can have elements with a comma or a space.
- S7comm: a `STRING` can have 254 characters (before, more than 210 was refused, also `DB1,S0.254`).
- S7comm: a write of an array or text that is larger than the PDU (212 bytes with most S7-300 and
  S7-1200) goes in several requests, as a read does. Before, it failed with "exceeds PDU limit", and
  the other tags of the message were not written. The PLC program can see the first part before the
  last one.
- S7comm: an array of `STRING[n]` where `n` is odd (`DB1.DBB0[2]:string[3]`) uses the addresses of the
  PLC: each element starts at an even byte. Before, the second element and the next ones were wrong.
- S7comm: a duration with several large parts gives an error. Before, their sum could wrap to 0.
- S7comm: a number that is too large for `TIME`, `LTIME`, `TOD` or `LTOD` gives an error. Before, it
  could wrap and write another time.
- S7CommPlus: `s7 info` → `browse` gives the correct `stdOffset` and `stdBit` for the elements of an
  array of `Bool` or `String` in a DB without optimized access (compared with an S7-1500 in PLCSIM
  Advanced).
- S7CommPlus symbols: a write of a `DTL`, `DATE`, `LDT` or `DATE_AND_TIME` takes a `Date` and an ISO
  text with `Z` or an offset (`+01:00`), also the text that a read gives. Before, it gave "bad
  date/time". The time is written as UTC.
- S7CommPlus symbols: an element of an array of `DTL` (`"DB".stamps[1]`) can be read and written, and
  `browse` gives its address. Before, the read used a wrong address, failed with "short buffer" and
  closed the connection.
- S7CommPlus symbols: a `STRING` or `WSTRING` that is a member of a structure can be written. Before,
  the maximum length was wrong (two more) and the PLC refused the write.
- S7CommPlus symbols: a whole array of `STRING`, `WSTRING` or `DTL` can be read and written, a
  `CHAR` array can have a comma, and an `LTIME` or `LTOD` can have a fraction of a millisecond.
- S7CommPlus: when the connection is lost while the node looks for the symbols of a request, the
  request uses the addresses of the new session. Before, a symbol that was already known could keep
  its old address, and after a download this address can be another variable.
- S7CommPlus symbols: a write of a `LINT` or `LTIME` (ns) of 2^55 (36028797018963968) or more, or of
  -2^55 or less, sent a wrong value to the PLC. Now it is correct in the full 64-bit range (tested
  with an S7-1500 in PLCSIM Advanced).
- S7CommPlus symbols: an `LTIME` or `LTOD` with a fraction of a millisecond has all its digits. When a
  JavaScript number cannot hold them (more than about 100 days with ns), the value is a string, as
  for a large `LINT`. Before, the last digits could change.
- After a deploy that opens an endpoint again, the nodes could show "disconnected" while the connection
  was good: the last state of the old connection came after the first states of the new one.
- S7CommPlus symbols: a write of an `S5TIME` uses the finest time base that holds the value. Before, a
  value that is not a multiple of its time base lost more: 12.34 s was written as 10 s, now as 12.3 s.
- S7CommPlus symbols: a `TIME`, `LTIME` or `LTOD` outside the 64-bit range and a number too large for a
  `REAL` or `LREAL` give an error. Before, the maximum duration or infinity was written.
- `s7 alarms` with an S7-400 (S7comm): the messages of `ALARM` (SFB 33) arrive. Before, only the
  alarm list showed them, because this block uses its own message type.

### Changed

- S7-400: cyclic data, alarms and `NOTIFY` are now tested with a CPU 414-3 in S7-PLCSIM V5.4
  (`test/plcsim/live_alarms400.js`). This simulated CPU refuses the acknowledgement of `ALARM`,
  `ALARM_8` and `ALARM_8P` (result 10, no such alarm); it is not tested with a real CPU.

## [1.5.0] - 2026-12-27

### Added

- `s7 watch`, mode "PLC subscription", with an S7-300/400 (S7comm cyclic data): the PLC sends the
  values at the period of the node, without read requests. All watch nodes of an endpoint share
  one more connection. When the CPU does not have the service (S7-1200/1500) or has no free cyclic
  job, the node reads cyclically and logs a warning. Before, this mode always read cyclically with
  S7comm.
- `s7 alarms` with an S7-300/400 (S7comm): the messages of `ALARM_S`, `ALARM_SQ`, `ALARM_D` and
  `ALARM_DQ`, and of `ALARM_8` and `NOTIFY` (S7-400), with the active alarms at start and the
  acknowledgement (`msg.ack`). `s7 info`: actions `alarms` and `acknowledge` with S7comm. All alarm
  nodes of an endpoint share one more connection. Tested with an S7-300 in S7-PLCSIM V5.4; `ALARM_8`
  and `NOTIFY` are not tested with a CPU. Before, the node gave the error "alarms need S7CommPlus".
- `s7 endpoint` with S7comm and an S7-300/400: password of the CPU protection level. The endpoint
  sends it on each connection (also for cyclic data and alarms). After a refusal it stays
  disconnected and tries again after 30 seconds. Not tested with a CPU that has a password: the
  request was checked with a fake CPU, and the simulated S7-300 answers it with "password not
  correct". Other CPU families with S7comm do not use a stored password.
- Rust crate `s7`: `DialOptions::password`, `EndpointConfig::password` and the type `Password`.
- Rust crate `s7`: modules `cyclic` (`Cyclic`) and `alarms` (`Alarms`,
  `Conn::active_alarms`).

## [1.4.2] - 2026-12-26

### Security

- `serde_json` 1.0.157 fixes RUSTSEC-2026-0649, RUSTSEC-2026-0650 and RUSTSEC-2026-0659.
  Yanked versions of `serde` and `pin-project-lite` are replaced.

### Changed

- Dates and times use the crate `jiff` for the local time zone; the unmaintained `chrono`
  (RUSTSEC-2026-0543) is removed, and `cargo audit` has no ignored advisory any more. Text
  formats, DST rules and the values on the wire stay the same (#37). The differences:
  - `setClock` with a wrong `time` has a clearer error text, and refuses the second `60`.
  - `TZ` with a POSIX rule whose two DST dates are close together or at the end of the year
    (for example `ABC5DEF,M3.2.0,M3.2.1`, or the day `365`): the offset can be the other one, also
    for most of the year. Then DT, DTL and clock writes differ by the DST step.
  - `TZ` with a `right/` zone (with leap seconds): the DST change is up to 27 seconds late or
    early, because the leap seconds of the file are not used.
  - From 2038 (with a POSIX rule in `TZ`: in all years), one second per year is different in 12
    zones south of the equator: the first
    second of the hour that DST skips, a local time that does not exist. It now follows the same
    rule as before 2038 and as in all other zones: it is the instant of the change.
    - Australia (with Lord Howe, Macquarie and Norfolk Island) and New Zealand (with Chatham):
      before, it was an earlier instant. DT and DTL writes of exactly this local time have other
      bytes. Example: Sydney, 2038-10-03 02:00:00 is written as 03:00:00, before as 01:00:00.
    - Chile (Santiago, Easter Island): the instant and the bytes are the same; only the text
      shows the offset before the change (00:00 -04:00, before 01:00 -03:00).
- `rustls` 0.23.49: TLS connections (S7CommPlus) offer the key exchange P-384 first, before
  X25519. A PLC that wants another one asks for it, which costs one more round trip when the
  connection opens. `napi` 3.18.0, `socket2` 0.6.7 and other crates are updated.
- Rust crate `s7`: the types `s7::Time` and `s7::SignedDuration` replace `chrono::DateTime` and
  `chrono::TimeDelta` in the public functions; `Zone::Fixed` has the offset in seconds.

### Fixed

- `clock` and `syncClock` read the correct year when the PLC leaves garbage in the century byte
  of the clock record. With S7-PLCSIM V5.4 the year was 15926 instead of 2026, so `syncClock`
  set the clock on every call, also when the offset was below the threshold.

## [1.4.1] - 2026-11-17

### Fixed

- A write is not sent again when its answer does not come. Before, the client reconnected and
  sent the write again after a timeout, also when the PLC had already done it, and the node
  reported success. A second write can overwrite a value that the PLC changed in the meantime
  (for example a command bit that the PLC reset). Now the write fails with an error that starts
  with `not confirmed`. A failure before the request reaches the socket (a dead connection) is
  still retried. This applies to `s7 write`, the `setClock` action and the clock set of
  `syncClock` (`s7 info`, S7; the clock read of `syncClock` is still retried), to writes and
  alarm acknowledgement (S7CommPlus), and to `Poller::write` of the crate.
- An answer with another PDU reference than its request is refused (transport error: the
  client reconnects). Before, it was taken as the answer.
- When a flow is removed or redeployed, a connection attempt in progress stops at once. Before,
  the connection thread made its remaining attempts (for example two COTP connects) after the
  endpoint was closed.
- Rust crate `s7`: `Client::run_once` (no repeat after the request was sent), `Client::cancel`,
  `Conn::requests_sent`; the fake CPU can lose the answer of a write
  (`set_silent_writes_n`) and answer with a wrong PDU reference (`set_bad_ref_n`).

Found by the independent tests of
[Missel2/s7-compatibility-lab](https://github.com/Missel2/s7-compatibility-lab) (wrong PDU
reference, lost write acknowledgement, reconnect after flow removal); their tests pass with
this change.

### Changed

- CI: `cargo audit` ignores RUSTSEC-2026-0543 (`chrono` is unmaintained; informational, no
  vulnerability) until the move to `jiff` or `time` (#37).

## [1.4.0] - 2026-11-13

### Added

- USEND / URCV on the S7 partner endpoint: two nodes. `s7 urcv` sends a message for each PLC
  `USEND` (`msg.payload` Buffer for one area, an array of Buffers for two to four; `msg.areas`
  with the transport size of each area; filter by R_ID); `s7 usend` sends `msg.payload` (a
  Buffer, byte array or string, or an array of up to four) to a PLC `URCV`. USEND is not
  acknowledged and must fit in one PDU. An S7-1500 URCV takes the data only when each area has
  the exact length of its RD_i.
- Status of an S7 partner endpoint (`s7 info` action `status`, admin API): `usendsReceived`,
  `usendsDropped` and `receivers` (the number of `s7 brcv` and `s7 urcv` subscriptions).
- Rust crate `s7`: `partner::Partner::usend`, `Partner::recv` returns `Message::Block` or
  `Message::Usend` (before: `Block`), `Area`, `Usend`; the fake partner PLC sends and receives
  USENDs. The frame layout was taken from PLCSIM Advanced V8 (S7-1500, FW S4.1): parameters
  `00 01 12 06 13 00 <R_ID>`, data `FF 02 <count>` and per area `00 <transport size> <length>`.
- `test/plcsim`: USEND R_ID 3 / URCV R_ID 4 in FB `PartnerComm`, `live_usend.js`; example flow
  "07 - USEND and URCV". Tested on PLCSIM Advanced V8: both ways.

## [1.3.0] - 2026-11-13

### Added

- `s7 alarms`: acknowledges alarms. An input message with `msg.ack` (an alarm id `"0x…"`, a list of
  ids, or `"all"` / `true`: every alarm that waits for acknowledgement) acknowledges the coming
  state, as the TIA Portal alarm display does. The node sends `state: "acknowledged"` or
  `"ackFailed"` (`payload.ackResult`: the PLC refuses an alarm whose class needs no
  acknowledgement) per alarm. Alarm messages have `payload.acknowledged`. An alarm that went
  before its acknowledgement stays in the node list until it is acknowledged (the PLC keeps it
  too); the status shows the active alarms and how many wait for acknowledgement.
- `s7 info`: action `acknowledge {ids, all}` (writes; the admin API refuses it).
- Rust crate `s7plus`: `Client::acknowledge_alarms` (CreateObject of an AckJob, class 3636, under
  the alarm subsystem; at most 100 alarms per job, like TIA Portal), `decode_ack_job`,
  `AckResult`; arrays of structs (dynamic array, flags 0x20) are encoded and decoded with the
  struct id once after the datatype, then the count and the members of each element. The fake
  PLC has alarms with acknowledgement (`raise_alarm_ack`) and answers AckJobs.
- `test/plcsim`: `set-alarm-class.ps1` and `alarm-classes.xlsx` give `alReq` the alarm class
  "Acknowledgement"; `live_alarms.js` acknowledges it. Tested on PLCSIM Advanced V8 (S7-1500,
  FW S4.1): acknowledged in about 15 ms; an alarm of a class without acknowledgement gives
  `ackFailed` (0x8005).
- BSEND / BRCV (S7 communication over an S7 connection): the endpoint protocol "S7 partner" and
  two nodes. `s7 brcv` sends a message for each block of a PLC `BSEND` (`msg.payload` Buffer,
  `msg.rid`; filter by R_ID); `s7 bsend` sends `msg.payload` (Buffer, byte array or string) to a
  PLC `BRCV` with the R_ID of the node or `msg.rid`. Blocks up to 65534 bytes, in fragments of
  the PDU size. Node-RED connects actively with the TSAPs of the S7 connection and connects again
  after a loss. Blocks that come before the first `s7 brcv` node starts go to that node.
- Rust crate `s7`: `partner::Partner` (connect, `recv`, `send`) and a fake PLC
  (`partner_fake`). The acknowledgement of a fragmented block carries the IDSeq of the fragments
  as its sequence and the PDU reference of the request, as an S7-1500 does (snap7 uses a new
  sequence; PLCSIM then stops after the first fragment).
- `test/plcsim`: FB `PartnerComm`, DBs `PartnerData` / `PartnerComm_DB`, `add-s7-connection.ps1`
  (TIA Portal Openness: S7 connection to an unspecified partner), `download-hw-sw.ps1` (download
  with the hardware configuration; the TIA Portal MCP loads the software only) and
  `live_partner.js`. Tested on PLCSIM Advanced V8 (S7-1500, FW S4.1): 16 and 1800 bytes both
  ways.
- Example flow "06 - BSEND and BRCV".
- `s7 info` (S7CommPlus), read only, also in the admin API:
  - `resolve {name}`: the object id (RID) of a DB, FB, FC, OB or technology object by its name,
    asked to the PLC (GetVariablesAddress 0x0590 with the object path
    `ASRoot.PLCProgram.<name>`, as TIA Portal does for technology objects); `{path}` takes any
    object path (`"ASRoot"`, `"ASRoot.PLCProgram"`). `rid` is null when the PLC has no such
    object.
  - `links {rid, aid}`: the objects that a relation of an object points to (GetLink 0x0524), for
    example rid 8, aid 2667: the active alarm instances.
- Rust crate `s7plus`: `Client::resolve_object`, `Client::get_links`, `program_object_path`. The
  request and response layouts were found on PLCSIM Advanced V8 (S7-1500, FW S4.1); the fake PLC
  answers both with the PLCSIM bytes.

## [1.2.2] - 2026-11-12

### Fixed

- `s7 endpoint`, PLC certificate check *trusted certificate or project CA*: the PLC certificate
  itself as trusted certificate (what *Use this certificate* copies) was refused when the CA of
  the TIA project signed it ("is not signed by a trusted certificate"); it worked only for a
  self-signed PLC certificate. Now the exact PLC certificate is accepted without its CA; the
  validity dates and the name are still checked. Risk: none; before, the check refused the
  connection, it did not accept a wrong certificate. Found on PLCSIM Advanced V8 with the
  global security settings of TIA Portal V21 (certificate signed by the project CA).

## [1.2.1] - 2026-11-12

### Fixed

- `s7 endpoint` editor, *Read from the PLC*: when the check of the deployed endpoint refused the
  PLC certificate, the button showed only the error, so a new PLC certificate could not be taken
  over with *Use this certificate*. It now shows the refused certificate with a warning. `s7 info`
  action `certificate` returns it with `refused: true` and `error`; a trusted certificate has
  `refused: false`.
- Rust crate `s7plus`: a refused certificate gives `Error::CertificateRefused { reason, cert }`
  (before: `Error::Certificate`, which now means a wrong check setting only) and
  `Error::refused_certificate()`.

## [1.2.0] - 2026-11-12

### Added

- `s7 endpoint`: check of the PLC certificate (S7CommPlus with TLS), option "PLC certificate":
  *pinned fingerprint* (SHA-256, one or more) or *trusted certificate or project CA* (PEM: the
  chain, the validity and the name, by default the host; option "Certificate name"). The
  default is no check, as before. When the check fails, the endpoint stays disconnected with
  an error that names the reason and the fingerprint it got. A check without TLS, a bad
  fingerprint or a bad PEM stops the endpoint with a configuration error.
- `s7 info`: action `certificate` (S7CommPlus with TLS): subject, issuer, validity, alternative
  names, SHA-256 fingerprint, PEM and the check of the endpoint. The editor of the endpoint reads
  it ("Read from the PLC") and copies the fingerprint and the PEM to the fields. Action `info`:
  new fields `certificateCheck`, `certificateFingerprint`.
- Rust crate `s7plus`: `TlsOptions::verify` (`CertVerify`: `None`, `Fingerprint`, `Trusted`),
  `Error::Certificate` (also for `verify` together with a caller `config`, which has its own
  verifier), `SessionInfo::peer_cert`, a small X.509 reader (`x509::parse`,
  `x509::pem`); the fake PLC can use a certificate signed by a CA (`enable_tls_signed`).
- `test/plcsim/live_cert.js`: the check against PLCSIM. Tested on PLCSIM Advanced V8 (S7-1500,
  FW S4.1): the PLC certificate is self-signed (CN `PLC-1/Communication-1`, IP address in the
  alternative names, CA:FALSE); both checks accept it, a wrong fingerprint or name is refused.

## [1.1.0] - 2026-11-12

### Added

- `s7 watch`: mode "PLC subscription" (S7CommPlus). The node subscribes to the tags with the
  interval as cycle time, and the PLC sends only the values that changed (no read request per
  cycle). `msg.ts` is the PLC time of the notification when the PLC sends one. After a reconnect
  the node subscribes again; when the PLC refuses the subscription (or for S7comm) it reads
  cyclically. Tested on PLCSIM Advanced V8 (FW S4.1) with TLS: first message with all tags, then
  the changes every cycle, and a write is in the next notification. The default stays "read
  cyclically".
- `s7 alarms` node (S7CommPlus): one message per PLC alarm event (`msg.state` coming / going,
  `msg.topic` the alarm id, `msg.payload` times, associated values, priority, class, texts). At
  start, and again after a reconnect, it sends the active alarms (`msg.initial`). The status shows
  the number of active alarms. Example flow "05 - S7CommPlus alarms". Tested on PLCSIM Advanced
  V8 (FW S4.1): a Program_Alarm comes about 20 ms after its signal is written.
- Alarm subscriptions: `AlarmSubOptions::for_plc` selects the layout. S7-1500 FW V4.x accepts the
  TIA Portal layout but sends no alarms with it; it needs the S7CommPlusDriver layout (the S7-1200
  keeps the TIA Portal layout). The `s7 info` action `alarms` also returns `state`, `priority`,
  `alarmClass` and the associated values. The fake PLC sends alarm notifications
  (`FakePlc::raise_alarm`, `FakeModel::alarm_needs_reference`); golden tests decode PLCSIM alarm
  notifications.
- `test/plcsim/`: the PLCSIM Advanced test program (SIMATIC SD documents of the DBs, the alarm FB
  and OB1), how to load it with TIA Portal (Openness MCP), and two manual live-test scripts
  (`s7 watch` push/poll, `s7 alarms`). `npm test` does not use them.

### Fixed

- S7CommPlus: a Bool member of an optimized S7-1500 DB (softdatatype BBool) could not be written
  ("writing BBool is not supported"); reads worked. It is now written like a Bool. Found on
  PLCSIM Advanced V8 (FW S4.1); the fake PLC has a BBool member (`"Data_block_1".BFlag`).
- S7CommPlus subscriptions on S7-1500 FW V4.x: with cycle time 0 the PLC sends only the first
  notification. `SubOptions::cycle_ms` documents it; the fake PLC models it
  (`FakeModel::sub_needs_cycle`), and golden tests decode FW V4.x notifications (change counter,
  8-byte timestamp).
- Addon: a data event with every tag in another order than the tag list now carries the index
  list (before, the values went to the wrong tags; only possible with PLC notifications).

## [1.0.5] - 2026-11-12

### Fixed

- S7CommPlus over TLS: symbol resolution, `dbs` and `browse` failed on S7-1500 FW V4.x
  (tested on PLCSIM Advanced, FW S4.1) with `Explore returned 0xa201be00017eff79`. With an
  integrity id, the Explore request now ends with one more 0 byte after the fill, like
  S7CommPlusDriver. Symbolic reads such as `"DB".member` work over TLS now. The fake PLC
  refuses the old request in TLS sessions, and the TLS test explores the DB list.
- S7CommPlus: a PLC that refuses a session without TLS (PLCSIM Advanced V8 with FW S4.1, or
  "Only allow secure PG/PC and HMI communication") gave "CreateObject returned no session id".
  The session setup now detects the negative return value (`0xa201d6000214fdf8`) and, when
  the PLC supports TLS, says: "the PLC refused the session without TLS … enable TLS on the
  endpoint" (#11). The fake PLC models this PLC, and goes on in plain text when a client
  skips TLS after InitSsl.
- S7CommPlus: `dbs` reported a standard DB as `optimized: true` on S7-1500 FW V4.x (PLCSIM
  Advanced, FW S4.1), and the symbols of that DB got no classic absolute address. This
  firmware sets the optimized-access flag in standard DBs too. A DB with classic elements
  (bit-offset info 0x08) is now a standard DB (#10). The fake PLC can send FW V4.x flags.

## [1.0.4] - 2026-11-08

### Fixed

- Tag addresses out of the S7 address range are now an error. Before, a byte offset past
  2097151 (`DB1.DBB2097152`) wrapped in the 24-bit address field and reached another address
  (`DB1.DBB0`), a timer/counter number past 65535 lost its high bits, and a count past
  32767 (`T5[70000]`) was cut (and a very large one made the connection thread panic). All three
  address syntaxes check the range.

### Added

- Fuzzing: cargo-fuzz targets for S7comm replies (COTP, S7 header, ReadVar data,
  Userdata), tag addresses and values, block information and clock, S7CommPlus PDU
  reassembly, messages, values, objects, notifications, alarm texts and comment blobs
  (`fuzz/`, CI workflow `fuzz.yml`).

### Changed

- GitHub releases start with a summary for users (`.github/release-notes/`), then the
  CHANGELOG section.
- CI: cargo-zigbuild installed from a hash-pinned requirements file; Node-RED 4 tests use the
  locked alias `node-red-4` (no unpinned `npm install`); `node-red-dev` pinned; SECURITY.md
  links the private reporting form.

## [1.0.3] - 2026-11-06

### Changed

- Node-API layer on `napi` 3 / `napi-derive` 3 (native API, no compat mode): results are
  built by `ToNapiValue` types, callbacks are weak thread-safe functions, `status` is
  converted with the `serde-json` feature instead of `JSON.parse`. The JS API and the
  values are the same (byte-identical output against the fake PLCs).
- `aes` 0.9 (`cipher` 0.5) for the S7CommPlus legitimation.

### Added

- Tests: NIST SP 800-38A known-answer test for AES-256-CBC; `test/addon.test.js` for the
  shapes and value conversions at the Node-API boundary.

## [1.0.2] - 2026-11-06

### Security

- Development dependencies only (the published package has no dependencies): npm `overrides`
  for `multer` 2.5.0 (GHSA high), `body-parser` 1.20.9 (high) and the `npm` CLI bundled by
  Node-RED 11.21.2, which brings `undici` 6.29.1 (high and medium). No change to the nodes or
  the binaries.

## [1.0.1] - 2026-11-06

### Changed

- Release built and published by GitHub Actions with npm Trusted Publishing (OIDC) and
  provenance. No code change.

## [1.0.0] - 2026-11-06

First release: the next generation of `@oriolrius/node-red-contrib-s7`.

### Added

- S7comm client in Rust (crate `s7`): S7-200/300/400/1200/1500 and LOGO! 8, Siemens and nodes7
  address syntax, all S7 data types, request optimization with gap spanning, reconnection,
  SZL, clock, block information.
- S7CommPlus client in Rust (crate `s7plus`): S7-1200/1500 symbolic access to optimized DBs and
  PLC tags, absolute area access, TLS 1.3, legitimation (password), browse, alarms.
- Node-API addon (crate `s7napi`): one thread per connection, columnar results, change
  detection on the raw PLC bytes.
- Nodes `s7 endpoint`, `s7 read`, `s7 write`, `s7 watch` (conditional rate) and `s7 info`.
- Admin API `GET /s7rs/status/:id` and `GET /s7rs/call/:id/:action` (read-only actions).
- Prebuilt binaries for Linux x64: glibc ≥ 2.28 and musl (Alpine).
- Example flows, editor help, en-US message catalogs.
- CI: tests on Node-RED 4 and 5, gitleaks, GitGuardian, RustSec and npm audit, CodeQL,
  OpenSSF Scorecard, Dependabot. License LGPL-3.0-only.

[Unreleased]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.9.3...HEAD
[1.9.3]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.9.2...v1.9.3
[1.9.2]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.9.1...v1.9.2
[1.9.1]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.4.2...v1.5.0
[1.4.2]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.2.2...v1.3.0
[1.2.2]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.0.5...v1.1.0
[1.0.5]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.0.4...v1.0.5
[1.0.4]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/oriolrius/node-red-contrib-s7-rust/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/oriolrius/node-red-contrib-s7-rust/releases/tag/v1.0.0
