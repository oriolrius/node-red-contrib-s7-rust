'use strict';
// End-to-end tests of the six nodes in a real Node-RED runtime
// (node-red-node-test-helper). The test addon (test/.bin/s7napi-test.node, cargo
// feature "fake") is the real addon plus in-process fake PLCs: a classic S7 CPU
// and an S7-1200 that speaks S7CommPlus. Build it with "npm run test:node".

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.S7RS_NAPI = process.env.S7RS_NAPI || path.join(__dirname, '.bin', 's7napi-test.node');

const helper = require('node-red-node-test-helper');
const { loadAddon, stopAll } = require('../lib/napi-bridge');
const { TagNames } = require('../lib/names');

// S7RS_NODE_RED=node-red-4 runs the tests on Node-RED 4 (locked alias in devDependencies).
const RED_MODULE = process.env.S7RS_NODE_RED || 'node-red';
helper.init(require.resolve(RED_MODULE));
const fakes = loadAddon();

const NODES = ['endpoint', 'read', 'write', 'watch', 'info', 'alarms', 'bsend', 'brcv', 'usend', 'urcv'].map((n) => require(`../nodes/s7rs-${n}.js`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function until(cond, ms = 5000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (cond()) {
        clearInterval(iv);
        resolve();
      } else if (Date.now() - t0 > ms) {
        clearInterval(iv);
        reject(new Error('timeout'));
      }
    }, 10);
  });
}

// A flow: one endpoint, the given nodes, and one helper node "out-<id>" behind each.
// load.got[id] collects every message of node id from the start (watch nodes send
// their first values as soon as the subscription starts).
async function load(ep, nodes, credentials, state = 'connected') {
  const flow = [{ id: 'ep', type: 's7rs-endpoint', timeout: 2000, ...ep }];
  for (const n of nodes) {
    flow.push({ endpoint: 'ep', wires: [[`out-${n.id}`]], ...n });
    flow.push({ id: `out-${n.id}`, type: 'helper' });
  }
  await helper.load(NODES, flow, credentials || {});
  load.got = {};
  for (const n of nodes) {
    const got = (load.got[n.id] = []);
    helper.getNode(`out-${n.id}`).on('input', (m) => got.push(m));
  }
  const epNode = helper.getNode('ep');
  await epNode.ready;
  await until(() => epNode.state.state === state);
  return epNode;
}

// ask sends msg to node id and resolves with the message on its output, or
// rejects with the error the node reports.
function ask(id, msg) {
  const n = helper.getNode(id);
  const out = helper.getNode(`out-${id}`);
  return new Promise((resolve, reject) => {
    const onMsg = (m) => {
      cleanup();
      resolve(m);
    };
    const onErr = (call) => {
      cleanup();
      reject(call.args[0] instanceof Error ? call.args[0] : new Error(String(call.args[0])));
    };
    const cleanup = () => {
      out.removeListener('input', onMsg);
      n.removeListener('call:error', onErr);
    };
    out.on('input', onMsg);
    n.on('call:error', onErr);
    n.receive(msg);
  });
}

const collect = (id) => load.got[id];
// Waits until the S7 partner endpoint "ep" has this many s7 brcv and s7 urcv subscriptions.
async function receivers(bsend, usend) {
  const ep = helper.getNode('ep');
  for (let i = 0; i < 500; i++) {
    const r = (await ep.bridge.status(ep.id)).receivers || {};
    if (r.bsend === bsend && r.usend === usend) return;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error('receivers: timeout');
}

test.before(() => new Promise((r) => helper.startServer(r)));
test.after(() => new Promise((r) => helper.stopServer(r)));
test.afterEach(async () => {
  await helper.unload();
  stopAll();
});

test('nodes register with Node-RED', async () => {
  await helper.load(NODES, [{ id: 'ep', type: 's7rs-endpoint', host: '127.0.0.1', port: 1 }]);
  for (const t of ['s7rs-endpoint', 's7rs-read', 's7rs-write', 's7rs-watch', 's7rs-alarms', 's7rs-info']) {
    assert.ok(helper._RED.nodes.getType(t), t);
  }
});

test('S7comm: read, write and watch', async () => {
  const [host, port] = fakes.startFakeS7(960).split(':');
  await load({ host, port, cpu: '1500' }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'r', type: 's7rs-read', tags: 'MW10:int\nMD12:real\nM20.3\nDB1.DBW0[3]:int\n# comment' },
    { id: 'r1', type: 's7rs-read', tags: '' },
    { id: 'wa', type: 's7rs-watch', tags: 'MW40:int\nDB1.DBB100:string[10]', interval: 50, onChange: true, output: 'each' },
  ]);
  const watched = collect('wa');

  const items = { 'MW10:int': -1234, 'MD12:real': 3.25, 'M20.3': true, 'DB1.DBW0[3]:int': [1, 2, 3] };
  const wm = await ask('w', { payload: items });
  assert.equal(wm.s7.results.length, 4);
  assert.deepEqual((await ask('r', {})).payload, items);

  // tag from msg.topic, single value out
  await ask('w', { topic: 'DB1.DBB100:string[10]', payload: 'hello' });
  assert.equal((await ask('r1', { topic: 'DB1.DBB100:string[10]' })).payload, 'hello');

  // a bad tag: null value and msg.s7.errors, the other tags still good
  const mixed = await ask('r1', { tags: ['MW10:int', 'DB2.DBW0'] });
  assert.equal(mixed.payload['MW10:int'], -1234);
  assert.equal(mixed.payload['DB2.DBW0'], null);
  assert.ok(mixed.s7.errors['DB2.DBW0']);

  await assert.rejects(ask('w', { topic: 'DB2.DBW0', payload: 1 }), /write failed/);

  // watch: each tag once with its current value, then only changes
  await until(() => watched.some((m) => m.payload === 'hello'));
  await sleep(200);
  const before = watched.length;
  await ask('w', { topic: 'MW40:int', payload: 42 });
  await until(() => watched.length > before);
  await sleep(200);
  assert.deepEqual(watched.slice(before).map((m) => [m.topic, m.payload]), [['MW40:int', 42]]);
});

test('S7comm: a typed array is a value, not an object with tags', async () => {
  const [host, port] = fakes.startFakeS7(960).split(':');
  await load({ host, port, cpu: '1500' }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'r', type: 's7rs-read', tags: 'MB60[3]:byte\nMW64[2]:int', output: 'array' },
  ]);
  await ask('w', { topic: 'MB60[3]:byte', payload: new Uint8Array([1, 2, 250]) });
  await ask('w', { payload: { 'MW64[2]:int': new Int16Array([-5, 7]) } });
  assert.deepEqual((await ask('r', {})).payload, [[1, 2, 250], [-5, 7]]);
});

