'use strict';
// Unit tests of lib/names.js: the tag names of an S7comm endpoint. The offsets of the
// fixtures come from the PLC: TestStd.db from an S7-1500 (PLCSIM Advanced, "stdOffset" of
// the browse and the bytes that each write changes), layout.awl from a CPU 319 (S7-PLCSIM).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TagNames, planAll, pick } = require('../lib/names');

const fixture = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const addr = (t, name) => t.plan(name).addrs;

test('names: name = address lines', () => {
  const t = new TagNames(
    ['// a comment', '# too', 'Speed = MD4:real', '"Motor on" = %M 10.3 // text', 'raw=DB1.DBB0[4]:byte', 'Old = DB1,INT4', 'M1 = MW8', '', 'bad line', 'x = hello', 'speed = MW2'].join('\r\n'),
  );
  assert.deepEqual(addr(t, 'Speed'), ['MD4:real']);
  assert.deepEqual(addr(t, 'sPEED'), ['MD4:real']);
  assert.deepEqual(addr(t, '"Motor on"'), ['M10.3']);
  assert.deepEqual(addr(t, 'raw'), ['DB1.DBB0[4]:byte']);
  assert.deepEqual(addr(t, 'Old'), ['DB1,INT4']);
  assert.deepEqual(addr(t, '"M1"'), ['MW8']);
  for (const a of ['MW8', 'MD4:real', 'DB1.DBX0.1', 'DB1,INT4', 'T5', 'IW64', 'unknown', '"DB_X".a']) assert.equal(t.plan(a), null, a);
  assert.deepEqual(t.errors.map((e) => e.line), [9, 10, 11]);
  assert.deepEqual(t.list()[0], { name: 'Speed', address: 'MD4:real' });
});

test('names: symbol tables of STEP 7 and tag tables of TIA Portal', () => {
  const sdf = '"Speed                   ","MD      4   ","REAL      ","comment, with a comma      "\r\n"Run                     ","M      10.3 ","BOOL      ",""\r\n"OB1_main","OB      1   ","OB      1 ",""';
  const pad = (s, n) => s.padEnd(n);
  const asc = ['Speed|MD      4|REAL', 'Run|M      10.3|BOOL', 'main|OB      1|OB      1']
    .map((l) => l.split('|'))
    .map(([n, a, y]) => `136,${pad(n, 24)}${pad(a, 12)}${pad(y, 10)}${pad('comment', 80)}`)
    .join('\r\n');
  for (const text of [sdf, asc]) {
    const t = new TagNames(text);
    assert.deepEqual(t.errors, []);
    assert.deepEqual(t.list(), [{ name: 'Speed', address: 'MD4:real' }, { name: 'Run', address: 'M10.3' }]);
  }
  // .seq has no types
  assert.deepEqual(new TagNames('\tMW 6\tcount\t\r\n\tM 30.3\tbit\t').list(), [{ name: 'count', address: 'MW6' }, { name: 'bit', address: 'M30.3' }]);
  const tia = new TagNames('Name\tData type\tLogical address\nCount\tDInt\t%MD20\nLevel\tInt\t%IW64:P\nWide\tLReal\t%M40.0\nBad\tReal\t%MW50');
  assert.deepEqual(tia.list(), [{ name: 'Count', address: 'MD20:dint' }, { name: 'Level', address: 'PIW64:int' }, { name: 'Wide', address: 'MB40:lreal' }]);
  assert.deepEqual(tia.errors.map((e) => e.line), [5]);
});

test('names: layout of a DB of TIA Portal (S7-1500)', () => {
  const t = new TagNames(`"TestStd" = DB9\n${fixture('TestStd.db')}`, '1500');
  assert.deepEqual(t.errors, []);
  for (const [name, a] of Object.entries(JSON.parse(fixture('TestStd.json')))) assert.deepEqual(addr(t, `"TestStd".${name}`), [a], name);
  assert.deepEqual(addr(t, 'DB9.st.a'), addr(t, 'teststd.ST."a"'));
  assert.equal(addr(t, '"TestStd".ints')[0], addr(t, '"TestStd".ints[-1]')[0].replace(':', '[3]:'));
  for (const [tag, re] of [
    ['"TestStd".nope', /no member "nope"/],
    ['"TestStd".ints[2]', /not in -1\.\.1/],
    ['"TestStd".flags2[1]', /needs 2 indexes/],
    ['"TestStd".w[1]', /not an array/],
    ['"TestStd".w!', /no member/],
  ]) assert.throws(() => t.plan(tag), re, tag);
});

