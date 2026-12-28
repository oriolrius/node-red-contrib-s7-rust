---
title: Tag names for S7comm
description: Use the names of your STEP 7 or TIA Portal project with S7comm. Symbol tables, DB sources and instance DBs.
---

S7comm knows only addresses. In the endpoint, the field **Tag names** gives them names. Then `"Motors".pump[2].speed` works as with S7CommPlus, also for
structures and complete DBs.

![A flow that reads three names with S7comm](../../../assets/shots/flow-tag-names.png)

:::danger[Update the names when a DB changes]
The node calculates the addresses from the text that you give it. It cannot see that the DB in the PLC changed. After a change, an old name can point to
**another variable**, also for a write. Replace the source in the endpoint after each download of the DB.
:::

## What you can put in the field

Paste the text, or use **Add a file…**. All forms can be together in the field.

### 1. One name = address in each line

```text
// a comment
Speed = MD4:real
Running = M20.0
"Motors" = DB5
```

A line for a DB gives its number to the source that has that name.

### 2. A symbol table

- STEP 7: in the symbol editor, export as `.sdf`, `.asc` or `.seq`.
- TIA Portal: open the PLC tag table, select the rows, copy them and paste them in the field.

### 3. The source of a DB, a type or an FB

- TIA Portal: select the blocks → **Generate source from blocks**. You get `.db`, `.udt` or `.scl` files.
- STEP 7: **File → Generate source** in the LAD/STL/FBD editor. You get an `.awl` file.

```text
"Motors" = DB5

TYPE "Motor"
STRUCT
  run : Bool;
  speed : Real;
  name : String[20];
END_STRUCT;
END_TYPE

DATA_BLOCK "Motors"
{ S7_Optimized_Access := 'FALSE' }
STRUCT
  count : Int;
  pump : Array[1..2] of "Motor";
END_STRUCT;
BEGIN
END_DATA_BLOCK
```

With this text you can use:

| Name | Address | Value |
|---|---|---|
| `"Motors".count` | `DB5.DBW0:int` | a number |
| `"Motors".pump[1].speed` | `DB5.DBD4:real` | a number |
| `"Motors".pump[1]` | | an object `{run, speed, name}` |
| `"Motors"` | | the complete DB |

## Check the addresses

1. Deploy. Errors in the text are in the debug panel, with the line number.
2. Run [s7 info](/node-red-contrib-s7-rust/nodes/info/) with the action `names`: it lists each name with its address.
3. Compare some of them with the column **Offset** of the DB in TIA Portal. Check the first member, the last member, and one after a `Bool` or a `String`.
4. Only then use the names in `s7 write`.

## Rules

- **Select the correct CPU** in the endpoint. The layout of `Bool` arrays with more dimensions depends on the CPU family.
- Upper and lower case are the same in a name. In the **object** of a write, the member names must be exact.
- An address wins over a name without quotation marks. For a tag with the name `M1`, write `"M1"`.
- **Add a file…** adds the text to the end. When you update a DB, delete its old source first: two different definitions of one name are an error, and
  the node refuses the name.
- A DB with *Optimized block access* has no addresses. Turn it off in the DB, or use S7CommPlus.

## Instance DBs

An instance DB also needs the source of its FB, and of all FBs and types inside. A change in the interface of the FB changes the addresses too.

You do not need a source for the IEC timers and counters of TIA Portal, or for `CTU`, `CTD`, `CTUD`, `TP`, `TON` and `TOF` (SFB 0 to 5) of an
S7-300/400.

These members have no value or no address:

- an in/out parameter that is a structure, an array or a text (the DB has only a pointer),
- an FB with optimized access inside an FB with standard access, for example `R_TRIG` and `F_TRIG`.

Read the other members one by one, not the complete DB.

A file can be in UTF-8 or in the Windows code page 1252. The debug panel shows the first 10 errors of the text.
