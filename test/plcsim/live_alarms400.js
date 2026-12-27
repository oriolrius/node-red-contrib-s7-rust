'use strict';
// Live check of the alarms of an S7-400 (s7 alarms) in S7-PLCSIM V5.4, with OB35 of step7/alarms400.awl.
// Before the first write it checks that the CPU is S7-PLCSIM and that the test program is there. Then it
// writes MB300 to MB304, MD310 and MW314, acknowledges the alarms that it raised, and restores the memory.
// Usage: node test/plcsim/live_alarms400.js <host> [slot]
const assert = require('node:assert/strict');
const { NapiBridge } = require('../../lib/napi-bridge');

const [host, slot = '2'] = process.argv.slice(2);
if (!host) {
  console.error('Usage: node test/plcsim/live_alarms400.js <host of the simulator> [slot]');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const triggers = ['MB300', 'MB301', 'MB302', 'MB303', 'MB304'];
const REFUSED = 0x0a; // PLCSIM: no such alarm

async function checkSimulator(b) {
  const { modules } = await b.call('p', 'identify', {});
  assert.ok(
    modules.length && modules.every((m) => m.orderNo.startsWith('6ES7 841-')),
    `not S7-PLCSIM, nothing written: ${JSON.stringify(modules)}`,
  );
  const numbers = async (type) => (await b.call('p', 'listBlocks', { type })).map((x) => x.number);
  const dbs = await numbers('DB');
  assert.ok(
    [31, 33, 34, 35, 36].every((n) => dbs.includes(n)) && (await numbers('OB')).includes(35),
    'the test program (step7/alarms400.awl) is not in the CPU, nothing written',
  );
}

async function run(b) {
  let got = [];
  b.on('alarms', (ev) => got.push(...ev.alarms));
  const write = async (items) => {
    const { results } = await b.write('p', items);
    assert.deepEqual(results.filter((r) => r.error), []);
  };
  const until = async (what, f) => {
    const t = Date.now();
    while (!f()) {
      assert.ok(Date.now() - t < 5000, `timeout: ${what} ${JSON.stringify(got)}`);
      await sleep(5);
    }
    return Date.now() - t;
  };
  // STEP 7 gives the message numbers of the SFBs: the test finds the alarms by their kind and signal
  const change = async (tag, value, want) => {
    got = [];
    await write([{ tag, value }]);
    const seen = () => got.map((a) => `${a.kind}/${a.id.split('/')[1] || 0} ${a.state}`).sort();
    const ms = await until(`${tag}=${value}`, () => got.length >= want.length);
    assert.deepEqual(seen(), [...want].sort());
    console.log(`${tag}=${value}:`, seen().join(', '), `(${ms} ms)`);
    return got;
  };
  const four = (state) => Array(4).fill(`ALARM_S/0 ${state}`);

  await write([
    { tag: 'MD310', value: 0x11223344 },
    { tag: 'MW314', value: 0x5566 },
    ...triggers.map((tag) => ({ tag, value: 0 })),
  ]);
  await sleep(300);
  await b.subscribeAlarms({ conn: 'p', sub: 'a' });
  await sleep(500);

  const [alarm] = await change('MB300', 1, ['ALARM_8/1 coming']); // ALARM (SFB 33)
  assert.deepEqual(alarm.coming.values, [[0x11, 0x22, 0x33, 0x44], [0x55, 0x66]]);
  const a8 = await change('MB301', 5, ['ALARM_8/1 coming', 'ALARM_8/3 coming']); // ALARM_8 (SFB 34)
  const p8 = await change('MB302', 0x81, ['ALARM_8/1 coming', 'ALARM_8/8 coming']); // ALARM_8P (SFB 35)
  assert.deepEqual(p8[0].coming.values, [[0x11, 0x22, 0x33], [0x55, 0x66]]);
  await change('MB300', 3, ['NOTIFY/1 coming']); // NOTIFY (SFB 36)
  await change('MB303', 2, ['NOTIFY/2 coming']); // NOTIFY_8P (SFB 31)
  const s = await change('MB304', 15, four('coming'));

  const sfb = [alarm, ...a8, ...p8].map((a) => a.id).sort();
  const sq = s.filter((a) => !a.acknowledged).map((a) => a.id).sort();
  assert.deepEqual(sq, ['0x60000001', '0x60000003']); // ALARM_SQ and ALARM_DQ
  const list = await b.call('p', 'alarms', {});
  for (const id of [...sfb, ...s.map((a) => a.id)]) assert.ok(list.some((a) => a.id === id && a.state === 'coming'), id);

  // PLCSIM acknowledges ALARM_SQ and ALARM_DQ, and refuses the alarms of the SFBs
  got = [];
  const r = await b.call('p', 'acknowledge', { ids: [...sq, ...sfb] });
  assert.deepEqual([...r.sent].sort(), [...sq, ...sfb].sort());
  assert.deepEqual(r.failed.map((a) => [a.id, a.ackResult]).sort(), sfb.map((id) => [id, REFUSED]));
  const ids = (state) => got.filter((a) => a.state === state).map((a) => a.id).sort();
  await until('acknowledgement events', () => got.length >= sq.length + sfb.length);
  assert.deepEqual([ids('acknowledged'), ids('ackFailed')], [sq, sfb]);
  console.log('acknowledged', sq.join(', '), '- refused', sfb.join(', '));

  await change('MB304', 0, four('going'));
  await change('MB303', 0, ['NOTIFY/2 going']);
  await change('MB302', 0, ['ALARM_8/1 going', 'ALARM_8/8 going']);
  await change('MB301', 0, ['ALARM_8/1 going', 'ALARM_8/3 going']);
  await change('MB300', 0, ['ALARM_8/1 going', 'NOTIFY/1 going']);
}

(async () => {
  const b = new NapiBridge();
  b.on('log', (level, text) => console.log('log', level, text));
  await b.open({ conn: 'p', protocol: 's7', host, cpu: '400', rack: 0, slot: Number(slot), logLevel: 'warn' });
  try {
    await checkSimulator(b);
    const { values } = await b.read('p', ['MD310', 'MW314', ...triggers]);
    assert.ok(values.every((v) => v.quality === 'good'), JSON.stringify(values));
    try {
      await run(b);
    } finally {
      const { results } = await b.write('p', values.map(({ tag, value }) => ({ tag, value })));
      assert.deepEqual(results.filter((r) => r.error), []);
    }
  } finally {
    await b.close('p');
  }
  console.log('RESULT ok');
  process.exit(0);
})().catch((e) => {
  console.error('FAIL', e);
  process.exit(1);
});
