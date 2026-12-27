'use strict';
// Live check of the alarms of an S7-400 (s7 alarms) in S7-PLCSIM V5.4, with OB35 of step7/alarms400.awl.
// It writes MB300 to MB304 and MD310 of the SIMULATED CPU, acknowledges its test alarms and sets the bytes to 0.
// Usage: node test/plcsim/live_alarms400.js [host] [slot]
const assert = require('node:assert/strict');
const { NapiBridge } = require('../../lib/napi-bridge');

const [host = '192.168.0.10', slot = '2'] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = ['MB300', 'MB301', 'MB302', 'MB303', 'MB304'];

(async () => {
  const b = new NapiBridge();
  let got = [];
  b.on('log', (level, text) => console.log('log', level, text));
  b.on('alarms', (ev) => got.push(...ev.alarms));
  // STEP 7 gives the message numbers of the SFBs: the test finds the alarms by their kind and signal
  const change = async (tag, value, want) => {
    got = [];
    await b.write('p', [{ tag, value }]);
    const seen = () => got.map((a) => `${a.kind}/${a.id.split('/')[1] || 0} ${a.state}`).sort();
    const t = Date.now();
    while (seen().length < want.length) {
      assert.ok(Date.now() - t < 5000, `timeout: ${tag}=${value} ${JSON.stringify(got)}`);
      await sleep(5);
    }
    assert.deepEqual(seen(), [...want].sort());
    console.log(`${tag}=${value}:`, seen().join(', '), `(${Date.now() - t} ms)`);
    return got;
  };
  await b.open({ conn: 'p', protocol: 's7', host, cpu: '400', rack: 0, slot: Number(slot), logLevel: 'warn' });
  try {
    await b.write('p', [{ tag: 'MD310', value: 0x11223344 }, ...bytes.map((tag) => ({ tag, value: 0 }))]);
    await sleep(300);
    await b.subscribeAlarms({ conn: 'p', sub: 'a' });
    await sleep(500);

    const [alarm] = await change('MB300', 1, ['ALARM_8/1 coming']); // ALARM (SFB 33)
    assert.deepEqual(alarm.coming.values, [[0x11, 0x22, 0x33, 0x44], [0, 0]]);
    await change('MB301', 5, ['ALARM_8/1 coming', 'ALARM_8/3 coming']); // ALARM_8 (SFB 34)
    const p8 = await change('MB302', 0x81, ['ALARM_8/1 coming', 'ALARM_8/8 coming']); // ALARM_8P (SFB 35)
    assert.deepEqual(p8[0].coming.values, [[0x11, 0x22, 0x33], [0, 0]]);
    await change('MB300', 3, ['NOTIFY/1 coming']); // NOTIFY (SFB 36)
    await change('MB303', 2, ['NOTIFY/2 coming']); // NOTIFY_8P (SFB 31)
    await change('MB304', 15, ['ALARM_S/0 coming', 'ALARM_S/0 coming', 'ALARM_S/0 coming', 'ALARM_S/0 coming']);
    const list = await b.call('p', 'alarms', {});
    assert.equal(list.filter((a) => a.kind === 'ALARM_8' && a.state === 'coming').length, 5);
    assert.equal(list.filter((a) => a.kind === 'ALARM_S').length, 4);

    // PLCSIM acknowledges ALARM_SQ and ALARM_DQ; it answers 0x0A (no such alarm) for the SFBs
    const r = await b.call('p', 'acknowledge', { all: true });
    console.log('acknowledge: refused', r.failed.map((a) => `${a.id} ${a.ackResult}`).join(', ') || 'none');
    assert.ok(r.failed.every((a) => a.id.includes('/')));
    await sleep(500);

    await change('MB304', 0, ['ALARM_S/0 going', 'ALARM_S/0 going', 'ALARM_S/0 going', 'ALARM_S/0 going']);
    await change('MB303', 0, ['NOTIFY/2 going']);
    await change('MB302', 0, ['ALARM_8/1 going', 'ALARM_8/8 going']);
    await change('MB301', 0, ['ALARM_8/1 going', 'ALARM_8/3 going']);
    await change('MB300', 0, ['ALARM_8/1 going', 'NOTIFY/1 going']);
    console.log('RESULT ok');
  } finally {
    await b.write('p', bytes.map((tag) => ({ tag, value: 0 })));
    await b.unsubscribe('a');
    await b.close('p');
  }
  process.exit(0);
})().catch((e) => {
  console.error('FAIL', e);
  process.exit(1);
});
