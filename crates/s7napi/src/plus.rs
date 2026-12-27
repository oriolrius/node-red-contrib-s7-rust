//! S7CommPlus device (crate `s7plus`): S7-1200 / S7-1500.
//!
//! Tags:
//! - classic absolute syntax (`MW2:int`, `DB1.DBD4:real`, `M10.1`) → byte-area
//!   access (LID [3, offset, length]), decoded with the classic types;
//! - symbols (`"DB_Opt".mat[1,2]`, `Test_Int`, or any text with the `sym:`
//!   prefix) → resolved once per session to LIDs and read with their PLC type;
//! - a symbol with members (a whole DB, a structure, an array of structures or
//!   with more dimensions) → all its variables, as nested objects and arrays.

use std::cell::Cell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use napi::threadsafe_function::ThreadsafeFunctionCallMode;
use serde_json::{json, Value as J};

use s7::{Stats, Val};
use s7plus::{
    AreaItem, CertVerify, Client, Error as PErr, Group, ItemAddress, Options, PlcValue, Shape, SubOptions, Subscription, Symbol,
    TlsOptions, Value as PValue,
};

use crate::device::{emit_log, AlarmPush, Device, Out, Push};
use crate::{LogFn, OpenParams, OpenResult, StatusFn};

#[derive(Clone)]
enum PTag {
    Abs(s7::Tag, AreaItem),
    Sym(s7plus::Tag),
    Group(Arc<Group>),
}

struct Cfg {
    addr: String,
    tsap: String,
    timeout: Duration,
    tls: bool,
    verify: CertVerify,
    cert_name: String,
    password: String,
    username: String,
    attempts: usize,
    level: s7plus::Level,
}

pub struct PlusDev {
    id: String,
    cfg: Cfg,
    client: Mutex<Option<Arc<Client>>>,
    state: Mutex<(&'static str, String)>,
    tags: Mutex<HashMap<String, PTag>>,
    /// Symbols the PLC does not know (per session: not asked again on each read).
    missing: Mutex<HashMap<String, String>>,
    status: StatusFn,
    log: Option<LogFn>,
    last_try: Mutex<Option<Instant>>,
    reconnects: AtomicU64,
    /// Number of the session (each connect gives a new one). The addresses of
    /// resolved symbols are valid in one session only.
    session: AtomicU64,
    /// Set by `cancel` (the connection closes): no new sessions.
    cancelled: AtomicBool,
    stats: Stats,
    /// PLC subscriptions of the `s7 watch` nodes in push mode, by node id.
    push: Mutex<HashMap<String, PushSub>>,
    /// PLC alarm subscriptions of the `s7 alarms` nodes, by key.
    alarm_subs: Mutex<HashMap<String, (Arc<Client>, Subscription)>>,
}

/// A PLC subscription. It belongs to one session: after a reconnect it is
/// created again.
struct PushSub {
    client: Arc<Client>,
    /// The tag list of the subscription (another list subscribes again).
    tags: Vec<String>,
    sub: Subscription,
    /// Reference id -> (index in `items`, part of that tag).
    refs: HashMap<u32, (usize, usize)>,
    items: Vec<PushItem>,
    /// Tags that do not resolve: sent with the first poll.
    pending: Vec<(usize, Out)>,
}

/// A subscribed tag. A symbol with members has one part for each variable: the
/// PLC sends only the parts that changed.
struct PushItem {
    /// Index in the tag list.
    index: usize,
    tag: PTag,
    parts: Vec<Option<Result<PValue, PErr>>>,
    changed: bool,
}

/// The certificate check of the open parameters.
fn cert_verify(p: &OpenParams) -> Result<CertVerify, String> {
    let e = |e: PErr| e.to_string().trim_start_matches("s7plus: TLS: ").to_string();
    match p.cert_verify.as_deref().unwrap_or("none") {
        "" | "none" => Ok(CertVerify::None),
        "fingerprint" => CertVerify::fingerprints(p.cert_fingerprint.as_deref().unwrap_or("")).map_err(e),
        "trusted" => CertVerify::trusted_pem(p.cert_trusted.as_deref().unwrap_or("")).map_err(e),
        x => Err(format!("certVerify {x:?}: use none, fingerprint or trusted")),
    }
}

fn cert_json(der: &[u8], check: &str) -> J {
    let i = s7plus::x509::parse(der).unwrap_or_default();
    json!({
        "subject": i.subject, "issuer": i.issuer, "notBefore": i.not_before, "notAfter": i.not_after,
        "altNames": i.alt_names, "fingerprint": s7plus::fingerprint_text(&s7plus::fingerprint(der)),
        "selfSigned": i.self_signed, "ca": i.ca, "check": check, "pem": s7plus::x509::pem(der), "refused": false,
    })
}

fn transport(e: &PErr) -> bool {
    matches!(e, PErr::Io(_) | PErr::Timeout | PErr::Short | PErr::Tls(_))
}

fn plus_level(l: s7::Level) -> s7plus::Level {
    match l {
        s7::Level::Error => s7plus::Level::Error,
        s7::Level::Warn => s7plus::Level::Warn,
        s7::Level::Info => s7plus::Level::Info,
        s7::Level::Debug => s7plus::Level::Debug,
        s7::Level::Trace => s7plus::Level::Trace,
    }
}

const SAFE_INT: i64 = 1 << 53;

/// PLC value → the JSON-friendly form of the classic crate: ints beyond ±2^53
/// as strings, REAL with its shortest float32 text, date-times as RFC 3339
/// nano strings, durations in milliseconds.
pub fn plc_to_val(v: &PlcValue) -> Val {
    match v {
        PlcValue::Null => Val::Null,
        PlcValue::Bool(b) => Val::Bool(*b),
        PlcValue::Int(i) => {
            if *i > SAFE_INT || *i < -SAFE_INT {
                Val::Str(i.to_string())
            } else {
                Val::Int(*i)
            }
        }
        PlcValue::UInt(u) => {
            if *u > SAFE_INT as u64 {
                Val::Str(u.to_string())
            } else {
                Val::Int(*u as i64)
            }
        }
        PlcValue::Real(f) => {
            if f.is_finite() {
                Val::Float(format!("{f}").parse().unwrap_or(*f as f64))
            } else {
                Val::Str(f.to_string())
            }
        }
        PlcValue::LReal(f) => {
            if f.is_finite() {
                Val::Float(*f)
            } else {
                Val::Str(f.to_string())
            }
        }
        PlcValue::String(s) => Val::Str(s.clone()),
        PlcValue::Bytes(b) => Val::List(b.iter().map(|x| Val::Int(*x as i64)).collect()),
        PlcValue::DateTime(t) => Val::Str(t.rfc3339_nano()),
        PlcValue::Duration(d) => ms_val(*d),
        PlcValue::Array(a) => Val::List(a.iter().map(plc_to_val).collect()),
        PlcValue::Raw(x) => Val::Str(x.to_string()),
    }
}

/// Nanoseconds as milliseconds: a number, or the exact decimal text when a
/// number cannot hold all the digits (like a LINT outside ±2^53).
fn ms_val(ns: i64) -> Val {
    if ns % 1_000_000 == 0 {
        return Val::Int(ns / 1_000_000);
    }
    let abs = ns.unsigned_abs();
    let text = format!("{}{}.{:06}", if ns < 0 { "-" } else { "" }, abs / 1_000_000, abs % 1_000_000);
    let text = text.trim_end_matches('0');
    match text.parse::<f64>() {
        Ok(f) if format!("{f}") == text => Val::Float(f),
        _ => Val::Str(text.to_string()),
    }
}

impl PlusDev {
    pub fn open(p: OpenParams, status: StatusFn, log: Option<LogFn>) -> Result<(Arc<dyn Device>, OpenResult), String> {
        let port = p.port.unwrap_or(102);
        let addr =
            if p.host.contains(':') && !p.host.starts_with('[') { format!("[{}]:{port}", p.host) } else { format!("{}:{port}", p.host) };
        let verify = cert_verify(&p)?;
        if verify != CertVerify::None && !p.tls.unwrap_or(false) {
            return Err("the check of the PLC certificate needs TLS: turn on TLS".into());
        }
        let cfg = Cfg {
            addr: addr.clone(),
            tsap: p.tsap.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| "SIMATIC-ROOT-HMI".into()),
            timeout: Duration::from_millis(p.timeout_ms.filter(|x| *x > 0).unwrap_or(5000) as u64),
            tls: p.tls.unwrap_or(false),
            verify,
            cert_name: p.cert_name.clone().map(|s| s.trim().to_string()).unwrap_or_default(),
            password: p.password.clone().unwrap_or_default(),
            username: p.username.clone().unwrap_or_default(),
            attempts: p.attempts.filter(|x| *x > 0).unwrap_or(2) as usize,
            level: plus_level(crate::device::level_of(p.log_level.as_deref())),
        };
        let dev = PlusDev {
            id: p.conn.clone(),
            cfg,
            client: Mutex::new(None),
            state: Mutex::new(("connecting", String::new())),
            tags: Mutex::new(HashMap::new()),
            missing: Mutex::new(HashMap::new()),
            status,
            log,
            last_try: Mutex::new(None),
            reconnects: AtomicU64::new(0),
            session: AtomicU64::new(0),
            cancelled: AtomicBool::new(false),
            stats: Stats::new(),
            push: Mutex::new(HashMap::new()),
            alarm_subs: Mutex::new(HashMap::new()),
        };
        Ok((Arc::new(dev), OpenResult { protocol: "s7plus".into(), addr, rack: None, slot: None, link: None }))
    }

