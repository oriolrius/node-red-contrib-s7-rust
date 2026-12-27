//! One PLC connection behind a protocol-neutral interface, and the classic
//! S7comm implementation (crate `s7`).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use napi::threadsafe_function::ThreadsafeFunctionCallMode;
use serde_json::{json, Value as J};

use s7::textfmt::{fmt_rfc3339_ms, fmt_rfc3339_offset, parse_rfc3339_strict};
use s7::{
    parse_block_type, szl_name, Alarm, AlarmEvent, AlarmId, AlarmState, Alarms, Cyclic, Endpoint, EndpointConfig, SignedDuration, State,
    Time, Val, Zone,
};

use crate::{LogFn, OpenParams, OpenResult, StatusFn};

/// One tag of a read: value or error, plus the raw bytes (change detection).
#[derive(Debug, Clone, Default)]
pub struct Out {
    pub val: Option<Val>,
    pub err: Option<String>,
    pub raw: Vec<u8>,
}

impl Out {
    pub fn bad(e: impl Into<String>) -> Out {
        Out { val: None, err: Some(e.into()), raw: Vec::new() }
    }
}

/// One poll of a PLC subscription (S7CommPlus, or cyclic data of an S7-300/400).
pub enum Push {
    /// Values that changed (index in the tag list, value) and the PLC
    /// timestamp of the notification (RFC 3339), when the PLC sends one.
    Values(Vec<(usize, Out)>, Option<String>),
    /// No notification in the wait time.
    Idle,
    /// No connection: the caller waits (not on the connection thread) and tries again.
    Down,
}

/// One poll of a PLC alarm subscription (S7CommPlus, or an S7-300/400).
pub enum AlarmPush {
    /// Alarm events (JSON objects, see `plus::alarm_json` and `alarm_json`). `true`: a
    /// snapshot of a new subscription (the active alarms, maybe none): the
    /// receiver forgets the alarms it knew.
    Alarms(Vec<J>, bool),
    /// No notification in the wait time.
    Idle,
    /// No connection: the caller waits (not on the connection thread) and tries again.
    Down,
}

/// A PLC connection. All methods run on the connection thread.
pub trait Device: Send + Sync {
    /// Reads all tags; per-tag errors in `Out`. The second value is the
    /// transport error, if any (then every tag is bad).
    fn read(&self, tags: &[String]) -> (Vec<Out>, Option<String>);
    /// Writes; per-item errors (None = ok). Err = transport failure.
    fn write(&self, items: &[(String, Val)]) -> Result<Vec<Option<String>>, String>;
    /// Parse / resolve error of a tag, None if it is valid.
    fn check_tag(&self, tag: &str) -> Option<String>;
    /// Connects when down (at once when `now`, else every `every`).
    fn tick(&self, every: Duration, now: bool);
    /// Diagnostics: "status" and the protocol's actions.
    fn call(&self, action: &str, args: &J) -> Result<J, String>;
    fn shutdown(&self);
    /// Called from the JS thread when the connection closes, before the
    /// connection thread gets the stop message: stops the connection
    /// attempts at once (also between the attempts of a running call).
    fn cancel(&self) {}
    /// PLC subscription `sub` on `tags` with a cycle time: waits up to `wait`
    /// for the next notification. The first call creates the subscription
    /// (again after a reconnect); its first result holds every value. Err =
    /// no PLC subscription (the caller reads the tags cyclically instead).
    fn push_poll(&self, _sub: &str, _tags: &[String], _cycle_ms: u32, _wait: Duration) -> Result<Push, String> {
        Err("no PLC subscriptions with this protocol".into())
    }
    /// Deletes the PLC subscription `sub` (if any).
    fn push_close(&self, _sub: &str) {}
    /// PLC alarm subscription `key`: waits up to `wait` for alarm events. The
    /// first call (again after a reconnect) creates it and, with
    /// `cfg.initial`, returns the active alarms first. `cfg.layout`: "auto",
    /// "tia" or "reference". Err = not available.
    fn alarm_poll(&self, _key: &str, _cfg: &J, _wait: Duration) -> Result<AlarmPush, String> {
        Err("no alarms with this protocol".into())
    }
    /// Deletes the PLC alarm subscription `key` (if any).
    fn alarm_close(&self, _key: &str) {}
}

