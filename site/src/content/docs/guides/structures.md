---
title: Structures and whole DBs
description: Read, write and watch a UDT, an array of structures or a complete DB as one JavaScript object.
---

A name without its last member is a structure. The node gives you an object. This works with S7CommPlus, and with S7comm when the endpoint has
[tag names](/node-red-contrib-s7-rust/guides/tag-names/).

| Tag | You get |
|---|---|
| `"Line1"` | the complete DB, an object |
| `"Line1".motor` | a structure, an object |
| `"Line1".recipe` | an array of structures, an array of objects |
| `"Line1".recipe[2]` | one element, an object |
| `"Line1".matrix` | an array with two dimensions, arrays in an array |

```json
{
  "speed": 12.5,
  "run": false,
  "name": "pump",
  "limits": { "lo": 0, "hi": 100 }
}
```

## Write some members only

`s7 write` takes the same object. The members that are not in the object keep their value in the PLC:

```js
// Tag of the node: "Line1".motor
msg.payload = { speed: 20, limits: { hi: 90 } };
return msg;
```

- An array needs **all** its elements.
- The member names must be exact, with upper and lower case.
- The node checks the complete structure first. When one member is wrong or does not fit, it writes nothing of that structure.
- When the PLC refuses one member, the others are written. With S7CommPlus the error names them; with S7comm it has the text
  of the first one and the number of the others. Read the structure to see its values.

To change one element of an array, write the element: `"Line1".recipe[2]`.

## Watch a structure

`s7 watch` sends the complete object when one of its members changes. A member that changes always, for example a counter or a time, makes a message each
cycle. Watch the members that you need, not the complete DB.

## Consistent data

:::caution
The node reads each variable of the structure. A large structure needs more than one request, and the PLC program runs between them. The values can thus come from
different PLC cycles.
:::

When all values must come from one moment (a recipe, a batch report), use one of these:

- the PLC program sends a block with `BSEND`: see [s7 bsend and s7 brcv](/node-red-contrib-s7-rust/nodes/bsend-brcv/),
- the program copies the values to a second DB and increases a counter. Read the counter before and after the data, and use the data only when both are equal.

## Limits

- 10000 variables for one tag. An array of numbers with one dimension counts as one variable. Other arrays (texts, date and time, structures,
  more dimensions) can count each element.
- When the PLC refuses one variable, the complete tag is `bad`. With S7CommPlus the error names the variable; with S7comm it has the text of the
  first error and the number of the others.