test('S7comm: info actions and conditional watch rate', async () => {
  const [host, port] = fakes.startFakeS7(960).split(':');
  await load({ host, port, cpu: '1500' }, [
    { id: 'i', type: 's7rs-info', action: 'cpuState' },
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'wa', type: 's7rs-watch', tags: 'MW50:int', interval: 5000, onChange: true, output: 'each', condTag: 'M30.0', condInterval: 30 },
  ]);
  const watched = collect('wa');

  assert.equal((await ask('i', {})).payload.state, 'RUN');
  assert.ok(Array.isArray((await ask('i', { action: 'identify' })).payload.modules));
  assert.ok((await ask('i', { action: 'szlList' })).payload.some((x) => x.id === '0x0011'));
  const status = (await ask('i', { action: 'status' })).payload;
  assert.equal(status.state, 'connected');
  assert.equal(status.protocol, 's7');
  await assert.rejects(ask('i', { action: 'stop' }), /unknown action/);

  // slow interval, fast while M30.0 is true
  await until(() => watched.length === 1);
  await ask('w', { payload: { 'M30.0': true } });
  await sleep(5100); // one slow cycle reads the condition
  const before = watched.length;
  await ask('w', { payload: { 'MW50:int': 7 } });
  await until(() => watched.length > before, 500); // fast rate now
  assert.equal(watched.at(-1).payload, 7);
});

test('S7comm: tag names, structures and wrong names', async () => {
  const [host, port] = fakes.startFakeS7(960).split(':');
  const names = `Speed = MD4:real
"Motors" = DB1
Bad = nothing
TYPE "Motor"
STRUCT
  run : Bool;
  speed : Real;
  name : String[5];
  hist : Array[1..3] of Int;
END_STRUCT;
END_TYPE
DATA_BLOCK "Motors"
{ S7_Optimized_Access := 'FALSE' }
STRUCT
  count : Int;
  m : Array[1..2] of "Motor";
END_STRUCT;
BEGIN
END_DATA_BLOCK`;
  const ep = await load({ host, port, cpu: '1500', names }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'r', type: 's7rs-read', tags: 'Speed\n"Motors".m[2]\nMW10:int' },
    { id: 'r1', type: 's7rs-read', tags: '' },
    { id: 'i', type: 's7rs-info', action: 'names' },
    { id: 'wa', type: 's7rs-watch', tags: '"Motors".m[1]\nSpeed', interval: 50, onChange: true, output: 'each', condTag: '"Motors".m[2].run', condInterval: 50 },
  ]);
  const warned = helper.log().args.flat();
  assert.ok(warned.some((l) => l.id === 'ep' && /line 3/.test(l.msg)), 'the wrong line has a warning');
  const watched = collect('wa');
  const m = { run: true, speed: 2.5, name: 'pump', hist: [1, 2, 3] };
  await ask('w', { payload: { Speed: 1.5, '"Motors".m[2]': m, 'MW10:int': 7 } });
  assert.deepEqual((await ask('r', {})).payload, { Speed: 1.5, '"Motors".m[2]': m, 'MW10:int': 7 });
  // the same variables by address
  assert.deepEqual((await ask('r1', { tags: ['DB1.DBX22.0', 'DB1.DBD24:real', 'DB1.DBW36[3]:int'] })).payload, {
    'DB1.DBX22.0': true,
    'DB1.DBD24:real': 2.5,
    'DB1.DBW36[3]:int': [1, 2, 3],
  });
  // some members only, and a wrong value: nothing of the structure is written
  await ask('w', { payload: { '"Motors".m[2]': { speed: 3 } } });
  await assert.rejects(ask('w', { payload: { '"Motors".m[2]': { speed: 9, name: 'too long' } } }), /m\[2\]\.name: .*longer.*nothing written/);
  assert.deepEqual((await ask('r1', { topic: '"Motors".m[2]' })).payload, { ...m, speed: 3 });

  // a wrong name is bad, the others are good
  const mixed = await ask('r1', { tags: ['Speed', '"Motors".m[3]', 'Motors.nope'] });
  assert.equal(mixed.payload.Speed, 1.5);
  assert.match(mixed.s7.errors['"Motors".m[3]'], /not in 1\.\.2/);
  assert.match(mixed.s7.errors['Motors.nope'], /no member "nope"/);

  // watch: the whole structure when one member changes
  await until(() => watched.length >= 2);
  await sleep(150);
  const before = watched.length;
  await ask('w', { topic: '"Motors".m[1].hist', payload: [4, 5, 6] });
  await until(() => watched.length > before);
  await sleep(150);
  assert.deepEqual(watched.slice(before).map((x) => [x.topic, x.payload]), [['"Motors".m[1]', { run: false, speed: 0, name: '', hist: [4, 5, 6] }]]);

  // each wrong tag of a subscription is in the list, also when two have the same address
  const bridge = ep.bridge;
  await bridge.open({ conn: 'c2', host, port: Number(port), cpu: '1500', names: new TagNames('A = DB99999.DBW0\nB = XX\nC = MW2') });
  const { invalid } = await bridge.subscribe({ conn: 'c2', sub: 's2', tags: ['A', 'a', 'C', 'ZZ9'], condTag: 'ZZ9', intervalMs: 1000 });
  assert.deepEqual(invalid.map((x) => x.tag).sort(), ['A', 'ZZ9', 'a']);
  await bridge.unsubscribe('s2');
  await bridge.close('c2');

  const list = (await ask('i', {})).payload;
  assert.deepEqual(list[0], { name: 'Speed', address: 'MD4:real' });
  assert.ok(list.some((x) => x.name === 'Motors.m[2].hist' && x.address === 'DB1.DBW36:int' && x.array === '1..3'), JSON.stringify(list));
  assert.equal((await ep.bridge.call('ep', 'names')).length, list.length);
});

test('S7CommPlus: absolute and symbolic tags, info, watch', async () => {
  const [host, port] = fakes.startFakeS7Plus().split(':');
  const ep = await load({ protocol: 's7plus', host, port }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'r', type: 's7rs-read', tags: '', output: 'object' },
    { id: 'i', type: 's7rs-info', action: 'browse' },
    { id: 'wa', type: 's7rs-watch', tags: '"Data_block_1".Int1', interval: 50, onChange: true, output: 'each' },
  ]);
  assert.match(ep.state.detail, /S7CommPlus V/);
  const watched = collect('wa');

  const items = {
    'MW10:int': -42,
    'MD12:real': 1.5,
    Speed: 1234,
    '"Data_block_1".Int1': 7,
    '"Data_block_1".Real1': 2.25,
    '"Data_block_1".Str': 'hello',
    '"Data_block_1".Arr': [1, 2, 3, 4, 5],
  };
  assert.equal((await ask('w', { payload: items })).s7.results.length, 7);
  assert.deepEqual((await ask('r', { tags: Object.keys(items) })).payload, items);

  // a bit write over byte-area access is refused; an unknown symbol is a bad tag
  await assert.rejects(ask('w', { topic: 'M20.1', payload: true }), /bit writes/);
  const bad = await ask('r', { tags: ['"Data_block_1".Nope', 'MW10:int'] });
  assert.equal(bad.payload['MW10:int'], -42);
  assert.ok(bad.s7.errors['"Data_block_1".Nope']);

  assert.ok((await ask('i', {})).payload.some((v) => v.name.endsWith('Int1')));
  assert.ok((await ask('i', { action: 'dbs' })).payload.some((d) => d.name === 'Data_block_1' && d.number === 1));
  assert.equal((await ask('i', { action: 'cpuState' })).payload.code, 8);
  assert.match((await ask('i', { action: 'info' })).payload.paom, /6ES7 212/);

  await until(() => watched.some((m) => m.payload === 7));
  await ask('w', { payload: { '"Data_block_1".Int1': 8 } });
  await until(() => watched.some((m) => m.payload === 8));
});

