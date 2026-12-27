'use strict';
// Unit tests of lib/names.js: the tag names of an S7comm endpoint. The offsets of the
// fixtures come from the PLC: TestStd.db from an S7-1500 (PLCSIM Advanced, "stdOffset" of
// the browse and the bytes that each write changes), layout.awl from a CPU 319 (S7-PLCSIM).
// The same for the instance DBs: TestInst.scl (S7-1500) and instance.awl (CPU 319).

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

test('names: layout of an instance DB of TIA Portal (S7-1500)', () => {
  const t = new TagNames(`"TestInst" = DB10\n${fixture('TestInst.scl')}`, '1500');
  assert.deepEqual(t.errors, []);
  const all = Object.entries(JSON.parse(fixture('TestInst.json')));
  assert.equal(all.length, 158);
  for (const [name, a] of all) assert.deepEqual(addr(t, `"TestInst".${name}`), [a], name);
  assert.equal(t.list().length, all.length);
  assert.throws(() => t.plan('"TestInst".ioU'), /in\/out pointer has no value/);
  assert.throws(() => t.plan('"TestInst".ioU.a'), /no member "a"/);
  assert.throws(() => t.plan('"TestInst".t1'), /no member "t1"/); // VAR_TEMP
  for (const x of ['rt.Q', 'opt1.o2', 'nest.o.o1']) assert.throws(() => t.plan(`"TestInst".${x}`), /is an FB with optimized access/, x);
  assert.throws(() => t.plan('"TestInst".C1'), /no member "C1"/); // a constant
});

test('names: layout of an instance DB of STEP 7 (S7-300)', () => {
  const src = fixture('instance.awl');
  const want = {
    i2: 'X0.1', iB: 'B1:byte', iStr: 'B6:string[5]', q1: 'X14.0', io1: 'X16.0', ioI: 'W18:int', ioB: 'B54:byte', x1: 'X56.0', 'u.b': 'D60:real',
    'sub.in1': 'X64.0', 'sub.out1': 'B66:byte', 'sub.s2': 'D70:dint', x2: 'X76.0', 'ton1.IN': 'X78.0', 'ton1.PT': 'D80:time', 'ton1.Q': 'X84.0', 'ton1.ET': 'D86:time',
    m1: 'B100:byte', m2: 'B124:byte', m3: 'B148:byte', 'ctu1.R': 'X150.1', 'ctu1.PV': 'W152:int', 'ctu1.Q': 'X154.0', 'ctu1.CV': 'W156:int', m4: 'B160:byte',
    'ctd1.LOAD': 'X162.1', 'ctd1.CV': 'W168:int', m5: 'B172:byte', 'ctud1.LOAD': 'X174.3', 'ctud1.QD': 'X178.1', 'ctud1.CV': 'W180:int', m6: 'B184:byte', last: 'W186:int',
  };
  const symbols = '"Inst","DB   201","FB   200",""\n"Fb","FB   200","FB   200",""\n"Sub","FB   201","FB   201",""\n"TON","SFB     4","SFB     4",""\n';
  for (const text of [
    `Inst = DB201\n${src}`,
    symbols + src,
    symbols + src.replace('sub : FB 201', 'sub : "Sub"').replace('ton1 : SFB 4', 'ton1 : "TON"').replace(' FB 200\nBEGIN', ' "Fb"\nBEGIN'),
    symbols + src.slice(0, src.indexOf('DATA_BLOCK')), // the type of the DB from its symbol
  ]) {
    const t = new TagNames(text, '300');
    assert.deepEqual(t.errors, []);
    for (const [name, a] of Object.entries(want)) assert.deepEqual(addr(t, `Inst.${name}`), [`DB201.DB${a}`], name);
  }
  assert.deepEqual(addr(new TagNames('"T","DB 7","SFB 4",""'), 'T.ET'), ['DB7.DBD8:time']);
});

