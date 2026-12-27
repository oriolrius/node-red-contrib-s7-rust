// Live test (manual, not part of npm test): structures, arrays and a whole DB
// with S7CommPlus against PLCSIM Advanced (DB "TestStruct" of blocks/).
// node test/plcsim/live_struct.js   (PLC_HOST, default 192.168.0.1; TLS)
const assert = require('node:assert/strict');
const path = require('node:path');
const { S7Native } = require(path.join(__dirname, '..', '.bin', 's7napi-test.node'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DB = '"TestStruct"';
const events = [];
const n = new S7Native(() => {}, (e) => events.push(e), (c, level, m) => console.log(level, m));
const read = async (tag) => {
  const r = await n.read('c', [tag]);
  assert.deepEqual(r.errs, [], tag);
  return r.vals[0];
};
const write = async (tag, v) => assert.deepEqual((await n.write('c', [tag], [v])).errs, [], tag);

(async () => {
  n.open({ conn: 'c', host: process.env.PLC_HOST || '192.168.0.1', port: 102, protocol: 's7plus', tls: true });
  const before = await read(DB);
  console.log('before', JSON.stringify(before));
  try {
    const v = {
      motor: { speed: 1.5, run: true, name: 'a,b', alias: ['six6!!', ''], limits: { lo: -5, hi: 7 } },
      recipe: [1, 2, 3].map((i) => ({ qty: i * 100000, label: `ñ€${i}`, steps: [i, i + 1, i + 2] })),
      matrix: [[1, 2, 3], [4, 5, 6]],
      flags: [[true, false, true], [false, true, false]],
      cube: [[[1, 2, 3], [4, 5, 6]], [[7, 8, 9], [10, 11, 12.5]]],
      names: ['one', '', 'three'],
      stamps: ['2026-12-27T10:00:00.000000001Z', '2000-02-29T23:59:59Z'],
      stamp: '2026-01-02T03:04:05.678Z',
      chars: ['x', ',', '"'],
      lt: 1500.25,
      grid: [[{ a: 1, b: true }, { a: 2, b: false }], [{ a: 3, b: false }, { a: 4, b: true }]],
    };
    await n.subscribe({ conn: 'c', sub: 's', tags: [`${DB}.motor`, `${DB}.matrix`], intervalMs: 100, push: true });
    await sleep(500);
    await write(DB, v);
    assert.deepEqual(await read(DB), v);
    // each element alone is the same variable
    assert.equal(await read(`${DB}.matrix[1,2]`), 5);
    assert.equal(await read(`${DB}.flags[1,1]`), true);
    assert.equal(await read(`${DB}.cube[1,1,2]`), 12.5);
    assert.equal(await read(`${DB}.grid[1,0].a`), 3);
    assert.equal(await read(`${DB}.recipe[2].label`), 'ñ€2');
    assert.equal(await read(`${DB}.stamps[1]`), v.stamps[1]);
    assert.deepEqual(await read(`${DB}.recipe[3]`), v.recipe[2]);
    await write(`${DB}.motor`, { limits: { hi: 8 } }); // some members only
    assert.deepEqual(await read(`${DB}.motor`), { ...v.motor, limits: { lo: -5, hi: 8 } });
    await sleep(500);
    const last = {};
    for (const e of events) e.vals.forEach((x, k) => (last[e.idx ? e.idx[k] : k] = x));
    assert.deepEqual(last, { 0: { ...v.motor, limits: { lo: -5, hi: 8 } }, 1: v.matrix });
    console.log('push events', events.length);
  } finally {
    await write(DB, before);
  }
  assert.deepEqual(await read(DB), before);
  console.log('RESULT ok');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