test('S7CommPlus: structures, arrays of structures and whole DBs', async () => {
  const addr = fakes.startFakeS7Plus(false, true);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7plus', host, port }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'r', type: 's7rs-read', tags: '' },
    { id: 'wa1', type: 's7rs-watch', tags: '"Data_block_1".S', interval: 50, onChange: true, output: 'each' },
    { id: 'wa2', type: 's7rs-watch', tags: '"Data_block_1".S', mode: 'push', interval: 100, output: 'each' },
  ]);
  const [poll, push] = [collect('wa1'), collect('wa2')];
  const read = async (topic) => (await ask('r', { topic })).payload;
  const write = (topic, payload) => ask('w', { topic, payload: { [topic]: payload } });
  const [S, SA, MAT, DB] = ['"Data_block_1".S', '"Data_block_1".SA', '"Data_block_1".Mat', '"Data_block_1"'];

  await write(S, { x: 3, y: 1.5 });
  assert.deepEqual(await read(S), { x: 3, y: 1.5 });
  await write(S, { x: 4 }); // only some members
  assert.deepEqual(await read(S), { x: 4, y: 1.5 });
  await until(() => [poll, push].every((l) => l.some((m) => m.payload && m.payload.x === 4 && m.payload.y === 1.5)));

  await write(SA, [{ x: 1, y: 0.5 }, { x: 2 }]);
  assert.deepEqual(await read(SA), [{ x: 1, y: 0.5 }, { x: 2, y: 0 }]);
  await write(MAT, [[1, 2, 3], [4, 5, 6]]);
  assert.deepEqual(await read(MAT), [[1, 2, 3], [4, 5, 6]]);
  assert.equal(await read(`${MAT}[1,2]`), 6);

  // a whole DB: what a read gives can be written back
  await write(DB, { Str: 'a,b', Arr: [1, 2, 3, 4, 5], Stamp: '2026-12-27T10:00:00Z', LT: 1.5 });
  const db = await read(DB);
  assert.equal(db.Str, 'a,b');
  assert.deepEqual(db.SA[0], { x: 1, y: 0.5 });
  assert.ok(Object.hasOwn(db, '__proto__') && Object.getPrototypeOf(db) === Object.prototype);
  // JSON.parse makes it an own member too
  const changed = JSON.parse(JSON.stringify(db).replace('"__proto__":0', '"__proto__":7'));
  assert.notDeepEqual(changed, db);
  await write(DB, changed);
  assert.deepEqual(await read(DB), changed);

  // a wrong member: nothing of the structure is written
  await assert.rejects(write(S, { x: 9, z: 1 }), /"Data_block_1"\.S\.z: no such member/);
  await assert.rejects(write(S, { x: 9, y: 'text' }), /S\.y: .*nothing written/);
  await assert.rejects(write(S, 5), /is a structure/);
  await assert.rejects(write(SA, [{ x: 1 }]), /needs 2 elements, got 1/);
  await assert.rejects(write('"Data_block_1".Int1', { a: 1 }), /objects are not S7 values/);
  await assert.rejects(write('MW10:int', { a: 1 }), /objects are not S7 values/);
  await assert.rejects(write(S, { x: [21], y: 8 }), /S\.x: needs one value/);
  await assert.rejects(write(DB, { Str: 'x', Arr: [[1, 2], 3, 4, 5] }), /Arr: needs one value/);
  await assert.rejects(write(DB, { Str: 'x', LT: '1e30' }), /LT: .*out of range/);
  await assert.rejects(write(DB, { Str: 'x', Real1: '1e400' }), /Real1: .*out of range/);
  assert.equal(await read(`${DB}.Str`), 'a,b');
  await write(DB, { LT: 40000000000.5 }); // more than 2^55 ns
  assert.equal(await read(`${DB}.LT`), 40000000000.5);
  // a change of another member keeps the LTIME, also with more digits than a number has
  for (const lt of [86400000000.125, -86400000000.125, '86400000000.123457', '-9223372036854.775808', 0.000001, -0.5]) {
    await write(DB, { LT: lt });
    const all = await read(DB);
    assert.equal(all.LT, lt);
    all.Str = 'other';
    await write(DB, all);
    assert.equal(await read(`${DB}.LT`), lt);
  }
  let big = { x: 1 };
  for (let i = 0; i < 30; i++) big = { a: big, b: big };
  await assert.rejects(write(S, big), /more than 1000000 elements/);
  const loop = {};
  loop.x = loop;
  await assert.rejects(write(S, loop), /too many levels/);
  assert.deepEqual(await read(S), { x: 4, y: 1.5 });
  // only own members, not those of the prototype
  await write(S, Object.assign(Object.create({ y: 99 }), { x: 5 }));
  assert.deepEqual(await read(S), { x: 5, y: 1.5 });
});

// No watch here: its reads would find the lost connection first and hide the case.
test('S7CommPlus: addresses of an old session after a download', async () => {
  const addr = fakes.startFakeS7Plus(false, true);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7plus', host, port }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'r', type: 's7rs-read', tags: '' },
  ]);
  const [S, BIT] = ['"Data_block_1".S', '"Std_DB".Bit'];
  await ask('w', { payload: { [S]: { x: 5, y: 1.5 } } });

  // the members get other LIDs and the connection is lost: the search of the new
  // symbol makes a new session, and the known structure must not use the old LIDs
  fakes.fakeS7PlusDownload(addr);
  fakes.fakeS7PlusDropConnections(addr);
  await ask('w', { payload: { [S]: { x: 6, y: 2.5 }, [BIT]: true } });
  assert.deepEqual((await ask('r', { tags: [S, BIT] })).payload, { [S]: { x: 6, y: 2.5 }, [BIT]: true });
});

test('S7CommPlus: watch with a PLC subscription (FW V4 fake)', async () => {
  const addr = fakes.startFakeS7Plus(false, true);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7plus', host, port }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'wa', type: 's7rs-watch', tags: '"Data_block_1".Int1\nSpeed\n"Data_block_1".Nope', mode: 'push', interval: 100, output: 'each' },
  ]);
  const watched = collect('wa');
  // the first notification has every tag; an unknown symbol is a bad tag
  await until(() => watched.some((m) => m.topic === 'Speed') && watched.some((m) => m.topic.endsWith('Nope')));
  assert.equal(watched.find((m) => m.topic.endsWith('Nope')).quality, 'bad');
  assert.equal(fakes.fakeS7PlusSubscriptions(addr), 1, 'no PLC subscription (polling?)');
  await ask('w', { payload: { Speed: 4321 } });
  await until(() => watched.some((m) => m.topic === 'Speed' && m.payload === 4321));
  // the PLC restarts: the node reconnects and subscribes again
  fakes.fakeS7PlusDropConnections(addr);
  await until(() => fakes.fakeS7PlusSubscriptions(addr) === 1, 15000);
  await ask('w', { payload: { Speed: 55 } });
  await until(() => watched.some((m) => m.topic === 'Speed' && m.payload === 55));
  // the node deletes its subscription on close
  await helper.unload();
  await until(() => fakes.fakeS7PlusSubscriptions(addr) === 0);
});