/// Builds the device of an `open` call.
pub fn open(p: OpenParams, status: StatusFn, log: Option<LogFn>) -> Result<(Arc<dyn Device>, OpenResult), String> {
    match p.protocol.as_deref().unwrap_or("s7") {
        "" | "s7" => S7Dev::open(p, status, log),
        "s7plus" => crate::plus::PlusDev::open(p, status, log),
        "s7partner" => crate::partner::PartnerDev::open(p, status, log),
        x => Err(format!("unknown protocol {x:?} (s7, s7plus or s7partner)")),
    }
}

pub fn level_of(s: Option<&str>) -> s7::Level {
    match s.unwrap_or("warn") {
        "error" => s7::Level::Error,
        "info" => s7::Level::Info,
        "debug" => s7::Level::Debug,
        "trace" => s7::Level::Trace,
        _ => s7::Level::Warn,
    }
}

pub fn emit_log(log: &Option<LogFn>, conn: &str, level: &str, msg: String) {
    if let Some(f) = log {
        f.call((conn.to_string(), level.to_string(), msg), ThreadsafeFunctionCallMode::NonBlocking);
    }
}

// ---------------------------------------------------------------- classic S7

pub struct S7Dev {
    ep: Arc<Endpoint>,
    last_try: Mutex<Option<Instant>>,
    cyclic: Mutex<CyclicState>,
    alarms: Mutex<AlarmConn>,
    /// The memory services, or why they are not possible.
    memory: Result<Mutex<MemoryState>, &'static str>,
    log: Option<LogFn>,
}

/// The last copy of RAM to ROM: the memory card has a limited number of writes.
#[derive(Default)]
struct MemoryState {
    copied: Option<Instant>,
}

/// Shortest time between two copies of RAM to ROM.
const COPY_PAUSE: Duration = Duration::from_secs(60);

/// The alarms (S7-300/400) of the `s7 alarms` nodes: one more connection for
/// all of them.
#[derive(Default)]
struct AlarmConn {
    conn: Option<Alarms>,
    /// By subscription key.
    subs: HashMap<String, AlarmSub>,
    retry_at: Option<Instant>,
    /// The log has the reason why there is no connection.
    told: bool,
}

#[derive(Default)]
struct AlarmSub {
    /// It got the snapshot of this connection.
    started: bool,
    queue: VecDeque<J>,
}

impl AlarmSub {
    /// An event for a subscription that has its snapshot. After a mode change
    /// it needs a new one, which has the alarms that come later.
    fn add(&mut self, e: &AlarmEvent) {
        match e {
            AlarmEvent::Alarm(a) => self.push(|| alarm_json(a)),
            AlarmEvent::Mode(_) | AlarmEvent::Unknown(_) => self.started = false,
        }
    }

    /// The only way into the queue, so its limit is always valid.
    fn push(&mut self, event: impl FnOnce() -> J) {
        if !self.started {
            return;
        }
        if self.queue.len() >= ALARM_QUEUE {
            // nobody reads them (Node-RED is blocked): start again with the list
            self.queue.clear();
            self.started = false;
            return;
        }
        self.queue.push_back(event());
    }
}

impl AlarmConn {
    /// Gives the events to the subscriptions that have their snapshot. After
    /// a change of the operating mode all of them need a new one.
    fn share(&mut self, events: Vec<AlarmEvent>, log: impl Fn(String)) {
        for e in events {
            if let AlarmEvent::Unknown(why) = &e {
                log(format!("{why}; reading the active alarms again"));
            }
            self.subs.values_mut().for_each(|s| s.add(&e));
        }
    }

    fn lost(&mut self) {
        self.conn = None;
        self.retry_at = Some(Instant::now() + ALARM_RETRY);
        // the events that came before stay in the queues
        self.subs.values_mut().for_each(|s| s.started = false);
    }
}

/// Events that wait for one subscription.
const ALARM_QUEUE: usize = 100_000;
/// Pause before the alarm connection opens again.
const ALARM_RETRY: Duration = Duration::from_secs(2);

/// An alarm as JSON, the same names as `plus::alarm_json`.
fn alarm_json(a: &Alarm) -> J {
    let edge = |e: &Option<s7::AlarmEdge>| e.as_ref().map(|e| json!({"time": e.time.as_ref().map(fmt_rfc3339_ms), "values": e.values}));
    let state = match a.state {
        AlarmState::Coming => "coming",
        AlarmState::Going => "going",
        AlarmState::Acknowledged => "acknowledged",
    };
    let mut j = json!({"id": a.id.to_string(), "kind": a.kind.name(), "state": state, "acknowledged": a.acked});
    if a.state == AlarmState::Acknowledged {
        j["ackResult"] = json!(0);
        j["ackTime"] = json!(a.ack_time.as_ref().map(fmt_rfc3339_ms));
    } else {
        j["coming"] = json!(edge(&a.coming));
        j["going"] = json!(edge(&a.going));
    }
    j
}

