'use strict';
// Unit tests of lib/names.js: the tag names of an S7comm endpoint. The offsets of the
// fixtures come from the PLC: TestStd.db from an S7-1500 (PLCSIM Advanced, "stdOffset" of
// the browse and the bytes that each write changes), layout.awl from a CPU 319 (S7-PLCSIM).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.S7RS_NAPI = process.env.S7RS_NAPI || path.join(__dirname, '.bin', 's7napi-test.node');
const { TagNames, planAll, pick } = require('../lib/names');

const fixture = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const addr = (t, name) => t.plan(name).addrs;

test('names: name = address lines', () => {
  const t = new TagNames(
    ['// a comment', '# too', 'Speed = MD4:real', '"Motor on" = %M 10.3 // text', 'raw=DB1.DBB0[4]:byte', 'Old = DB1,INT4', 'M1 = MW8', '', 'bad line', 'x = hello', 'Type abc = MW12', 'Two = MW2', 'speed = MD4:real', 'two = MW4'].join('\r\n'),
  );
  assert.deepEqual(addr(t, 'Speed'), ['MD4:real']);
  assert.deepEqual(addr(t, 'sPEED'), ['MD4:real']);
  assert.deepEqual(addr(t, '"Motor on"'), ['M10.3']);
  assert.deepEqual(addr(t, 'raw'), ['DB1.DBB0[4]:byte']);
  assert.deepEqual(addr(t, 'Old'), ['DB1,INT4']);
  assert.deepEqual(addr(t, '"M1"'), ['MW8']);
  for (const a of ['MW8', 'MD4:real', 'DB1.DBX0.1', 'DB1,INT4', 'T5', 'IW64', 'unknown', '"DB_X".a']) assert.equal(t.plan(a), null, a);
  assert.deepEqual(t.errors.map((e) => e.line), [9, 10, 14]);
  assert.deepEqual(addr(t, 'Type abc'), ['MW12']);
  assert.throws(() => t.plan('Two'), /two times/); // no one knows which address is correct
  assert.throws(() => t.plan('x'), /not an address/);
  assert.deepEqual(t.list()[0], { name: 'Speed', address: 'MD4:real' });
});

