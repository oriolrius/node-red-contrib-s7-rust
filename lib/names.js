'use strict';
// Names for S7comm addresses: "Motors".speed -> DB5.DBD4:real.
//
// S7comm has absolute addresses only. The names come from the text of the endpoint
// (field "Tag names"), in any mix of:
//   - lines  name = address      Speed = MD4:real, "Motors" = DB5
//   - a symbol table of STEP 7   (.sdf, .asc or .seq export)
//   - rows of a PLC tag table    (copied from TIA Portal, or its .sdf export)
//   - sources of DBs, UDTs and FBs (DATA_BLOCK … END_DATA_BLOCK, TYPE … END_TYPE,
//     FUNCTION_BLOCK … END_FUNCTION_BLOCK), from STEP 7 or TIA Portal; only DBs without optimized access have fixed addresses
// The layout of a DB is checked with an S7-1500 and an S7-300 (test/plcsim/live_names.js). They
// are the same but for one thing: with an S7-300/400 each row of an array of Bool with more
// dimensions starts at a new byte ("rows"), with an S7-1200/1500 the rows have no gap.

const MAX_SIZE = 2097152; // bytes: S7comm has 24 bits for a bit address
const MAX_LEAVES = 10000; // variables of one structure or array to read or write

// type name -> [size in bytes, address type]; the address types are those of the addon
const TYPES = {
  byte: [1, 'byte'], usint: [1, 'byte'], sint: [1, 'sint'], char: [1, 'char'],
  word: [2, 'word'], uint: [2, 'word'], int: [2, 'int'], date: [2, 'date'], s5time: [2, 's5time'], wchar: [2, 'wchar'],
  dword: [4, 'dword'], udint: [4, 'dword'], dint: [4, 'dint'], real: [4, 'real'], time: [4, 'time'],
  tod: [4, 'tod'], time_of_day: [4, 'tod'],
  lword: [8, 'lword'], ulint: [8, 'lword'], lint: [8, 'lint'], lreal: [8, 'lreal'], ltime: [8, 'ltime'],
  ltod: [8, 'ltod'], ltime_of_day: [8, 'ltod'], ldt: [8, 'ldt'], date_and_ltime: [8, 'ldt'],
  dt: [8, 'dt'], date_and_time: [8, 'dt'], dtl: [12, 'dtl'],
  // a size, but no value to read
  timer: [2], counter: [2], block_db: [2], block_fb: [2], block_fc: [2], block_sdb: [2], pointer: [6], any: [10],
};

// Blocks of the system: the variables of an instance with their offsets, and its size.
// Checked with test/plcsim/live_names.js; the internal variables of the SFBs are not there.
const timer = (t, n, size) => [size, { ST: [t, 0], PT: [t, n], ET: [t, 2 * n], RU: ['bool', 3 * n, 0], IN: ['bool', 3 * n, 1], Q: ['bool', 3 * n, 2] }];
const counter = (t, pv, n, size) => [size, {
  CU: ['bool', 0, 0], CD: ['bool', 0, 1], R: ['bool', 0, 2], LD: ['bool', 0, 3], QU: ['bool', 0, 4], QD: ['bool', 0, 5],
  PV: [t, pv], CV: [t, pv + n],
}];
const sfbTimer = [22, { IN: ['bool', 0, 0], PT: ['time', 2], Q: ['bool', 6, 0], ET: ['time', 8] }];
// The names of SFB 0 to 5 in a source of TIA Portal for an S7-300/400.
const CLASSIC = { ctu: 'sfb0', ctd: 'sfb1', ctud: 'sfb2', tp: 'sfb3', ton: 'sfb4', tof: 'sfb5' };
const SYSTEM = new Map(Object.entries({
  sfb0: [10, { CU: ['bool', 0, 0], R: ['bool', 0, 1], PV: ['int', 2], Q: ['bool', 4, 0], CV: ['int', 6] }],
  sfb1: [10, { CD: ['bool', 0, 0], LOAD: ['bool', 0, 1], PV: ['int', 2], Q: ['bool', 4, 0], CV: ['int', 6] }],
  sfb2: [10, {
    CU: ['bool', 0, 0], CD: ['bool', 0, 1], R: ['bool', 0, 2], LOAD: ['bool', 0, 3], PV: ['int', 2],
    QU: ['bool', 4, 0], QD: ['bool', 4, 1], CV: ['int', 6],
  }],
  sfb3: sfbTimer, sfb4: sfbTimer, sfb5: sfbTimer,
  ...Object.fromEntries(Object.keys(CLASSIC).map((n) => [n, undefined])), // see CLASSIC
  r_trig: null, f_trig: null, // FBs with optimized access
  ...Object.fromEntries(['iec_timer', 'tp_time', 'ton_time', 'tof_time', 'tonr_time'].map((n) => [n, timer('time', 4, 16)])),
  ...Object.fromEntries(['iec_ltimer', 'tp_ltime', 'ton_ltime', 'tof_ltime', 'tonr_ltime'].map((n) => [n, timer('ltime', 8, 28)])),
  ...Object.fromEntries(['iec_counter', 'ctu_int', 'ctd_int', 'ctud_int'].map((n) => [n, counter('int', 2, 2, 6)])),
  ...Object.fromEntries(['iec_ucounter', 'ctu_uint', 'ctd_uint', 'ctud_uint'].map((n) => [n, counter('uint', 2, 2, 6)])),
  ...Object.fromEntries(['iec_dcounter', 'ctu_dint', 'ctd_dint', 'ctud_dint'].map((n) => [n, counter('dint', 4, 4, 12)])),
  ...Object.fromEntries(['iec_udcounter', 'ctu_udint', 'ctd_udint', 'ctud_udint'].map((n) => [n, counter('udint', 4, 4, 12)])),
}));

const WIDTH = { 1: 'B', 2: 'W', 4: 'D' };
const BLOCK = /^(OB|FB|FC|DB|SFB|SFC|UDT|VAT|SDB)(\d+)$/i;
// An address (Siemens or nodes7 notation) for the addon: a name without quotes cannot hide it.
const isAddress = (s) => require('./napi-bridge').loadAddon().isAddress(s);