    fn set_state(&self, st: &'static str, detail: String) {
        let mut s = self.state.lock().unwrap();
        if s.0 != st || s.1 != detail {
            *s = (st, detail.clone());
            drop(s);
            self.status.send(st, &detail);
        }
    }

    fn options(&self) -> Options {
        let mut o = Options::new(self.cfg.addr.clone());
        o.tsap = self.cfg.tsap.clone();
        o.timeout = self.cfg.timeout;
        o.password = self.cfg.password.clone();
        o.username = self.cfg.username.clone();
        if self.cfg.tls {
            o.tls =
                Some(TlsOptions { config: None, key_log: None, server_name: self.cfg.cert_name.clone(), verify: self.cfg.verify.clone() });
        }
        if let Some(f) = &self.log {
            let (f, id, max) = (f.clone(), self.id.clone(), self.cfg.level);
            let lg = s7plus::LevelFilter {
                max,
                inner: move |lvl: s7plus::Level, msg: &str| {
                    let l = format!("{lvl:?}").to_lowercase();
                    f.call((id.clone(), l, msg.to_string()), ThreadsafeFunctionCallMode::NonBlocking);
                },
            };
            o.logger = Some(Arc::new(lg));
        }
        o
    }

    /// The live session, connecting when needed.
    fn client(&self) -> Result<Arc<Client>, PErr> {
        if let Some(c) = self.client.lock().unwrap().as_ref() {
            return Ok(c.clone());
        }
        self.set_state("connecting", String::new());
        match Client::connect(self.options()) {
            Ok(c) => {
                let i = c.info();
                let detail = format!("S7CommPlus V{}{} {}", i.protocol_ver, if i.tls { " TLS" } else { "" }, i.paom().trim());
                let c = Arc::new(c);
                self.forget_tags();
                self.session.fetch_add(1, Ordering::SeqCst);
                *self.client.lock().unwrap() = Some(c.clone());
                self.set_state("connected", detail);
                Ok(c)
            }
            Err(e) => {
                self.set_state("faulted", e.to_string());
                Err(e)
            }
        }
    }

    /// LIDs can change after a download: resolved symbols end with the session.
    fn forget_tags(&self) {
        self.tags.lock().unwrap().clear();
        self.missing.lock().unwrap().clear();
    }