test('names: layout of a DB of STEP 7 (S7-300/400: rows of Bool start at a byte)', () => {
  const src = `Layout = DB200\n${fixture('layout.awl')}`;
  const t = new TagNames(src, '300');
  assert.deepEqual(t.errors, []);
  for (const [name, a] of Object.entries(JSON.parse(fixture('layout.json')))) assert.deepEqual(addr(t, `Layout.${name}`), [a], name);
  // the same source for an S7-1500: no gap between the rows
  assert.notDeepEqual(addr(new TagNames(src, '1500'), 'Layout.flags2[1,0]'), addr(t, 'Layout.flags2[1,0]'));
});

test('names: errors of the sources', () => {
  const errors = (text) => new TagNames(text).errors.map((e) => `${e.line} ${e.error}`);
  const db = (head, body) => `DATA_BLOCK "D"\n${head}\nSTRUCT\n${body}\nEND_STRUCT;\nBEGIN\nEND_DATA_BLOCK`;
  assert.match(errors(db('', 'a : Int;'))[0], /has no number/);
  assert.match(errors(`D = DB1\n${db("{ S7_Optimized_Access := 'TRUE' }", 'a : Int;')}`)[0], /optimized access/);
  assert.match(errors(`D = DB1\n${db('', 'a : "Motor";')}`)[0], /^5 .*type "Motor" is not there/);
  assert.match(errors(`D = DB1\n${db('', 'a : Variant;')}`)[0], /^5 .*Variant is not supported/);
  assert.match(errors(`D = DB1\n${db('', 'a : Array[0..#n] of Int;')}`)[0], /^5 .*array limits must be numbers/);
  assert.match(errors(`D = DB1\n${db('', 'a : Int;\nA : Int;')}`)[0], /two times/);
  assert.match(errors('DATA_BLOCK DB 1\nSTRUCT\na : INT;')[0], /END_DATA_BLOCK is missing/);
  const self = 'TYPE "T"\nSTRUCT\na : "T";\nEND_STRUCT;\nEND_TYPE\nDATA_BLOCK DB 1\n"T"\nBEGIN\nEND_DATA_BLOCK';
  assert.match(errors(self)[0], /contains itself/);
});

test('names: values of structures', () => {
  const t = new TagNames('DATA_BLOCK DB 1\nSTRUCT\na : INT;\nb : ARRAY[0..1] OF STRUCT\n x : BOOL;\n s : STRING[3];\nEND_STRUCT;\nc : ARRAY[1..3] OF REAL;\nEND_STRUCT;\nBEGIN\nEND_DATA_BLOCK');
  assert.deepEqual(t.errors, []);
  const p = t.plan('DB1');
  assert.deepEqual(p.addrs, ['DB1.DBW0:int', 'DB1.DBX2.0', 'DB1.DBB4:string[3]', 'DB1.DBX10.0', 'DB1.DBB12:string[3]', 'DB1.DBD18[3]:real']);
  const v = { a: 1, b: [{ x: true, s: 'p' }, { x: false, s: 'q' }], c: [1, 2, 3] };
  const parts = p.split(v);
  assert.deepEqual(p.build(parts.map(([, x]) => x), 0), v);
  assert.deepEqual(p.split({ c: Float32Array.of(1, 2, 3) }), [[5, [1, 2, 3], 'DB1.c']]);
  for (const [bad, re] of [
    [1, /is a structure/],
    [{ z: 1 }, /DB1\.z: no such member/],
    [{ b: [{ x: true }] }, /DB1\.b: needs 2 elements, got 1/],
    [{ c: 5 }, /is an array/],
    [{ a: [1] }, /needs one value/],
    [{}, /no member to write/],
  ]) assert.throws(() => p.split(bad), re);

  assert.equal(planAll(t, ['MW0', 'M1.0']), null);
  const plan = planAll(t, ['MW0', 'DB1.b[1]', 'DB1.nope']);
  assert.deepEqual(plan.addrs, ['MW0', 'DB1.DBX10.0', 'DB1.DBB12:string[3]', 'DB1.nope']);
  assert.deepEqual(pick(plan.tags[1], [1, true, 'q', null], []), { value: { x: true, s: 'q' } });
  assert.match(pick(plan.tags[1], [1, null, null, null], [undefined, 'e1', 'e2']).error, /^DB1\.b\[1\]: e1 \(and 1 more\)$/);
  assert.match(pick(plan.tags[2], [], []).error, /no member "nope"/);
});