/// Alarm ids from `ids`: strings of alarm messages, or numbers.
fn alarm_ids(v: Option<&J>) -> Result<Vec<AlarmId>, String> {
    let one = |x: &J| match x {
        J::String(s) => s.parse::<AlarmId>().map_err(|e| e.to_string()),
        J::Number(n) => match n.as_u64().and_then(|n| u32::try_from(n).ok()) {
            Some(ev_id) => Ok(AlarmId { ev_id, signal: 0 }),
            None => Err(format!("alarm id {n}: not a 32-bit number")),
        },
        o => Err(format!("alarm id {o}: use a \"0x…\" string")),
    };
    match v {
        Some(J::Array(a)) => a.iter().map(one).collect(),
        Some(x) => Ok(vec![one(x)?]),
        None => Ok(Vec::new()),
    }
}

/// Cyclic data (S7-300/400) of the `s7 watch` nodes in push mode: one more
/// connection for all of them.
#[derive(Default)]
struct CyclicState {
    conn: Option<Cyclic>,
    /// Number of the connection: a subscription belongs to one connection.
    generation: u64,
    /// By subscription key.
    subs: HashMap<String, CyclicSub>,
}

#[derive(Default)]
struct CyclicSub {
    /// Connection number, subscription id and start, when it runs.
    live: Option<(u64, u64, Instant)>,
    /// Item index -> tag index and tag.
    tags: Vec<(usize, Arc<s7::Tag>)>,
    /// Tags that do not parse: sent with the first values.
    pending: Vec<(usize, Out)>,
    /// The receiver knows that there is no connection.
    told: bool,
    /// Failures in a row; a subscription that ran for `CYCLIC_STABLE` ends the row.
    fails: u32,
    retry_at: Option<Instant>,
}

/// How long one cyclic data poll holds the connection thread: short, the other
/// nodes of the endpoint read and write on it.
const CYCLIC_WAIT: Duration = Duration::from_millis(10);
/// Failed attempts in a row before the tags are read cyclically for good.
const CYCLIC_TRIES: u32 = 3;
const CYCLIC_RETRY: Duration = Duration::from_secs(2);
const CYCLIC_STABLE: Duration = Duration::from_secs(30);

impl S7Dev {
    fn open(p: OpenParams, status: StatusFn, log: Option<LogFn>) -> Result<(Arc<dyn Device>, OpenResult), String> {
        let cfg = EndpointConfig {
            host: p.host.clone(),
            port: p.port.unwrap_or(102) as u16,
            cpu: p.cpu.clone().unwrap_or_default(),
            rack: p.rack.map(|x| x as u8),
            slot: p.slot.map(|x| x as u8),
            link: p.link.map(|x| x as u8),
            local_tsap: p.local_tsap.clone().unwrap_or_default(),
            remote_tsap: p.remote_tsap.clone().unwrap_or_default(),
            pdu: p.pdu.unwrap_or(0) as u16,
            timeout: Duration::from_millis(p.timeout_ms.unwrap_or(0) as u64),
            attempts: p.attempts.unwrap_or(0) as usize,
            gap: p.gap.map(|g| g as i64),
            little_endian: p.little_endian.unwrap_or(false),
            local_addr: p.local_addr.clone().unwrap_or_default(),
            password: p.password.as_deref().unwrap_or_default().into(),
        };
        let lg = match &log {
            Some(f) => {
                let (f, id) = (f.clone(), p.conn.clone());
                s7::Log::from_fn(level_of(p.log_level.as_deref()), move |lvl, msg, kv| {
                    let mut m = msg.to_string();
                    for (k, v) in kv {
                        m.push_str(&format!(" {k}={v}"));
                    }
                    f.call((id.clone(), lvl.as_str().to_string(), m), ThreadsafeFunctionCallMode::NonBlocking);
                })
            }
            None => s7::Log::discard(),
        };
        let (ep, info) = Endpoint::open(&p.conn, &cfg, &lg).map_err(|e| e.to_string())?;
        ep.set_on_status(Some(Arc::new(move |_id: &str, st: State, det: &str| {
            status.send(st.as_str(), det);
        })));
        let res = OpenResult {
            protocol: "s7".into(),
            addr: info.addr,
            rack: Some(info.rack as u32),
            slot: Some(info.slot as u32),
            link: Some(info.link as u32),
        };
        let memory = match (p.memory_functions.unwrap_or(false), cfg.cpu.as_str()) {
            (false, _) => Err("the memory functions are off in the endpoint"),
            (true, "300" | "400") => Ok(Mutex::default()),
            (true, _) => Err("only for an S7-300/400 (CPU of the endpoint)"),
        };
        let dev = S7Dev { ep: Arc::new(ep), last_try: Mutex::new(None), cyclic: Mutex::default(), alarms: Mutex::default(), memory, log };
        Ok((Arc::new(dev), res))
    }