const key = (s) => s.trim().toLowerCase();
// DB01 and DB 1 are DB1
const blockId = (s) => s.replace(/^(DB|UDT|FB|SFB)\s*0*(\d+)$/i, (m, t, n) => t.toUpperCase() + n);
// the first line of a block source
const START = /^\s*(DATA_BLOCK|TYPE|FUNCTION_BLOCK|FUNCTION|ORGANIZATION_BLOCK)\s+(?:"[^"]+"|[\p{L}_][\p{L}\p{N}_]*)(?![\p{L}\p{N}_]|\s*=)/iu;
// what can follow the name of a type or a code block in the same line: a number (UDT 1), a
// declaration or an attribute
const AFTER_NAME = /^\s*(?:\d+\s*)?(?:$|[:;{]|(?:STRUCT|VAR\w*|BEGIN|TITLE|AUTHOR|FAMILY|NAME|VERSION|KNOW_HOW_PROTECT)\b)/i;
const unquote = (s) => (/^".*"$/.test(s) ? s.slice(1, -1) : s);
const quote = (s) => (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(s) && !BLOCK.test(s) && !isAddress(s) ? s : `"${s}"`);

// ---- sources of DBs and UDTs --------------------------------------------------

// What starts at text[i] and can hold any character: a comment, a text, a name in quotes or an
// attribute block. Gives {t, end}, {t, end: -1} without its end, or undefined for all the rest.
// It never goes back: a comment is a comment up to its end, also with a } or a ' in it.
function enclosed(text, i) {
  const c = text[i];
  const two = text.substr(i, 2);
  if (two === '//') {
    const end = text.indexOf('\n', i);
    return { t: 'comment', end: end < 0 ? text.length : end };
  }
  if (two === '(*') {
    const end = text.indexOf('*)', i + 2);
    return { t: 'comment', end: end < 0 ? -1 : end + 2 };
  }
  if (c === "'" || c === '"') {
    const t = c === '"' ? 'id' : 'str';
    for (let k = i + 1; k < text.length && text[k] !== '\n'; k++) {
      if (text[k] === c) return { t, end: k + 1 };
      if (text[k] === '$' && t === 'str' && text[k + 1] !== '\n') k++;
    }
    return { t, end: -1 };
  }
  if (c === '{') {
    for (let k = i + 1; k < text.length && text[k] !== '{'; ) {
      if (text[k] === '}') return { t: 'attr', end: k + 1 };
      const x = enclosed(text, k);
      if (x && x.end < 0) break;
      k = x ? x.end : k + 1;
    }
    return { t: 'attr', end: -1 };
  }
  return undefined;
}

// Spaces in place of the comments, texts, names in quotes and attributes. One without its end stays,
// and the next one of its type is not searched (the parser gives the error): the time stays linear.
function blank(text) {
  let out = '';
  const open = {}; // type -> no search before this position
  for (let i = 0; i < text.length; ) {
    const t = { '/': 'comment', '(': 'comment', "'": 'str', '"': 'id', '{': 'attr' }[text[i]];
    const x = t && !(open[t] > i) ? enclosed(text, i) : undefined;
    if (x && x.end > 0) {
      out += text.slice(i, x.end).replace(/[^\n]/g, ' ');
      i = x.end;
      continue;
    }
    if (x) {
      const eol = text.indexOf('\n', i);
      open[t] = /^(comment|attr)$/.test(t) || eol < 0 ? Infinity : eol;
    }
    out += text[i++];
  }
  return out;
}

// tokens: {t: 'id' (quoted), 'str', 'attr', 'w' (word), 'p' (punctuation), v, line}
function tokenize(text, line) {
  const out = [];
  const re = /(\s+)|(:=|\.\.|[:;,=.[\](){}])|((?:[^\s:;,=.[\](){}"'/]|\/(?!\/))+)|([\s\S])/gy;
  for (let i = 0; i < text.length; ) {
    const x = enclosed(text, i);
    let end;
    if (x) {
      if (x.end < 0) throw new SourceError(line, `${{ comment: 'a comment', str: 'a text', id: 'a name', attr: 'an attribute' }[x.t]} without its end`);
      end = x.end;
      if (x.t !== 'comment') out.push({ t: x.t, v: text.slice(i + 1, end - 1), line });
    } else {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m[2] !== undefined) out.push({ t: 'p', v: m[2], line });
      else if (m[3] !== undefined) out.push({ t: 'w', v: m[3], line });
      else if (m[4] !== undefined) throw new SourceError(line, `unexpected ${JSON.stringify(m[4])}`);
      end = re.lastIndex;
    }
    for (; i < end; i++) if (text[i] === '\n') line++;
  }
  return out;
}

// Reads S7_Optimized_Access of an attribute block into b.optimized. A setting that is not readable,
// or two settings that are not equal, are an error: the addresses depend on it.
function readOptimized(b, attr) {
  const k = tokenize(attr.v, attr.line);
  const is = (t, v) => Boolean(t && t.t === 'p' && t.v === v);
  k.forEach((t, i) => {
    if (!/^(w|id)$/.test(t.t) || !/^S7_Optimized/i.test(t.v)) return;
    const value = k[i + 2] && k[i + 2].t === 'str' ? k[i + 2].v.toUpperCase() : '';
    const alone = (i === 0 || is(k[i - 1], ';')) && (i + 3 >= k.length || is(k[i + 3], ';'));
    if (!/^S7_Optimized(_Access)?$/i.test(t.v) || !is(k[i + 1], ':=') || !/^(TRUE|FALSE)$/.test(value) || !alone) {
      throw new SourceError(t.line, `cannot read the attribute {${attr.v}}`);
    }
    if (b.optimized !== undefined && b.optimized !== (value === 'TRUE')) throw new SourceError(t.line, `${t.v} is there two times with different values`);
    b.optimized = value === 'TRUE';
  });
}

class SourceError extends Error {
  // told: the list of errors has the reason already
  constructor(line, message, told = false) {
    super(message);
    this.line = line;
    this.told = told;
  }
}

class Parser {
  constructor(tokens, line) {
    this.k = tokens;
    this.i = 0;
    this.line = line;
  }

  peek(o = 0) {
    return this.k[this.i + o];
  }

  isWord(w, o = 0) {
    const t = this.peek(o);
    return Boolean(t && t.t === 'w' && t.v.toUpperCase() === w);
  }

  isPunct(p) {
    const t = this.peek();
    return Boolean(t && t.t === 'p' && t.v === p);
  }

  fail(what) {
    const t = this.peek();
    throw new SourceError(t ? t.line : this.line, `${what}${t ? `, got ${JSON.stringify(t.v)}` : ', got the end of the source'}`);
  }

  next() {
    const t = this.peek();
    if (!t) this.fail('incomplete source');
    this.i++;
    this.line = t.line;
    return t;
  }

  punct(p) {
    if (!this.isPunct(p)) this.fail(`expected "${p}"`);
    this.i++;
  }

  // "name", DB 5, DB5 or name
  name() {
    const t = this.next();
    if (t.t === 'id') return t.v;
    if (t.t !== 'w') this.fail('expected a name');
    const n = this.peek();
    if (/^(DB|UDT|FB|SFB)$/i.test(t.v) && n && n.t === 'w' && /^\d+$/.test(n.v)) {
      this.i++;
      return blockId(t.v + n.v);
    }
    return blockId(t.v);
  }

  // {name, type, optimized}; the name is there before an error of the rest
  block(b) {
    this.next(); // DATA_BLOCK, TYPE or FUNCTION_BLOCK
    const quoted = this.peek() && this.peek().t === 'id';
    Object.assign(b, { name: this.name(), quoted, line: this.line, optimized: undefined });
    if (b.kind === 'fb') return this.fb(b); // the code is not here
    this.body(b);
    // nothing but the start values may follow
    if (this.isPunct(';')) this.i++;
    if (this.peek() && !this.isWord('BEGIN')) this.fail('expected BEGIN or the end of the source');
  }

  body(b) {
    for (;;) {
      const t = this.peek();
      if (!t) this.fail('expected STRUCT');
      if (t.t === 'attr') {
        readOptimized(b, t);
        this.i++;
      } else if (this.isPunct(':') || this.isPunct(';')) {
        this.i++;
      } else if (this.isWord('STRUCT')) {
        this.i++;
        b.type = this.struct('END_STRUCT');
        return;
      } else if (/^VAR(_\w+)?$/i.test(t.v) && t.t === 'w') {
        b.type = this.sections();
        return;
      } else if (this.isWord('BEGIN') || /^END_/i.test(t.v)) {
        this.fail('expected STRUCT');
      } else if (/^(NON_RETAIN|RETAIN|READ_ONLY|UNLINKED|KNOW_HOW_PROTECT)$/i.test(t.v) && t.t === 'w') {
        this.i++;
      } else {
        // a DB of a UDT, of an FB, or of a block of the system
        const sys = t.t === 'w' && SYSTEM.has(key(t.v)) && !BLOCK.test(t.v) ? key(this.next().v) : undefined;
        b.type = sys ? { sys, line: t.line } : { ref: this.name(), line: t.line };
        return;
      }
    }
  }

  // The variables of an FB: they are the variables of its instance DBs, but for VAR_TEMP.
  fb(b) {
    b.type = { sections: [] };
    for (let t; (t = this.peek()); ) {
      if (t.t === 'attr') readOptimized(b, t);
      const w = t.t === 'w' && /^(VAR|VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_TEMP|CONST|LABEL)$/i.exec(t.v);
      this.i++;
      if (!w) {
        // before and between the declarations: only the head of the block
        if (t.t === 'attr' || (t.t === 'p' && /^[:;]$/.test(t.v)) || (t.t === 'w' && /^(KNOW_HOW_PROTECT|CODE_VERSION1|UNLINKED|READ_ONLY|NON_RETAIN|RETAIN)$/i.test(t.v))) continue;
        this.i--;
        this.fail('expected the variables of the FB');
      }
      const skip = this.isWord('CONSTANT') || /^(VAR_TEMP|CONST|LABEL)$/i.test(t.v);
      if (skip) {
        for (let x = this.next(); !(x.t === 'w' && /^END_(VAR|CONST|LABEL)$/i.test(x.v)); x = this.next()) {
          if (x.t === 'w' && /^(VAR|VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_TEMP|CONST|LABEL)$/i.test(x.v)) throw new SourceError(x.line, `END_${/^VAR/i.test(t.v) ? 'VAR' : t.v.toUpperCase()} is missing before ${x.v}`);
        }
        continue;
      }
      while (/^(RETAIN|NON_RETAIN|DB_SPECIFIC)$/i.test((this.peek() || {}).v)) this.i++;
      b.type.sections.push({ inout: /^VAR_IN_OUT$/i.test(t.v), order: ['VAR_INPUT', 'VAR_OUTPUT', 'VAR_IN_OUT', 'VAR'].indexOf(t.v.toUpperCase()), members: this.struct('END_VAR').members });
    }
  }

  sections() {
    const members = [];
    while (this.peek() && this.peek().t === 'w' && /^VAR$/i.test(this.peek().v)) {
      this.i++;
      while (/^(RETAIN|NON_RETAIN|DB_SPECIFIC)$/i.test((this.peek() || {}).v)) this.i++;
      members.push(...this.struct('END_VAR').members);
      if (this.isPunct(';')) this.i++;
    }
    if (!members.length) this.fail('expected VAR');
    return { members };
  }

  struct(end) {
    const members = [];
    while (!this.isWord(end)) {
      const names = [];
      do {
        const t = this.next();
        if (t.t !== 'id' && t.t !== 'w') this.fail('expected the name of a member');
        names.push(t.v);
        if (this.peek() && this.peek().t === 'attr') this.i++;
      } while (this.isPunct(',') && ++this.i);
      const view = end === 'END_VAR' && this.isWord('AT'); // SCL: x AT y : another view of y, no memory
      if (view) this.i += 2;
      this.punct(':');
      const type = this.type();
      if (this.isPunct(':=')) this.initial();
      this.punct(';');
      if (view) continue;
      for (const n of names) members.push({ name: n, type });
    }
    this.i++;
    return { members };
  }

  // := <initial value>, up to the ";". A member that starts here ("b : REAL") means that a
  // ";" is missing; the ":" of a time (TOD#1:0:0) has a digit after it.
  initial() {
    this.i++;
    while (!this.isPunct(';')) {
      const t = this.next();
      const n = this.peek();
      if ((t.t === 'w' && /^(END_\w+|BEGIN|STRUCT|VAR\w*)$/i.test(t.v)) || (t.t === 'p' && t.v === ':' && !(n && n.t === 'w' && /^\d/.test(n.v)))) {
        throw new SourceError(t.line, 'expected ";" after the initial value');
      }
    }
  }

  // [n]
  length(max) {
    this.punct('[');
    const t = this.next();
    const n = t.t === 'w' && /^\d+$/.test(t.v) ? Number(t.v) : 0;
    if (n < 1 || n > max) throw new SourceError(t.line, `the length of the text must be a number from 1 to ${max}, got ${JSON.stringify(t.v)}`);
    this.punct(']');
    return n;
  }

  bound() {
    const n = this.next();
    if (n.t !== 'w' || !/^[+-]?\d+$/.test(n.v)) throw new SourceError(n.line, `array limits must be numbers, got ${JSON.stringify(n.v)}`);
    return Number(n.v);
  }

  type() {
    const t = this.next();
    if (t.t === 'id') return { ref: t.v, line: t.line };
    if (t.t !== 'w') this.fail('expected a type');
    const w = t.v.toLowerCase();
    if (w === 'struct') return this.struct('END_STRUCT');
    if (w === 'array') {
      const dims = [];
      this.punct('[');
      do {
        const lo = this.bound();
        this.punct('..');
        const hi = this.bound();
        if (hi < lo) throw new SourceError(t.line, `array limits ${lo}..${hi}`);
        dims.push([lo, hi]);
      } while (this.isPunct(',') && ++this.i);
      this.punct(']');
      if (!this.isWord('OF')) this.fail('expected OF');
      this.i++;
      return { dims, elem: this.type() };
    }
    if (w === 'bool') return { bool: true };
    if (w === 'string' || w === 'wstring') {
      const n = this.isPunct('[') ? this.length(w === 'string' ? 254 : 16382) : 254;
      return w === 'string' ? { size: n + 2, text: `string[${n}]` } : { size: 2 * n + 4, text: `wstring[${n}]` };
    }
    if (Object.hasOwn(TYPES, w)) return { size: TYPES[w][0], text: TYPES[w][1], name: t.v };
    if (/^(udt|fb|sfb)$/.test(w) && this.peek() && /^\d+$/.test(this.peek().v)) return { ref: blockId(`${w}${this.next().v}`), line: t.line };
    if (SYSTEM.has(w) && !BLOCK.test(w)) return { sys: w, line: t.line };
    if (/^(udt|fb|sfb)\d+$/.test(w)) return { ref: blockId(t.v), line: t.line };
    throw new SourceError(t.line, `type ${t.v} is not supported`);
  }
}

// An FB with optimized access in an FB without it (S7-1500: R_TRIG, for example) has no memory
// in the DB: no address, and it does not move the next variable, not even a Bool.
const HIDDEN = { size: 0, hidden: true, name: 'FB with optimized access' };

// ---- layout of a DB without optimized access ------------------------------------

const even = (n) => n + (n % 2);

// layoutOf returns the type with sizes: {bool} | {size, text} | {fields, size} |
// {dims, counts, elem, size, stride (bytes) | row (bits of the last dimension, Bool)}
function layoutOf(type, ctx, open = []) {
  const t = layoutOfType(type, ctx, open);
  if (t.size > MAX_SIZE) throw new SourceError(type.line, 'the DB is too large');
  return t;
}

function layoutOfType(type, ctx, open) {
  if (type.bool || type.size !== undefined) return type;
  if (type.sys) return ctx.system(type.sys, type.line);
  if (type.ref !== undefined) {
    const k = key(type.ref);
    if (open.includes(k)) throw new SourceError(type.line, `"${type.ref}" contains itself`);
    const b = ctx.find(k, type.line);
    if (!b) {
      const sfb = ctx.sfb(k);
      if (sfb) return ctx.system(sfb, type.line);
      throw new SourceError(type.line, `the source of the type "${type.ref}" is not there`);
    }
    if (b.kind === 'fb' && b.optimized) return HIDDEN;
    if (!b.layout) b.layout = layoutOf(b.type, ctx, [...open, k]);
    return b.layout;
  }
  if (type.dims) {
    const elem = layoutOf(type.elem, ctx, open);
    if (elem.hidden || elem.size === 0) throw new SourceError(type.elem.line, 'an array of FBs with optimized access is not supported');
    const counts = type.dims.map(([lo, hi]) => hi - lo + 1);
    const total = counts.reduce((a, b) => a * b, 1);
    // one bit for each Bool, one byte for each Byte or Char
    if (elem.bool) {
      const n = counts[counts.length - 1];
      const row = ctx.rows && counts.length > 1 ? 8 * Math.ceil(n / 8) : n;
      return { dims: type.dims, counts, elem, row, size: even(Math.ceil(((total / n) * row) / 8)) };
    }
    const stride = elem.size === 1 ? 1 : even(elem.size);
    return { dims: type.dims, counts, elem, stride, size: even(total * stride) };
  }
  const fields = new Map();
  let at = 0;
  let bit = 0;
  // an FB: each section starts at an even byte
  const sections = type.sections ? [...type.sections].sort((a, b) => a.order - b.order) : [type];
  const members = sections.flatMap((s) => s.members.map((m, i) => ({ ...m, first: i === 0, inout: s.inout })));
  for (const m of members) {
    if (m.first) [at, bit] = [even(bit ? at + 1 : at), 0];
    const t = m.inout ? inoutOf(m, ctx, open) : layoutOf(m.type, ctx, open);
    if (t.bool) {
      if (bit === 8) [at, bit] = [at + 1, 0];
      if (fields.has(key(m.name))) throw new SourceError(type.line, `member ${m.name} is there two times`);
      fields.set(key(m.name), { name: m.name, type: t, at, bit });
      bit++;
      continue;
    }
    if (t.hidden) {
      fields.set(key(m.name), { name: m.name, type: t, at, bit: 0 });
      continue;
    }
    if (bit) [at, bit] = [at + 1, 0];
    if (t.size > 1 || t.fields || t.dims) at = even(at);
    if (fields.has(key(m.name))) throw new SourceError(type.line, `member ${m.name} is there two times`);
    fields.set(key(m.name), { name: m.name, type: t, at, bit: 0 });
    at += t.size;
  }
  return { fields, size: even(bit ? at + 1 : at) };
}

// VAR_IN_OUT: a structure, an array, a text or a DT is a pointer of 6 bytes to the variable.
function inoutOf(m, ctx, open) {
  const name = m.type.ref ?? m.type.sys;
  if (name !== undefined) {
    const b = m.type.sys ? undefined : ctx.find(key(name), m.type.line);
    if (!b || b.kind !== 'type') throw new SourceError(m.type.line, `the type "${name}" of the in/out parameter ${m.name} is not supported, or its source is not there`);
  }
  const t = m.type.ref === undefined ? layoutOf(m.type, ctx, open) : {};
  if (t.bool || (t.size !== undefined && !t.dims && !t.fields && !/^(w?string|dtl$|dt$)/.test(t.text || ''))) return t;
  return { size: 6, name: 'in/out pointer' };
}

// The element with the index list idx (from 0) of an array.
function element(a, idx, at) {
  if (a.elem.bool) {
    const last = idx.length - 1;
    const b = idx.reduce((n, x, d) => (d < last ? n * a.counts[d] + x : n * a.row + x), 0);
    return { type: a.elem, at: at + (b >> 3), bit: b & 7 };
  }
  const i = idx.reduce((n, x, d) => n * a.counts[d] + x, 0);
  return { type: a.elem, at: at + i * a.stride, bit: 0 };
}

// The free texts before the declaration (TITLE = it's a "title") are not for the parser. A member
// can also have the name NAME or VERSION: stop at the declaration.
function withoutTitles(lines) {
  const out = [...lines];
  let comment = false;
  for (let i = 0; i < out.length; i++) {
    let s = out[i];
    if (comment) {
      const end = s.indexOf('*)');
      if (end < 0) continue;
      s = s.slice(end + 2);
    } else if (i > 0 && /^\s*(TITLE\s*=|(AUTHOR|FAMILY|NAME|VERSION)\s*:)/i.test(s)) {
      out[i] = '';
      continue;
    }
    s = blank(s);
    comment = s.includes('(*');
    if (/\b(STRUCT|VAR(_\w+)?|BEGIN)\b/i.test(comment ? s.slice(0, s.indexOf('(*')) : s)) break;
  }
  return out;
}

// The declarations of the source of an FB, without its code. The code starts at BEGIN. A source of
// STEP 7 SCL can have no BEGIN: then it starts after the last declaration. A declaration without
// END_VAR must not look like code: then all the source goes to the parser, which gives the error.
function declarations(src) {
  const code = blank(src);
  const begin = /(?<![#.\w])BEGIN\b(?!\s*:)/i.exec(code);
  if (begin) return src.slice(0, begin.index);
  let end = 0;
  for (const m of code.matchAll(/(?<![#.\w])END_VAR\b/gi)) end = m.index + m[0].length;
  return /(?<![#.\w])VAR(_INPUT|_OUTPUT|_IN_OUT|_TEMP)?\b/i.test(code.slice(end)) ? src : src.slice(0, end);
}

// ---- the names -------------------------------------------------------------------

const isTarget = (a) => BLOCK.test(a) || isAddress(a);
const plain = (c) => c.replace(/^%/, '').replace(/\s+/g, '');

// A row of a table: {name, address, type}, {cols} for the header of a table, null for another
// line. The address comes from its column only: a comment can also look like an address.
function tableRow(line, header) {
  if (/^\d+,/.test(line) && line.length >= 46) {
    // .asc of STEP 7: 136,<name, 24><address, 12><type, 10><comment>
    const r = line.slice(line.indexOf(',') + 1);
    return row(r.slice(0, 24), r.slice(24, 36), r.slice(36, 46));
  }
  let cells;
  let style = 'tab';
  if (/^\s*"[^"]*"\s*[,;]/.test(line)) {
    style = 'quoted';
    cells = quotedCells(line);
  } else if (line.includes('\t')) cells = line.split('\t').map((c) => c.trim());
  else return null;
  if (key(cells[0]) === 'name') {
    const col = (re) => cells.findIndex((c) => re.test(c));
    const cols = { style, count: cells.length, type: col(/^data ?type$/i), address: col(/^(logical )?address$/i) };
    if (cols.type > 0 && cols.address > 0) return { cols }; // else a tag with the name "Name"
  }
  if (header && header.style === style && underHeader(cells, header)) return row(cells[0], cells[header.address], cells[header.type]);
  // .sdf of STEP 7 and of TIA Portal: name, address, type, …
  if (style === 'quoted') return row(cells[0], cells[1], cells[2]);
  // .seq of STEP 7: <empty>, address, name, comment
  if (!cells[0]) return cells.length > 2 ? row(cells[2], cells[1], '') : row('', cells[1], '');
  // copied from TIA Portal: name, [table,] type, %address, …
  const at = cells.flatMap((c, i) => (i > 0 && c.startsWith('%') && isTarget(plain(c).replace(/:P$/i, '')) ? [i] : []));
  if (at.length > 1) throw new RowError(cells[0], 'more than one address in the row (add the row with the names of the columns)');
  if (!at.length) return row(cells[0], '', '');
  if (at[0] < 2 || !cells[at[0] - 1]) throw new RowError(cells[0], 'no data type before the address');
  return row(cells[0], cells[at[0]], cells[at[0] - 1]);
}

// Is the row one of the table with this header? The text can have rows of STEP 7 after it.
// The comment says nothing: it can have any text, also %M20.0.
function underHeader(cells, header) {
  const second = isTarget(plain(cells[1] || '')) && !cells[1].startsWith('%'); // the address of STEP 7
  if (header.style === 'tab') return Boolean(cells[0]) || !second; // .seq has an empty first cell
  if (header.address === 1) return true;
  if (cells.length === 4 && header.count !== 4) return false; // .sdf has four columns
  // TIA Portal writes %M10.0, STEP 7 writes M 10.0
  const address = cells[header.address] || '';
  if (second || (address && !address.startsWith('%'))) throw new RowError(cells[0], 'the row does not agree with the names of the columns above it (put rows of STEP 7 before this table)');
  return true;
}

const typeName = (c) => (key(c) === 'bool' || Object.hasOwn(TYPES, key(c)) ? key(c) : c.replace(/\s+/g, ''));
const row = (name, address = '', type = '') => ({ name: name.trim(), address: plain(address.trim()), type: typeName(type) });

// STEP 7 does not double the quotes in a comment: "Run","M 1.0","BOOL","the "big" motor"
function quotedCells(line) {
  const m = /^\s*"(.*)"\s*$/.exec(line);
  if (!m) throw new Error('not understood (each column needs quotes)');
  return m[1].split(/"[ \t]?[,;][ \t]?"/).map((c) => c.replace(/""/g, '"').trim());
}

// Is the line the start of a source? "Type" can also be the first word of a name:
// Type of motor = MW2, or a row of a table with tabs.
function sourceStart(line, header) {
  const m = START.exec(line);
  if (!m) return null;
  const code = line.replace(/"[^"]*"/g, '""').replace(/\/\/.*$|\(\*.*?(?:\*\)|$)/g, '');
  // name = address, also with a wrong address; a source has := and TITLE = only
  const eq = /^([^={]*[^:={])=(.*)$/.exec(code);
  if (eq && (isTarget(plain(eq[2].trim())) || !/\sTITLE\s*$/i.test(eq[1]))) return null;
  // Type of motor: the name of a type or a function is one word
  if (!/^DATA_BLOCK$/i.test(m[1]) && !AFTER_NAME.test(code.replace(/^\s*\S+\s+(?:""|[^\s:;{"]+)/, ''))) return null;
  const cells = line.split('\t').map((c) => c.trim());
  if (cells.length > 1 && cells[0]) {
    if (key(cells[1]) === 'bool' || Object.hasOwn(TYPES, key(cells[1]))) return null;
    if (cells.some((c, i) => i > 0 && c.startsWith('%') && isTarget(plain(c).replace(/:P$/i, '')))) return null;
    if (header && header.style === 'tab') {
      const type = key(cells[header.type] || '');
      if (type === 'bool' || Object.hasOwn(TYPES, type) || isAddress(plain(cells[header.address] || ''))) return null;
    }
  }
  return m;
}

// The same address in one form, to compare: EW 4 and IW4:word, MD4:REAL and MD4:real.
function sameForm(address) {
  const a = address.toLowerCase().replace(/^(p?)e(?=[xbwd]?\d)/, '$1i').replace(/^(p?)a(?=[xbwd]?\d)/, '$1q').replace(/^z(?=\d)/, 'c');
  const m = /^(?:p?[iqm]|db\d+\.db)([bwd])\d+$/.exec(a);
  return m ? `${a}:${{ b: 'byte', w: 'word', d: 'dword' }[m[1]]}` : a;
}

// an error of a line whose name is known
class RowError extends Error {
  constructor(name, message) {
    super(message);
    this.name_ = name;
  }
}

// The address with the type of a table row: M 4 + DINT -> MD4:dint.
function typedAddress(address, type) {
  let a = address;
  if (/:P$/i.test(a)) a = `P${a.slice(0, -2)}`; // TIA Portal: %IW64:P
  if (!type || a.includes(':') || /^[TCZ]\d/i.test(a)) return a;
  const m = /^(.*?)([XBWD]?)(\d+)(?:\.([0-7]))?$/i.exec(a);
  if (!m) throw new Error(`${JSON.stringify(address)} is not an address`);
  if (type === 'bool') {
    if (m[4] === undefined) throw new Error(`${address}: Bool needs a bit address`);
    return a;
  }
  const [size, text] = TYPES[type] || [];
  if (!text) throw new Error(`${address}: type ${type} is not supported`);
  if (m[4] !== undefined && m[4] !== '0') throw new Error(`${address}: ${type} does not start at a bit`);
  const width = WIDTH[size] || 'B';
  if (m[2] && m[2].toUpperCase() !== 'X' && size <= 4 && m[2].toUpperCase() !== width) {
    throw new Error(`${address}: is not an address for ${type}`);
  }
  return `${m[1]}${width}${m[3]}:${text}`;
}

class TagNames {
  // cpu: the CPU family of the endpoint ("300", "1500"…)
  constructor(text, cpu) {
    this.rows = /^[34]00/.test(cpu || '');
    // bad: the reason why the name cannot be used (a wrong or second definition)
    this.names = new Map(); // key -> {name, address, type, block, bad?}
    this.blocks = new Map(); // key ("motors", "db5", "udt3") -> {name, type, optimized, line, layout?, bad?}
    this.header = null; // columns of the table
    this.errors = []; // {line, error}
    this.cache = new Map();
    this.parse(String(text || ''));
  }

  get size() {
    return this.names.size + this.blocks.size;
  }

  fail(line, error) {
    this.errors.push({ line, error });
  }

  parse(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const start = sourceStart(line, this.header);
      if (start) {
        const word = start[1].toUpperCase();
        const end = new RegExp(`^\\s*END_${word}\\b`, 'i');
        let j = i + 1;
        // the next source also ends this one: its end is missing
        while (j < lines.length && !end.test(lines[j]) && !sourceStart(lines[j], this.header)) j++;
        const missing = j === lines.length || !end.test(lines[j]) ? `END_${word} is missing` : undefined;
        if (word === 'DATA_BLOCK' || word === 'TYPE' || word === 'FUNCTION_BLOCK') this.addSource(lines.slice(i, j), i + 1, word, missing);
        else if (missing) this.fail(i + 1, missing);
        i = missing ? j - 1 : j;
        continue;
      }
      const s = line.trim();
      if (!s || s.startsWith('//') || s.startsWith('#')) continue;
      try {
        this.addLine(line);
      } catch (e) {
        this.fail(i + 1, e.message);
      }
    }
    this.finish();
  }

  addSource(lines, line, word, missing) {
    const kind = { DATA_BLOCK: 'db', TYPE: 'type', FUNCTION_BLOCK: 'fb' }[word];
    let src = withoutTitles(lines).join('\n');
    if (kind === 'fb') src = declarations(src);
    const b = { kind };
    try {
      new Parser(tokenize(src, line), line).block(b);
    } catch (e) {
      if (!(e instanceof SourceError)) throw e;
      b.name ??= blockId(unquote(/^\s*\w+\s+("[^"]*"|[^\s{(/]+(?:\s+\d+)?)/.exec(lines[0])?.[1].replace(/^(\w+)\s+(\d+)$/, '$1$2') ?? ''));
      b.bad = e.message;
      if (kind === 'fb') b.badLine = e.line; // only a DB of this FB needs it: the error comes there
      else if (!missing) this.fail(e.line, b.bad);
    }
    if (missing) {
      b.bad = missing;
      b.badLine = undefined;
      this.fail(line, missing);
    }
    const k = key(b.name);
    const old = this.blocks.get(k);
    if (old) {
      // which one is in the PLC? A wrong choice writes to a wrong address
      old.bad = `its source is there two times (lines ${old.line ?? '?'} and ${line})`;
      this.fail(line, `"${b.name}": ${old.bad}`);
    } else this.blocks.set(k, { line, ...b });
  }

  addLine(line) {
    let r;
    try {
      r = tableRow(line, this.header);
      if (r && r.cols) {
        this.header = r.cols;
        return;
      }
      if (!r) {
        const m = /^([^=]+)=(.*)$/.exec(line);
        const name = m && m[1].trim();
        if (!m || !(/^"[^"]+"$/.test(name) || !name.includes('"'))) throw new Error('not understood (want: name = address)');
        r = row(unquote(name), m[2].replace(/\/\/.*$/, ''));
      }
      const { name, address, type } = r;
      if (!name && !address) return; // an empty row
      if (!name) throw new Error(`${address}: no name`);
      if (!address) throw new RowError(name, 'no address');
      const block = BLOCK.exec(address);
      if (block && !/^(DB|UDT|FB|SFB)$/i.test(block[1])) return; // code blocks and variable tables
      const n = { name, address: blockId(address.toUpperCase()), type: blockId(type), block: Boolean(block) };
      if (block && /^(DB|UDT|FB|SFB)\s*\d+$/i.test(name) && blockId(name) !== n.address) throw new RowError(name, `is the number of another block, not a name for ${address}`);
      if (block) {
        n.name = blockId(name);
        if (n.type === n.address) n.type = ''; // STEP 7: "Motors","DB 5","DB 5"
      }
      try {
        if (!block) Object.assign(n, { address: typedAddress(address, type), type: '' });
      } catch (e) {
        throw new RowError(name, e.message);
      }
      if (!isTarget(n.address)) throw new RowError(name, `${JSON.stringify(address)} is not an address`);
      this.addName(n);
    } catch (e) {
      if (!(e instanceof RowError)) throw e;
      this.addName({ name: e.name_, address: '', type: '', block: false, bad: e.message });
      throw new Error(`"${e.name_}": ${e.message}`);
    }
  }

  addName(n) {
    const k = key(n.name);
    const old = this.names.get(k);
    if (!old) this.names.set(k, n);
    else if (!n.bad && sameForm(old.address) === sameForm(n.address) && (old.type === n.type || !old.type || !n.type)) {
      old.type ||= n.type; // the type of a DB can be in one of the two only
    } else {
      // no one can say which one is correct
      old.bad = 'is there two times, with different addresses or types';
      if (!n.bad) throw new Error(`"${n.name}" ${old.bad}`);
    }
  }

  // All the names and the number of a block: "Motors", "M2" and DB5 are one group when the
  // text has "Motors" = DB5 and "M2" = DB5. It throws when one of them has two meanings.
  group(k) {
    if (!this.links) {
      this.links = new Map();
      const link = (a, b) => this.links.set(a, [...(this.links.get(a) || []), b]);
      for (const n of this.names.values()) {
        if (!n.block) continue;
        link(key(n.name), key(n.address));
        link(key(n.address), key(n.name));
      }
    }
    const keys = new Set([k]);
    for (const x of keys) for (const y of this.links.get(x) || []) keys.add(y);
    return keys;
  }

  // The source of the DB (db = true), type or FB with this name or number.
  source(k, db, line) {
    const keys = [...this.group(k)];
    for (const n of keys.map((x) => this.names.get(x))) if (n && n.bad) throw new SourceError(line, `"${n.name}" ${n.bad}`, true);
    const [b, second] = keys.map((x) => this.blocks.get(x)).filter((x) => x && (x.kind === 'db') === db);
    if (second) throw new SourceError(second.line, `there are two sources (lines ${b.line} and ${second.line})`);
    if (b && b.bad) throw new SourceError(b.badLine ?? b.line, b.badLine ? `${b.name}: ${b.bad}` : b.bad, b.badLine === undefined);
    return b;
  }

  find(k, line) {
    return this.source(k, false, line);
  }

  // SFB4, or its name in the symbol table. Only the number counts: a block of the user can have
  // the name TON_TIME.
  sfb(k) {
    return [...this.group(k)].find((x) => /^sfb\d+$/.test(x) && SYSTEM.has(x));
  }

  // The layout of a block of the system: sfb4, or the type TON_TIME (without quotes).
  system(name, line) {
    const n = this.names.get(name); // "SFB4","SFB 4" is correct
    const sfb = Object.hasOwn(CLASSIC, name) && CLASSIC[name];
    if ((n && (n.bad || key(n.address) !== (sfb || name))) || this.blocks.has(name)) throw new SourceError(line, `${name} is a type of the system and also a name in the texts`);
    if (sfb && !this.rows) throw new SourceError(line, `${name} is a block of an S7-300/400 only`);
    const sys = SYSTEM.get(sfb || name);
    if (!sys) {
      if (this.rows) throw new SourceError(line, `${name} is not supported with an S7-300/400`);
      return HIDDEN;
    }
    const [size, vars] = sys;
    const fields = Object.entries(vars).map(([name, [t, at, bit = 0]]) => [key(name), { name, type: t === 'bool' ? { bool: true } : { size: TYPES[t][0], text: TYPES[t][1] }, at, bit }]);
    return { fields: new Map(fields), size };
  }

  // Calculates the layout of the DBs and finds their numbers.
  finish() {
    this.dbs = new Map(); // key (names and number) -> {name, address, layout}
    this.broken = new Set(); // the same keys, when the DB has no usable source
    const numbers = new Set();
    for (const n of this.names.values()) if (n.block && /^DB/.test(n.address)) numbers.add(n.address);
    for (const b of this.blocks.values()) if (b.kind === 'db' && !b.quoted && /^DB\d+$/.test(b.name)) numbers.add(b.name);
    const seen = new Set();
    for (const address of numbers) {
      const keys = [...this.group(key(address))];
      keys.forEach((k) => seen.add(k));
      const rows = keys.map((k) => this.names.get(k)).filter((n) => n && n.block);
      const name = (rows.find((n) => !BLOCK.test(n.name)) || { name: address }).name;
      try {
        const layout = this.layoutOfDb(address, rows);
        if (layout) {
          const db = { name, address, layout };
          keys.forEach((k) => this.dbs.set(k, db));
          continue;
        }
      } catch (e) {
        if (!(e instanceof SourceError)) throw e;
        if (!e.told) this.fail(e.line, `"${name}": ${e.message}`);
      }
      keys.forEach((k) => this.broken.add(k));
    }
    for (const b of this.blocks.values()) {
      if (b.kind === 'db' && !b.bad && !seen.has(key(b.name))) this.fail(b.line, `"${b.name}" has no number: add a line "${b.name}" = DB<number>`);
    }
    this.errors.sort((a, b) => a.line - b.line);
  }

  // rows: the lines of the tables for this DB. undefined = there is no source.
  layoutOfDb(address, rows) {
    const block = this.source(key(address), true, 1);
    const line = block ? block.line : 1;
    const types = new Set(rows.map((n) => n.type).filter((t) => t && t !== address));
    if (types.size > 1) throw new SourceError(line, `${address} has two types: ${[...types].join(', ')}`);
    const [type] = types;
    if (!block) {
      if (!/^(UDT|FB|SFB)/.test(type) || !(this.find(key(type), line) || this.sfb(key(type)))) return undefined;
      return this.layoutOfInstance({ ref: type, line });
    }
    if (block.optimized) throw new SourceError(line, 'has optimized access: its variables have no address');
    const own = block.type.ref ?? (Object.hasOwn(CLASSIC, block.type.sys ?? '') ? CLASSIC[block.type.sys] : undefined);
    if (type && !(own !== undefined && this.sameType(key(type), key(own), line))) {
      throw new SourceError(line, `the source is not a DB of the type ${type}`);
    }
    return this.layoutOfInstance(block.type);
  }

  sameType(a, b, line) {
    return this.group(a).has(b) || (this.find(a, line) !== undefined && this.find(a, line) === this.find(b, line));
  }

  layoutOfInstance(type) {
    // A DB of TON with the symbol row of TON: the row gives the SFB, for each CPU family. Not in an
    // FB: there the family also changes the addresses of the other variables.
    if (Object.hasOwn(CLASSIC, type.sys ?? '') && !this.rows && this.names.has(type.sys)) type = { ref: type.sys, line: type.line };
    const b = type.ref !== undefined && this.find(key(type.ref), type.line);
    if (b && b.optimized) throw new SourceError(b.line, `is a DB of "${b.name}", an FB with optimized access: its variables have no address`);
    return layoutOf(type, this);
  }

  // resolve(tag): null = not a name (an address), or {type, at, bit, db} | {address}.
  // It throws for a name that is wrong.
  resolve(tag) {
    const sym = /^\s*sym:/.test(tag);
    const s = tag.trim().replace(/^sym:/, '').trim();
    if (!sym && isAddress(s)) return null;
    const quoted = /^"[^"]*"$/.test(s);
    const m = /^(?:"([^"]*)"|([^".[\]]+))/.exec(s);
    const root = m && (m[1] ?? m[2]);
    if (!m) return null;
    const db = this.dbs.get(key(root));
    const known = this.names.get(key(root));
    const isDb = db || this.broken.has(key(root)) || (this.blocks.get(key(root)) || {}).kind === 'db' || (known && (known.bad || (known.block && /^DB/.test(known.address))));
    // Pump.speed is a member when Pump is a DB, also one with an error; "Pump.speed" is the
    // tag with this name
    const whole = quoted || !isDb || m[0].length === s.length ? this.names.get(key(quoted ? unquote(s) : s)) : undefined;
    if (whole && whole.bad) throw new Error(`"${whole.name}": ${whole.bad}`);
    if (whole && !whole.block) return { address: whole.address };
    if (known && known.bad) throw new Error(`"${known.name}": ${known.bad}`);
    if (!db) {
      if (isDb) throw new Error(`the source of the DB "${root}" is not there, or it has an error`);
      return null;
    }
    let v = { type: db.layout, at: 0, bit: 0, db };
    const re = /\.(?:"([^"]*)"|([^".[\]]+))|\[([^[\]]*)\]/gy;
    re.lastIndex = m[0].length;
    let done = m[0].length;
    for (let p; done < s.length && (p = re.exec(s)); done = re.lastIndex) {
      if (v.type.hidden) throw new Error(`${s.slice(0, p.index)} is an FB with optimized access: its variables have no address`);
      if (p[3] === undefined) {
        const f = v.type.fields && v.type.fields.get(key(p[1] ?? p[2]));
        if (!f) throw new Error(`no member "${p[1] ?? p[2]}" in ${s.slice(0, p.index)}`);
        v = { type: f.type, at: v.at + f.at, bit: f.bit, db };
        continue;
      }
      const idx = p[3].split(',').map((x) => (/^\s*[+-]?\d+\s*$/.test(x) ? Number(x) : NaN));
      if (!v.type.dims) throw new Error(`${s.slice(0, p.index)} is not an array`);
      if (idx.length !== v.type.dims.length) throw new Error(`${s.slice(0, p.index)} needs ${v.type.dims.length} indexes`);
      idx.forEach((x, d) => {
        const [lo, hi] = v.type.dims[d];
        if (!(x >= lo && x <= hi)) throw new Error(`index [${p[3]}] of ${s.slice(0, p.index)} is not in ${lo}..${hi}`);
      });
      v = { ...element(v.type, idx.map((x, d) => x - v.type.dims[d][0]), v.at), db };
    }
    if (done < s.length) throw new Error(`cannot read ${JSON.stringify(s.slice(done))} in the name`);
    return v;
  }

  // plan(tag): null = not a name, or {addrs, build(values, from), split(value)}.
  //   build: the value of the tag from the values of its addresses
  //   split: [[index in addrs, value, name]…] to write the value
  plan(tag) {
    let p = this.cache.get(tag);
    if (p === undefined) {
      const v = this.resolve(tag);
      p = v && (v.address ? single(v.address) : makePlan(v, tag));
      if (this.cache.size >= 10000) this.cache.clear();
      this.cache.set(tag, p);
    }
    return p;
  }

  // Every name with its address, for the editor and the diagnostics.
  list(max = 5000) {
    const out = [];
    for (const n of this.names.values()) if (!n.block && !n.bad) out.push({ name: quote(n.name), address: n.address });
    const walk = (name, type, at, bit, db) => {
      if (out.length >= max) return;
      if (type.fields) {
        for (const f of type.fields.values()) walk(`${name}.${quote(f.name)}`, f.type, at + f.at, f.bit, db);
      } else if (type.dims && (type.elem.fields || type.elem.dims)) {
        const idx = type.dims.map(() => 0);
        do {
          const e = element(type, idx, at);
          walk(`${name}[${idx.map((x, d) => x + type.dims[d][0])}]`, e.type, e.at, e.bit, db);
        } while (out.length < max && step(idx, type.counts));
      } else if (type.dims && !type.elem.bool && !type.elem.text) {
        // an array of TIMER, for example: no value
      } else if (type.dims) {
        const e = element(type, type.dims.map(() => 0), at);
        out.push({ name, address: leafAddress(db, e), array: type.dims.map(([lo, hi]) => `${lo}..${hi}`).join(', ') });
      } else if (type.bool || type.text) out.push({ name, address: leafAddress(db, { type, at, bit }) });
    };
    for (const db of new Set(this.dbs.values())) walk(quote(db.name), db.layout, 0, 0, db);
    return out.slice(0, max);
  }
}

// Next index list; false after the last one.
function step(idx, counts) {
  for (let d = counts.length - 1; d >= 0; d--) {
    if (++idx[d] < counts[d]) return true;
    idx[d] = 0;
  }
  return false;
}

function leafAddress(db, v, n = 0) {
  if (v.type.bool) return `${db.address}.DBX${v.at}.${v.bit}`;
  return `${db.address}.DB${WIDTH[v.type.size] && !/^w?string/.test(v.type.text) ? WIDTH[v.type.size] : 'B'}${v.at}${n > 1 ? `[${n}]` : ''}:${v.type.text}`;
}

const single = (address) => ({ addrs: [address], build: (vals, from) => vals[from], split: (value) => [[0, value]] });

const isList = (v) => Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
const isObject = (v) => v !== null && typeof v === 'object' && !isList(v) && !(v instanceof Date);

function setOwn(o, k, value) {
  if (k === '__proto__') Object.defineProperty(o, k, { value, enumerable: true, configurable: true, writable: true });
  else o[k] = value;
}

// The addresses of a variable. Arrays of numbers are one address with [n].
function makePlan(v, tag) {
  const { db } = v;
  const addrs = [];
  const push = (a) => {
    if (addrs.length >= MAX_LEAVES) throw new Error(`${tag} has more than ${MAX_LEAVES} variables`);
    return addrs.push(a) - 1;
  };
  const node = (type, at, bit, name) => {
    if (type.fields) return { name, fields: [...type.fields.values()].map((f) => [f.name, node(f.type, at + f.at, f.bit, `${name}.${f.name}`)]) };
    if (type.dims) return list(type, at, name, []);
    if (!type.bool && !type.text) throw new Error(`${name}: type ${type.name} has no value to read`);
    return { name, i: push(leafAddress(db, { type, at, bit })) };
  };
  const list = (type, at, name, idx) => {
    const d = idx.length;
    const n = type.counts[d];
    const last = d === type.dims.length - 1;
    if (last && !type.elem.bool && type.elem.text && type.elem.size === type.stride && !/^w?(?:string|char)/.test(type.elem.text)) {
      const e = element(type, [...idx, 0], at);
      return { name, n, i: push(leafAddress(db, e, n)) };
    }
    const items = [];
    for (let i = 0; i < n; i++) {
      const full = [...idx, i];
      if (!last) items.push(list(type, at, name, full));
      else {
        const e = element(type, full, at);
        items.push(node(e.type, e.at, e.bit, `${name}[${full.map((x, k) => x + type.dims[k][0])}]`));
      }
    }
    return { name, n, items };
  };
  const root = node(v.type, v.at, v.bit, tag);
  const build = (x, vals, from) => {
    if (x.fields) {
      const o = {};
      for (const [k, f] of x.fields) setOwn(o, k, build(f, vals, from));
      return o;
    }
    if (x.items) return x.items.map((y) => build(y, vals, from));
    const value = vals[from + x.i];
    return x.n === 1 ? [value] : value;
  };
  const split = (x, value, out) => {
    if (x.fields) {
      if (!isObject(value)) throw new Error(`${x.name}: is a structure, write an object with its members`);
      for (const k of Object.keys(value)) {
        if (value[k] === undefined) continue;
        const f = x.fields.find(([n]) => n === k);
        if (!f) throw new Error(`${x.name}.${k}: no such member`);
        split(f[1], value[k], out);
      }
    } else if (x.n !== undefined) {
      if (!isList(value)) throw new Error(`${x.name}: is an array, write an array with ${x.n} elements`);
      if (value.length !== x.n) throw new Error(`${x.name}: needs ${x.n} elements, got ${value.length}`);
      if (x.items) x.items.forEach((y, i) => split(y, value[i], out));
      else if (Array.prototype.some.call(value, isList)) throw new Error(`${x.name}: needs one value for each element`);
      else out.push([x.i, x.n === 1 ? value[0] : Array.from(value), x.name]);
    } else {
      if (isList(value) || isObject(value)) throw new Error(`${x.name}: needs one value`);
      out.push([x.i, value === undefined ? null : value instanceof Date ? value.toISOString() : typeof value === 'bigint' ? value.toString() : value, x.name]);
    }
  };
  return {
    addrs,
    build: (vals, from) => build(root, vals, from),
    split: (value) => {
      const out = [];
      split(root, value, out);
      if (!out.length) throw new Error(`${tag}: no member to write`);
      return out;
    },
  };
}

// planAll: the addresses of a list of tags. null when no tag is a name, or
// {addrs, tags: [{tag, from, plan} | {tag, from, error?}]}.
// A tag that is not a name goes to the addon as it is. So does a wrong name (the addon
// refuses it), and its error is then the one from here.
function planAll(names, tags) {
  const addrs = [];
  let any = false;
  const out = tags.map((tag) => {
    const x = { tag, from: addrs.length };
    try {
      x.plan = names.plan(tag);
    } catch (e) {
      x.error = `${tag}: ${e.message}`;
    }
    if (x.plan) for (const a of x.plan.addrs) addrs.push(a);
    else addrs.push(tag);
    any = any || Boolean(x.plan) || x.error !== undefined;
    return x;
  });
  return any ? { addrs, tags: out } : null;
}

// The value of a planned tag: {value} or {value: null, error}.
function pick(x, vals, errs) {
  if (x.error) return { value: null, error: x.error };
  const n = x.plan ? x.plan.addrs.length : 1;
  let error;
  let bad = 0;
  for (let i = x.from; i < x.from + n; i++) if (errs[i] !== undefined && ++bad === 1) error = errs[i];
  if (bad) return { value: null, error: `${x.plan ? `${x.tag}: ` : ''}${error}${bad > 1 ? ` (and ${bad - 1} more)` : ''}` };
  return { value: x.plan ? x.plan.build(vals, x.from) : vals[x.from] };
}

module.exports = { TagNames, planAll, pick };