test('S7comm: watch mode push falls back to cyclic reads', async () => {
  const [host, port] = fakes.startFakeS7(960).split(':');
  await load({ host, port, cpu: '1500' }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'wa', type: 's7rs-watch', tags: 'MW60:int', mode: 'push', interval: 50, output: 'each' },
  ]);
  const watched = collect('wa');
  await until(() => watched.length === 1);
  await ask('w', { topic: 'MW60:int', payload: 9 });
  await until(() => watched.some((m) => m.payload === 9));
});

test('S7comm: watch with cyclic data (S7-300 fake)', async () => {
  const addr = fakes.startFakeS7(240, null, 31);
  const [host, port] = addr.split(':');
  const [jobs, reqs, conns] = [0, 1, 2].map((i) => () => fakes.fakeS7Counters(addr)[i]);
  await load({ host, port, cpu: '300' }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'wa', type: 's7rs-watch', tags: 'MW60:int\nM62.1\nDB99.DBW0\nnonsense', mode: 'push', interval: 100, output: 'each' },
    { id: 'wb', type: 's7rs-watch', tags: 'MB70', mode: 'push', interval: 100, output: 'object' },
  ]);
  const a = collect('wa');
  const b = collect('wb');
  await until(() => a.length === 4 && b.length === 1);
  assert.deepEqual(a.map((m) => [m.topic, m.payload, m.quality]), [
    ['MW60:int', 0, 'good'],
    ['M62.1', false, 'good'],
    ['DB99.DBW0', null, 'bad'],
    ['nonsense', null, 'bad'],
  ]);
  assert.equal(jobs(), 2);
  assert.equal(conns(), 2); // requests, and one connection for all cyclic data
  await ask('w', { topic: 'MW60:int', payload: 9 });
  await until(() => a.length === 5);
  assert.deepEqual([a[4].topic, a[4].payload], ['MW60:int', 9]);
  // no read requests: the CPU sends the values
  const before = reqs();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(reqs(), before);
  assert.equal(b.length, 1);
  // the PLC goes away and comes back: the nodes subscribe again
  fakes.fakeS7DropConnections(addr);
  await ask('w', { topic: 'MB70', payload: 5 });
  await until(() => b.at(-1).payload.MB70 === 5 && jobs() === 2, 10000);
  await ask('w', { topic: 'M62.1', payload: true });
  await until(() => a.some((m) => m.topic === 'M62.1' && m.payload === true));
  await helper.unload();
  await until(() => jobs() === 0);
});

// review of #54: a connection that dies soon after each start must not make a reconnect storm
test('S7comm: watch reads cyclically when the cyclic connection dies again and again', async () => {
  const addr = fakes.startFakeS7(240, null, 31);
  const [host, port] = addr.split(':');
  fakes.fakeS7CyclicDrop(addr, 20);
  await load({ host, port, cpu: '300' }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'wa', type: 's7rs-watch', tags: 'MB1', mode: 'push', interval: 100, output: 'each' },
  ]);
  const a = collect('wa');
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(fakes.fakeS7Counters(addr)[2], 2); // requests, one attempt for cyclic data
  await until(() => fakes.fakeS7Counters(addr)[2] === 4, 10000); // three attempts, then reads
  await ask('w', { topic: 'MB1', payload: 3 });
  await until(() => a.at(-1).payload === 3);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(fakes.fakeS7Counters(addr)[2], 4);
  assert.ok(a.length <= 9, `${a.length} messages`);
});

// review of #54: no valid tag and no connection: one message per tag, not one per poll
test('S7comm: watch mode push, offline PLC', async () => {
  const nodes = [
    { id: 'wa', type: 's7rs-watch', tags: 'nonsense', mode: 'push', interval: 100, output: 'each' },
    { id: 'wb', type: 's7rs-watch', tags: 'MB1', mode: 'push', interval: 100, output: 'each' },
  ];
  await load({ host: '127.0.0.1', port: 1, cpu: '300', timeout: 300 }, nodes, {}, 'faulted');
  const [a, b] = [collect('wa'), collect('wb')];
  await until(() => a.length > 0 && b.length > 0);
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual([a.length, b.length, a[0].quality, b[0].quality], [1, 1, 'bad', 'bad']);
});

test('S7comm: watch reads cyclically when the CPU has no free cyclic job', async () => {
  const addr = fakes.startFakeS7(240, null, 1);
  const [host, port] = addr.split(':');
  await load({ host, port, cpu: '300' }, [
    { id: 'w', type: 's7rs-write', tag: '' },
    { id: 'wa', type: 's7rs-watch', tags: 'MB1', mode: 'push', interval: 100, output: 'each' },
    { id: 'wb', type: 's7rs-watch', tags: 'MB2', mode: 'push', interval: 100, output: 'each' },
  ]);
  const [a, b] = [collect('wa'), collect('wb')];
  await until(() => a.length === 1 && b.length === 1);
  assert.equal(fakes.fakeS7Counters(addr)[0], 1);
  await ask('w', { topic: 'MB1', payload: 3 });
  await ask('w', { topic: 'MB2', payload: 4 });
  await until(() => a.at(-1).payload === 3 && b.at(-1).payload === 4);
});

test('S7comm: password of the protection level (S7-300 fake)', async () => {
  const read = [{ id: 'r', type: 's7rs-read', tags: 'MB1' }];
  const start = (password, cpu, state) => {
    const addr = fakes.startFakeS7(240);
    const [host, port] = addr.split(':');
    fakes.fakeS7Password(addr, [...Buffer.from('2662075221735406', 'hex')]); // "s7test"
    return load({ host, port, cpu }, read, { ep: { password } }, state).then((ep) => ({ addr, ep }));
  };
  let t = await start('s7test', '300');
  assert.equal((await ask('r', {})).payload, 0);
  assert.deepEqual(fakes.fakeS7Logins(t.addr), [true]);
  await helper.unload();
  t = await start('wrong', '300', 'faulted');
  assert.match(t.ep.state.detail, /password not correct/);
  assert.doesNotMatch(t.ep.state.detail, /wrong/);
  await assert.rejects(ask('r', {}), /password not correct/);
  assert.deepEqual(fakes.fakeS7Logins(t.addr), [false]); // not one login for each request
  await helper.unload();
  // a password that stays in the credentials of another family (or no family) is not sent
  t = await start('s7test', '1500');
  assert.deepEqual(fakes.fakeS7Logins(t.addr), []);
  await helper.unload();
  t = await start('longer than 8 characters', '');
  assert.deepEqual(fakes.fakeS7Logins(t.addr), []);
});