test('names: sources of TIA Portal for an S7-300: TON, CTU… are SFB 0 to 5', () => {
  const src = `"TiaLayout" = DB1\n"TiaInst" = DB2\n${fixture('tia300.scl')}`;
  const t = new TagNames(src, '300');
  assert.deepEqual(t.errors, []);
  const want = {
    iB: 'B1:byte', iStr: 'B2:string[5]', q2: 'X10.0', ioI: 'W12:int', ioB: 'B26:byte', x1: 'X28.0', 'u.u3': 'X36.0', 'sub.s2': 'D44:dint', x2: 'X50.0',
    'ton1.ET': 'D60:time', m1: 'B74:byte', 'tp1.Q': 'X82.0', m2: 'B98:byte', 'tof1.PT': 'D102:time', m3: 'B122:byte', 'ctu1.CV': 'W130:int', m4: 'B134:byte',
    'ctd1.LOAD': 'X136.1', m5: 'B146:byte', 'ctud1.QD': 'X152.1', m6: 'B158:byte', last: 'W160:int', // the DB has 162 bytes in the PLC
  };
  for (const [name, a] of Object.entries(want)) assert.deepEqual(addr(t, `"TiaInst".${name}`), [`DB2.DB${a}`], name);
  // the names mean nothing for an S7-1500, and another block with the name makes them unclear
  assert.match(JSON.stringify(new TagNames(src, '1500').errors), /TON is a block of an S7-300\/400 only/i);
  assert.match(JSON.stringify(new TagNames(`${src}\n"TON" = DB7`, '300').errors), /ton is a type of the system and also a name/);
  assert.deepEqual(new TagNames(`"TON","SFB 4","SFB 4",""\n${src}`, '300').errors, []);
  // in an FB the CPU family is necessary, also with the symbol row: it changes the other addresses
  for (const cpu of ['', '1200', '1500']) {
    const u = new TagNames(`"TON","SFB 4","SFB 4",""\n${src}`, cpu);
    assert.match(JSON.stringify(u.errors), /is a block of an S7-300\/400 only/, cpu);
    assert.throws(() => u.plan('"TiaInst".last'), cpu);
  }
  // a DB of the block itself, with its symbols
  const direct = (name, sfb, type = sfb, cpu = '300') => new TagNames(`"T","DB 1","SFB ${type}",""\n"${name}","SFB ${sfb}","SFB ${sfb}",""\nDATA_BLOCK DB 1\n${name}\nBEGIN\nEND_DATA_BLOCK`, cpu);
  for (const [name, n, member, a] of [['CTU', 0, 'CV', 'W6:int'], ['CTD', 1, 'CV', 'W6:int'], ['CTUD', 2, 'CV', 'W6:int'], ['TP', 3, 'ET', 'D8:time'], ['TON', 4, 'ET', 'D8:time'], ['TOF', 5, 'ET', 'D8:time']]) {
    for (const cpu of ['300', '400', '']) assert.deepEqual(addr(direct(name, n, n, cpu), `T.${member}`), [`DB1.DB${a}`], `${name} ${cpu}`);
    const other = (n + 1) % 6;
    assert.match(JSON.stringify(direct(name, n, other).errors), /not a DB of the type SFB/, name); // the type of the DB is another SFB
    assert.match(JSON.stringify(direct(name, other).errors), /is a type of the system and also a name|not a DB of the type/, name); // the name is another SFB
    assert.throws(() => direct(name, other).plan(`T.${member}`), name);
    // the DB has the correct SFB and the name has another one: never the layout of the other SFB
    for (const cpu of ['', '300', '400', '1200', '1500']) {
      for (const row of [0, 1, 2, 3, 4, 5].filter((r) => r !== n)) assert.throws(() => direct(name, row, n, cpu).plan(`T.${member}`), `${name} SFB ${row} ${cpu}`);
    }
  }
});

test('names: errors of instance DBs', () => {
  const fb = (body, head = '', name = 'FB 1') => `FUNCTION_BLOCK ${name}\n${head}\n${body}\nBEGIN\n x := 1 ? 2; // code\nEND_FUNCTION_BLOCK\n`;
  const db = 'DATA_BLOCK DB 1\nFB 1\nBEGIN\nEND_DATA_BLOCK';
  const ok = 'VAR\na : INT;\nEND_VAR';
  for (const [text, line, re] of [
    [db, 2, /type "FB1" is not there/],
    [fb('VAR\na : Variant;\nEND_VAR') + db, 4, /FB1: type Variant is not supported/],
    [fb(ok, "{ S7_Optimized_Access := 'TRUE' }") + db, 1, /optimized access/],
    [fb('VAR\na : FB 1;\nEND_VAR') + db, 4, /contains itself/],
    [fb('VAR_IN_OUT\na : "U";\nEND_VAR') + db, 4, /in\/out parameter a is not supported/],
    [fb('VAR\nr : ARRAY[0..1] OF R_TRIG;\nEND_VAR') + db, 4, /array of FBs with optimized access/],
    [fb(ok).replace('END_FUNCTION_BLOCK', '') + db, 1, /END_FUNCTION_BLOCK is missing/],
    [fb(ok) + fb('VAR\nb : REAL;\na : INT;\nEND_VAR') + db, 9, /two times/],
    [`"D","DB 1","FB 2",""\n${fb(ok, '', 'FB 2')}${fb(ok)}${db}`, 18, /not a DB of the type FB2/],
  ]) {
    const t = new TagNames(text);
    assert.equal(t.errors[0]?.line, line, text);
    assert.match(t.errors[0].error, re);
    assert.throws(() => t.plan('"DB1".a'), /not there, or it has an error/);
  }
  // an FB that no DB uses gives no error; a view (AT) has no memory; the sections have a fixed order
  const t = new TagNames(fb('VAR\na : Variant;\nEND_VAR', '', 'FB 9') + fb('CONST\n n := 5;\nEND_CONST\nVAR\ns : BOOL;\nEND_VAR\nVAR_INPUT\ni : DWORD;\nv AT i : ARRAY[0..31] OF BOOL;\na : BOOL;\nEND_VAR') + db);
  assert.deepEqual([t.errors, addr(t, '"DB1".a'), addr(t, '"DB1".s')], [[], ['DB1.DBX4.0'], ['DB1.DBX6.0']]);
});