    /// `f` for `run`, only while the session is still `session`, that is, the
    /// one in which the addresses of the request were resolved. Otherwise it
    /// sets `stale` and sends nothing.
    fn same_session<'a, T>(
        &'a self,
        session: u64,
        stale: &'a Cell<bool>,
        f: impl Fn(&Client) -> Result<T, PErr> + 'a,
    ) -> impl FnMut(&Client) -> Result<T, PErr> + 'a {
        move |c| {
            if self.session.load(Ordering::SeqCst) != session {
                stale.set(true);
                return Err(PErr::Proto("the connection was lost, the request was not sent".into()));
            }
            f(c)
        }
    }

    /// Runs `f(session, stale)` again when the session changed before it sent
    /// something (`stale`).
    fn retry_stale<T>(&self, f: impl Fn(u64, &Cell<bool>) -> T) -> T {
        let mut n = 0;
        loop {
            let stale = Cell::new(false);
            let r = f(self.session.load(Ordering::SeqCst), &stale);
            n += 1;
            if !stale.get() || n > self.cfg.attempts.max(1) || self.cancelled.load(Ordering::SeqCst) {
                return r;
            }
        }
    }

    fn drop_client(&self, e: &PErr) {
        if let Some(c) = self.client.lock().unwrap().take() {
            let _ = c.close();
        }
        self.forget_tags();
        self.reconnects.fetch_add(1, Ordering::Relaxed);
        emit_log(&self.log, &self.id, "warn", format!("connection lost: {e}"));
        self.set_state("faulted", e.to_string());
    }

    /// Runs f with a session; reconnects and retries on transport errors.
    fn run<T>(&self, f: impl FnMut(&Client) -> Result<T, PErr>) -> Result<T, PErr> {
        self.run_mode(f, true)
    }

    /// `run` for a request that changes the PLC (write, acknowledge): when f
    /// fails with a transport error it is not repeated, because the PLC can
    /// have done it and only the answer was lost. Errors of the connect are
    /// still retried.
    fn run_once<T>(&self, f: impl FnMut(&Client) -> Result<T, PErr>) -> Result<T, String> {
        self.run_mode(f, false).map_err(|e| {
            if transport(&e) {
                format!("not confirmed (the PLC can have done it; not sent again): {e}")
            } else {
                e.to_string()
            }
        })
    }

    fn run_mode<T>(&self, mut f: impl FnMut(&Client) -> Result<T, PErr>, replay: bool) -> Result<T, PErr> {
        let mut last = PErr::Timeout;
        for i in 0..self.cfg.attempts.max(1) {
            if self.cancelled.load(Ordering::SeqCst) {
                return Err(PErr::Io(std::io::Error::other("connection closed")));
            }
            let c = match self.client() {
                Ok(c) => c,
                Err(e) => {
                    last = e;
                    if i + 1 < self.cfg.attempts {
                        std::thread::sleep(Duration::from_millis(200 * (i as u64 + 1)));
                    }
                    continue;
                }
            };
            let t0 = Instant::now();
            let r = f(&c);
            self.stats.observe(t0.elapsed(), r.is_err());
            match r {
                Ok(v) => return Ok(v),
                Err(e) if !transport(&e) => return Err(e),
                Err(e) => {
                    self.drop_client(&e);
                    if !replay {
                        return Err(e);
                    }
                    last = e;
                }
            }
        }
        Err(last)
    }

    /// Resolves a tag (cached per session). Err(String) = bad tag; transport
    /// errors while resolving a symbol come back as Err too (the tag is bad).
    fn resolve(&self, name: &str) -> Result<PTag, String> {
        if let Some(t) = self.tags.lock().unwrap().get(name) {
            return Ok(t.clone());
        }
        if let Some(e) = self.missing.lock().unwrap().get(name) {
            return Err(e.clone());
        }
        let sym = name.strip_prefix("sym:");
        let t = match sym {
            None if !name.starts_with('"') => match s7::parse_tag(name) {
                Ok(t) => {
                    let it = t.item;
                    if it.is_timer_counter() {
                        return Err(format!("{name}: S5 timers/counters are not reachable over S7CommPlus"));
                    }
                    Some(PTag::Abs(
                        t,
                        AreaItem { area: it.area, db: it.db, start: it.start, bit: it.bit, count: it.count, is_bit: it.is_bit },
                    ))
                }
                Err(_) => None,
            },
            _ => None,
        };
        let t = match t {
            Some(t) => t,
            None => {
                let s = sym.unwrap_or(name);
                match self.run(|c| c.resolve_symbol(s)) {
                    Ok(Symbol::Tag(t)) => PTag::Sym(t),
                    Ok(Symbol::Group(g)) => PTag::Group(Arc::new(g)),
                    Err(e) => {
                        if e.is_not_found() {
                            self.missing.lock().unwrap().insert(name.to_string(), e.to_string());
                        }
                        return Err(e.to_string());
                    }
                }
            }
        };
        self.tags.lock().unwrap().insert(name.to_string(), t.clone());
        Ok(t)
    }
}

/// An alarm (DAI) as JSON for the `alarms` action and the `s7 alarms` node.
/// `state`: "coming" while the alarm is active (all-states bit 0), else
/// "going". The associated values are the raw PLC bytes, empty ones left out
/// at the end.
pub fn alarm_json(x: &s7plus::Alarm) -> J {
    let cgs = |c: &Option<s7plus::AlarmCgs>| {
        c.as_ref().map(|c| {
            let mut vals: Vec<&Vec<u8>> = c.assoc_values.iter().collect();
            while vals.last().is_some_and(|v| v.is_empty()) {
                vals.pop();
            }
            json!({"state": c.all_states, "time": c.timestamp.map(|t| t.rfc3339_nano()), "ackTime": c.ack_time.map(|t| t.rfc3339_nano()), "values": vals})
        })
    };
    let mut texts: Vec<(u32, String)> = x.texts.iter().map(|(k, v)| (*k, v.clone())).collect();
    texts.sort();
    json!({
        "name": x.name, "id": format!("0x{:016x}", x.cpu_alarm_id), "allStates": x.all_states,
        "state": if x.all_states & 1 != 0 { "coming" } else { "going" },
        // AllStatesInfo bit 1: the coming state is acknowledged (always set for
        // an alarm class without acknowledgement)
        "acknowledged": x.all_states & 2 != 0,
        "messageType": x.message_type, "seq": x.seq_counter, "coming": cgs(&x.coming), "going": cgs(&x.going),
        "priority": x.hmi.map(|h| h.priority), "alarmClass": x.hmi.map(|h| h.alarm_class),
        "texts": texts.iter().map(|(k, v)| json!({"lang": k >> 16, "id": k & 0xffff, "text": v})).collect::<Vec<_>>(),
    })
}

