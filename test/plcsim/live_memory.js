'use strict';
// Live check of compress and copyRamToRom (s7 info) with the S7-300 of S7-PLCSIM V5.4.
// It changes the memory of the CPU: before the first request it checks that the CPU is S7-PLCSIM.
// Never use it with a real PLC.
// Usage: node test/plcsim/live_memory.js [host] [slot]
const assert = require('node:assert/strict');
const { NapiBridge } = require('../../lib/napi-bridge');

const [host = '192.168.0.10', slot = '2'] = process.argv.slice(2);

(async () => {
  const b = new NapiBridge();
  b.on('log', (level, text) => console.log('log', level, text));
  try {
    const plc = { protocol: 's7', host, cpu: '300', rack: 0, slot: Number(slot), logLevel: 'warn' };
    await b.open({ ...plc, conn: 'off' });
    await b.open({ ...plc, conn: 'p', memoryFunctions: true });
    const { modules } = await b.call('p', 'identify', {});
    assert.ok(
      modules.length && modules.every((m) => m.orderNo.startsWith('6ES7 841-')),
      `not S7-PLCSIM, nothing sent: ${JSON.stringify(modules)}`,
    );
    const tags = Array.from({ length: 16 }, (_, i) => `DB200.DBW${2 * i}`);
    const state = async () => {
      const { values } = await b.read('p', tags);
      assert.deepEqual(values.filter((v) => v.error), []);
      return JSON.stringify([await b.call('p', 'cpuState', {}), values.map((v) => v.value)]);
    };
    const before = await state();
    for (const action of ['compress', 'copyRamToRom']) {
      await assert.rejects(b.call('off', action, {}), /memory functions are off/);
      const t = Date.now();
      console.log(action, await b.call('p', action, {}), `${Date.now() - t} ms`);
      assert.equal(await state(), before, 'the CPU state or the values changed');
    }
    await assert.rejects(b.call('p', 'copyRamToRom', {}), /wait \d+ s more/);
    console.log('RESULT ok');
  } finally {
    b.stop();
  }
})().catch((e) => {
  console.error('RESULT FAILED', e.message);
  process.exitCode = 1;
});
