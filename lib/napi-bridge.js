'use strict';
// The S7 clients in Rust, inside the Node process (Node-API addon s7napi, source in
// crates/): classic S7comm (crate s7) and S7CommPlus (crate s7plus). No child
// process, no IPC, no JSON on the hot path. Linux x64 only (glibc or musl).
//
// API (Promise based, events 'status', 'data', 'log'):
//   open(params) close(conn) read(conn, tags) write(conn, [{tag, value}])
//   subscribe(params) subscribeAlarms(params) unsubscribe(sub) status(conn) call(conn, action, args) stop()
// acquire()/release(): one shared instance per Node-RED runtime.

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { planAll, pick } = require('./names');

function isMusl() {
  const r = process.report && process.report.getReport && process.report.getReport();
  return !(r && r.header && r.header.glibcVersionRuntime);
}

// addonPath: S7RS_NAPI (tests, custom builds) or the prebuilt binary of this host.
function addonPath() {
  if (process.env.S7RS_NAPI) return process.env.S7RS_NAPI;
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error(`node-red-contrib-s7-rust supports Linux x64 only (this host: ${process.platform}-${process.arch})`);
  }
  const dir = `linux-x64-${isMusl() ? 'musl' : 'gnu'}`;
  const p = path.join(__dirname, '..', 'bin', dir, 's7napi.node');
  if (!fs.existsSync(p)) throw new Error(`s7napi addon not found (${p}); run "npm run build" or set S7RS_NAPI`);
  return p;
}

let addon = null;
function loadAddon() {
  if (!addon) addon = require(addonPath());
  return addon;
}

// rows builds the {tag, value, quality, error?} objects from the addon's columns.
// Creating them here (V8, one shape) is much cheaper than one Node-API call per
// property in Rust.
function rows(tags, vals, errs, idx) {
  const n = vals.length;
  const out = new Array(n);
  for (let k = 0; k < n; k++) out[k] = { tag: idx ? tags[idx[k]] : tags[k], value: vals[k], quality: 'good' };
  for (let j = 0; j < errs.length; j++) {
    const o = out[errs[j][0]];
    o.quality = 'bad';
    o.error = errs[j][1];
  }
  return out;
}

// row: one result, in the shape of rows()
function row(tag, { value, error }) {
  const o = { tag, value, quality: 'good' };
  if (error !== undefined) {
    o.quality = 'bad';
    o.error = error;
  }
  return o;
}

const sparse = (errs) => {
  const m = [];
  for (const [i, e] of errs) m[i] = e;
  return m;
};