test('S7comm: compress and copy RAM to ROM only when the endpoint allows them', async () => {
  const info = [{ id: 'i', type: 's7rs-info', action: 'compress' }];
  const start = async (ep) => {
    const addr = fakes.startFakeS7(240);
    const [host, port] = addr.split(':');
    await load({ host, port, ...ep }, info);
    return addr;
  };
  const both = async (re) => {
    for (const action of ['compress', 'copyRamToRom']) await assert.rejects(ask('i', { action }), (e) => re.test(e.message) && e.message.includes(action));
  };
  let addr = await start({ cpu: '300' }); // an endpoint of an older version has no such option
  await both(/memory functions are off/);
  assert.deepEqual(fakes.fakeS7MemoryOps(addr), []);
  await helper.unload();
  addr = await start({ cpu: '1500', memoryFunctions: true });
  await both(/only for an S7-300\/400/);
  assert.deepEqual(fakes.fakeS7MemoryOps(addr), []);
  await helper.unload();
  addr = await start({ cpu: '300', memoryFunctions: true });
  assert.deepEqual((await ask('i', {})).payload, { done: true });
  fakes.fakeS7MemoryAnswer(addr, 'lost');
  await assert.rejects(ask('i', { action: 'compress' }), /not confirmed/);
  assert.deepEqual(fakes.fakeS7MemoryOps(addr), ['_GARB', '_GARB']); // not sent again
  fakes.fakeS7MemoryAnswer(addr, 'done');
  assert.deepEqual((await ask('i', { action: 'copyRamToRom' })).payload, { done: true });
  await assert.rejects(ask('i', { action: 'copyRamToRom' }), /wait \d+ s more/);
  assert.deepEqual(fakes.fakeS7MemoryOps(addr), ['_GARB', '_GARB', '_MODU EP']);
  await helper.unload();
  addr = await start({ cpu: '400', memoryFunctions: true });
  fakes.fakeS7MemoryRefused(addr, 0x8304);
  await both(/not allowed in this CPU state/);
  await assert.rejects(ask('i', { action: 'copyRamToRom' }), /not allowed in this CPU state/); // no pause after a refusal
  fakes.fakeS7MemoryAnswer(addr, 'echo'); // the request comes back: no confirmation
  await both(/not confirmed.*unexpected reply type 0x01/);
  await assert.rejects(ask('i', { action: 'copyRamToRom' }), /wait \d+ s more/);
  assert.deepEqual(fakes.fakeS7MemoryOps(addr), []);
});

test('S7comm: s7 alarms (S7-300 fake)', async () => {
  const addr = fakes.startFakeS7(240);
  const [host, port] = addr.split(':');
  fakes.fakeS7Alarms(addr, true);
  fakes.fakeS7RaiseAlarm(addr, 0x60000001, true, true, [1, 2]);
  await load({ host, port, cpu: '300' }, [
    { id: 'al', type: 's7rs-alarms' },
    { id: 'no', type: 's7rs-alarms', initial: false },
    { id: 'i', type: 's7rs-info', action: 'alarms' },
  ]);
  const [got, no] = [collect('al'), collect('no')];
  const has = (list, topic, state) => list.find((m) => m.topic === topic && m.state === state);
  const [A, B] = ['0x60000001', '0x60000002'];
  await until(() => got.length === 1);
  assert.deepEqual([got[0].topic, got[0].state, got[0].initial, got[0].payload.acknowledged], [A, 'coming', true, false]);
  assert.deepEqual(got[0].payload.coming.values, [[1, 2]]);
  await until(() => fakes.fakeS7AlarmConnections(addr) === 1); // both nodes share it
  await sleep(100);
  fakes.fakeS7RaiseAlarm(addr, 0x60000002, true, false, []);
  await until(() => has(got, B, 'coming') && has(no, B, 'coming'));
  assert.equal(no.length, 1);
  assert.deepEqual((await ask('i', {})).payload.map((a) => a.id), [A, B]);
  // acknowledge: one done, one that the PLC does not know
  helper.getNode('al').receive({ ack: [A, '0x00000099'] });
  await until(() => has(got, A, 'acknowledged') && has(got, '0x00000099', 'ackFailed'));
  assert.equal(has(got, '0x00000099', 'ackFailed').payload.ackResult, 0x0a);
  fakes.fakeS7RaiseAlarm(addr, 0x60000001, false, true, []);
  await until(() => has(got, A, 'going') && has(no, A, 'going'));
  // the CPU restarts: the alarms are gone, without a message for each one
  let status;
  const node = helper.getNode('al');
  const orig = node.status.bind(node);
  node.status = (s) => {
    status = s.text;
    return orig(s);
  };
  fakes.fakeS7Restart(addr);
  await until(() => status === '0 active');
  // a lost connection: subscribed again, with the active alarms
  fakes.fakeS7RaiseAlarm(addr, 0x60000003, true, false, []);
  await until(() => has(got, '0x60000003', 'coming'));
  const before = got.length;
  fakes.fakeS7DropConnections(addr);
  await until(() => got.length > before, 10000);
  assert.deepEqual([got[before].topic, got[before].initial], ['0x60000003', true]);
  assert.ok(fakes.fakeS7Counters(addr)[2] < 10, 'no reconnect storm');
  await helper.unload();
  await until(() => fakes.fakeS7AlarmConnections(addr) === 0);
});

// review of #55: an alarm that comes while a second node reads the list, also when
// the CPU restarts just after it: one message for each node, then the new list
test('endpoint: a redeploy (same id) does not get the last state of the old connection', async () => {
  const [host, port] = fakes.startFakeS7(240).split(':');
  const ep = await load({ host, port }, []);
  const states = [];
  ep.bridge.on('status', (e) => e.conn === 'x' && states.push(e.state));
  for (let i = 0; i < 20; i++) {
    states.length = 0;
    await ep.bridge.open({ conn: 'x', host, port: Number(port), protocol: 's7', cpu: '300' });
    await until(() => states.includes('connected'));
    await sleep(15);
    assert.equal(states.at(-1), 'connected', states.join());
  }
  await ep.bridge.close('x');
  await until(() => states.at(-1) === 'disconnected');
});

test('S7comm: s7 alarms keeps an alarm before a restart', async () => {
  for (const restart of [false, true]) {
    const addr = fakes.startFakeS7(240);
    const [host, port] = addr.split(':');
    fakes.fakeS7Alarms(addr, true);
    const ep = await load({ host, port, cpu: '300' }, []);
    const got = { a: [], b: [] };
    ep.bridge.on('alarms', (ev) => got[ev.sub].push(ev.snapshot ? 'list' : ev.alarms.map((x) => `${x.id} ${x.state}`).join()));
    await ep.bridge.subscribeAlarms({ conn: 'ep', sub: 'a' });
    await until(() => got.a.length >= 1); // two lists can come before the first check
    fakes.fakeS7AlarmBetweenLists(addr, 0x60000001, restart);
    await ep.bridge.subscribeAlarms({ conn: 'ep', sub: 'b' });
    await sleep(500);
    const want = ['list', '0x60000001 coming', ...(restart ? ['list'] : [])];
    // the three mode messages of a restart can give more than one list
    const once = (l) => l.filter((x, i) => x !== l[i - 1]);
    assert.deepEqual([once(got.a), once(got.b)], [want, want]);
    await ep.bridge.unsubscribe('a');
    await ep.bridge.unsubscribe('b');
    await helper.unload();
  }
});