/// One result of an AckJob notification.
fn ack_json(r: &s7plus::AckResult) -> J {
    json!({
        "id": format!("0x{:016x}", r.cpu_alarm_id),
        "state": if r.result == 0 { "acknowledged" } else { "ackFailed" },
        "ackResult": r.result,
    })
}

/// Alarm ids from `ids`: "0x…" hex strings or numbers.
fn alarm_ids(v: Option<&J>) -> Result<Vec<u64>, String> {
    let one = |x: &J| -> Result<u64, String> {
        match x {
            J::String(s) => {
                let h = s.trim().trim_start_matches("0x").trim_start_matches("0X");
                u64::from_str_radix(h, 16).map_err(|_| format!("alarm id {s:?}: use the id of the alarm message (\"0x…\")"))
            }
            J::Number(n) => n.as_u64().ok_or_else(|| format!("alarm id {n}: not a positive integer")),
            o => Err(format!("alarm id {o}: use a \"0x…\" string")),
        }
    };
    match v {
        Some(J::Array(a)) => a.iter().map(one).collect(),
        Some(x) => Ok(vec![one(x)?]),
        None => Ok(Vec::new()),
    }
}

/// The addresses of a resolved tag (one for each variable of a group).
fn tag_addresses(name: &str, pt: &PTag) -> Result<Vec<ItemAddress>, String> {
    match pt {
        PTag::Abs(_, it) => s7plus::area_address(it).map(|a| vec![a]).map_err(|e| format!("{name}: {e}")),
        PTag::Sym(s) => Ok(vec![s.addr.clone()]),
        PTag::Group(g) => Ok(g.tags.iter().map(|t| t.addr.clone()).collect()),
    }
}

/// The values of a tag (the parts are in the order of `tag_addresses`) -> Out.
/// The second value is the tag with learned DTL timestamps, see `decode_out`.
fn decode_parts(name: &str, pt: &PTag, parts: &[Result<&PValue, &PErr>]) -> (Out, Option<PTag>) {
    let PTag::Group(g) = pt else {
        return match parts.first() {
            Some(Ok(v)) => decode_out(name, pt, v),
            Some(Err(e)) => (Out::bad(format!("{name}: {e}")), None),
            None => (Out::bad(format!("{name}: no data")), None),
        };
    };
    let mut vals = Vec::with_capacity(parts.len());
    let mut learned: Option<Group> = None;
    let mut bad: Option<String> = None;
    let mut bad_n = 0;
    for (i, (t, p)) in g.tags.iter().zip(parts).enumerate() {
        let r = match p {
            Ok(v) => s7plus::decode_plc_ts(t, v).map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        };
        match r {
            Ok((v, ts)) => {
                if let Some(ts) = ts.filter(|ts| *ts != t.packed_ts) {
                    learned.get_or_insert_with(|| g.as_ref().clone()).tags[i].packed_ts = ts;
                }
                vals.push(plc_to_val(&v));
            }
            Err(e) => {
                bad_n += 1;
                bad.get_or_insert_with(|| format!("{}: {e}", t.name));
                vals.push(Val::Null);
            }
        }
    }
    let learned = learned.map(|g| PTag::Group(Arc::new(g)));
    if let Some(b) = bad {
        let more = if bad_n > 1 { format!(" (and {} more)", bad_n - 1) } else { String::new() };
        return (Out::bad(format!("{b}{more}")), learned);
    }
    let v = build(&g.shape, &mut vals);
    let raw = v.to_json().into_bytes();
    (Out { val: Some(v), err: None, raw }, learned)
}

/// Nests the values of the variables like the PLC data.
fn build(s: &Shape, vals: &mut [Val]) -> Val {
    match s {
        Shape::Leaf(i) => std::mem::replace(&mut vals[*i], Val::Null),
        Shape::Struct(m) => Val::Obj(m.iter().map(|(k, s)| (k.clone(), build(s, vals))).collect()),
        Shape::Array(a) => Val::List(a.iter().map(|s| build(s, vals)).collect()),
    }
}

/// The variables to write for `v`: a structure takes an object with some or
/// all of its members, an array all its elements.
fn flatten<'a>(s: &Shape, v: &'a Val, name: &str, out: &mut Vec<(usize, &'a Val)>) -> Result<(), String> {
    match (s, v) {
        (Shape::Leaf(i), v) => out.push((*i, v)),
        (Shape::Struct(m), Val::Obj(o)) => {
            for (k, x) in o {
                let full = format!("{name}.{k}");
                let (_, s) = m.iter().find(|(n, _)| n == k).ok_or_else(|| format!("{full}: no such member"))?;
                flatten(s, x, &full, out)?;
            }
        }
        (Shape::Struct(_), _) => return Err(format!("{name}: is a structure, write an object with its members")),
        (Shape::Array(a), Val::List(l)) if a.len() == l.len() => {
            for (i, (s, x)) in a.iter().zip(l).enumerate() {
                flatten(s, x, &format!("{name}, element {i}"), out)?;
            }
        }
        (Shape::Array(a), Val::List(l)) => return Err(format!("{name}: needs {} elements, got {}", a.len(), l.len())),
        (Shape::Array(a), _) => return Err(format!("{name}: is an array, write an array with {} elements", a.len())),
    }
    Ok(())
}

/// A list where one value goes: its text form ("1,2") can be a valid value.
fn no_list(v: &Val) -> Result<(), String> {
    if matches!(v, Val::List(_)) {
        return Err("needs one value, not an array".into());
    }
    Ok(())
}