class NapiBridge extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.native = null;
    this.subTags = new Map(); // sub -> tags (the addon sends columns, not tag names)
    this.blockSubs = new Set(); // s7 brcv subscriptions (S7 partner endpoints)
    this.names = new Map(); // conn -> TagNames (S7comm endpoints with tag names)
    this.subPlans = new Map(); // sub -> {plan, vals, errs} when its tags have names
  }

  start() {
    if (this.native) return;
    const { S7Native } = loadAddon();
    this.native = new S7Native(
      (conn, state, detail) => this.emit('status', { event: 'status', conn, state, detail }),
      (ev) => {
        if (ev.alarms !== undefined) {
          if (!this.subTags.has(ev.sub)) return; // unsubscribed meanwhile
          const a = JSON.parse(ev.alarms);
          if (this.blockSubs.has(ev.sub)) {
            for (const b of a.alarms) {
              const e = { event: 'blocks', sub: ev.sub, conn: ev.conn, kind: b.kind || 'bsend', rid: b.rid, ts: ev.ts };
              if (b.areas) e.areas = b.areas.map((x) => ({ type: x.type, data: Buffer.from(x.data, 'hex') }));
              else e.data = Buffer.from(b.data, 'hex');
              this.emit('blocks', e);
            }
            return;
          }
          this.emit('alarms', { event: 'alarms', sub: ev.sub, conn: ev.conn, alarms: a.alarms, snapshot: a.snapshot, ts: ev.ts });
          return;
        }
        const tags = this.subTags.get(ev.sub);
        if (!tags) return; // unsubscribed meanwhile
        const named = this.subPlans.get(ev.sub);
        const values = named ? this.namedRows(named, ev) : rows(tags, ev.vals, ev.errs, ev.idx);
        this.emit('data', { event: 'data', sub: ev.sub, conn: ev.conn, values, ts: ev.ts, ms: ev.ms });
      },
      (conn, level, text) => this.emit('log', level, `${conn}: ${text}`),
    );
  }

  pid() {
    return undefined; // in-process: its CPU is part of the Node process
  }

  // names: a TagNames object, for S7comm only (S7CommPlus gets the symbols from the PLC)
  async open({ names, ...p }) {
    this.start();
    if (names && names.size && p.protocol !== 's7plus') this.names.set(p.conn, names);
    else this.names.delete(p.conn);
    return this.native.open(p);
  }

  async close(conn) {
    this.names.delete(conn);
    if (this.native) this.native.close(conn);
  }

  // The values of a data event for the tags of the subscription. The addon sends the
  // addresses that changed; a structure needs the last value of the others too.
  namedRows(s, ev) {
    const errs = sparse(ev.errs);
    const changed = new Set();
    for (let k = 0; k < ev.vals.length; k++) {
      const i = ev.idx ? ev.idx[k] : k;
      s.vals[i] = ev.vals[k];
      s.errs[i] = errs[k];
      changed.add(s.owner[i]);
    }
    return [...changed].sort((a, b) => a - b).map((j) => row(s.plan.tags[j].tag, pick(s.plan.tags[j], s.vals, s.errs)));
  }

  plan(conn, tags) {
    const names = this.names.get(conn);
    return names ? planAll(names, tags) : null;
  }

  async read(conn, tags) {
    const plan = this.plan(conn, tags);
    if (plan) {
      const r = await this.native.read(conn, plan.addrs);
      const errs = sparse(r.errs);
      return { values: plan.tags.map((x) => row(x.tag, pick(x, r.vals, errs))), nativeMs: r.nativeMs };
    }
    const r = await this.native.read(conn, tags);
    return { values: rows(tags, r.vals, r.errs), nativeMs: r.nativeMs };
  }

  // The items of a write with names. A structure is checked before its first address
  // goes to the PLC; the errors of the addresses go to their tag.
  async writeNamed(conn, plan, items) {
    const tags = [];
    const vals = [];
    const owner = [];
    const results = items.map((it, j) => {
      const x = plan.tags[j];
      const res = { tag: it.tag };
      try {
        if (x.error) throw new Error(x.error);
        const parts = x.plan ? x.plan.split(it.value) : [[0, it.value]];
        const addrs = parts.map(([i]) => plan.addrs[x.from + i]);
        const values = parts.map(([, v]) => v);
        if (x.plan) {
          // a wrong member: nothing of the structure goes to the PLC
          const errs = loadAddon().checkValues(addrs, values);
          const k = errs.findIndex((e) => e);
          if (k >= 0) {
            const e = errs[k].replace(`${addrs[k]}: `, '');
            throw new Error(`${parts[k][2] || it.tag}: ${e}${parts.length > 1 ? ` (nothing written to ${it.tag})` : ''}`);
          }
        }
        for (const a of addrs) tags.push(a);
        for (const v of values) vals.push(v);
        for (let k = 0; k < addrs.length; k++) owner.push(j);
      } catch (e) {
        res.error = e.message;
      }
      return res;
    });
    if (!tags.length) return { results, nativeMs: 0 };
    const r = await this.native.write(conn, tags, vals);
    const failed = new Map(); // tag index -> errors of its addresses
    for (const [i, e] of r.errs) failed.set(owner[i], [...(failed.get(owner[i]) || []), e]);
    for (const [j, l] of failed) results[j].error = `${plan.tags[j].plan ? `${items[j].tag}: ` : ''}${l[0]}${l.length > 1 ? ` (and ${l.length - 1} more)` : ''}`;
    return { results, nativeMs: r.nativeMs };
  }

  async write(conn, items) {
    const n = items.length;
    const plan = this.names.has(conn) ? this.plan(conn, items.map((i) => i.tag)) : null;
    if (plan) return this.writeNamed(conn, plan, items);
    const tags = new Array(n);
    const vals = new Array(n);
    for (let i = 0; i < n; i++) {
      tags[i] = items[i].tag;
      vals[i] = items[i].value;
    }
    const r = await this.native.write(conn, tags, vals);
    const results = new Array(n);
    for (let i = 0; i < n; i++) results[i] = { tag: tags[i] };
    for (let j = 0; j < r.errs.length; j++) results[r.errs[j][0]].error = r.errs[j][1];
    return { results, nativeMs: r.nativeMs };
  }

  // subscribe({conn, sub, tags, intervalMs, onChange, condTag, condIntervalMs, push}) -> {invalid}
  async subscribe(p) {
    this.start();
    this.subTags.set(p.sub, p.tags);
    this.subPlans.delete(p.sub);
    const plan = this.plan(p.conn, p.tags);
    const cond = p.condTag && this.plan(p.conn, [p.condTag]);
    if (cond && cond.tags[0].plan && cond.addrs.length !== 1) throw new Error(`${p.condTag}: needs one variable`);
    if (!plan && !cond) return { invalid: await this.native.subscribe(p) };
    const q = { ...p };
    if (cond) [q.condTag] = cond.addrs;
    if (plan) {
      q.tags = plan.addrs;
      const owner = plan.tags.flatMap((x, j) => new Array(x.plan ? x.plan.addrs.length : 1).fill(j));
      this.subPlans.set(p.sub, { plan, owner, vals: [], errs: [] });
    }
    // the errors with the names of the user
    const invalid = new Map();
    const all = [...(plan ? plan.tags : p.tags.map((tag) => ({ tag }))), ...(cond ? cond.tags : p.condTag ? [{ tag: p.condTag }] : [])];
    for (const b of await this.native.subscribe(q)) {
      const hit = all.filter((x) => (x.plan ? x.plan.addrs.includes(b.tag) : x.tag === b.tag));
      for (const x of hit.length ? hit : [b]) if (!invalid.has(x.tag)) invalid.set(x.tag, { tag: x.tag, error: x.error || b.error });
    }
    return { invalid: [...invalid.values()] };
  }

  // subscribeAlarms({conn, sub, initial, layout}): 'alarms' events {sub, conn, alarms, snapshot, ts};
  // snapshot: a new PLC subscription (start or reconnect), the receiver forgets the alarms it knew
  async subscribeAlarms(p) {
    this.start();
    this.subTags.set(p.sub, []);
    this.native.subscribeAlarms(p);
  }

  // subscribeBlocks({conn, sub, kind}): 'blocks' events of an S7 partner endpoint: kind 'bsend'
  // (default) {sub, conn, kind, rid, data (Buffer), ts} for each PLC BSEND block, kind 'usend'
  // {sub, conn, kind, rid, areas: [{type, data (Buffer)}], ts} for each PLC USEND
  async subscribeBlocks(p) {
    this.start();
    this.subTags.set(p.sub, []);
    this.blockSubs.add(p.sub);
    this.native.subscribeBlocks(p.conn, p.sub, p.kind || 'bsend');
  }

  async unsubscribe(sub) {
    this.subTags.delete(sub);
    this.subPlans.delete(sub);
    this.blockSubs.delete(sub);
    if (this.native) this.native.unsubscribe(sub);
  }

  async status(conn) {
    return this.native.status(conn);
  }

  // call(conn, action, args) -> parsed JSON. Actions:
  //   s7:     identify, cpuState, szl {id, index}, szlList, clock, setClock {time?},
  //           syncClock {thresholdMs}, blocks, listBlocks {type}, blockInfo {type, number},
  //           alarms, acknowledge {ids, all}, diagnostics, diagBuffer {count},
  //           compress, copyRamToRom (open with memoryFunctions: true)
  //   s7plus: info, cpuState, limits, dbs, browse, alarms {all}
  //   names: the tag names of the endpoint with their addresses (S7comm)
  async call(conn, action, args) {
    if (action === 'names') {
      const names = this.names.get(conn);
      return names ? names.list() : [];
    }
    const text = await this.native.call(conn, action, args === undefined ? undefined : JSON.stringify(args));
    return JSON.parse(text);
  }

  stop() {
    if (this.native) this.native.stop();
    this.subTags.clear();
    this.subPlans.clear();
    this.names.clear();
  }
}

// ---- one shared instance per runtime -----------------------------------------

const GRACE_MS = 3000; // a deploy closes and recreates the nodes: keep the instance
let shared = null;
let refs = 0;
let stopTimer = null;

function acquire() {
  clearTimeout(stopTimer);
  stopTimer = null;
  if (!shared) {
    shared = new NapiBridge();
    shared.start();
  }
  refs++;
  return shared;
}

function release() {
  if (refs > 0) refs--;
  if (refs === 0 && shared && !stopTimer) {
    stopTimer = setTimeout(() => {
      stopTimer = null;
      if (refs === 0 && shared) {
        shared.stop();
        shared = null;
      }
    }, GRACE_MS);
    stopTimer.unref();
  }
}

// stopAll stops the shared instance at once (tests; in Node-RED, release does it).
function stopAll() {
  clearTimeout(stopTimer);
  stopTimer = null;
  refs = 0;
  if (shared) {
    shared.stop();
    shared = null;
  }
}

module.exports = { NapiBridge, acquire, release, stopAll, addonPath, loadAddon };