test('S7CommPlus: s7 alarms (FW V4 fake)', async () => {
  const addr = fakes.startFakeS7Plus(false, true);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7plus', host, port }, [{ id: 'al', type: 's7rs-alarms' }]);
  const got = collect('al');
  // the fake has one active alarm at start
  await until(() => got.some((m) => m.initial));
  const first = got.find((m) => m.initial);
  assert.equal(first.state, 'coming');
  assert.equal(first.payload.texts[0].text, 'Motor overload');
  assert.equal(fakes.fakeS7PlusSubscriptions(addr), 1);
  // an alarm comes (with an associated value) and goes
  const id = '0x8a0e000500010000';
  fakes.fakeS7PlusRaiseAlarm(addr, id, true, [[1, 1, 0, 0], [0, 77]]);
  await until(() => got.some((m) => m.topic === id && m.state === 'coming'));
  const on = got.find((m) => m.topic === id && m.state === 'coming');
  assert.deepEqual(on.payload.coming.values[1], [0, 77]);
  assert.equal(on.initial, undefined);
  fakes.fakeS7PlusRaiseAlarm(addr, id, false);
  await until(() => got.some((m) => m.topic === id && m.state === 'going'));
  // the PLC restarts: the node subscribes again and lists the active alarms again
  const before = got.filter((m) => m.initial).length;
  fakes.fakeS7PlusDropConnections(addr);
  await until(() => got.filter((m) => m.initial).length > before, 15000);
  await helper.unload();
  await until(() => fakes.fakeS7PlusSubscriptions(addr) === 0);
});

// review of #17: an alarm that goes while the PLC is not reachable must not stay
// in the active count after the reconnect (the new list is empty)
test('S7CommPlus: s7 alarms forgets alarms that went during a reconnect', async () => {
  const addr = fakes.startFakeS7Plus(false, true);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7plus', host, port }, [{ id: 'al', type: 's7rs-alarms' }]);
  const node = helper.getNode('al');
  let status = '';
  const orig = node.status.bind(node);
  node.status = (s) => {
    if (s && / active$/.test(s.text)) status = s.text; // not the connection state texts
    return orig(s);
  };
  const got = collect('al');
  await until(() => got.some((m) => m.initial)); // alarm A of the fake
  const a = got.find((m) => m.initial).topic;
  fakes.fakeS7PlusDropConnections(addr);
  fakes.fakeS7PlusRaiseAlarm(addr, a, false); // A goes while the node is not connected
  await until(() => fakes.fakeS7PlusSubscriptions(addr) === 1, 15000); // subscribed again
  await until(() => status === '0 active');
  const b = '0x8a0e000500010000';
  fakes.fakeS7PlusRaiseAlarm(addr, b, true, [[1, 1, 0, 0], [0, 1]]);
  await until(() => got.some((m) => m.topic === b && m.state === 'coming'));
  assert.equal(status, '1 active');
});

test('admin API: status and read-only actions', async () => {
  const [host, port] = fakes.startFakeS7(960).split(':');
  await load({ host, port, cpu: '1500' }, []);
  const http = helper.request();
  const st = await http.get('/s7rs/status/ep').expect(200);
  assert.equal(st.body.state, 'connected');
  const cpu = await http.get('/s7rs/call/ep/cpuState').expect(200);
  assert.equal(cpu.body.state, 'RUN');
  for (const a of ['setClock', 'compress', 'copyRamToRom']) await http.get(`/s7rs/call/ep/${a}`).expect(400);
  await http.get('/s7rs/status/nope').expect(404);
});

test('S7comm: diagnostics and diagnostic buffer (S7-300/400)', async () => {
  const addr = fakes.startFakeS7(960);
  const [host, port] = addr.split(':');
  await load({ host, port, cpu: '400' }, [{ id: 'i', type: 's7rs-info', action: 'diagnostics' }]);
  // a CPU without the lists, like an S7-1500
  const none = { state: 'RUN', leds: null, cycleTime: null, protection: null, memory: null };
  assert.deepEqual((await ask('i', {})).payload, none);
  await assert.rejects(ask('i', { action: 'diagBuffer' }), /not available on this CPU/);

  const szl = (id, len, hex) => fakes.fakeS7Szl(addr, id, len, [...Buffer.from(hex, 'hex')]);
  szl(0x0074, 4, '000100000004010000050001');
  szl(0x0222, 28, '11030101c858000a0009001126122710294871510010000800000000');
  szl(0x0232, 40, `0004000200030003000100000000${'00'.repeat(26)}`);
  szl(0x0013, 36, `000100010001000000010000000100000000400000008000${'00'.repeat(12)}`);
  szl(0x01a0, 20, '4562ff0000000000000000002612271027427281253a0101100000000000000026122710274272714302ff68c70000000023772326122710274272'.padEnd(120, '0'));
  assert.deepEqual((await ask('i', {})).payload, {
    state: 'RUN',
    leds: { SF: 'off', RUN: 'on', STOP: 'blinking' },
    cycleTime: { lastMs: 10, minMs: 9, maxMs: 17 },
    protection: { level: 3, configuredLevel: 3, modeSelector: 'RUN' },
    memory: [{ name: 'work memory', size: 65536, used: 16384, largestFree: 32768 }],
  });
  const buf = (await ask('i', { action: 'diagBuffer', payload: { count: 2 } })).payload;
  assert.deepEqual(buf.map((e) => [e.id, e.text, e.ob, e.priority]), [
    ['0x4562', 'STOP: programming error, and its OB is not loaded or cannot run', null, null],
    ['0x253A', 'DB not loaded', 1, 1],
  ]);
  assert.match(buf[0].time, /^2026-12-27T10:27:42\.728/);
  for (const count of [0, 501, -1, 1.5, 'oops', '', true]) await assert.rejects(ask('i', { action: 'diagBuffer', payload: { count } }), /count must be 1 to 500/);
  const http = helper.request();
  assert.equal((await http.get('/s7rs/call/ep/diagBuffer').expect(200)).body.length, 3);
  assert.equal((await http.get('/s7rs/call/ep/diagBuffer?count=2').expect(200)).body.length, 2);
});

