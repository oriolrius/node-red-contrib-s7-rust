'use strict';
// Names for S7comm addresses: "Motors".speed -> DB5.DBD4:real.
//
// S7comm has absolute addresses only. The names come from the text of the endpoint
// (field "Tag names"), in any mix of:
//   - lines  name = address      Speed = MD4:real, "Motors" = DB5
//   - a symbol table of STEP 7   (.sdf, .asc or .seq export)
//   - rows of a PLC tag table    (copied from TIA Portal, or its .sdf export)
//   - sources of DBs and UDTs    (DATA_BLOCK … END_DATA_BLOCK, TYPE … END_TYPE), from
//     STEP 7 or TIA Portal; only DBs without optimized access have fixed addresses
// The layout of a DB is checked with an S7-1500 and an S7-300 (test/plcsim/live_names.js). They
// are the same but for one thing: with an S7-300/400 each row of an array of Bool with more
// dimensions starts at a new byte ("rows"), with an S7-1200/1500 the rows have no gap.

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

const WIDTH = { 1: 'B', 2: 'W', 4: 'D' };
const BLOCK = /^(OB|FB|FC|DB|SFB|SFC|UDT|VAT|SDB)(\d+)$/i;
// addresses that a name without quotes cannot hide (Siemens and nodes7 notation)
const ADDRESS = new RegExp(
  '^(?:DB\\d+\\.(?:DB)?[XBWD]\\d+(?:\\.[0-7])?' +
    '|P?[IEQAMFV][XBWD]?\\d+(?:\\.[0-7])?' +
    '|P?[IEQAM](?:C|S|I|DI|DW|R|RI|RDI|RW|RD|RDW|RR|DT|DTZ|DTL|DTLZ|BYTE|CHAR|STRING|INT|DINT|WORD|DWORD|REAL)\\d+(?:\\.\\d+)*' +
    '|[TCZ]\\d+)(?:\\[\\d+\\])?(?::\\w+(?:\\[\\d+\\])?)?$',
  'i',
);

const key = (s) => s.trim().toLowerCase();
const unquote = (s) => (/^".*"$/.test(s) ? s.slice(1, -1) : s);
const quote = (s) => (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(s) ? s : `"${s}"`);

// ---- sources of DBs and UDTs --------------------------------------------------

// tokens: {t: 'id' (quoted), 'str', 'attr', 'w' (word), 'p' (punctuation), v, line}
function tokenize(text, line) {
  const out = [];
  const re = /(\s+)|\/\/[^\n]*|\(\*[\s\S]*?\*\)|\{((?:'(?:\$[\s\S]|[^'$])*'|[^}'])*)\}|"([^"\n]*)"|'((?:\$[\s\S]|[^'$])*)'|(:=|\.\.|[:;,=.[\](){}])|([^\s:;,=.[\](){}"']+)|([\s\S])/gy;
  for (let m; (m = re.exec(text)); ) {
    if (m[2] !== undefined) out.push({ t: 'attr', v: m[2], line });
    else if (m[3] !== undefined) out.push({ t: 'id', v: m[3], line });
    else if (m[4] !== undefined) out.push({ t: 'str', v: m[4], line });
    else if (m[5] !== undefined) out.push({ t: 'p', v: m[5], line });
    else if (m[6] !== undefined) out.push({ t: 'w', v: m[6], line });
    else if (m[7] !== undefined) throw new SourceError(line, `unexpected ${JSON.stringify(m[7])}`);
    for (const c of m[0]) if (c === '\n') line++;
  }
  return out;
}