test('names: symbol tables of STEP 7 and tag tables of TIA Portal', () => {
  const sdf = '"Speed                   ","MD      4   ","REAL      ","a "big", red motor      "\r\n"Run                     ","M      10.3 ","BOOL      ",""\r\n"OB1_main","OB      1   ","OB      1 ",""';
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

const source = (body, name = 'DB 1') => `DATA_BLOCK ${name}\nSTRUCT\n${body}\nEND_STRUCT;\nBEGIN\nEND_DATA_BLOCK`;
const udt = (name, body) => `TYPE ${name}\nSTRUCT\n${body}\nEND_STRUCT;\nEND_TYPE`;
const lines = (t) => t.errors.map((e) => e.line);

test('names: an address without quotes is never a name', () => {
  const t = new TagNames(`"DB1,REAL4" = MD20:real\n"MW10.12" = MW2\n"T5" = MW4\n${source('b0 : BYTE;\nx : INT;\nb1 : BYTE;')}`);
  assert.deepEqual(t.errors, []);
  for (const a of ['DB1,REAL4', 'MW10.12', 'T5', 'DB1.b1']) assert.equal(t.plan(a), null, a);
  assert.deepEqual(addr(t, '"DB1,REAL4"'), ['MD20:real']);
  assert.deepEqual(addr(t, 'sym:T5'), ['MW4']);
  assert.deepEqual(addr(t, '"DB1".b1'), ['DB1.DBB4:byte']);
  // each name of the list gives its address
  for (const { name, address } of t.list()) assert.deepEqual(addr(t, name), [address], name);
});

test('names: a wrong declaration disables the DB', () => {
  for (const [body, line] of [
    ['a : INT\nb : REAL; c : INT;', 4],
    ['a : INT := 5\nb : REAL; c : INT;', 4],
    ['x : INT; a : STRING[-2]; b : INT;', 3],
    ['x : INT; a : STRING["10"]; b : INT;', 3],
    ['a : STRING[255];', 3],
    ['a : WSTRING[0];', 3],
    ['a : ARRAY[0..1] OF INT DINT; b : INT;', 3],
    ['a AT b : INT;', 3],
  ]) {
    const t = new TagNames(source(body));
    assert.deepEqual(lines(t), [line], body);
    assert.throws(() => t.plan('"DB1".c'), /not there, or it has an error/);
  }
  const t = new TagNames(source('a : TIME_OF_DAY := TOD#1:0:0.000;\nb : ARRAY[1..2] OF INT := 1, 2;\nc : DATE_AND_TIME := DT#26-1-2-3:4:5.6;\nd : INT;'));
  assert.deepEqual([t.errors, addr(t, '"DB1".d')], [[], ['DB1.DBW16:int']]);
});

test('names: two definitions disable the name', () => {
  const one = source('a : INT;');
  const two = source('b : REAL;\na : INT;');
  for (const [text, tags] of [
    [`${one}\n${two}`, ['"DB1".a']],
    [`M = DB1\n${one}\n${source('b : REAL;\na : INT;', '"M"')}`, ['"DB1".a', 'M.a']],
    [`M = DB1\nN = DB1\n${source('a : INT;', '"M"')}\n${source('b : REAL;\na : INT;', '"N"')}`, ['"DB1".a', 'M.a', 'N.a']],
    [`${one}\n${source('a : INT')}`, ['"DB1".a']], // the second one has an error
    [`${one}\nDATA_BLOCK DB 1\nSTRUCT\nb : REAL;`, ['"DB1".a']], // the second one is not complete
    [`TYPE "U"\nSTRUCT\na : INT;\nEND_STRUCT;\nEND_TYPE\nTYPE "U"\nSTRUCT\nb : REAL;\na : INT;\nEND_STRUCT;\nEND_TYPE\n${source('u : "U";')}`, ['"DB1".u.a']],
    // the second source starts before the end of the first one
    [`${one.replace('END_DATA_BLOCK', '')}\n${two}`, ['"DB1".a']],
    [`${one}\n${source('b : REAL;\na : INT;', 'DB01')}`, ['"DB1".a']],
    [`"DB1" = DB5\n${source('a : INT;', '"DB1"')}`, ['"DB1".a']],
    [`"DB1" = DB5\n${one}`, ['"DB1".a']],
    [source('a : INT;', '"DB1"'), ['"DB1".a']], // a name, its number is not there
    [`U = UDT1\nU = UDT2\n${udt('UDT 1', 'x : INT;')}\n${udt('UDT 2', 'x : REAL;')}\n${source('u : "U";\na : INT;')}`, ['"DB1".a']],
    [`U = UDT1\nU = UDT2\n${udt('"U"', 'x : INT;')}\n${source('u : UDT 1;\na : INT;')}`, ['"DB1".a']],
    [`U = UDT1\n${udt('UDT 1', 'x : INT;')}\n${udt('"U"', 'x : REAL;')}\n${source('u : "U";\na : INT;')}`, ['"DB1".a']],
    [`"M","DB1","UDT1",""\n"M","DB1","UDT2",""\n${udt('UDT 1', 'a : INT;')}\n${udt('UDT 2', 'b : REAL; a : INT;')}`, ['M.a', '"DB1".a']],
    [`"M","DB1","UDT1",""\n"N","DB1","UDT2",""\n${udt('UDT 1', 'a : INT;')}\n${udt('UDT 2', 'b : REAL; a : INT;')}`, ['M.a', 'N.a']],
    [`"M","DB1","UDT1",""\n${udt('UDT 1', 'a : INT;')}\n${two}`, ['M.a']],
    ['Name = MW4\n"Name","MW8","INT",""', ['Name']],
    ['M = DB1\nM = DB2\n' + source('a : INT;', '"M"'), ['M.a']],
  ]) {
    const t = new TagNames(text);
    assert.ok(t.errors.length, text);
    for (const tag of tags) assert.throws(() => t.plan(tag), /error|two times|another block/, `${tag} of ${text}`);
  }
  // the same things without a conflict
  for (const text of [
    `"M","DB1","UDT1",""\n${udt('UDT 1', 'a : INT;')}`,
    `"M","DB1","UDT1",""\n"U","UDT1","UDT1",""\n${udt('"U"', 'a : INT;')}\nDATA_BLOCK "M"\n"U"\nBEGIN\nEND_DATA_BLOCK`,
    `"M","DB   01 ","DB 1",""\n"M","DB1","DB1",""\n${one}`,
    `"DB1" = DB1\nM = DB1\n${source('a : INT;', '"DB1"')}`,
  ]) {
    const t = new TagNames(text);
    assert.deepEqual([t.errors, addr(t, 'M.a'), addr(t, '"DB1".a')], [[], ['DB1.DBW0:int'], ['DB1.DBW0:int']], text);
  }
  for (const [text, tag, address] of [
    [`M = DB1\n${one}\n"M","DB 1","DB 1",""`, 'M.a', 'DB1.DBW0:int'],
    [`M = DB1\n"M","DB1","UDT1",""\n${udt('UDT 1', 'a : INT;')}`, 'M.a', 'DB1.DBW0:int'],
    ['Speed = MD4:real\n"Speed","MD 4","REAL",""', 'Speed', 'MD4:real'],
    ['Run = M1.0\n"Run","M 1.0","BOOL",""', 'Run', 'M1.0'],
    ['In = EW4\n"In","IW 4","WORD",""', 'In', 'EW4'],
  ]) {
    const t = new TagNames(text);
    assert.deepEqual([t.errors, addr(t, tag)], [[], [address]], text);
  }
  for (const text of ['Speed = MD4\n"Speed","MD 4","REAL",""', 'Run = M1.0\n"Run","M 1.1","BOOL",""']) {
    const t = new TagNames(text);
    assert.equal(t.errors.length, 1, text);
    assert.throws(() => t.plan(/^\w+/.exec(text)[0]), /two times/);
  }
  const t = new TagNames(`M = DB1\nN = DB1\n${one}`); // two names of one DB
  assert.deepEqual([t.errors, addr(t, 'M.a'), addr(t, 'N.a')], [[], ['DB1.DBW0:int'], ['DB1.DBW0:int']]);
});

test('names: a quoted name with a dot is not a member', () => {
  const t = new TagNames(`"Pump.speed" = MW8\n"Fan.speed" = MW6\nPump = DB5\n${source('speed : REAL;', '"Pump"')}`);
  assert.deepEqual(addr(t, 'Pump.speed'), ['DB5.DBD0:real']);
  assert.deepEqual(addr(t, '"Pump".speed'), ['DB5.DBD0:real']);
  assert.deepEqual(addr(t, '"Pump.speed"'), ['MW8']);
  assert.deepEqual(addr(t, 'Fan.speed'), ['MW6']);
  // also when the source of the DB has an error or is not there
  for (const src of [source('speed : Variant;', '"Pump"'), '']) {
    const x = new TagNames(`"Pump.speed" = MW8\nPump = DB5\n${src}`);
    assert.throws(() => x.plan('Pump.speed'), /not there, or it has an error/);
    assert.deepEqual(addr(x, '"Pump.speed"'), ['MW8']);
  }
  for (const { name, address } of t.list()) assert.deepEqual(addr(t, name), [address], name);
});

test('names: the address of a table row comes from its column', () => {
  const plan = (text, tag) => {
    const t = new TagNames(text);
    try {
      return t.plan(tag).addrs[0];
    } catch (e) {
      return e.message;
    }
  };
  const head = 'Name\tData type\tLogical address\tComment\n';
  assert.match(plan('Run\tBool\t\tM10.0', 'Run'), /no address/);
  assert.match(plan('Run\tBool\t\t%M10.0', 'Run'), /no data type/);
  assert.match(plan(`${head}Run\tBool\t\t%M10.0`, 'Run'), /no address/);
  assert.equal(plan('Run\tM10.0\tBool\t%M20.0', 'Run'), 'M20.0');
  assert.match(plan('Run\tBool\t%M20.0\t%M10.0', 'Run'), /more than one address/);
  assert.equal(plan(`${head}Run\tBool\t%M20.0\t%M10.0`, 'Run'), 'M20.0');
  assert.equal(plan('"Name","Path","Data Type","Logical Address","Comment"\n"Run","Table","Bool","%M20.0","M1.0"', 'Run'), 'M20.0');
  assert.match(plan('"Name","Path","Data Type","Logical Address","Comment"\n"Run","MW2","Bool","%M20.0","M1.0"', 'Run'), /does not agree/);
  assert.match(plan('"Run","text","BOOL","M10.0"', 'Run'), /not an address/);
  assert.match(plan('Run\t"Motor"\t%M20.0', 'Run'), /not supported/);
  // rows of STEP 7 after a table of TIA Portal
  const tia = '"Name","Path","Data Type","Logical Address","Comment"\n"Flow","Table","Bool","%M8.0",""\n';
  assert.equal(plan(`${tia}"Run","M 10.0","BOOL","M20.0"`, 'Run'), 'M10.0');
  for (const c of ['', '%M20.0', '%M20.0 "x"']) {
    assert.equal(plan(`${tia}"Run","M 10.0","BOOL","${c}"`, 'Run'), 'M10.0');
    assert.equal(plan(`${head}\tM 10.0\tRun\t${c}`, 'Run'), 'M10.0');
    assert.match(plan(`"Name","Path","Data Type","Logical Address"\n"Run","M 10.0","BOOL","${c}"`, 'Run'), /does not agree/);
  }
  assert.match(plan(`${tia}"Run","M 10.0","BOOL","%M20.0","x"`, 'Run'), /does not agree/);
  assert.match(plan(`${tia}"Run","M 1x","BOOL","%M20.0"`, 'Run'), /not an address/);
  assert.equal(plan(`${tia}"Run","M 10.0","BOOL","M20.0"`, 'Flow'), 'M8.0');
  assert.match(plan(`${tia}"Run","MW2","Bool","","M1.0"`, 'Run'), /does not agree/);
  assert.match(plan('"Name","Path","Data Type","Logical Address"\n"Run","M 10.0","BOOL","M20.0"', 'Run'), /does not agree/);
  assert.equal(plan(`${head}\tM 10.0\tRun\tM20.0`, 'Run'), 'M10.0');
  // the first word of a source as a name
  const rows = 'Type\tInt\t%MW2\nRun\tBool\t%M10.0';
  for (const text of [rows, `Name\tData type\tLogical address\n${rows}`, 'Type = MW2:int\nType of motor = MW4\nRun = M10.0']) {
    assert.deepEqual(new TagNames(text).errors, [], text);
    assert.equal(plan(text, 'Type'), 'MW2:int');
    assert.equal(plan(text, 'Run'), 'M10.0');
  }
  for (const wrong of ['Type of motor = MW', 'Type of motor =', 'Type of motor = MW4x']) {
    const text = `Type of motor = MW2\n${wrong}\nRun = M10.0`;
    assert.equal(new TagNames(text).errors.length, 1, text);
    assert.match(plan(text, 'Type of motor'), /two times/);
    assert.equal(plan(text, 'Run'), 'M10.0');
  }
  for (const line of ['Type of motor MW2', 'Type\tInt\t\t', 'Function of pump: MW2']) {
    const text = `${line}\nRun = M10.0`;
    assert.equal(new TagNames(text).errors.length, 1, text);
    assert.equal(plan(text, 'Run'), 'M10.0');
  }
  for (const type of ['TYPE "U" // a = b', 'TYPE U { x := \'=\' }', 'TYPE "U" (* a = b *)', 'TYPE "U" : ']) {
    assert.equal(plan(`${type}\nSTRUCT\na : INT;\nEND_STRUCT;\nEND_TYPE\n${source('u : "U";')}`, 'DB1.u.a'), 'DB1.DBW0:int', type);
  }
  assert.equal(plan('Type of motor = MW4 // M1.0', 'Type of motor'), 'MW4');
  assert.match(plan(`Type = MW0\n${rows}`, 'Type'), /two times/);
  assert.equal(plan(`${head}DATA_BLOCK\tDB 1\nSTRUCT\na : INT;\nEND_STRUCT;\nBEGIN\nEND_DATA_BLOCK`, 'DB1.a'), 'DB1.DBW0:int');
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