test('S7CommPlus: check of the PLC certificate (TLS)', async () => {
  const addr = fakes.startFakeS7Plus(true);
  const [host, port] = addr.split(':');
  const pem = fakes.fakeS7PlusCertificate(addr);
  assert.match(pem, /^-----BEGIN CERTIFICATE-----\n/);

  // no check: the certificate action shows the certificate to pin
  await load({ protocol: 's7plus', host, port, tls: true }, [{ id: 'i', type: 's7rs-info', action: 'certificate' }]);
  const cert = (await ask('i', {})).payload;
  assert.equal(cert.pem, pem);
  assert.equal(cert.check, 'none');
  assert.match(cert.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.match(cert.subject, /CN=PLC-1\/Communication-1/);
  assert.deepEqual(cert.altNames, ['DNS:fake-plc', 'IP:127.0.0.1']);
  const http = helper.request();
  assert.equal((await http.get('/s7rs/call/ep/certificate').expect(200)).body.fingerprint, cert.fingerprint);
  await helper.unload();
  stopAll();

  // pinned fingerprint and trusted certificate: connected
  const ep = await load({ protocol: 's7plus', host, port, tls: true, certVerify: 'fingerprint', certFingerprint: cert.fingerprint.toLowerCase() }, []);
  assert.match(ep.state.detail, /TLS/);
  await helper.unload();
  stopAll();
  await load({ protocol: 's7plus', host, port, tls: true, certVerify: 'trusted', certTrusted: pem }, [{ id: 'i', type: 's7rs-info', action: 'info' }]);
  const info = (await ask('i', {})).payload;
  assert.equal(info.certificateCheck, 'trusted');
  assert.equal(info.certificateFingerprint, cert.fingerprint);
  await helper.unload();
  stopAll();

  // another fingerprint: the endpoint stays disconnected and names the fingerprint it got
  await helper.load(NODES, [
    { id: 'ep', type: 's7rs-endpoint', protocol: 's7plus', host, port, tls: true, timeout: 2000, certVerify: 'fingerprint', certFingerprint: '00'.repeat(32) },
  ]);
  const bad = helper.getNode('ep');
  await bad.ready;
  await until(() => bad.state.state === 'faulted' && /fingerprint/.test(bad.state.detail));
  assert.ok(bad.state.detail.includes(cert.fingerprint), bad.state.detail);
  await helper.unload();
  stopAll();

  // a certificate check without TLS, or a bad fingerprint, is a configuration error
  for (const cfg of [{ certVerify: 'fingerprint', certFingerprint: cert.fingerprint }, { tls: true, certVerify: 'fingerprint', certFingerprint: 'AB:CD' }]) {
    await helper.load(NODES, [{ id: 'ep', type: 's7rs-endpoint', protocol: 's7plus', host, port, ...cfg }]);
    const n = helper.getNode('ep');
    await assert.rejects(n.ready, cfg.tls ? /SHA-256 fingerprint/ : /needs TLS/);
    await helper.unload();
    stopAll();
  }
});

test('S7CommPlus: the certificate action shows a refused certificate', async () => {
  const addr = fakes.startFakeS7Plus(true);
  const [host, port] = addr.split(':');
  const pem = fakes.fakeS7PlusCertificate(addr);
  await helper.load(NODES, [
    { id: 'ep', type: 's7rs-endpoint', protocol: 's7plus', host, port, tls: true, timeout: 2000, certVerify: 'fingerprint', certFingerprint: '00'.repeat(32) },
    { id: 'i', type: 's7rs-info', endpoint: 'ep', action: 'certificate', wires: [['out-i']] },
    { id: 'out-i', type: 'helper' },
  ]);
  const ep = helper.getNode('ep');
  await ep.ready;
  await until(() => ep.state.state === 'faulted');
  const http = helper.request();
  const c = (await http.get('/s7rs/call/ep/certificate').expect(200)).body;
  assert.equal(c.refused, true);
  assert.equal(c.pem, pem);
  assert.equal(c.check, 'fingerprint');
  assert.ok(c.error.includes(c.fingerprint) && /does not match/.test(c.error), 'error names the fingerprint');
  assert.equal(ep.state.state, 'faulted');
});

test('S7CommPlus: s7 alarms acknowledges alarms (msg.ack)', async () => {
  const addr = fakes.startFakeS7Plus(false, true);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7plus', host, port }, [{ id: 'al', type: 's7rs-alarms' }]);
  const got = collect('al');
  await until(() => got.some((m) => m.initial));
  const al = helper.getNode('al');
  let last = '';
  const orig = al.status.bind(al);
  al.status = (s) => {
    if (s && / (active|to acknowledge)$/.test(s.text)) last = s.text;
    return orig(s);
  };
  const status = () => last;
  const need = '0x8a0e000500010000';
  const noNeed = '0x8a0e000500020000';
  fakes.fakeS7PlusRaiseAlarm(addr, need, true, [], true);
  fakes.fakeS7PlusRaiseAlarm(addr, noNeed, true, [], false);
  await until(() => got.some((m) => m.topic === need) && got.some((m) => m.topic === noNeed));
  assert.equal(got.find((m) => m.topic === need).payload.acknowledged, false);
  assert.equal(got.find((m) => m.topic === noNeed).payload.acknowledged, true);
  // the initial alarm of the fake also waits (AllStatesInfo 1)
  await until(() => status() === '3 active, 2 to acknowledge');

  // one id: acknowledged; an alarm class without acknowledgement: refused by the PLC
  al.receive({ ack: [need, noNeed] });
  await until(() => got.some((m) => m.topic === need && m.state === 'acknowledged'));
  await until(() => got.some((m) => m.topic === noNeed && m.state === 'ackFailed'));
  assert.equal(got.find((m) => m.state === 'ackFailed').payload.ackResult, -32763);
  await until(() => status() === '3 active, 1 to acknowledge');

  // "all": only the alarms that wait for acknowledgement (the initial one and id2)
  const id2 = '0x8a0e000500030000';
  fakes.fakeS7PlusRaiseAlarm(addr, id2, true, [], true);
  await until(() => got.some((m) => m.topic === id2));
  const n = got.length;
  al.receive({ ack: 'all' });
  await until(() => got.slice(n).filter((m) => m.state === 'acknowledged').length === 2);
  assert.deepEqual(got.slice(n).map((m) => m.topic).sort(), ['0x8a0e000100010000', id2]);
  await until(() => status() === '4 active');

  // bad input
  const errs = [];
  al.on('call:error', (c) => errs.push(String(c.args[0])));
  al.receive({ payload: 1 });
  al.receive({ ack: 'nope' });
  await until(() => errs.length === 2);
  assert.match(errs[0], /no msg\.ack/);
  assert.match(errs[1], /alarm id "nope"/);
});

test('S7CommPlus: s7 alarms keeps an alarm that went without acknowledgement', async () => {
  const addr = fakes.startFakeS7Plus(false, true);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7plus', host, port }, [{ id: 'al', type: 's7rs-alarms' }]);
  const got = collect('al');
  await until(() => got.some((m) => m.initial));
  const al = helper.getNode('al');
  let last = '';
  const orig = al.status.bind(al);
  al.status = (s) => {
    if (s && / (active|to acknowledge)$/.test(s.text)) last = s.text;
    return orig(s);
  };
  const id = '0x8a0e000500010000';
  fakes.fakeS7PlusRaiseAlarm(addr, id, true, [], true);
  fakes.fakeS7PlusRaiseAlarm(addr, id, false, [], true);
  await until(() => got.some((m) => m.topic === id && m.state === 'going'));
  assert.equal(got.find((m) => m.topic === id && m.state === 'going').payload.acknowledged, false);
  // 1 coming (the initial alarm of the fake), 2 wait (the initial one and id)
  await until(() => last === '1 active, 2 to acknowledge');
  al.receive({ ack: 'all' });
  await until(() => got.some((m) => m.topic === id && m.state === 'acknowledged'));
  await until(() => last === '1 active');
});

test('S7 partner: s7 brcv and s7 bsend (BSEND/BRCV)', async () => {
  const addr = fakes.startFakePartner(240);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7partner', host, port, localTsap: '03.00', remoteTsap: '10.01' }, [
    { id: 'rx', type: 's7rs-brcv', rid: '' },
    { id: 'rx1', type: 's7rs-brcv', rid: '1' },
    { id: 'tx', type: 's7rs-bsend', rid: '2' },
  ]);
  const all = collect('rx');
  const one = collect('rx1');
  await receivers(2, 0);
  // PLC BSEND -> both receivers (the second only R_ID 1); 1500 bytes are fragmented
  const big = Array.from({ length: 1500 }, (_, i) => i % 251);
  await until(() => fakes.fakePartnerBsend(addr, 3, [9, 9]));
  assert.ok(fakes.fakePartnerBsend(addr, 1, big));
  await until(() => all.length === 2 && one.length === 1);
  assert.deepEqual([all[0].rid, [...all[0].payload]], [3, [9, 9]]);
  assert.ok(Buffer.isBuffer(one[0].payload) && one[0].payload.equals(Buffer.from(big)));
  assert.equal(one[0].topic, '1');

  // s7 bsend: Buffer, byte array, string; msg.rid overrides
  const out = await ask('tx', { payload: Buffer.from(big) });
  assert.deepEqual([out.s7.rid, out.s7.bytes], [2, 1500]);
  await ask('tx', { payload: 'hi', rid: 5 });
  const got = fakes.fakePartnerReceived(addr);
  assert.deepEqual(got.map((b) => [b[0], b.length - 1]), [[2, 1500], [5, 2]]);
  assert.deepEqual(got[1].slice(1), [104, 105]);
  // refused by the BRCV, bad input
  fakes.fakePartnerRefuse(addr, 2);
  await assert.rejects(ask('tx', { payload: [1] }), /refused/);
  await assert.rejects(ask('tx', { payload: {} }), /Buffer, a byte array or a string/);
  await assert.rejects(ask('tx', { payload: [1], rid: -1 }), /R_ID/);

  // the PLC restarts: the endpoint connects again and the receivers go on
  fakes.fakePartnerDropConnections(addr);
  const ep = helper.getNode('ep');
  // a BSEND just after the drop can go to the old connection: send again until it comes
  let last = 0;
  await until(() => {
    if (ep.state.state === 'connected' && Date.now() - last > 300) {
      last = Date.now();
      fakes.fakePartnerBsend(addr, 1, [7]);
    }
    return one.length >= 2;
  }, 15000);
  assert.deepEqual([...one[1].payload], [7]);
});