test('names: an instance DB never gets a wrong layout', () => {
  const src = fixture('TestInst.scl');
  const bad = (text, re, tag = 'TestInst.x2') => {
    const t = new TagNames(text);
    assert.ok(t.errors.some((e) => re.test(e.error)), `${re}: ${JSON.stringify(t.errors)}`);
    assert.throws(() => t.plan(tag), /not there, or it has an error/);
  };
  const noBegin = (x) => x.split('DATA_BLOCK').map((y, i) => (i ? y : y.replace(/^BEGIN$/gm, ''))).join('DATA_BLOCK');
  // a declaration without its end
  const open = src.replace(/s3 : Bool;\s+END_VAR/, 's3 : Bool;');
  assert.notEqual(open, src);
  bad(`TestInst = DB10\n${open}`, /TestSubFb: /);
  bad(`TestInst = DB10\n${noBegin(open)}`, /TestSubFb: /); // SCL of STEP 7 has no BEGIN
  assert.deepEqual(addr(new TagNames(`TestInst = DB10\n${noBegin(src)}`), 'TestInst.x2'), ['DB10.DBX76.0']);
  for (const x of ['VAR_TEMP', 'VAR CONSTANT']) bad(`D = DB1\nFUNCTION_BLOCK FB 1\n${x}\na : INT;\nBEGIN\nEND_FUNCTION_BLOCK\nDATA_BLOCK DB 1\nFB 1\nBEGIN\nEND_DATA_BLOCK`, /FB1: /, 'D.a');
  bad('D = DB1\nFUNCTION_BLOCK FB 1\nVAR\na : INT;\nEND_VAR\n(* not closed\nVAR_INPUT\nb : INT;\nEND_VAR\nBEGIN\nEND_FUNCTION_BLOCK\nDATA_BLOCK DB 1\nFB 1\nBEGIN\nEND_DATA_BLOCK', /FB1: /, 'D.a');
  // the same with comments around the words, or after a section that is not in the DB
  const at = (x) => src.indexOf('VAR', src.indexOf('out1 : Byte;') + 25) + x;
  assert.equal(src.slice(at(0), at(3)), 'VAR');
  bad(`TestInst = DB10\n${noBegin(open.replace(/VAR(\s+s1 : Bool;)/, '(* statics *) VAR$1'))}`, /TestSubFb: /);
  for (const x of ['VAR_TEMP\n tmp : INT;\n', 'VAR CONSTANT\n k : INT := 5;\n']) {
    const y = src.slice(0, at(0)) + x + src.slice(at(0));
    bad(`TestInst = DB10\n${y}`, /TestSubFb: END_VAR is missing before VAR/);
    assert.deepEqual(addr(new TagNames(`TestInst = DB10\n${y.replace(x, `${x}END_VAR\n`)}`), 'TestInst.x2'), ['DB10.DBX76.0']);
  }
  // words of the language in comments and texts say nothing
  const words = 'FUNCTION_BLOCK FB 1\nTITLE = it\'s a VAR (* "title"\nVERSION : 0.1\n(* VAR\nBEGIN *)\n(* in *) VAR_INPUT // END_VAR BEGIN\nname : STRING[4] := \'BEGIN\';\nversion : INT;\nEND_VAR\n#VAR := 1; (* VAR *) // VAR\nEND_FUNCTION_BLOCK\nDATA_BLOCK DB 1\nFB 1\nBEGIN\nEND_DATA_BLOCK';
  const w = new TagNames(words);
  assert.deepEqual([w.errors, addr(w, '"DB1".name'), addr(w, '"DB1".version')], [[], ['DB1.DBB0:string[4]'], ['DB1.DBW6:int']]);
  assert.deepEqual(addr(new TagNames('DATA_BLOCK DB 1 STRUCT\nname : INT;\na : INT;\nEND_STRUCT;\nBEGIN\nEND_DATA_BLOCK'), '"DB1".a'), ['DB1.DBW2:int']);
  // a symbol with its own number
  assert.deepEqual(addr(new TagNames('"D","DB 1","SFB 4",""\n"SFB4","SFB 4","SFB 4",""'), 'D.ET'), ['DB1.DBD8:time']);
  // an FB of the user with the name of a block of the system
  const user = src.replace(/FUNCTION_BLOCK "TestSubFb"[\s\S]*?END_FUNCTION_BLOCK/, '').replaceAll('"TestSubFb"', 'FB 7');
  bad(`TestInst = DB10\n"IEC_TIMER","FB 7","FB 7",""\n${user}`, /type "FB7" is not there/);
  bad(`TestInst = DB10\n${user.replaceAll('FB 7', '"IEC_TIMER"')}`, /type "IEC_TIMER" is not there/);
  // arrays that are too large
  const arr = (type, dim) => `"D","DB 1","FB 2",""\nFUNCTION_BLOCK FB 1\nVAR\nt : R_TRIG;\nEND_VAR\nBEGIN\nEND_FUNCTION_BLOCK\nFUNCTION_BLOCK FB 2\nVAR\na : ARRAY[${dim}] OF ${type};\nEND_VAR\nBEGIN\nEND_FUNCTION_BLOCK`;
  bad(arr('FB 1', '0..65535,0..65535'), /optimized access is not supported/, 'D.a');
  bad(arr('TIMER', '0..65535,0..65535'), /too large/, 'D.a');
  assert.deepEqual(new TagNames(arr('TIMER', '0..99')).list(), []);
  // a tag with the name of an FB before the dot
  const t = new TagNames('"Pump","FB 1","FB 1",""\n"Pump.speed","MW 4","INT",""');
  assert.deepEqual(addr(t, 'Pump.speed'), ['MW4:int']);
  // the DB of a timer
  assert.deepEqual(addr(new TagNames('T1 = DB3\nDATA_BLOCK "T1"\n{InstructionName := \'TON_TIME\'; S7_Optimized_Access := \'FALSE\' }\nVERSION : 1.0\nNON_RETAIN\nTON_TIME\n\nBEGIN\nEND_DATA_BLOCK'), 'T1.ET'), ['DB3.DBD8:time']);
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

test('names: an attribute that is not closed or not readable is an error, not a wrong address', () => {
  const src = fixture('TestInst.scl');
  const errors = (s) => new TagNames(`TestInst = DB10\n${s}`, '1500').errors.map((e) => e.error).join('\n');
  assert.equal(errors(src), '');
  assert.match(errors(src.replace("LibVersion := '1.0'} : TON_TIME", "LibVersion := '1.0' : TON_TIME")), /an attribute without its end/);
  assert.match(errors(src.replace("S7_Optimized_Access := 'TRUE'", "S7_Optimized_Access = 'TRUE'")), /cannot read the attribute/);
  const attr = (x) => src.replace("{ S7_Optimized_Access := 'TRUE' }", () => x);
  for (const x of [
    "{ (* S7_Optimized_Access := 'FALSE' *) S7_Optimized_Access := 'TRUE' }",
    "{ S7_Optimized_Access := 'TRUE' // S7_Optimized_Access := 'FALSE'\n }",
    "{ (* it's } *) S7_Optimized_Access := 'TRUE'; Note := 'S7_Optimized_Access := $'FALSE$'' }",
    "{S7_Optimized_Access// it's } text\n:='TRUE'}",
    "{ S7_Optimized := 'true' } { S7_Optimized_Access := 'TRUE' }",
  ]) {
    const t = new TagNames(`TestInst = DB10\n${attr(x)}`, '1500');
    assert.deepEqual(t.errors, [], x);
    assert.deepEqual(addr(t, 'TestInst.bC'), ['DB10.DBX244.2'], x);
  }
  for (const x of [
    "{ S7_Optimized_Access := 'FALSE'; S7_Optimized_Access := 'TRUE' }",
    "{ S7_Optimized_Access := 'TRUE' } { S7_Optimized_Access := 'FALSE' }",
    "{ S7_Optimized_Access := 'TRUE' 'FALSE' }",
    "{ S7_Optimized_Access := TRUE }",
    "{ (* S7_Optimized_Access := 'TRUE' }",
    "{ S7_Optimized_Access := 'TRUE'",
    "{ // S7_Optimized_Access := 'TRUE' }",
    "{ Note := 'a$\n'; S7_Optimized_Access := 'TRUE' }",
  ]) assert.notEqual(errors(attr(x)), '', x);
  // the time does not grow with the square of the length
  const start = process.hrtime.bigint();
  for (const x of ['//', '(**)', '(*', "'", "'$", '/', '{', '{//', '{(**)', '{(*']) errors(attr(`{${x.repeat(20000)}`));
  assert.ok(process.hrtime.bigint() - start < 5_000_000_000n);
});
