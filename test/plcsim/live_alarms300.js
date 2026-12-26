'use strict';
// Live check of the alarms of an S7-300 (s7 alarms) in S7-PLCSIM V5.4, with OB35 of step7/alarms.awl.
// It writes MB300 and MD310 of the SIMULATED CPU, acknowledges its test alarms and sets MB300 to 0.
// Usage: node test/plcsim/live_alarms300.js [host] [cpu] [slot] [seconds to wait for a STOP/RUN]
const assert = require('node:assert/strict');
const { NapiBridge } = require('../../lib/napi-bridge');

const [host = '192.168.0.10', cpu = '300', slot = '2', restart = '0'] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const b = new NapiBridge();
  const got = [];
  let snapshots = 0;
  b.on('log', (level, text) => console.log('log', level, text));
  b.on('alarms', (ev) => {
    if (ev.snapshot) snapshots++;
    got.push(...ev.alarms);
  });
  const until = async (what, f) => {
    const t = Date.now();
    while (!f()) {
      assert.ok(Date.now() - t < 5000, `timeout: ${what} ${JSON.stringify(got)}`);
      await sleep(5);
    }
    return Date.now() - t;
  };
  const has = (n, state) => got.find((a) => a.id === `0x6000000${n}` && a.state === state);
  const set = (v) => b.write('p', [{ tag: 'MB300', value: v }]);
  await b.open({ conn: 'p', protocol: 's7', host, cpu, rack: 0, slot: Number(slot), logLevel: 'warn' });
  try {
    await b.write('p', [{ tag: 'MD310', value: 0x11223344 }]);
    await set(0);
    await sleep(300);
    await b.call('p', 'acknowledge', { all: true });
    await b.subscribeAlarms({ conn: 'p', sub: 'a' });
    await until('snapshot', () => snapshots === 1);
    assert.deepEqual(got, []);

    await set(0x0f); // ALARM_SQ, ALARM_S, ALARM_DQ, ALARM_D
    console.log('coming after', await until('coming', () => [1, 2, 3, 4].every((n) => has(n, 'coming'))), 'ms');
    assert.deepEqual([1, 2, 3, 4].map((n) => has(n, 'coming').acknowledged), [false, true, false, true]);
    assert.deepEqual(has(1, 'coming').coming.values, [[0x11, 0x22, 0x33, 0x44]]);
    console.log(JSON.stringify(has(1, 'coming')));
    console.log('acknowledge', JSON.stringify(await b.call('p', 'acknowledge', { ids: ['0x60000001', '0x60009999'] })));
    await until('acknowledged', () => has(1, 'acknowledged'));
    await until('ackFailed', () => got.some((a) => a.id === '0x60009999' && a.state === 'ackFailed'));
    await set(0);
    await until('going', () => [1, 2, 3, 4].every((n) => has(n, 'going')));
    const list = await b.call('p', 'alarms', {});
    assert.deepEqual(list.map((a) => [a.id, a.state]), [['0x60000003', 'going']]); // waits for acknowledgement
    await b.call('p', 'acknowledge', { all: true });
    await until('acknowledged', () => has(3, 'acknowledged'));
    assert.deepEqual(await b.call('p', 'alarms', {}), []);

    await set(0x10); // 60 alarms: the list has more than one data unit
    await until('60 alarms', () => got.filter((a) => a.state === 'coming' && a.id >= '0x60000100').length === 60);
    const l = await b.call('p', 'alarms', {});
    assert.equal(l.length, 60);
    if (Number(restart) > 0) {
      console.log('READY for STOP/RUN');
      const n = snapshots;
      const t = Date.now();
      while (Date.now() - t < Number(restart) * 1000 && snapshots - n < 3) await sleep(50);
      console.log('new snapshots after STOP/RUN:', snapshots - n);
      assert.ok(snapshots > n);
    }
    await set(0);
    await sleep(500);
    const r = await b.call('p', 'acknowledge', { all: true });
    console.log('acknowledged at once:', r.sent.length, 'failed:', r.failed.length);
    await sleep(300);
    assert.deepEqual(await b.call('p', 'alarms', {}), []);
    console.log('RESULT ok');
  } finally {
    await set(0);
    await b.unsubscribe('a');
    await b.close('p');
  }
  process.exit(0);
})().catch((e) => {
  console.error('FAIL', e);
  process.exit(1);
});