/// A JS value -> the wire value of a symbolic tag.
fn encode_sym(t: &s7plus::Tag, v: &Val) -> Result<PValue, String> {
    match v {
        Val::List(l) if t.array => {
            l.iter().try_for_each(no_list)?;
            let texts = l.iter().map(|x| x.to_text()).collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
            s7plus::encode_plc_items(t, &texts.iter().map(|x| x.as_str()).collect::<Vec<_>>())
        }
        _ => s7plus::encode_plc(t, &v.to_text().map_err(|e| e.to_string())?),
    }
    .map_err(|e| e.to_string())
}

/// The (tag, wire value) pairs to write `v` to a symbol with members. All are
/// checked before the first one goes to the PLC.
fn encode_group(g: &Group, v: &Val, name: &str) -> Result<Vec<(s7plus::Tag, PValue)>, String> {
    let mut leaves = Vec::new();
    flatten(&g.shape, v, name, &mut leaves)?;
    if leaves.is_empty() {
        return Err(format!("{name}: no member to write"));
    }
    leaves
        .into_iter()
        .map(|(i, x)| {
            let t = &g.tags[i];
            let one = if t.array { Ok(()) } else { no_list(x) };
            one.and_then(|()| encode_sym(t, x)).map(|w| (t.clone(), w)).map_err(|e| format!("{}: {e} (nothing written to {name})", t.name))
        })
        .collect()
}

/// A PLC value (read or notification) -> Out. A DTL tag can learn its
/// interface timestamp: the second value is then the updated tag.
fn decode_out(name: &str, pt: &PTag, v: &PValue) -> (Out, Option<PTag>) {
    match pt {
        PTag::Abs(tag, it) => match v.v.as_bytes() {
            None => (Out::bad(format!("{name}: no data (out of range?)")), None),
            Some(b) => {
                let data = if it.is_bit { vec![(b.first().copied().unwrap_or(0) >> (it.bit & 7)) & 1] } else { b.to_vec() };
                match tag.json_value(&data) {
                    Ok(v) => (Out { val: Some(v), err: None, raw: data }, None),
                    Err(e) => (Out::bad(e.to_string()), None),
                }
            }
        },
        PTag::Sym(st) => match s7plus::decode_plc_ts(st, v) {
            Ok((v, ts)) => {
                // DTL tags learn their interface timestamp (needed to write them)
                let learned = match ts {
                    Some(ts) if ts != st.packed_ts => {
                        let mut st = st.clone();
                        st.packed_ts = ts;
                        Some(PTag::Sym(st))
                    }
                    _ => None,
                };
                let raw = v.to_json().into_bytes();
                (Out { val: Some(plc_to_val(&v)), err: None, raw }, learned)
            }
            Err(e) => (Out::bad(format!("{name}: {e}")), None),
        },
        PTag::Group(_) => (Out::bad(format!("{name}: has members")), None), // see decode_parts
    }
}

impl PlusDev {
    fn is_current(&self, c: &Arc<Client>) -> bool {
        self.client.lock().unwrap().as_ref().is_some_and(|x| Arc::ptr_eq(x, c))
    }

    /// Creates the PLC subscription of `sub` on the current session.
    fn push_create(&self, c: &Arc<Client>, tags: &[String], cycle_ms: u32) -> Result<PushSub, PErr> {
        let mut addrs = Vec::new();
        let mut refs = HashMap::new();
        let mut pending = Vec::new();
        let mut items = Vec::new();
        for (i, t) in tags.iter().enumerate() {
            match self.resolve(t).and_then(|pt| tag_addresses(t, &pt).map(|a| (pt, a))) {
                Ok((pt, a)) => {
                    let parts = a.iter().map(|_| None).collect();
                    for (k, a) in a.into_iter().enumerate() {
                        addrs.push(a);
                        refs.insert(addrs.len() as u32, (items.len(), k)); // reference ids are 1..n in address order
                    }
                    items.push(PushItem { index: i, tag: pt, parts, changed: false });
                }
                Err(e) => pending.push((i, Out::bad(e))),
            }
        }
        if !self.is_current(c) {
            return Err(PErr::Timeout); // the caller waits for the new session
        }
        if addrs.is_empty() {
            return Err(PErr::Proto("no tag to subscribe".into()));
        }
        let sub = c.subscribe(&addrs, SubOptions { cycle_ms, name: "node-red-s7rs".into(), ..Default::default() })?;
        Ok(PushSub { client: c.clone(), tags: tags.to_vec(), sub, refs, items, pending })
    }
}

impl PlusDev {
    fn read_in(&self, tags: &[String], session: u64, stale: &Cell<bool>) -> (Vec<Out>, Option<String>) {
        let mut out: Vec<Out> = tags.iter().map(|_| Out::default()).collect();
        // absolute and symbolic tags go in the same GetMultiVariables request(s)
        let mut addrs = Vec::new();
        let mut kinds: Vec<(usize, PTag, std::ops::Range<usize>)> = Vec::new();
        for (i, t) in tags.iter().enumerate() {
            match self.resolve(t).and_then(|pt| tag_addresses(t, &pt).map(|a| (pt, a))) {
                Ok((pt, a)) => {
                    let start = addrs.len();
                    addrs.extend(a);
                    kinds.push((i, pt, start..addrs.len()));
                }
                Err(e) => out[i] = Out::bad(e),
            }
        }
        if kinds.is_empty() {
            return (out, None);
        }
        let (vals, errs) =
            match self.run(self.same_session(session, stale, |c| if addrs.is_empty() { Ok(Default::default()) } else { c.read(&addrs) })) {
                Ok(r) => r,
                Err(e) => {
                    for (i, ..) in &kinds {
                        out[*i] = Out::bad(e.to_string());
                    }
                    return (out, Some(e.to_string()));
                }
            };
        let mut learned = Vec::new();
        let errs: Vec<Option<PErr>> = errs.into_iter().map(|e| (e != 0).then_some(PErr::Item(e))).collect();
        for (i, pt, range) in &kinds {
            let i = *i;
            let parts: Vec<_> = range.clone().map(|k| errs[k].as_ref().map_or(Ok(&vals[k]), Err)).collect();
            let (o, l) = decode_parts(&tags[i], pt, &parts);
            out[i] = o;
            if let Some(l) = l {
                learned.push((tags[i].clone(), l));
            }
        }
        if !learned.is_empty() {
            self.tags.lock().unwrap().extend(learned);
        }
        (out, None)
    }