    fn run<T>(&self, f: impl FnMut(&mut s7::Conn) -> s7::Result<T>) -> Result<T, String> {
        let r = self.ep.client.run(f);
        self.ep.publish_state();
        r.map_err(|e| e.to_string())
    }

    /// Reads the tags once: what a push subscription sends when it has no
    /// cyclic data (the values, or the connection error for each tag). It also
    /// shows if the request connection works.
    fn read_all(&self, sub: &mut CyclicSub, tags: &[String]) -> Push {
        let (out, _) = self.read(tags);
        // not from the read error: a list without a valid tag sends no request
        sub.told = self.ep.client.status().0 != State::Connected;
        Push::Values(out.into_iter().enumerate().collect(), None)
    }

    /// The memory services. Not repeated after they were sent.
    fn memory_service(&self, action: &str) -> Result<J, String> {
        let st = self.memory.as_ref().map_err(|e| format!("{action}: {e}"))?;
        let mut st = st.lock().unwrap();
        if action == "compress" {
            self.run_once(|cn| cn.compress())?;
        } else {
            if let Some(left) = st.copied.and_then(|t| COPY_PAUSE.checked_sub(t.elapsed())) {
                return Err(format!("{action}: wait {} s more: the memory card has a limited number of writes", left.as_secs() + 1));
            }
            let mut sent = false;
            let r = self.ep.client.run_once(|cn| {
                let n = cn.requests_sent();
                let r = cn.copy_ram_to_rom();
                sent |= cn.requests_sent() != n;
                r
            });
            self.ep.publish_state();
            // no pause when the CPU did not get it, or refused it: nothing was written
            if sent && !r.as_ref().is_err_and(|e| e.is_device_error()) {
                st.copied = Some(Instant::now());
            }
            r.map_err(|e| e.to_string())?;
        }
        Ok(json!({"done": true}))
    }

    /// Acknowledges alarms on the alarm connection, or on a new one when no
    /// `s7 alarms` node has it. Not repeated after an error.
    fn acknowledge(&self, st: &mut AlarmConn, ids: &[AlarmId]) -> Result<Vec<u8>, String> {
        let Some(c) = st.conn.as_mut() else {
            return Alarms::open(&self.ep.client).and_then(|mut c| c.acknowledge(ids)).map_err(|e| e.to_string());
        };
        let r = c.acknowledge(ids);
        let events = c.take();
        st.share(events, |m| emit_log(&self.log, &self.ep.id, "warn", m));
        if r.as_ref().is_err_and(|e| e.retryable()) {
            st.lost();
        }
        r.map_err(|e| e.to_string())
    }

    /// `run` for a request that changes the PLC: not repeated after it was sent.
    fn run_once<T>(&self, f: impl FnMut(&mut s7::Conn) -> s7::Result<T>) -> Result<T, String> {
        let r = self.ep.client.run_once(f);
        self.ep.publish_state();
        r.map_err(|e| e.to_string())
    }
}

