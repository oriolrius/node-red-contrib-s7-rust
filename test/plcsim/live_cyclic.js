'use strict';
// Live check of cyclic data (s7 watch, mode push) with an S7-300 in S7-PLCSIM V5.4.
// It writes MB200 and MW202 of the SIMULATED CPU and restores them.
// Usage: node test/plcsim/live_cyclic.js [host] [cpu] [slot]
const assert = require('node:assert/strict');
const { NapiBridge } = require('../../lib/napi-bridge');

const [host = '192.168.0.10', cpu = '300', slot = '2'] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const b = new NapiBridge();
  const logs = [];
  const got = { a: [], b: [] };
  b.on('log', (level, text) => logs.push(`${level} ${text}`));
  b.on('data', (ev) => got[ev.sub].push(ev));
  await b.open({ conn: 'p', protocol: 's7', host, cpu, rack: 0, slot: Number(slot), logLevel: 'warn' });
  const read = async () => { const r = await b.read('p', ['MB200', 'MW202']); return r.values || r; };
  const old = await read();
  console.log('old', JSON.stringify(old));
  const back = old.map((v) => ({ tag: v.tag, value: v.value }));
  try {
    const many = Array.from({ length: 120 }, (_, i) => `MB${i * 8}`);
    await b.subscribe({ conn: 'p', sub: 'a', tags: ['MB200', 'MW202', 'DB9999.DBW0', 'T1', 'C1', 'M200.0'], intervalMs: 100, push: true });
    await b.subscribe({ conn: 'p', sub: 'b', tags: many, intervalMs: 200, push: true });
    await sleep(1500);
    console.log('first a', JSON.stringify(got.a[0]?.values.map((v) => [v.tag, v.value, v.quality, v.error])));
    console.log('first b', got.b[0]?.values.length, 'values; messages a/b', got.a.length, got.b.length);
    const lat = [];
    for (let i = 1; i <= 10; i++) {
      const t = Date.now();
      await b.write('p', [{ tag: 'MW202', value: 1000 + i }]);
      while (!got.a.some((e) => e.values.some((v) => v.tag === 'MW202' && v.value === 1000 + i))) {
        assert.ok(Date.now() - t < 5000, 'change not received');
        await sleep(5);
      }
      lat.push(Date.now() - t);
    }
    console.log('write to message, ms', lat.join(' '));
  } finally {
    await b.write('p', back);
    await b.unsubscribe('a');
    await b.unsubscribe('b');
    await sleep(300);
    console.log('restored', JSON.stringify((await read()).map((v) => v.value)));
    console.log('log', JSON.stringify(logs));
    await b.close('p');
    process.exit(0);
  }
})().catch((e) => {
  console.error('FAIL', e);
  process.exit(1);
});
