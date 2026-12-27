// Live test (manual, not part of npm test): the tag names of S7comm (lib/names.js).
// node test/plcsim/live_names.js         DB9 "TestStd" and the instance DB10 "TestInst" of an S7-1500 (PLCSIM Advanced): each variable
//   is written by symbol (S7CommPlus) and read by name (S7comm), and the other way.
// node test/plcsim/live_names.js 300     DB200 and the instance DB201 (fixtures/layout.awl and instance.awl,
//   start values) of an S7-300, read only
// node test/plcsim/live_names.js 1200    the same DBs (DB2, DB3) in an S7-1200 G2 (PLCSIM Advanced), without the S5TIME and
//   DATE_AND_TIME variables: that CPU does not have these types
// node test/plcsim/live_names.js 300tia  DB1 "TiaLayout" and the instance DB2 "TiaInst" (fixtures/tia300.scl, start values) of
//   an S7-300 with a program of TIA Portal, read only
// PLC_HOST: default 192.168.0.1 (S7-1500), 192.168.0.2 (S7-1200) or 192.168.0.10 (S7-300, NetToPLCsim)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.S7RS_NAPI ??= path.join(__dirname, '..', '.bin', 's7napi-test.node');
const { NapiBridge } = require('../../lib/napi-bridge');
const { TagNames } = require('../../lib/names');
const fixture = (f) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', f), 'utf8');
const tia = process.argv[2] === '300tia';
const old = tia || process.argv[2] === '300';
const g2 = process.argv[2] === '1200';
const cpu = g2 ? '1200' : '1500';
const source = (f) => (g2 ? fixture(f).split('\n').filter((l) => !/: *(S5Time|Date_And_Time)/i.test(l)).join('\n') : fixture(f));
const variables = (db) => Object.entries(JSON.parse(fixture(`${db}.json`))).filter(([, a]) => !g2 || !/:(s5time|dt)$/.test(a));
const host = process.env.PLC_HOST || (old ? '192.168.0.10' : g2 ? '192.168.0.2' : '192.168.0.1');
const names = old ? new TagNames(`Layout = DB200\nInst = DB201\n${fixture('layout.awl')}\n${fixture('instance.awl')}`, '300') : new TagNames(`"TestStd" = DB${g2 ? 2 : 9}\n"TestInst" = DB${g2 ? 3 : 10}\n${source('TestStd.db')}\n${source('TestInst.scl')}`, cpu);
const b = new NapiBridge();
const read = async (conn, tag) => {
  const v = (await b.read(conn, [tag])).values[0];
  assert.equal(v.error, undefined, tag);
  return v.value;
};
const write = async (conn, tag, value) => {
  const r = (await b.write(conn, [{ tag, value }])).results[0];
  assert.equal(r.error, undefined, tag);
};