fn arg_u64(a: &J, k: &str) -> Option<u64> {
    match a.get(k)? {
        J::Number(n) => n.as_u64(),
        J::String(s) => {
            let s = s.trim();
            match s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
                Some(h) => u64::from_str_radix(h, 16).ok(),
                None => s.parse().ok(),
            }
        }
        _ => None,
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

impl Device for S7Dev {
    fn read(&self, tags: &[String]) -> (Vec<Out>, Option<String>) {
        let (outs, err) = self.ep.read_with(
            tags,
            |_| Out::default(),
            |o, r| match r {
                Ok((v, raw)) => {
                    o.val = Some(v);
                    o.raw = raw;
                }
                Err(e) => o.err = Some(e),
            },
        );
        (outs, err.map(|e| e.to_string()))
    }

    fn write(&self, items: &[(String, Val)]) -> Result<Vec<Option<String>>, String> {
        self.ep.write_values(items).map_err(|e| e.to_string())
    }

    fn push_poll(&self, key: &str, tags: &[String], cycle_ms: u32, wait: Duration) -> Result<Push, String> {
        let mut guard = self.cyclic.lock().unwrap();
        let st = &mut *guard;
        let sub = st.subs.entry(key.to_string()).or_default();
        let connected = self.ep.client.status().0 == State::Connected;
        let failed = if let Some((g, id, since)) = sub.live {
            let r = match st.conn.as_mut().filter(|_| g == st.generation) {
                Some(c) => c.next(id, wait.min(CYCLIC_WAIT)),
                None => Err(s7::Error::Io("the connection for cyclic data is closed".into())),
            };
            match r {
                Ok(None) if sub.pending.is_empty() => return Ok(Push::Idle),
                Ok(ch) => {
                    let mut out = std::mem::take(&mut sub.pending);
                    for (k, v) in ch.unwrap_or_default() {
                        let (i, t) = &sub.tags[k];
                        out.push((
                            *i,
                            match v.and_then(|raw| t.json_value(&raw).map(|val| (val, raw))) {
                                Ok((val, raw)) => Out { val: Some(val), err: None, raw },
                                Err(e) => Out::bad(e.to_string()),
                            },
                        ));
                    }
                    out.sort_by_key(|(i, _)| *i);
                    return Ok(Push::Values(out, None));
                }
                Err(e) => {
                    sub.live = None;
                    if since.elapsed() >= CYCLIC_STABLE {
                        sub.fails = 0;
                    }
                    if g == st.generation {
                        st.conn = None;
                    }
                    e.context("cyclic data lost")
                }
            }
        } else if !connected {
            if sub.told {
                return Ok(Push::Down); // `tick` connects again
            }
            return Ok(self.read_all(sub, tags));
        } else if sub.retry_at.is_some_and(|t| Instant::now() < t) {
            return Ok(Push::Down);
        } else {
            let r = (|| {
                if st.conn.is_none() {
                    st.conn = Some(Cyclic::open(&self.ep.client)?);
                    st.generation += 1;
                }
                let c = st.conn.as_mut().expect("cyclic connection");
                self.ep.subscribe_cyclic(c, tags, Duration::from_millis(cycle_ms as u64))
            })();
            match r {
                Ok((id, t, bad)) => {
                    sub.live = Some((st.generation, id, Instant::now()));
                    sub.tags = t;
                    sub.pending = bad.into_iter().map(|(i, e)| (i, Out::bad(e))).collect();
                    sub.told = false;
                    drop(guard);
                    return self.push_poll(key, tags, cycle_ms, Duration::ZERO);
                }
                Err(e) => {
                    if e.retryable() {
                        st.conn = None;
                    }
                    e
                }
            }
        };
        // A subscription that failed: again after a pause, a few times. A
        // connection that dies soon after each start also counts.
        sub.fails += 1;
        if failed.retryable() && sub.fails < CYCLIC_TRIES {
            emit_log(&self.log, &self.ep.id, "warn", format!("{failed}; subscribing again"));
            sub.retry_at = Some(Instant::now() + CYCLIC_RETRY);
            return Ok(self.read_all(sub, tags));
        }
        st.subs.remove(key);
        if st.conn.as_ref().is_some_and(|c| c.is_empty()) {
            st.conn = None;
        }
        emit_log(&self.log, &self.ep.id, "warn", format!("PLC subscription refused ({failed}); the tags are read cyclically"));
        Err(failed.to_string())
    }

    fn push_close(&self, key: &str) {
        let mut st = self.cyclic.lock().unwrap();
        let Some(sub) = st.subs.remove(key) else { return };
        let generation = st.generation;
        if let (Some((g, id, _)), Some(c)) = (sub.live, st.conn.as_mut()) {
            // the last subscription: closing the connection ends its jobs
            if g == generation && (c.len() <= 1 || c.unsubscribe(id).is_err()) {
                st.conn = None;
            }
        }
    }

    fn alarm_poll(&self, key: &str, cfg: &J, wait: Duration) -> Result<AlarmPush, String> {
        let mut guard = self.alarms.lock().unwrap();
        let st = &mut *guard;
        let sub = st.subs.entry(key.to_string()).or_default();
        // first the events that came before a mode change or a lost connection
        if !sub.queue.is_empty() {
            return Ok(AlarmPush::Alarms(sub.queue.drain(..).collect(), false));
        }
        if st.conn.is_none() {
            if self.ep.client.status().0 != State::Connected || st.retry_at.is_some_and(|t| Instant::now() < t) {
                return Ok(AlarmPush::Down);
            }
            match Alarms::open(&self.ep.client) {
                Ok(c) => {
                    st.conn = Some(c);
                    st.told = false;
                }
                Err(e) => {
                    if !st.told {
                        emit_log(&self.log, &self.ep.id, "warn", format!("alarm subscription refused: {e}"));
                    }
                    st.told = true;
                    st.lost();
                    return if e.retryable() { Ok(AlarmPush::Down) } else { Err(e.to_string()) };
                }
            }
        }
        let conn = st.conn.as_mut().expect("alarm connection");
        let r = if st.subs[key].started {
            conn.next(wait.min(CYCLIC_WAIT)).map(|ev| (ev, None))
        } else {
            // the other subscriptions get all events, this one only those after the list
            conn.active().map(|l| (conn.take(), Some(l)))
        };
        let (events, list) = match r {
            Ok(x) => x,
            Err(e) => {
                let events = conn.take();
                st.share(events, |_| {});
                emit_log(&self.log, &self.ep.id, "warn", format!("alarms lost: {e}; subscribing again"));
                st.lost();
                return Ok(AlarmPush::Down);
            }
        };
        st.share(events, |m| emit_log(&self.log, &self.ep.id, "warn", m));
        let sub = st.subs.get_mut(key).expect("alarm subscription");
        if let Some((list, later)) = list {
            sub.started = true;
            later.iter().for_each(|e| sub.add(e));
            let initial = cfg.get("initial").and_then(|v| v.as_bool()).unwrap_or(true);
            let l = list.iter().filter(|_| initial).map(|a| {
                let mut j = alarm_json(a);
                j["initial"] = J::Bool(true);
                j
            });
            return Ok(AlarmPush::Alarms(l.collect(), true));
        }
        Ok(if sub.queue.is_empty() { AlarmPush::Idle } else { AlarmPush::Alarms(sub.queue.drain(..).collect(), false) })
    }

    fn alarm_close(&self, key: &str) {
        let mut st = self.alarms.lock().unwrap();
        st.subs.remove(key);
        if st.subs.is_empty() {
            *st = AlarmConn::default(); // closing the connection ends the message service
        }
    }

    fn check_tag(&self, tag: &str) -> Option<String> {
        self.ep.tag(tag).err().map(|e| e.to_string())
    }

    fn tick(&self, every: Duration, now: bool) {
        let (st, _) = self.ep.client.status();
        if st == State::Connected {
            return;
        }
        let mut last = self.last_try.lock().unwrap();
        if now || last.is_none_or(|t| t.elapsed() >= every) {
            *last = Some(Instant::now());
            drop(last);
            let _ = self.ep.client.run(|_| Ok(()));
            self.ep.publish_state();
        }
    }

    /// Actions: status, identify, cpuState, szl {id, index}, szlList, clock,
    /// setClock {time?}, syncClock {thresholdMs}, diagnostics, diagBuffer {count}, blocks, listBlocks {type},
    /// blockInfo {type, number}, alarms, acknowledge {ids, all}, compress, copyRamToRom (when the
    /// endpoint allows them). STOP/START and block upload are not exposed.
    fn call(&self, action: &str, a: &J) -> Result<J, String> {
        Ok(match action {
            "status" => {
                let s = self.ep.status();
                json!({
                    "conn": s.conn, "protocol": "s7", "addr": s.addr, "state": s.state.as_str(), "detail": s.detail,
                    "pdu": s.pdu, "reconnects": s.reconnects, "requests": s.requests, "errors": s.errors,
                    "p50ms": s.p50_ms, "p95ms": s.p95_ms, "p99ms": s.p99_ms, "rate1m": s.rate_1m,
                })
            }
            "identify" => {
                let order = self.run(|cn| cn.module_identification())?;
                let comps = self.run(|cn| cn.component_info()).unwrap_or_default();
                let (state, code) = self.run(|cn| cn.cpu_state())?;
                json!({
                    "modules": order.iter().map(|o| json!({"index": o.index, "orderNo": o.order_no, "version": o.version})).collect::<Vec<_>>(),
                    "components": comps.iter().map(|(k, v)| json!({"index": k, "name": s7::component_name(*k), "value": v})).collect::<Vec<_>>(),
                    "cpuState": state, "cpuStateCode": code,
                })
            }
            "cpuState" => {
                let (state, code) = self.run(|cn| cn.cpu_state())?;
                json!({"state": state, "code": code})
            }
            "szl" => {
                let id = arg_u64(a, "id").ok_or("szl: id is required")? as u16;
                let index = arg_u64(a, "index").unwrap_or(0) as u16;
                let (len, data) = self.run(|cn| cn.read_szl(id, index))?;
                json!({"id": id, "index": index, "name": szl_name(id), "recordLength": len, "data": hex(&data)})
            }
            "diagnostics" => {
                let (state, _) = self.run(|cn| cn.cpu_state())?;
                let leds = self.run(|cn| cn.leds())?;
                let cycle = self.run(|cn| cn.cycle_time())?;
                let prot = self.run(|cn| cn.protection())?;
                let mem = self.run(|cn| cn.memory())?;
                json!({
                    "state": state,
                    "leds": leds.map(|l| l.into_iter().map(|x| (x.name, json!(x.state.name()))).collect::<serde_json::Map<_, _>>()),
                    "cycleTime": cycle.map(|c| json!({"lastMs": c.last, "minMs": c.min, "maxMs": c.max})),
                    "protection": prot.map(|p| json!({"level": p.level, "configuredLevel": p.configured, "modeSelector": p.selector_name()})),
                    "memory": mem.map(|l| l.iter()
                        .map(|m| json!({"name": m.name, "size": m.size, "used": m.used, "largestFree": m.largest_free}))
                        .collect::<Vec<_>>()),
                })
            }
            "diagBuffer" => {
                let n = match a.get("count") {
                    None | Some(J::Null) => 10,
                    Some(_) => arg_u64(a, "count").filter(|n| (1..=500).contains(n)).ok_or("diagBuffer: count must be 1 to 500")?,
                };
                let l = self.run(|cn| cn.diag_buffer(n as u16))?;
                J::Array(l.iter().map(diag_json).collect())
            }
            "szlList" => {
                let ids = self.run(|cn| cn.szl_ids())?;
                J::Array(ids.iter().map(|i| json!({"id": format!("0x{i:04X}"), "name": szl_name(*i)})).collect())
            }
            "clock" => {
                let t = self.run(|cn| cn.read_clock(Zone::Local))?;
                json!({"time": fmt_rfc3339_ms(&t)})
            }
            "setClock" => {
                let t = match a.get("time").and_then(|v| v.as_str()) {
                    Some(s) => parse_clock_arg(s)?,
                    None => Zone::Utc.now(),
                };
                self.run_once(|cn| cn.set_clock(&t, Zone::Local))?;
                json!({"time": fmt_rfc3339_ms(&t)})
            }
            "syncClock" => {
                let th = SignedDuration::from_millis(arg_u64(a, "thresholdMs").unwrap_or(0) as i64);
                // the read is retried; only the set is not repeated after it was sent
                let (plc, now) = self.run(|cn| {
                    let now = Zone::Utc.now();
                    Ok((cn.read_clock(Zone::Local)?, now))
                })?;
                let off = plc.since(&now);
                let synced = !(th.is_positive() && off < th && off > -th);
                if synced {
                    self.run_once(|cn| cn.set_clock(&Zone::Utc.now(), Zone::Local))?;
                }
                json!({"offsetMs": off.as_millis() as i64, "synced": synced})
            }
            "blocks" => {
                let c = self.run(|cn| cn.block_counts())?;
                J::Array(c.iter().map(|b| json!({"type": b.typ.name().unwrap_or("?"), "count": b.count})).collect())
            }
            "listBlocks" => {
                let t = parse_block_type(a.get("type").and_then(|v| v.as_str()).unwrap_or("DB")).map_err(|e| e.to_string())?;
                let l = self.run(|cn| cn.list_blocks(t))?;
                J::Array(
                    l.iter()
                        .map(|b| json!({"number": b.number, "flags": b.flags, "language": s7::language_name(b.language)}))
                        .collect(),
                )
            }
            "blockInfo" => {
                let t = parse_block_type(a.get("type").and_then(|v| v.as_str()).unwrap_or("DB")).map_err(|e| e.to_string())?;
                let n = arg_u64(a, "number").ok_or("blockInfo: number is required")? as u16;
                let b = self.run(|cn| cn.get_block_info(t, n))?;
                json!({
                    "type": b.typ.name(), "number": b.number, "language": s7::language_name(b.language),
                    "flags": b.flags, "loadSize": b.load_size, "localData": b.local_data, "mc7Size": b.mc7_size,
                    "author": b.author, "family": b.family, "name": b.name, "version": b.version_string(),
                    "checksum": b.checksum, "codeDate": fmt_rfc3339_offset(&b.code_date), "interfaceDate": fmt_rfc3339_offset(&b.interface_date),
                })
            }
            "alarms" => {
                let l = self.run(|cn| cn.active_alarms())?;
                J::Array(l.iter().map(alarm_json).collect())
            }
            "acknowledge" => {
                let mut ids = alarm_ids(a.get("ids"))?;
                if a.get("all").and_then(|v| v.as_bool()).unwrap_or(false) {
                    let l = self.run(|cn| cn.active_alarms())?;
                    ids.extend(l.iter().filter(|x| !x.acked).map(|x| x.id));
                }
                ids.sort_unstable();
                ids.dedup();
                let mut guard = self.alarms.lock().unwrap();
                let codes = if ids.is_empty() { Vec::new() } else { self.acknowledge(&mut guard, &ids)? };
                // the CPU sends a message for each acknowledged alarm, not for a refused one
                let failed: Vec<J> = ids
                    .iter()
                    .zip(&codes)
                    .filter(|(_, c)| **c != 0xFF)
                    .map(|(i, c)| json!({"id": i.to_string(), "state": "ackFailed", "ackResult": c}))
                    .collect();
                for s in guard.subs.values_mut() {
                    failed.iter().for_each(|f| s.push(|| f.clone()));
                }
                json!({"sent": ids.iter().map(|i| i.to_string()).collect::<Vec<_>>(), "failed": failed})
            }
            "compress" | "copyRamToRom" => self.memory_service(action)?,
            x => {
                return Err(format!(
                    "unknown action {x:?} for s7 (status, identify, cpuState, szl, szlList, clock, setClock, syncClock, diagnostics, diagBuffer, blocks, listBlocks, blockInfo, alarms, acknowledge, compress, copyRamToRom)"
                ))
            }
        })
    }

    fn cancel(&self) {
        self.ep.client.cancel();
    }

    fn shutdown(&self) {
        *self.cyclic.lock().unwrap() = CyclicState::default();
        *self.alarms.lock().unwrap() = AlarmConn::default();
        self.ep.close();
    }
}

/// One entry of the diagnostic buffer.
fn diag_json(e: &s7::DiagEvent) -> J {
    let ob = e.priority != 0xFF;
    json!({
        "time": e.time.map(|t| fmt_rfc3339_offset(&t)), "id": format!("0x{:04X}", e.id), "class": e.class(), "text": e.text(),
        "ob": ob.then_some(e.ob), "priority": ob.then_some(e.priority), "data": hex(&e.data),
    })
}

/// The `time` argument of setClock: RFC 3339, also with a space or lower-case letters
/// ("2026-11-03 21:30:15z").
fn parse_clock_arg(s: &str) -> Result<Time, String> {
    parse_rfc3339_strict(s).ok_or_else(|| format!("time: {s:?} is not an RFC 3339 time (for example 2026-11-03T21:30:15+01:00)"))
}

/// UTC time as RFC 3339 with nanoseconds.
pub fn rfc3339_now() -> String {
    let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    s7plus::DateTime::from_unix_nanos(d.as_nanos() as i64).rfc3339_nano()
}

#[cfg(test)]
mod tests {
    use super::*;

    // review of #55: every event counts for the limit, also a refused acknowledgement
    #[test]
    fn alarm_queue_limit() {
        let mut s = AlarmSub::default();
        s.push(|| J::Null);
        assert!(s.queue.is_empty()); // no list yet
        s.started = true;
        (0..ALARM_QUEUE).for_each(|_| s.push(|| J::Null));
        assert_eq!((s.queue.len(), s.started), (ALARM_QUEUE, true));
        s.push(|| J::Null);
        assert_eq!((s.queue.len(), s.started), (0, false));
    }
}
