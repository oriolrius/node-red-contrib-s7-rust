---
title: Addresses
description: Siemens address syntax, nodes7 syntax and symbols, with types, arrays and limits.
---

Write one address in each line of **Tags**, or send it in the message. Three forms are possible, also together in one node.

## The memory of a PLC in short

If you know Node-RED but not PLCs, read this first.

| Word | Meaning |
|---|---|
| Cycle | The PLC reads its inputs, runs the program and writes its outputs, again and again, each some milliseconds |
| DB | Data block: the variables of the program. Each has a number, and usually a name |
| Inputs `I`, outputs `Q` | A copy of the terminals for this cycle. The PLC writes `I` again in each cycle, and the program writes `Q`: do not write them from Node-RED |
| Flags `M` | Free memory for the program |
| Optimized DB | The PLC decides where each variable is, thus there are no addresses: use the name |
| Standard DB | Each variable has a fixed offset in bytes: you can use the address |

**Addresses overlap.** In `I`, `Q`, `M` and in a DB, the number after the size letter (`B`, `W`, `D`) is always a **byte**, also for words. Timers and
counters (`T5`, `C3`) are different: they have a number, not a byte.

```text
MD10  =  MW10       +  MW12
         MB10 MB11     MB12 MB13
```

`MW10` and `MW11` thus share the byte `MB11`. A write to one changes the other. In a byte, bit 0 has the value 1 and bit 7 has the value 128.

## Siemens syntax

For S7comm and S7CommPlus: the area, the size, the byte, and the bit when it is a bit.

| Area | Bit | Byte | Word | Double word | S7CommPlus |
|---|---|---|---|---|---|
| Data block | `DB1.DBX0.3` | `DB1.DBB0` | `DB1.DBW2` | `DB1.DBD4` | yes |
| Flags | `M0.0` | `MB0` | `MW0` | `MD0` | yes |
| Inputs | `I0.0` | `IB0` | `IW0` | `ID0` | yes |
| Outputs | `Q0.0` | `QB0` | `QW0` | `QD0` | yes |
| Peripheral inputs | | `PIB0` | `PIW0` | `PID0` | no |
| Peripheral outputs | | `PQB0` | `PQW0` | `PQD0` | no |
| V memory (LOGO!, S7-200) | `V10.3` | `VB10` | `VW20` | `VD30` | |
| Timers, counters | | | `T0`, `C0` | | no |

Short forms for a DB: `DB1.X0.3`, `DB1.B0`, `DB1.W2`, `DB1.D4`. German letters are accepted: `E` for `I`, `A` for `Q`, `Z` for `C`, `PE` and `PA` for `PI` and `PQ`. Upper and lower case are the same.

Timers and counters exist only with an S7-200, S7-300 and S7-400.

### Type and array

Add `[n]` for an array, and `:type` for the type:

```text
DB1.DBW2:int            one Int
MD12:real               one Real
MW120[4]:int            four Int, from MW120 to MW126
DB1.DBB10:string[20]    a String[20]
DB2.DBB0:dtl            a DTL
```

Without a type, the size decides: `X` is a bool, `B` a byte, `W` a word and `D` a double word. A word has **no sign**: -1 is 65535. Use `:int` for a signed value.

| Group | Types |
|---|---|
| Bit and integer | `bool`, `byte`, `sint`, `char`, `word`, `int`, `dword`, `dint`, `lword`, `lint` |
| BCD | `bcd`, `lbcd` |
| Real | `real`, `lreal` |
| Text | `string[N]`, `wstring[N]`, `wchar` |
| Date and time | `date`, `dt`, `dtz`, `dtl`, `dtlz`, `ldt` |
| Duration, time of day | `time`, `s5time`, `ltime`, `tod`, `ltod` |

:::caution[The type decides how many bytes the node uses]
`MB0:real` reads and writes four bytes, from `MB0` to `MB3`. The letter gives the start, the type gives the length.
:::

:::caution[A point after a word address is an array]
`MW10.3` is nodes7 syntax: **three** words from `MW10`, not bit 3 of `MW10`. Write `M10.3` or `M11.3` for the bit. Remember that `MB10` is the **high** byte of `MW10`.
:::

## Symbols

For S7CommPlus, the names come from the PLC. For S7comm, from the field [Tag names](/node-red-contrib-s7-rust/guides/tag-names/).

| Symbol | What it is |
|---|---|
| `"Line1".speed` | a variable in a DB |
| `"Line1".values[2]` | the element with index 2: the index of the PLC, not a count |
| `"Line1".matrix[1,2]` | an element of an array with two dimensions |
| `"Line1".motor.limits.hi` | a member of a structure |
| `"Line1".motor`, `"Line1"` | a structure, a complete DB: see [Structures](/node-red-contrib-s7-rust/guides/structures/) |
| `Motor_On` | a PLC tag |
| `sym:M1` | a PLC tag with a name that looks as an address |

- Copy the names from [s7 info](/node-red-contrib-s7-rust/nodes/info/) → `browse`. With S7CommPlus, upper and lower case are **different**.
- Put the name of a DB in quotation marks: `"Line1".speed`.
- An address wins over a name. For a PLC tag with the name `M1`, write `"M1"` or `sym:M1`.
- With S7CommPlus, the node reads the names one time for each connection. After a download with new variables, a name can stay unknown until the next connection. Deploy the endpoint again.

## nodes7 syntax

The syntax of `node-red-contrib-s7` works in all nodes:

| Address | What it is |
|---|---|
| `DB1,REAL4` | Real at byte 4 |
| `DB1,INT0.5` | array of **five** Int from byte 0 |
| `DB5,X0.1` | bit 1 of byte 0 |
| `DB2,S10.20` | String[20] at byte 10 |
| `DB1,DTL0` | DTL at byte 0 |
| `MI14`, `MR38`, `MW10` | Int, Real and Word in the flags |
| `IW0`, `QB1`, `PIW256` | inputs, outputs and peripheral inputs |

Types with `R` before the name have the bytes in the reverse sequence: `RINT`, `RDINT`, `RWORD`, `RDWORD`, `RREAL`. `REAL` and `MR` are normal reals.

## Limits

| | Limit |
|---|---|
| Number of a DB | 65535 |
| Highest byte | 2097151 |
| Length of one tag | 65535 bytes |
| `string[N]` | N up to 254 |
| `wstring[N]` | N up to 16382 |
| Arrays of bits by address | not possible. Read bytes, or use a symbol |
| Write one bit by address with S7CommPlus | not possible. Use a symbol |

The PLC has lower limits: the size of the DB and of its memory areas.
