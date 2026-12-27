// Live test (manual, not part of npm test): the tag names of S7comm (lib/names.js).
// node test/plcsim/live_names.js         DB9 "TestStd" of an S7-1500 (PLCSIM Advanced): each variable
//   is written by symbol (S7CommPlus) and read by name (S7comm), and the other way.
// node test/plcsim/live_names.js 300     DB200 (fixtures/layout.awl, start values) of an S7-300, read only
// PLC_HOST: default 192.168.0.1 (S7-1500) or 192.168.0.10 (S7-300, NetToPLCsim)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.S7RS_NAPI ??= path.join(__dirname, '..', '.bin', 's7napi-test.node');
const { NapiBridge } = require('../../lib/napi-bridge');
const { TagNames } = require('../../lib/names');
const fixture = (f) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', f), 'utf8');
const old = process.argv[2] === '300';
const host = process.env.PLC_HOST || (old ? '192.168.0.10' : '192.168.0.1');
const names = old ? new TagNames(`Layout = DB200\n${fixture('layout.awl')}`, '300') : new TagNames(`"TestStd" = DB9\n${fixture('TestStd.db')}`, '1500');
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
}

async function s71500() {
  await b.open({ conn: 'p', host, port: 102, protocol: 's7plus', tls: true });
  await b.open({ conn: 'c', host, port: 102, protocol: 's7', cpu: '1500', names });
  const DB = '"TestStd"';
  const before = await read('c', DB);
  let n = 0;
  try {
    for (const [name, address] of Object.entries(JSON.parse(fixture('TestStd.json')))) {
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
    await write('c', DB, before);
  }
  assert.deepEqual(await read('c', DB), before);
  console.log('variables', n);
}

(old ? s7300() : s71500())
  .then(() => {
    console.log('RESULT ok');
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
