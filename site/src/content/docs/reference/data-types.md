---
title: Data types
description: How each S7 data type looks in JavaScript, for read and write, with time zones, units and limits.
---

## Read

| PLC type | JavaScript | Example |
|---|---|---|
| Bool | boolean | `true` |
| Byte, SInt, USInt, Int, UInt, Word, DInt, UDInt, DWord | number | `-42` |
| LInt, ULInt, LWord | number, or a text when it is beyond ±2<sup>53</sup> | `"9223372036854775807"` |
| Real, LReal | number | `21.5` |
| Real, LReal without a finite value | text | `"NaN"`, `"+Inf"` or `"inf"` |
| Char, WChar, String, WString | text | `"pump"` |
| Date, DT, DTL, LDT | ISO 8601 text | `"2026-12-28T10:00:00Z"` |
| Time, S5Time | number, ms | `1500` |
| TOD | number, ms from midnight | `36000000` |
| LTime, LTOD | number: the unit depends on the address or the name, see [below](#ltime-and-ltod-the-unit-is-different) | |
| Array | array | `[1, 2, 3]` |
| Structure, DB | object | `{ "speed": 12.5 }` |

An address with `[1]` gives the value, not an array.

## Write

The node accepts the same forms as in the table, and:

| PLC type | Also accepted |
|---|---|
| Bool | `1`, `0`, `"true"`, `"false"` |
| Integers | a text: `"123"`, `"0x1F"`, `"0b101"`; `BigInt` |
| Array of Byte | `Buffer` |
| Date, DT, DTL, LDT | a JavaScript `Date` |
| Time, S5Time, LTime | a text: `"T#1m30s"`, `"1m30s"`, `"500ms"`. No days: write `T#24h` for one day |
| TOD, LTOD | a text with hours, minutes and seconds: `"12:30:00"` |

- A value out of the range is an error, and the node does not send it.
- A duration loses the digits that the type cannot hold: Time has steps of 1 ms, and S5Time has steps of 10 ms or more (see [S5Time](#s5time)).
- An array needs the exact number of elements.
- String and Char have only Latin-1 characters. For other characters, use WString.
- For an LInt beyond ±2<sup>53</sup>, send a text or a `BigInt`. A JavaScript number has already lost digits.

:::caution[Leading zeros, up to version 1.9.0]
For an **integer**, versions up to 1.9.0 read a text with a leading zero as an octal number: `"010"` writes 8. Version 1.9.1 and later write 10. With an
older version, remove the leading zeros. Do not change a large LInt to a number: it can lose digits. String and Real are not affected.

The same is true for the numeric code of a Char **at an address** (`DB1.DBB0:char`). There, one character is the character itself, and a longer text is its code: `"8"` writes
the digit 8 (code 56), and `"0x08"` writes the code 8 in all versions. A Char with a symbol of the PLC (S7CommPlus) takes only one character, not a code.
:::

## Date and time

The types DT and DTL have no time zone in the PLC. The way to the value decides what the node does:

| Type | Address (both protocols), or tag name of the endpoint | Symbol of the PLC (S7CommPlus) |
|---|---|---|
| DT, DTL | the PLC time is in the time zone of the **Node-RED host** | the PLC time is UTC: the node reads it as it is, with `Z` at the end, and writes UTC |
| `dtz`, `dtlz` | the PLC time is UTC | |
| LDT | UTC | UTC |
| Date | midnight, UTC | midnight, UTC |

Example: a DTL in the PLC has `12:00`, and Node-RED is in Madrid (winter, UTC+1).

| Access | You read |
|---|---|
| Address, `DB1.DBB0:dtl` | `2026-12-28T12:00:00+01:00` |
| S7CommPlus symbol, `"Line1".time` | `2026-12-28T12:00:00Z` |

:::danger
With an S7CommPlus symbol, the `Z` is not a conversion. When the PLC writes **local** time in a DTL, the text is wrong by the offset of the time zone. The best solution is to keep UTC in the PLC, with
`RD_SYS_T`. If you cannot, remove the `Z` and use the text as local time.
For a write, a `Date` or a text with an offset goes to the PLC as UTC.
:::

A container has usually UTC as its time zone: set `TZ`. See [Use it in production](/node-red-contrib-s7-rust/guides/production/#time-zone).

## LTime and LTOD: the unit is different

| Access | LTime | LTOD |
|---|---|---|
| Address, with both protocols (`DB1.DBB0:ltime`) | number of **nanoseconds** | number of **nanoseconds** |
| Tag names of the endpoint (S7comm) | **nanoseconds** | **nanoseconds** |
| Symbol of the PLC (S7CommPlus) | number of **milliseconds**, with a fraction | number of **milliseconds**, with a fraction |

:::danger
The factor is 1 000 000. `1000` writes one second with an S7CommPlus symbol, and one microsecond with an address. To be sure, write a text: `"T#1s"` is the same in both.
:::

A value that a number cannot hold exactly comes as a text.

## S5Time

The PLC stores three digits and a base (10 ms, 100 ms, 1 s or 10 s). The node uses the smallest base that can hold the value, and cuts the rest: 15 ms becomes 10 ms, 9 ms becomes 0, and 12.34 s becomes 12.3 s. The maximum is 9990 s.

## Which CPU has which types?

The node checks the type against the **CPU** of the endpoint (S7comm):

| Types | S7-200, LOGO! | S7-300/400 | S7-1200 | S7-1500 |
|---|---|---|---|---|
| Bool, Byte, Int, Word, DInt, Real, String, Date, Time, TOD, S5Time | yes | yes | yes | yes |
| DT | no | yes | no | yes |
| LReal, DTL, WChar, WString | no | no | yes | yes |
| LInt, LWord, LTime, LTOD, LDT | no | no | only the S7-1200 G2 | yes |

The S7-1200 has no S5Time in its programs. The node does not check that, and it cannot see which generation of S7-1200 you have.