class SourceError extends Error {
  constructor(line, message) {
    super(message);
    this.line = line;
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
      return t.v + n.v;
    }
    return t.v;
  }

  // {name, struct | ref, optimized}
  block() {
    this.next(); // DATA_BLOCK or TYPE
    const b = { name: this.name(), line: this.line, optimized: false };
    for (;;) {
      const t = this.peek();
      if (!t) this.fail('expected STRUCT');
      if (t.t === 'attr') {
        b.optimized = b.optimized || /S7_Optimized(?:_Access)?\s*:=\s*'TRUE'/i.test(t.v);
        this.i++;
      } else if (this.isPunct(':') || this.isPunct(';')) {
        this.i++;
      } else if (this.isWord('STRUCT')) {
        this.i++;
        b.type = this.struct('END_STRUCT');
        return b;
      } else if (/^VAR(_\w+)?$/i.test(t.v) && t.t === 'w') {
        b.type = this.sections();
        return b;
      } else if (this.isWord('BEGIN') || /^END_/i.test(t.v)) {
        this.fail('expected STRUCT');
      } else if (/^(NON_RETAIN|RETAIN|READ_ONLY|UNLINKED|KNOW_HOW_PROTECT)$/i.test(t.v) && t.t === 'w') {
        this.i++;
      } else {
        b.type = { ref: this.name(), line: t.line }; // a DB of a UDT or of an FB
        return b;
      }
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
      this.punct(':');
      const type = this.type();
      // the initial value
      while (!this.isPunct(';')) {
        if (this.isWord(end)) this.fail('expected ";"');
        this.next();
      }
      this.i++;
      for (const n of names) members.push({ name: n, type });
    }
    this.i++;
    return { members };
  }

  // [n]
  length() {
    this.punct('[');
    const n = Number(this.next().v);
    if (!Number.isInteger(n)) this.fail('expected a number');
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
      const n = this.isPunct('[') ? this.length() : 254;
      return w === 'string' ? { size: n + 2, text: `string[${n}]` } : { size: 2 * n + 4, text: `wstring[${n}]` };
    }
    if (Object.hasOwn(TYPES, w)) return { size: TYPES[w][0], text: TYPES[w][1], name: t.v };
    if (w === 'udt' && this.peek() && /^\d+$/.test(this.peek().v)) return { ref: `UDT${this.next().v}`, line: t.line };
    if (/^(udt|fb|sfb)\d+$/.test(w)) return { ref: t.v, line: t.line };
    throw new SourceError(t.line, `type ${t.v} is not supported`);
  }
}

// ---- layout of a DB without optimized access ------------------------------------

const even = (n) => n + (n % 2);