test('S7 partner: s7 urcv and s7 usend (USEND/URCV)', async () => {
  const addr = fakes.startFakePartner(240);
  const [host, port] = addr.split(':');
  await load({ protocol: 's7partner', host, port, localTsap: '03.00', remoteTsap: '10.01' }, [
    { id: 'u', type: 's7rs-urcv', rid: '' },
    { id: 'u3', type: 's7rs-urcv', rid: '3' },
    { id: 'b', type: 's7rs-brcv', rid: '' },
    { id: 'tx', type: 's7rs-usend', rid: '4' },
  ]);
  const all = collect('u');
  const three = collect('u3');
  const blocks = collect('b');
  await receivers(1, 2);
  // PLC USEND -> both receivers (the second only R_ID 3); the brcv node gets only the BSEND
  await until(() => fakes.fakePartnerUsend(addr, 5, JSON.stringify([[4, [1, 2, 3]]])));
  await until(() => all.length === 1);
  assert.ok(fakes.fakePartnerUsend(addr, 3, JSON.stringify([[4, [0xcd, 0, 2, 3, 4, 5, 6, 7, 8, 9]], [5, [0, 3]]])));
  assert.ok(fakes.fakePartnerBsend(addr, 1, [9]));
  await until(() => all.length === 2 && three.length === 1 && blocks.length === 1);
  assert.deepEqual(three[0].payload.map((b) => [...b]), [[0xcd, 0, 2, 3, 4, 5, 6, 7, 8, 9], [0, 3]]);
  assert.deepEqual(three[0].areas.map((a) => a.type), [4, 5]);
  assert.equal(three[0].topic, '3');
  assert.ok(Buffer.isBuffer(all[0].payload));
  assert.deepEqual([all[0].rid, [...all[0].payload]], [5, [1, 2, 3]]);
  assert.equal(all[1].rid, 3);
  assert.deepEqual([...blocks[0].payload], [9]);

  // s7 usend: one area, several areas; msg.rid overrides
  const out = await ask('tx', { payload: Buffer.alloc(100, 7) });
  assert.deepEqual([out.s7.rid, out.s7.bytes], [4, [100]]);
  await ask('tx', { payload: ['hi', [1, 2, 3]], rid: 6 });
  await until(() => JSON.parse(fakes.fakePartnerUsends(addr)).length === 2);
  const got = JSON.parse(fakes.fakePartnerUsends(addr));
  assert.deepEqual([got[0].rid, got[0].areas[0][0], got[0].areas[0][1].length], [4, 4, 100]);
  assert.deepEqual(got[1], { rid: 6, areas: [[4, [104, 105]], [4, [1, 2, 3]]] });
  // bad input; too large for the PDU
  await assert.rejects(ask('tx', { payload: {} }), /array of 1 to 4/);
  await assert.rejects(ask('tx', { payload: [[1], [2], [3], [4], [5]] }), /array of 1 to 4/);
  await assert.rejects(ask('tx', { payload: [Buffer.alloc(0)] }), /array of 1 to 4/);
  await assert.rejects(ask('tx', { payload: [1], rid: -1 }), /R_ID/);
  await assert.rejects(ask('tx', { payload: Buffer.alloc(300) }), /PDU/);
});

test('S7CommPlus: s7 info resolve and links', async () => {
  const [host, port] = fakes.startFakeS7Plus().split(':');
  await load({ protocol: 's7plus', host, port }, [{ id: 'i', type: 's7rs-info', action: 'resolve' }]);
  assert.deepEqual((await ask('i', { payload: { name: 'Data_block_1' } })).payload, { path: 'ASRoot.PLCProgram.Data_block_1', rid: '0x8a0e0001' });
  assert.equal((await ask('i', { payload: { name: 'Nope' } })).payload.rid, null);
  assert.equal((await ask('i', { payload: { path: 'ASRoot.PLCProgram' } })).payload.rid, '0x00000003');
  const l = (await ask('i', { action: 'links', payload: { rid: 8, aid: '2667' } })).payload;
  assert.deepEqual(l.links, ['0x10000006']);
  await assert.rejects(ask('i', { action: 'links', payload: { rid: 8 } }), /aid missing/);
  await assert.rejects(ask('i', { action: 'resolve', payload: {} }), /name/);
  // read only: the admin API allows both
  const http = helper.request();
  assert.equal((await http.get('/s7rs/call/ep/resolve?name=Data_block_1').expect(200)).body.rid, '0x8a0e0001');
});