    fn write_in(&self, items: &[(String, Val)], session: u64, stale: &Cell<bool>) -> Result<Vec<Option<String>>, String> {
        let mut out: Vec<Option<String>> = vec![None; items.len()];
        let (mut abs, mut abs_d, mut abs_i) = (Vec::new(), Vec::new(), Vec::new());
        let (mut sym, mut sym_v, mut sym_i) = (Vec::new(), Vec::new(), Vec::new());
        for (i, (name, v)) in items.iter().enumerate() {
            match self.resolve(name) {
                Ok(PTag::Abs(tag, it)) => match tag.value_from(v) {
                    Ok(b) => {
                        abs.push(it);
                        abs_d.push(b);
                        abs_i.push(i);
                    }
                    Err(e) => out[i] = Some(format!("{name}: {e}")),
                },
                Ok(PTag::Sym(s)) => match encode_sym(&s, v) {
                    Ok(w) => {
                        sym.push(s);
                        sym_v.push(w);
                        sym_i.push(i);
                    }
                    Err(e) => out[i] = Some(format!("{name}: {e}")),
                },
                Ok(PTag::Group(g)) => match encode_group(&g, v, name) {
                    Ok(l) => {
                        for (t, w) in l {
                            sym.push(t);
                            sym_v.push(w);
                            sym_i.push(i);
                        }
                    }
                    Err(e) => out[i] = Some(e),
                },
                Err(e) => out[i] = Some(e),
            }
        }
        if !abs.is_empty() {
            let errs = self.run_once(self.same_session(session, stale, |c| c.write_items(&abs, &abs_d)))?;
            for (k, e) in errs.into_iter().enumerate() {
                if let Some(e) = e {
                    out[abs_i[k]] = Some(format!("{}: {e}", items[abs_i[k]].0));
                }
            }
        }
        if !sym.is_empty() {
            let errs = self.run_once(self.same_session(session, stale, |c| c.write_tag_values(&sym, &sym_v)));
            if !abs.is_empty() {
                stale.set(false); // the absolute tags are written: do not send them again
            }
            let errs = errs?;
            for (k, e) in errs.into_iter().enumerate() {
                if let Some(e) = e {
                    let (name, member) = (&items[sym_i[k]].0, &sym[k].name);
                    let whole = name.strip_prefix("sym:").unwrap_or(name) == member;
                    let text = if whole { format!("{name}: {e}") } else { format!("{member}: {e}") };
                    // a structure: the other members are written
                    match &mut out[sym_i[k]] {
                        Some(o) => *o = format!("{o}; {text}"),
                        o => *o = Some(text),
                    }
                }
            }
        }
        Ok(out)
    }
}

impl Device for PlusDev {
    fn read(&self, tags: &[String]) -> (Vec<Out>, Option<String>) {
        self.retry_stale(|session, stale| self.read_in(tags, session, stale))
    }

    fn write(&self, items: &[(String, Val)]) -> Result<Vec<Option<String>>, String> {
        self.retry_stale(|session, stale| self.write_in(items, session, stale))
    }

    fn check_tag(&self, tag: &str) -> Option<String> {
        self.resolve(tag).err()
    }

    fn tick(&self, every: Duration, now: bool) {
        if self.cancelled.load(Ordering::SeqCst) || self.client.lock().unwrap().is_some() {
            return;
        }
        let mut last = self.last_try.lock().unwrap();
        if now || last.is_none_or(|t| t.elapsed() >= every) {
            *last = Some(Instant::now());
            drop(last);
            let _ = self.client();
        }
    }