// layoutOf returns the type with sizes: {bool} | {size, text} | {fields, size} |
// {dims, counts, elem, size, stride (bytes) | row (bits of the last dimension, Bool)}
function layoutOf(type, ctx, open = []) {
  if (type.bool || type.size !== undefined) return type;
  if (type.ref !== undefined) {
    const k = key(type.ref);
    if (open.includes(k)) throw new SourceError(type.line, `"${type.ref}" contains itself`);
    const b = ctx.find(k);
    if (!b) throw new SourceError(type.line, `the source of the type "${type.ref}" is not there`);
    if (!b.layout) b.layout = layoutOf(b.type, ctx, [...open, k]);
    return b.layout;
  }
  if (type.dims) {
    const elem = layoutOf(type.elem, ctx, open);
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
  for (const m of type.members) {
    const t = layoutOf(m.type, ctx, open);
    if (t.bool) {
      if (bit === 8) [at, bit] = [at + 1, 0];
      if (fields.has(key(m.name))) throw new SourceError(type.line, `member ${m.name} is there two times`);
      fields.set(key(m.name), { name: m.name, type: t, at, bit });
      bit++;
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

// ---- the names -------------------------------------------------------------------

// rows of the tables: {name, address, type}
function tableRow(line) {
  let cells;
  if (/^\d+,/.test(line) && line.length >= 46) {
    // .asc of STEP 7: 136,<name, 24><address, 12><type, 10><comment>
    const r = line.slice(line.indexOf(',') + 1);
    cells = [r.slice(0, 24), r.slice(24, 36), r.slice(36, 46)];
  } else if (/^\s*"(?:[^"]|"")*"\s*[,;]/.test(line)) {
    cells = [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"'));
  } else if (line.includes('\t')) {
    cells = line.split('\t');
    // .seq of STEP 7: <empty><address><name><comment>
    if (!cells[0].trim() && cells.length > 2) cells = [cells[2], cells[1]];
  } else return null;
  cells = cells.map((c) => c.trim());
  const [name, ...rest] = cells;
  let address = '';
  let type = '';
  for (const c of rest) {
    const a = c.replace(/^%/, '').replace(/\s+/g, '');
    if (!address && (BLOCK.test(a) || ADDRESS.test(a.replace(/:P$/i, '')))) address = a;
    else if (!type && (key(c) === 'bool' || Object.hasOwn(TYPES, key(c)))) type = key(c);
    else if (!type && /^(UDT|FB|SFB)\s*\d+$/i.test(c)) type = c.replace(/\s+/g, '');
  }
  return { name, address, type };
}

// The address with the type of a table row: M 4 + DINT -> MD4:dint.
function typedAddress(address, type) {
  let a = address;
  if (/:P$/i.test(a)) a = `P${a.slice(0, -2)}`; // TIA Portal: %IW64:P
  if (!type || a.includes(':') || /^[TCZ]\d/i.test(a)) return a;
  const m = /^(.*?)([XBWD]?)(\d+)(?:\.([0-7]))?$/i.exec(a);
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
    this.names = new Map(); // key -> {name, address, type?}
    this.blocks = new Map(); // key ("motors", "db5", "udt3") -> {name, type, optimized, line, layout?}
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
      const start = /^\s*(DATA_BLOCK|TYPE|FUNCTION_BLOCK|FUNCTION|ORGANIZATION_BLOCK)\s+[^=]*$/i.exec(line);
      if (start) {
        const word = start[1].toUpperCase();
        const end = new RegExp(`^\\s*END_${word}\\b`, 'i');
        let j = i + 1;
        while (j < lines.length && !end.test(lines[j])) j++;
        if (j === lines.length) {
          this.fail(i + 1, `END_${word} is missing`);
          return;
        }
        if (word === 'DATA_BLOCK' || word === 'TYPE') this.addSource(lines.slice(i, j), i + 1, word);
        i = j;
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

  addSource(lines, line, word) {
    // free text of the header, up to the declaration
    const src = [...lines];
    for (let i = 1; i < src.length && !/^\s*(STRUCT|VAR|BEGIN)\b/i.test(src[i]); i++) {
      if (/^\s*(TITLE\s*=|(AUTHOR|FAMILY|NAME|VERSION)\s*:)/i.test(src[i])) src[i] = '';
    }
    try {
      const p = new Parser(tokenize(src.join('\n'), line), line);
      const b = p.block();
      const k = key(b.name);
      if (this.blocks.has(k)) throw new SourceError(line, `the source of "${b.name}" is there two times`);
      b.db = word === 'DATA_BLOCK';
      this.blocks.set(k, b);
    } catch (e) {
      if (!(e instanceof SourceError)) throw e;
      this.fail(e.line, e.message);
    }
  }

  addLine(line) {
    let row = tableRow(line);
    if (!row) {
      const m = /^\s*("[^"]+"|[^="]+?)\s*=\s*(.*?)\s*(?:\/\/.*)?$/.exec(line);
      if (!m) throw new Error('not understood (want: name = address)');
      const a = m[2].replace(/^%/, '').replace(/\s+/g, '');
      if (!BLOCK.test(a) && !ADDRESS.test(a) && !a.includes(',')) throw new Error(`${JSON.stringify(m[2])} is not an address`);
      row = { name: unquote(m[1].trim()), address: a, type: '' };
    }
    const { name, address, type } = row;
    if (!address) {
      if (!name || /^name$/i.test(name)) return; // an empty row or the header of a table
      throw new Error(`"${name}": no address`);
    }
    if (!name) throw new Error(`${address}: no name`);
    const block = BLOCK.exec(address);
    if (block && !/^(DB|UDT)$/i.test(block[1])) return; // code blocks and variable tables
    const k = key(name);
    if (this.names.has(k)) throw new Error(`"${name}" is there two times`);
    this.names.set(k, { name, address: block ? address.toUpperCase() : typedAddress(address, type), block: Boolean(block), type });
  }

  // The source of a type or DB by its name, its number or the name of its number.
  find(k) {
    const b = this.blocks.get(k);
    if (b) return b;
    const n = this.names.get(k);
    if (n && n.block) return this.blocks.get(key(n.address));
    // DB5 or UDT3: the name in the symbol table
    for (const x of this.names.values()) if (x.block && key(x.address) === k) return this.blocks.get(key(x.name));
    return undefined;
  }

  // Calculates the layout of the DBs and finds their numbers.
  finish() {
    this.dbs = new Map(); // key (name and number) -> {name, number, layout}
    const add = (name, address, block, line) => {
      const k = key(address);
      if (this.dbs.has(k)) return;
      if (block.optimized) {
        this.fail(line, `"${name}" has optimized access: its variables have no address`);
        return;
      }
      try {
        const layout = layoutOf({ ref: block.name, line: block.line }, this);
        if (!layout.fields) throw new SourceError(block.line, `"${name}" is not a structure`);
        const db = { name, address: address.toUpperCase(), layout };
        this.dbs.set(k, db);
        this.dbs.set(key(name), db);
      } catch (e) {
        if (!(e instanceof SourceError)) throw e;
        this.fail(e.line, `"${name}": ${e.message}`);
      }
    };
    for (const n of this.names.values()) {
      if (!n.block || !/^DB/.test(n.address)) continue;
      const b = this.find(key(n.name)) || (/^UDT/i.test(n.type) && this.find(key(n.type)));
      if (b) add(n.name, n.address, b, b.line);
    }
    for (const b of this.blocks.values()) {
      if (!b.db || this.dbs.has(key(b.name))) continue;
      if (/^DB\d+$/i.test(b.name)) add(b.name, b.name, b, b.line);
      else if (!this.names.has(key(b.name))) this.fail(b.line, `"${b.name}" has no number: add a line "${b.name}" = DB<number>`);
    }
    this.errors.sort((a, b) => a.line - b.line);
  }

  // resolve(tag): null = not a name (an address), or {type, at, bit, db} | {address}.
  // It throws for a name that is wrong.
  resolve(tag) {
    const s = tag.trim().replace(/^sym:/, '');
    if (ADDRESS.test(s)) return null;
    const whole = this.names.get(key(/^"[^"]*"$/.test(s) ? unquote(s) : s));
    if (whole && !whole.block) return { address: whole.address };
    const m = /^(?:"([^"]*)"|([^".[\]]+))/.exec(s);
    if (!m) return null;
    const root = m[1] ?? m[2];
    const db = this.dbs.get(key(root));
    if (!db) {
      if (whole || this.names.has(key(root)) || this.blocks.has(key(root))) throw new Error(`the source of the DB "${root}" is not there, or it has an error`);
      return null;
    }
    let v = { type: db.layout, at: 0, bit: 0, db };
    const re = /\.\s*(?:"([^"]*)"|([^".[\]]+))|\[([^\]]*)\]/gy;
    re.lastIndex = m[0].length;
    let done = m[0].length;
    for (let p; done < s.length && (p = re.exec(s)); done = re.lastIndex) {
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
    for (const n of this.names.values()) if (!n.block) out.push({ name: quote(n.name), address: n.address });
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
      } else if (type.dims) {
        const e = element(type, type.dims.map(() => 0), at);
        out.push({ name, address: leafAddress(db, e), array: type.dims.map(([lo, hi]) => `${lo}..${hi}`).join(', ') });
      } else if (type.bool || type.text) out.push({ name, address: leafAddress(db, { type, at, bit }) });
    };
    for (const db of new Set(this.dbs.values())) walk(quote(db.name) === db.name ? db.name : `"${db.name}"`, db.layout, 0, 0, db);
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
    if (last && !type.elem.bool && type.elem.text && type.elem.size === type.stride && !/^w?string|char$/.test(type.elem.text)) {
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