async function s7300() {
  await b.open({ conn: 'c', host, port: 102, protocol: 's7', cpu: '300', names });
  const v = await read('c', 'Layout');
  assert.deepEqual(v.flags2, [[false, false, false], [true, false, true]]);
  assert.equal(v.flags3[1][9], true);
  assert.equal(v.flags3.flat().filter(Boolean).length, 1);
  assert.deepEqual(v.by3, [[0x11, 0x12, 0x13], [0x21, 0x22, 0x23]]);
  assert.deepEqual([v.m1, v.m2, v.m3, v.m4, v.m5, v.m6, v.m7], [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([v.ch, v.strs], [['a', 'b', ';'], ['one', 'two']]);
  assert.deepEqual([v.x1, v.st, v.s5, v.tod1, v.last], [true, { a: 10, r: 1.5 }, 120000, 3600000, true]);
  const want = {
    i1: true, i2: false, iB: 1, iStr: 'inst', q1: false, q2: true, io1: true, ioI: 1234, ioB: 2, x1: true, u: { a: false, b: 1.5 },
    sub: { in1: true, out1: 0x51, s1: false, s2: -7, s3: true }, x2: true,
    ton1: { IN: true, PT: 10, Q: true, ET: 11 }, tp1: { IN: true, PT: 20, Q: true, ET: 21 }, tof1: { IN: true, PT: 30, Q: true, ET: 31 },
    ctu1: { CU: false, R: true, PV: 41, Q: true, CV: 42 }, ctd1: { CD: false, LOAD: true, PV: 51, Q: true, CV: 52 },
    ctud1: { CU: false, CD: true, R: false, LOAD: true, PV: 61, QU: false, QD: true, CV: 62 },
    m1: 0x11, m2: 0x12, m3: 0x13, m4: 0x14, m5: 0x15, m6: 0x16, last: 4321,
  };
  for (const [k, x] of Object.entries(want)) assert.deepEqual(await read('c', `Inst.${k}`), x, k);
}

async function s7300tia() {
  const t = new TagNames(`"TiaLayout" = DB1\n"TiaInst" = DB2\n${fixture('tia300.scl')}`, '300');
  assert.deepEqual(t.errors, []);
  await b.open({ conn: 'c', host, port: 102, protocol: 's7', cpu: '300', names: t });
  const v = await read('c', '"TiaLayout"');
  assert.deepEqual([v.m1, v.m2, v.m3, v.m4, v.m5, v.m6, v.m7], [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([v.flags2, v.flags3[1][9]], [[[false, false, false], [true, false, true]], true]);
  assert.deepEqual([v.by3[0][0], v.by3[1][2], v.ch[2], v.strs, v.ud[1].u3], [0x11, 0x23, ';', ['one', 'two'], true]);
  assert.deepEqual([v.st, v.s5, v.tod1, v.last], [{ a: 10, r: 1.5 }, 120000, 3600000, true]);
  const want = {
    i1: true, iB: 1, iStr: 'inst', q2: true, x1: true, 'u.u3': true, 'sub.out1': 0x51, 'sub.s2': -7, 'sub.s3': true, x2: true,
    m1: 0x11, m2: 0x12, m3: 0x13, m4: 0x14, m5: 0x15, m6: 0x16, last: 4321,
  };
  for (const [k, x] of Object.entries(want)) assert.deepEqual(await read('c', `"TiaInst".${k}`), x, k);
}

async function s71500() {
  await b.open({ conn: 'p', host, port: 102, protocol: 's7plus', tls: true });
  await b.open({ conn: 'c', host, port: 102, protocol: 's7', cpu, names });
  for (const db of ['TestStd', 'TestInst']) await bothWays(db);
}

async function bothWays(db) {
  const DB = `"${db}"`;
  // the in/out pointers of an instance DB have no value: only its members can be read
  const parts = db === 'TestStd' ? [DB] : variables(db).map(([k]) => `${DB}.${k}`);
  const all = async () => {
    const v = [];
    for (const p of parts) v.push(await read('c', p));
    return v;
  };
  const before = await all();
  let n = 0;
  try {
    for (const [name, address] of variables(db)) {
      const tag = `${DB}.${name}`;
      const type = address.split(':')[1] || 'bool';
      // two values, and the same values as S7CommPlus gives them
      let v = [85, 86];
      if (type === 'bool') v = [true, false];
      else if (/char/.test(type)) v = ['Q', 'ñ'];
      else if (/string/.test(type)) v = ['zz', 'ñ'];
      else if (type === 'date') v = ['2026-03-04', '2024-02-29'];
      else if (/^(dtl|ldt|dt)$/.test(type)) v = ['2026-03-04T12:06:07Z', '2024-02-29T12:59:58Z']; // DTL and DT: S7comm has local time, S7CommPlus UTC
      else if (/^(time|tod|s5time)$/.test(type)) v = [12300, 990];
      else if (/^(ltime|ltod)$/.test(type)) v = [12340000000, 990000000];
      const same = (a, x) => {
        if (/^(ltime|ltod)$/.test(type) && typeof a === 'number') return a === x || a * 1e6 === x;
        return typeof a === 'string' && /^\d{4}-/.test(a) ? a.slice(0, 10) === String(x).slice(0, 10) : a === x;
      };
      for (const [from, to, x] of [['p', 'c', v[0]], ['c', 'p', v[1]]]) {
        const y = from === 'p' && /^(ltime|ltod)$/.test(type) ? x / 1e6 : x;
        await write(from, tag, y);
        const got = await read(to, tag);
        assert.ok(same(got, x), `${tag} ${address}: ${from} wrote ${y}, ${to} read ${got}`);
      }
      n++;
    }
  } finally {
    for (const [i, p] of parts.entries()) await write('c', p, before[i]);
  }
  assert.deepEqual(await all(), before);
  console.log(db, 'variables', n);
}

(tia ? s7300tia() : old ? s7300() : s71500())
  .then(() => {
    console.log('RESULT ok');
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