    /// Actions: status, info, certificate, cpuState, limits, dbs, browse, alarms {all},
    /// acknowledge {ids, all} (writes), links {rid, aid}, resolve {name | path}.
    /// RUN/STOP is not exposed.
    fn call(&self, action: &str, a: &J) -> Result<J, String> {
        let e = |e: PErr| e.to_string();
        Ok(match action {
            "status" => {
                let (st, det) = self.state.lock().unwrap().clone();
                let s = self.stats.snapshot();
                let ms = |d: Duration| d.as_secs_f64() * 1000.0;
                json!({
                    "conn": self.id, "protocol": "s7plus", "addr": self.cfg.addr, "state": st, "detail": det,
                    "reconnects": self.reconnects.load(Ordering::Relaxed), "requests": s.requests, "errors": s.errors,
                    "p50ms": ms(s.p50), "p95ms": ms(s.p95), "p99ms": ms(s.p99), "rate1m": s.rate_1m,
                })
            }
            "info" => {
                let c = self.client().map_err(e)?;
                let i = c.info();
                let l = c.limits();
                json!({
                    "paom": i.paom(), "protocolVersion": i.protocol_ver, "tls": i.tls, "initSslRefused": i.init_ssl_refused,
                    "session": i.session, "limits": limits_json(&l), "certificateCheck": self.cfg.verify.mode(),
                    "certificateFingerprint": i.peer_cert.as_deref().map(|d| s7plus::fingerprint_text(&s7plus::fingerprint(d))),
                })
            }
            // WRITES to the PLC: acknowledges alarms ({ids} or {all: true}: every
            // alarm that waits for acknowledgement, also one that went already)
            "acknowledge" => {
                let mut ids = alarm_ids(a.get("ids"))?;
                if a.get("all").and_then(|v| v.as_bool()).unwrap_or(false) {
                    let l = self.run(|c| c.active_alarms(false)).map_err(e)?;
                    ids.extend(l.iter().filter(|x| x.all_states & 2 == 0).map(|x| x.cpu_alarm_id));
                }
                ids.sort_unstable();
                ids.dedup();
                if !ids.is_empty() {
                    self.run_once(|c| c.acknowledge_alarms(&ids))?;
                }
                json!({"sent": ids.iter().map(|i| format!("0x{i:016x}")).collect::<Vec<_>>()})
            }
            // object relations (GetLink): {rid, aid}, numbers or "0x…" strings
            "links" => {
                let num = |k: &str| -> Result<u32, String> {
                    match a.get(k) {
                        Some(J::Number(n)) => {
                            n.as_u64().and_then(|v| u32::try_from(v).ok()).ok_or_else(|| format!("{k}: not a 32-bit number"))
                        }
                        Some(J::String(s)) => {
                            let t = s.trim();
                            let r = match t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                                Some(h) => u32::from_str_radix(h, 16),
                                None => t.parse(),
                            };
                            r.map_err(|_| format!("{k} {s:?}: not a number"))
                        }
                        _ => Err(format!("links needs {{rid, aid}} ({k} missing)")),
                    }
                };
                let (rid, aid) = (num("rid")?, num("aid")?);
                let l = self.run(|c| c.get_links(rid, aid)).map_err(e)?;
                json!({"rid": format!("0x{rid:08x}"), "aid": aid, "links": l.iter().map(|x| format!("0x{x:08x}")).collect::<Vec<_>>()})
            }
            // object path -> RID (GetVariablesAddress): {name} of a DB, FB, FC, OB or
            // technology object, or {path} ("ASRoot.PLCProgram…")
            "resolve" => {
                let path = match (a.get("path").and_then(|v| v.as_str()), a.get("name").and_then(|v| v.as_str())) {
                    (Some(p), _) => p.to_string(),
                    (None, Some(n)) => s7plus::program_object_path(n),
                    _ => return Err("resolve needs {name} or {path}".into()),
                };
                let rid = self.run(|c| c.resolve_object(&path)).map_err(e)?;
                json!({"path": path, "rid": rid.map(|r| format!("0x{r:08x}"))})
            }
            "certificate" => {
                let c = match self.client() {
                    Ok(c) => c,
                    // the check refused the certificate: show it (the user compares it with TIA Portal)
                    Err(err) => match err.refused_certificate() {
                        Some(der) => {
                            let mut j = cert_json(der, self.cfg.verify.mode());
                            j["refused"] = J::Bool(true);
                            j["error"] = J::String(err.to_string());
                            return Ok(j);
                        }
                        None => return Err(e(err)),
                    },
                };
                match c.info().peer_cert.as_deref() {
                    Some(der) => cert_json(der, self.cfg.verify.mode()),
                    None => return Err("the session has no TLS: turn on TLS in the endpoint".into()),
                }
            }
            "cpuState" => {
                let s = self.run(|c| c.operating_state()).map_err(e)?;
                json!({"state": s7plus::operating_state_name(s), "code": s})
            }
            "limits" => limits_json(&self.run(|c| c.read_limits()).map_err(e)?),
            "dbs" => {
                let l = self.run(|c| c.list_datablocks(true)).map_err(e)?;
                J::Array(
                    l.iter()
                        .map(|d| json!({"name": d.name, "number": d.number, "rid": format!("0x{:08x}", d.rid), "optimized": d.optimized, "vars": d.vars}))
                        .collect(),
                )
            }
            "browse" => {
                let l = self.run(|c| c.browse()).map_err(e)?;
                J::Array(
                    l.iter()
                        .map(|v| {
                            let mut o = json!({
                                "name": v.name, "type": s7plus::softdt::softdatatype_name(v.softdatatype), "softdatatype": v.softdatatype,
                                "address": v.addr.to_string(), "maxLen": v.max_len, "optOffset": v.opt_offset, "optBit": v.opt_bit,
                            });
                            if !v.no_std {
                                o["stdOffset"] = json!(v.non_opt_offset);
                                o["stdBit"] = json!(v.non_opt_bit);
                            }
                            o
                        })
                        .collect(),
                )
            }
            "alarms" => {
                let all = a.get("all").and_then(|v| v.as_bool()).unwrap_or(false);
                let l = self.run(|c| c.active_alarms(all)).map_err(e)?;
                J::Array(l.iter().map(alarm_json).collect())
            }
            x => {
                return Err(format!(
                    "unknown action {x:?} for s7plus (status, info, certificate, cpuState, limits, dbs, browse, alarms, acknowledge, links, resolve)"
                ))
            }
        })
    }

    fn alarm_poll(&self, key: &str, cfg: &J, wait: Duration) -> Result<AlarmPush, String> {
        let Some(c) = self.client.lock().unwrap().clone() else { return Ok(AlarmPush::Down) };
        let mut map = self.alarm_subs.lock().unwrap();
        let mut out = Vec::new();
        if !map.get(key).is_some_and(|(cl, _)| Arc::ptr_eq(cl, &c)) {
            map.remove(key); // gone with its session
            let ao = match cfg.get("layout").and_then(|v| v.as_str()).unwrap_or("auto") {
                "tia" => s7plus::AlarmSubOptions { reference: false, ..s7plus::AlarmSubOptions::for_plc("") },
                "reference" => s7plus::AlarmSubOptions { reference: true, ..s7plus::AlarmSubOptions::for_plc("") },
                _ => s7plus::AlarmSubOptions::for_plc(&c.info().paom()),
            };
            let initial = cfg.get("initial").and_then(|v| v.as_bool()).unwrap_or(true);
            let r = (|| -> Result<Subscription, PErr> {
                // subscribe first, then list: an alarm that comes in between is not lost
                let sub = c.subscribe_alarms(&ao)?;
                if initial {
                    match c.active_alarms(false) {
                        Ok(l) => out.extend(l.iter().map(|a| {
                            let mut j = alarm_json(a);
                            j["initial"] = J::Bool(true);
                            j
                        })),
                        Err(e) => {
                            let _ = sub.close(&c);
                            return Err(e);
                        }
                    }
                }
                Ok(sub)
            })();
            match r {
                Ok(sub) => {
                    emit_log(
                        &self.log,
                        &self.id,
                        "debug",
                        format!("alarm subscription ({} layout)", if ao.reference { "S7CommPlusDriver" } else { "TIA Portal" }),
                    );
                    map.insert(key.to_string(), (c.clone(), sub));
                }
                Err(e) if transport(&e) => {
                    drop(map);
                    self.drop_client(&e);
                    return Ok(AlarmPush::Down);
                }
                Err(e) => {
                    emit_log(&self.log, &self.id, "warn", format!("alarm subscription refused: {e}"));
                    return Err(e.to_string());
                }
            }
            // the snapshot of the new subscription, also when it is empty (after
            // a reconnect the alarms that went meanwhile are gone)
            return Ok(AlarmPush::Alarms(out, true));
        }
        let (_, sub) = map.get_mut(key).expect("alarm subscription");
        match sub.next(&c, wait) {
            Ok(n) => {
                for o in &n.alarm_objects {
                    match s7plus::decode_ack_job(o) {
                        // the result of an acknowledgement (one event per alarm)
                        Some(res) => out.extend(res.iter().map(ack_json)),
                        None if o.class == s7plus::ids::CLASS_DAI => out.push(alarm_json(&s7plus::decode_alarm(o))),
                        None => {}
                    }
                }
            }
            Err(e) if e.is_timeout() => {}
            Err(e) if transport(&e) => {
                map.remove(key);
                drop(map);
                self.drop_client(&e);
                return Ok(AlarmPush::Down);
            }
            Err(e) => emit_log(&self.log, &self.id, "warn", format!("alarm notification: {e}")),
        }
        Ok(if out.is_empty() { AlarmPush::Idle } else { AlarmPush::Alarms(out, false) })
    }

    fn alarm_close(&self, key: &str) {
        let s = self.alarm_subs.lock().unwrap().remove(key);
        if let Some((cl, sub)) = s {
            let cur = self.client.lock().unwrap().clone();
            if cur.is_some_and(|c| Arc::ptr_eq(&c, &cl)) {
                let _ = sub.close(&cl);
            }
        }
    }

    fn push_poll(&self, sub: &str, tags: &[String], cycle_ms: u32, wait: Duration) -> Result<Push, String> {
        let Some(c) = self.client.lock().unwrap().clone() else { return Ok(Push::Down) };
        let mut map = self.push.lock().unwrap();
        if !map.get(sub).is_some_and(|p| Arc::ptr_eq(&p.client, &c) && p.tags == tags) {
            // the subscription of a lost session is gone with it; another tag list
            // needs a new one
            if let Some(old) = map.remove(sub) {
                if Arc::ptr_eq(&old.client, &c) {
                    let _ = old.sub.close(&c);
                }
            }
            match self.push_create(&c, tags, cycle_ms) {
                Ok(p) => {
                    map.insert(sub.to_string(), p);
                }
                Err(e) if transport(&e) => {
                    drop(map);
                    if self.is_current(&c) {
                        self.drop_client(&e);
                    }
                    return Ok(Push::Down);
                }
                Err(e) => {
                    emit_log(&self.log, &self.id, "warn", format!("PLC subscription refused ({e}); the tags are read cyclically"));
                    return Err(e.to_string());
                }
            }
        }
        let p = map.get_mut(sub).expect("subscription");
        let mut out = std::mem::take(&mut p.pending);
        let mut ts = None;
        let mut learned = Vec::new();
        match p.sub.next(&c, wait) {
            Ok(n) => {
                ts = n.timestamp.map(|t| t.rfc3339_nano());
                let mut set = |r: &u32, v: Result<PValue, PErr>| {
                    if let Some((i, k)) = p.refs.get(r) {
                        p.items[*i].parts[*k] = Some(v);
                        p.items[*i].changed = true;
                    }
                };
                n.values.iter().for_each(|(r, v)| set(r, Ok(v.clone())));
                n.item_errors.iter().for_each(|(r, e)| set(r, Err(PErr::Item(*e as u64))));
                for it in p.items.iter_mut().filter(|it| it.changed) {
                    // a symbol with members goes out when every variable came once
                    let Some(parts) = it.parts.iter().map(|p| p.as_ref().map(|r| r.as_ref())).collect::<Option<Vec<_>>>() else {
                        continue;
                    };
                    let (o, l) = decode_parts(&tags[it.index], &it.tag, &parts);
                    out.push((it.index, o));
                    it.changed = false;
                    if let Some(l) = l {
                        learned.push((tags[it.index].clone(), l.clone()));
                        it.tag = l;
                    }
                }
            }
            Err(e) if e.is_timeout() => {}
            Err(e) if transport(&e) => {
                map.remove(sub);
                drop(map);
                self.drop_client(&e);
                return Ok(Push::Down);
            }
            Err(e) => emit_log(&self.log, &self.id, "warn", format!("notification: {e}")),
        }
        drop(map);
        if !learned.is_empty() {
            self.tags.lock().unwrap().extend(learned);
        }
        out.sort_by_key(|(i, _)| *i); // the PLC sends the values in its own order
        Ok(if out.is_empty() { Push::Idle } else { Push::Values(out, ts) })
    }

    fn push_close(&self, sub: &str) {
        let p = self.push.lock().unwrap().remove(sub);
        if let Some(p) = p {
            let cur = self.client.lock().unwrap().clone();
            if cur.is_some_and(|c| Arc::ptr_eq(&c, &p.client)) {
                let _ = p.sub.close(&p.client);
            }
        }
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    fn shutdown(&self) {
        if let Some(c) = self.client.lock().unwrap().take() {
            let _ = c.close();
        }
    }
}

fn limits_json(l: &s7plus::Limits) -> J {
    json!({
        "tagsPerReadMax": l.tags_per_read_max, "tagsPerWriteMax": l.tags_per_write_max,
        "subscriptionsMax": l.subscriptions_max, "attributesMax": l.attributes_max, "subMemoryMax": l.sub_memory_max,
        "subscriptionsFree": l.subscriptions_free, "attributesFree": l.attributes_free, "subMemoryFree": l.sub_memory_free,
    })
}
