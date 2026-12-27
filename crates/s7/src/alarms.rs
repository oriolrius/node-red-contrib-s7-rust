//! Alarms of an S7-300/400 (Userdata group 4): the message service, the list
//! of the active alarms and the acknowledgement. An S7-1200/1500 answers
//! 0x8104 (its alarms need S7CommPlus).
//!
//! An `Alarms` has its own connection: the CPU sends an alarm at any time, and
//! the request connection (`Client`) expects only answers. The list
//! (`Conn::active_alarms`) is also a normal request; the acknowledgement needs
//! the connection of the message service.
//!
//! Frames (checked with a CPU 319-3 and a CPU 414-3 in S7-PLCSIM V5.4. The
//! simulated S7-400 answers 0x0A to each acknowledgement of ALARM, ALARM_8 and
//! ALARM_8P: this one is not checked):
//! - message service: sub 02, payload <events> 00 <8-byte name> <type> 00;
//!   events bit 7 = alarms, bit 0 = operating mode; type 09 = ALARM_S family,
//!   05 = ALARM_8 family.
//! - alarm: param type 0 (`04` in param[5]), payload <time, 8 bytes BCD>
//!   <function> <count>, per alarm 12 <len> 16 <values> <id BE> <signals>
//!   <state> <ack going> <ack coming> + the values as ReadVar data items.
//! - acknowledgement of any client: sub 0C, <time> <function> <count>, per
//!   alarm 12 08 19 00 <id BE> <going> <coming>. An id that the CPU refused is
//!   there too, but without the bytes 19 00.
//! - operating mode: param 01 00 10 10 00 00 <mode> 00, no data. A restart
//!   deletes the alarms without a message for each one.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use crate::client::Client;
use crate::error::{io, local, Error, Result};
use crate::textfmt::Zone;
use crate::time::Time;
use crate::types::dt_time;
use crate::userdata::{parse_userdata, userdata_next, userdata_req, GROUP_CPU, UD_TS_OCTET};
use crate::wire::{parse_read_data, parse_reply, Conn, OwnedReply};

const SUB_SZL: u8 = 0x01;
const SUB_MSG_SERVICE: u8 = 0x02;
const SUB_ALARM: u8 = 0x04;
const SUB_ALARM8: u8 = 0x05;
const SUB_NOTIFY: u8 = 0x06;
const SUB_ACK: u8 = 0x0B;
const SUB_ACK_IND: u8 = 0x0C;
const SUB_ALARM_SQ: u8 = 0x11;
const SUB_ALARM_S: u8 = 0x12;
const SUB_QUERY: u8 = 0x13;
const SUB_NOTIFY8: u8 = 0x16;

const SYNTAX_ALARM: u8 = 0x16;
const SYNTAX_ACK: u8 = 0x19;
const SYNTAX_NOTIFY: u8 = 0x1C;

const EVENTS: u8 = 0x81; // alarms and operating mode
const NAME: &[u8; 8] = b"s7rsnode";

/// Events that nobody read: more are an error.
const MAX_QUEUE: usize = 100_000;
/// One `next` stops at so many events: the rest stays in the socket.
const HIGH_WATER: usize = 5_000;
/// Messages that one `next` reads.
const MAX_FRAMES: usize = 200;
/// Without a message for this time, a small request checks the connection.
const KEEPALIVE: Duration = Duration::from_secs(10);
/// Bounds a long alarm list (a CPU that never sets "last data unit").
const MAX_FOLLOW_UPS: usize = 256;

/// The SFC/SFB family of an alarm.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlarmKind {
    /// ALARM_S, ALARM_SQ, ALARM_D, ALARM_DQ (one signal).
    S,
    /// ALARM, ALARM_8, ALARM_8P (S7-400, up to 8 signals).
    Eight,
    /// NOTIFY, NOTIFY_8P (S7-400, no acknowledgement).
    Notify,
}

impl AlarmKind {
    pub fn name(self) -> &'static str {
        match self {
            AlarmKind::S => "ALARM_S",
            AlarmKind::Eight => "ALARM_8",
            AlarmKind::Notify => "NOTIFY",
        }
    }
}

/// An alarm of the CPU: the message number, and the signal (1–8) for the
/// ALARM_8 family. Text form "0x60000001" or "0x00000005/3".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct AlarmId {
    pub ev_id: u32,
    /// 0: an alarm of the ALARM_S family
    pub signal: u8,
}

impl std::fmt::Display for AlarmId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "0x{:08x}", self.ev_id)?;
        if self.signal > 0 {
            write!(f, "/{}", self.signal)?;
        }
        Ok(())
    }
}

impl std::str::FromStr for AlarmId {
    type Err = Error;
    fn from_str(s: &str) -> Result<AlarmId> {
        let t = s.trim();
        let (id, sig) = match t.split_once('/') {
            Some((a, b)) => (a, b.parse::<u8>().ok().filter(|n| (1..=8).contains(n))),
            None => (t, Some(0)),
        };
        let hex = id.strip_prefix("0x").or_else(|| id.strip_prefix("0X")).unwrap_or(id);
        match (u32::from_str_radix(hex, 16), sig) {
            (Ok(ev_id), Some(signal)) if !hex.starts_with('+') => Ok(AlarmId { ev_id, signal }),
            _ => Err(local(format!("alarm id {s:?}: use the id of the alarm message (\"0x…\")"))),
        }
    }
}

impl AlarmId {
    /// The bits of the signals in a state byte.
    fn bits(self) -> u8 {
        1 << (self.signal.max(1) - 1)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlarmState {
    Coming,
    Going,
    /// A client (this one or another) acknowledged the alarm.
    Acknowledged,
}

/// Time and associated values of a coming or going event.
#[derive(Debug, Clone, PartialEq)]
pub struct AlarmEdge {
    /// CPU time (the CPU has no time zone: local time of this computer).
    pub time: Option<Time>,
    /// The associated values as PLC bytes.
    pub values: Vec<Vec<u8>>,
}

/// One alarm event, or one alarm of the list.
#[derive(Debug, Clone, PartialEq)]
pub struct Alarm {
    pub id: AlarmId,
    pub kind: AlarmKind,
    pub state: AlarmState,
    /// False: the alarm waits for acknowledgement. Always true for a block
    /// without acknowledgement (ALARM_S, ALARM_D, NOTIFY).
    pub acked: bool,
    pub coming: Option<AlarmEdge>,
    pub going: Option<AlarmEdge>,
    /// Time of an acknowledgement event.
    pub ack_time: Option<Time>,
}

/// What `Alarms::next` returns.
#[derive(Debug, Clone, PartialEq)]
pub enum AlarmEvent {
    Alarm(Alarm),
    /// The CPU changed its operating mode (0 STOP, 1 start, 2 RUN…): the list
    /// of the active alarms is not valid any more, read it again.
    Mode(u8),
    /// A message that this version cannot read: read the list again.
    Unknown(String),
}

fn time(b: &[u8]) -> Option<Time> {
    b.iter().any(|&x| x != 0).then(|| dt_time(b, Zone::Local))
}

fn short() -> Error {
    io("alarm message: too short")
}

/// The signals of a state byte: 0 for the ALARM_S family, else 1–8.
fn signals(kind: AlarmKind, mask: u8) -> impl Iterator<Item = u8> {
    let (from, to) = if kind == AlarmKind::S { (0, 0) } else { (1, 8) };
    (from..=to).filter(move |&s| s == 0 || mask & (1 << (s - 1)) != 0)
}

/// Length of `n` associated values (ReadVar data items) at the start of `d`.
fn values_len(d: &[u8], n: usize) -> Result<usize> {
    let mut p = 0;
    for i in 0..n {
        let h = d.get(p..p + 4).ok_or_else(short)?;
        let ln = u16::from_be_bytes([h[2], h[3]]) as usize;
        let k = if h[0] != 0xFF {
            0
        } else if matches!(h[1], 0x03..=0x05) {
            ln.div_ceil(8)
        } else {
            ln
        };
        p += 4 + k;
        if i + 1 < n {
            p += k % 2;
        }
        if p > d.len() {
            return Err(short());
        }
    }
    Ok(p)
}

fn values(d: &[u8], n: usize) -> Result<(Vec<Vec<u8>>, usize)> {
    let len = values_len(d, n)?;
    let mut out = Vec::with_capacity(n);
    parse_read_data(&d[..len], n, |_, r| out.push(r.map(<[u8]>::to_vec).unwrap_or_default()))?;
    Ok((out, len))
}

/// One alarm of a notification: the state of all its signals.
#[derive(Debug, Clone, PartialEq)]
struct Indication {
    ev_id: u32,
    on: u8,
    ack_going: u8,
    ack_coming: u8,
    values: Vec<Vec<u8>>,
}

/// The alarms of an alarm notification, or (`ack`) of an acknowledgement:
/// <time> <function> <count> <alarms>.
fn parse_indication(p: &[u8], ack: bool) -> Result<(Option<Time>, Vec<Indication>)> {
    let t = time(p.get(..8).ok_or_else(short)?);
    let n = *p.get(9).ok_or_else(short)?;
    let mut d = &p[10..];
    let mut out = Vec::new();
    for _ in 0..n {
        let h = d.get(..8).ok_or_else(short)?;
        if h[0] != 0x12 {
            return Err(io(format!("alarm message: unknown item 0x{:02x}", h[0])));
        }
        if ack && h[2..4] != [SYNTAX_ACK, 0x00] {
            d = &d[8..]; // refused: 12 08 <id BE> <going> <coming>
            continue;
        }
        let ev_id = u32::from_be_bytes([h[4], h[5], h[6], h[7]]);
        let nval = h[3] as usize;
        let (state, fixed) = match h[2] {
            SYNTAX_ACK => (d.get(8..10).map(|s| (0, s[0], s[1])), 10),
            SYNTAX_ALARM => (d.get(8..12).map(|s| (s[0], s[2], s[3])), 12),
            // + event going, event coming, last changed, reserved
            SYNTAX_NOTIFY => (d.get(8..16).map(|s| (s[0], s[2], s[3])), 16),
            x => return Err(io(format!("alarm message: unknown syntax 0x{x:02x}"))),
        };
        let (on, ack_going, ack_coming) = state.ok_or_else(short)?;
        d = &d[fixed..];
        let (values, len) = if h[2] == SYNTAX_ACK { (Vec::new(), 0) } else { values(d, nval)? };
        // a fill byte follows an odd value when there is one more alarm
        d = &d[(len + len % 2).min(d.len())..];
        out.push(Indication { ev_id, on, ack_going, ack_coming, values });
    }
    Ok((t, out))
}

/// The list of the active alarms, all data units joined: 00 01 <ret> <ts>
/// <len BE>, then per alarm <len> 00 00 <type> <id BE> 00 <signals> <ack
/// going> <ack coming>, for the ALARM_S family + <time coming> <value>
/// <time going> <value>. `len` counts from the second byte after it.
/// `kind` is the family of the request: another type is an error (its signals
/// would become acknowledgements of alarms that do not exist).
fn parse_list(p: &[u8], kind: AlarmKind) -> Result<Vec<Row>> {
    let h = p.get(..6).ok_or_else(short)?;
    match h[2] {
        0xFF => {}
        0x0A => return Ok(Vec::new()), // no alarms
        x => return Err(Error::Item(x)),
    }
    let len = u16::from_be_bytes([h[4], h[5]]) as usize;
    let mut d = &p[6..];
    // 0xFFFF: a longer list, it ends with a zero
    if len != 0xFFFF {
        d = d.get(..len).ok_or_else(short)?;
    }
    let mut out = Vec::new();
    while let Some(&n) = d.first().filter(|&&n| n > 0) {
        let n = n as usize + 2;
        if n > d.len() + 1 {
            return Err(short()); // only the fill byte of the last alarm can be missing
        }
        let a = &d[..n.min(d.len())];
        d = &d[a.len()..];
        let h = a.get(..12).ok_or_else(short)?;
        if h[3] != list_type(kind) {
            return Err(io(format!("alarm list: unexpected type 0x{:02x}", h[3])));
        }
        let ev_id = u32::from_be_bytes([h[4], h[5], h[6], h[7]]);
        let known = Known { kind, on: h[9], ack_going: h[10], ack_coming: h[11] };
        let (mut coming, mut going) = (None, None);
        if kind == AlarmKind::S {
            let mut rest = &a[12..];
            for edge in [&mut coming, &mut going] {
                let t = time(rest.get(..8).ok_or_else(short)?);
                let (v, k) = values(&rest[8..], 1)?;
                rest = &rest[8 + k..];
                *edge = t.map(|t| AlarmEdge { time: Some(t), values: v });
            }
        }
        out.push(Row { ev_id, known, coming, going });
    }
    Ok(out)
}

/// One entry of the alarm list.
#[derive(Debug, Clone, PartialEq)]
struct Row {
    ev_id: u32,
    known: Known,
    coming: Option<AlarmEdge>,
    going: Option<AlarmEdge>,
}

/// The active alarms of the list, one per signal.
fn active_of(rows: &[Row]) -> Vec<Alarm> {
    let mut out = Vec::new();
    for r in rows {
        let k = r.known;
        let acked = k.ack_going & k.ack_coming;
        for signal in signals(k.kind, 0xFF) {
            let id = AlarmId { ev_id: r.ev_id, signal };
            let b = id.bits();
            // the CPU can keep alarms that went and are acknowledged: not active
            if (k.on | !acked) & b == 0 {
                continue;
            }
            out.push(Alarm {
                id,
                kind: k.kind,
                state: if k.on & b != 0 { AlarmState::Coming } else { AlarmState::Going },
                acked: acked & b != 0,
                coming: r.coming.clone(),
                going: r.going.clone(),
                ack_time: None,
            });
        }
    }
    out
}

/// The type of a family in the list request and in the list.
fn list_type(kind: AlarmKind) -> u8 {
    if kind == AlarmKind::S {
        0x04
    } else {
        0x02
    }
}

fn query_payload(kind: AlarmKind) -> [u8; 12] {
    [0x00, 0x01, 0x12, 0x08, 0x1A, 0x00, 0x01, 0x34, 0x00, 0x00, 0x00, list_type(kind)]
}

/// Parser entry for the fuzz crate.
#[cfg(feature = "fuzzing")]
pub(crate) fn fuzz(b: &[u8]) {
    let _ = parse_indication(b, false);
    let _ = parse_indication(b, true);
    for kind in [AlarmKind::S, AlarmKind::Eight] {
        let _ = parse_list(b, kind).map(|l| active_of(&l));
    }
}

impl Conn {
    /// The active alarms, and the alarms that went but wait for
    /// acknowledgement.
    pub fn active_alarms(&mut self) -> Result<Vec<Alarm>> {
        let mut rows = parse_list(&self.userdata(GROUP_CPU, SUB_QUERY, Some(&query_payload(AlarmKind::S)))?.concat(), AlarmKind::S)?;
        match self.userdata(GROUP_CPU, SUB_QUERY, Some(&query_payload(AlarmKind::Eight))) {
            Ok(p) => rows.extend(parse_list(&p.concat(), AlarmKind::Eight)?),
            Err(e) if e.is_device_error() => {} // a CPU without ALARM_8
            Err(e) => return Err(e),
        }
        Ok(active_of(&rows))
    }
}

/// What the subscription knows of an alarm: signals on, acknowledged going
/// and coming events.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Known {
    kind: AlarmKind,
    on: u8,
    ack_going: u8,
    ack_coming: u8,
}

/// A connection that receives the alarms of the CPU.
pub struct Alarms {
    conn: Conn,
    known: HashMap<u32, Known>,
    queue: VecDeque<AlarmEvent>,
    last_rx: Instant,
    /// Length of the queue when the first data unit of the last answer came.
    mark: usize,
    /// The messages after `mark` (None = acknowledgement).
    after: Vec<(Option<AlarmKind>, Indication)>,
}

impl Alarms {
    /// Opens a second connection to the PLC of `c` and starts the message
    /// service. A CPU without it gives a device error.
    pub fn open(c: &Client) -> Result<Alarms> {
        let conn = c.dial_extra().map_err(|e| e.context("connection for alarms"))?;
        let mut a = Alarms { conn, known: HashMap::new(), queue: VecDeque::new(), last_rx: Instant::now(), mark: 0, after: Vec::new() };
        let start = |a: &mut Alarms, typ: u8| {
            let mut p = vec![EVENTS, 0x00];
            p.extend_from_slice(NAME);
            p.extend_from_slice(&[typ, 0x00]);
            a.request(SUB_MSG_SERVICE, &p)
        };
        start(&mut a, 0x09).map_err(|e| e.context("message service"))?;
        match start(&mut a, 0x05) {
            Err(e) if !e.is_device_error() => return Err(e),
            _ => {} // a CPU without ALARM_8
        }
        a.active()?;
        Ok(a)
    }

    /// The active alarms now, and the events that came after the CPU made the
    /// list (a receiver that starts with the list needs them). `take` and
    /// `next` return these events too, with the ones before the list.
    pub fn active(&mut self) -> Result<(Vec<Alarm>, Vec<AlarmEvent>)> {
        let mut rows = self.list(AlarmKind::S)?;
        let from = self.mark;
        let mut from8 = from;
        match self.list(AlarmKind::Eight) {
            Ok(l) => {
                rows.extend(l);
                from8 = self.mark;
            }
            Err(e) if e.is_device_error() => {} // a CPU without ALARM_8
            Err(e) => return Err(e),
        }
        let is8 = |e: &AlarmEvent| matches!(e, AlarmEvent::Alarm(a) if a.kind == AlarmKind::Eight);
        let later = self.queue.iter().enumerate().skip(from).filter(|(n, e)| *n >= from8 || !is8(e));
        Ok((active_of(&rows), later.map(|(_, e)| e.clone()).collect()))
    }

    /// The list of one family. `known` takes it, then the messages that came
    /// after it.
    fn list(&mut self, kind: AlarmKind) -> Result<Vec<Row>> {
        let rows = parse_list(&self.request(SUB_QUERY, &query_payload(kind))?, kind)?;
        self.known.retain(|_, k| k.kind != kind);
        for r in &rows {
            self.remember(r.ev_id, r.known);
        }
        for (k, i) in std::mem::take(&mut self.after) {
            if k.is_none_or(|k| k == kind) {
                self.update(k, &i);
            }
        }
        Ok(rows)
    }

    /// Acknowledges alarms (a write to the CPU). The result has the return
    /// code of each one: 0xFF = done, 0x0A = the CPU has no such alarm.
    /// The CPU takes it only on a connection with the message service (else 0xD403).
    /// It sends an acknowledgement event for each one that it did.
    pub fn acknowledge(&mut self, ids: &[AlarmId]) -> Result<Vec<u8>> {
        // S7 header 10, param 8, data header 4, function and count 2; 10 bytes per id
        let max = ((self.conn.max_pdu as usize).saturating_sub(24) / 10).clamp(1, 255);
        let mut out = Vec::new();
        for part in ids.chunks(max) {
            let mut p = vec![0x09, part.len() as u8];
            for id in part {
                p.extend_from_slice(&[0x12, 0x08, SYNTAX_ACK, 0x00]);
                p.extend_from_slice(&id.ev_id.to_be_bytes());
                // the ALARM_S family has only the acknowledgement of the coming event
                p.extend_from_slice(&[if id.signal > 0 { id.bits() } else { 0 }, id.bits()]);
            }
            let r = self.request(SUB_ACK, &p)?;
            match r.get(2..2 + part.len()) {
                Some(c) => out.extend_from_slice(c),
                None => return Err(io("alarm acknowledgement: short answer")),
            }
        }
        Ok(out)
    }

    /// The events that nobody read yet.
    pub fn take(&mut self) -> Vec<AlarmEvent> {
        self.queue.drain(..).collect()
    }

    /// Waits up to `wait` for events; empty when there is none. Err = the
    /// connection is dead.
    pub fn next(&mut self, wait: Duration) -> Result<Vec<AlarmEvent>> {
        let mut left = if self.queue.is_empty() { wait } else { Duration::ZERO };
        // a limit for messages that give no event too: the caller has other work
        for _ in 0..MAX_FRAMES {
            let Some(f) = self.conn.recv_s7(left)? else { break };
            self.route(&f)?;
            left = Duration::ZERO;
            if self.queue.len() >= HIGH_WATER {
                break;
            }
        }
        self.after.clear();
        if self.last_rx.elapsed() > KEEPALIVE {
            // SZL 0x0424 (operating mode): any answer shows that the CPU is there
            match self.request(SUB_SZL, &[0x04, 0x24, 0x00, 0x00]) {
                Err(e) if !e.is_device_error() => return Err(e),
                _ => {}
            }
        }
        Ok(self.take())
    }

    /// Sends a request and joins the data units of its answer. Notifications
    /// that come in between go to the queue.
    fn request(&mut self, sub: u8, payload: &[u8]) -> Result<Vec<u8>> {
        let (mut param, mut data) = userdata_req(GROUP_CPU, sub, UD_TS_OCTET, Some(payload));
        let mut out = Vec::new();
        for _ in 0..MAX_FOLLOW_UPS {
            self.conn.send_s7(0x07, &param, &data)?;
            let want = self.conn.last_ref();
            let until = Instant::now() + self.conn.timeout();
            let rep = loop {
                let left = until.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Err(io("i/o timeout"));
                }
                let Some(f) = self.conn.recv_s7(left)? else { continue };
                if let Some((r, rep)) = self.route(&f)? {
                    if r == want {
                        break rep;
                    }
                }
            };
            if out.is_empty() {
                self.mark = self.queue.len();
                self.after.clear();
            }
            let u = parse_userdata(&rep)?;
            if u.ret != 0xFF {
                return Err(Error::Item(u.ret));
            }
            out.extend(u.payload);
            if !u.more {
                return Ok(out);
            }
            (param, data) = userdata_next(GROUP_CPU, sub, u.seq);
        }
        Err(io(format!("alarms: more than {MAX_FOLLOW_UPS} data units")))
    }

    /// A notification goes to the queue (None); any other frame is returned
    /// with its PDU reference.
    fn route(&mut self, f: &[u8]) -> Result<Option<(u16, OwnedReply)>> {
        self.last_rx = Instant::now();
        let r = parse_reply(f)?;
        let rep = OwnedReply { rosctr: r.rosctr, param: f[r.param].to_vec(), data: f[r.data].to_vec() };
        let p = &rep.param;
        if rep.rosctr == 0x07 && p.len() >= 8 && p[0] == 0x01 {
            self.push(AlarmEvent::Mode(p[6]))?;
            return Ok(None);
        }
        if rep.rosctr != 0x07 || p.len() < 8 || p[5] != GROUP_CPU {
            return Ok(Some((u16::from_be_bytes([f[7], f[8]]), rep)));
        }
        let kind = match p[6] {
            SUB_ALARM_S | SUB_ALARM_SQ => Some(AlarmKind::S),
            SUB_ALARM | SUB_ALARM8 => Some(AlarmKind::Eight),
            SUB_NOTIFY | SUB_NOTIFY8 => Some(AlarmKind::Notify),
            SUB_ACK_IND => None,
            _ => return Ok(None), // for example diagnostic messages
        };
        let r = parse_userdata(&rep).and_then(|u| parse_indication(&u.payload, kind.is_none()));
        let (t, l) = match r {
            Ok(x) => x,
            Err(e) => {
                self.push(AlarmEvent::Unknown(e.to_string()))?;
                return Ok(None);
            }
        };
        for i in l {
            match kind {
                Some(k) => self.alarm(k, t, &i)?,
                None => self.acked(t, &i)?,
            }
            self.update(kind, &i);
            self.after.push((kind, i));
        }
        Ok(None)
    }

    fn push(&mut self, e: AlarmEvent) -> Result<()> {
        if self.queue.len() >= MAX_QUEUE {
            return Err(io("too many alarms: nobody reads them"));
        }
        self.queue.push_back(e);
        Ok(())
    }

    /// An alarm message: one event per signal that changed.
    fn alarm(&mut self, kind: AlarmKind, t: Option<Time>, i: &Indication) -> Result<()> {
        let old = self.known.get(&i.ev_id).map_or(0, |k| k.on);
        for signal in signals(kind, old ^ i.on) {
            let id = AlarmId { ev_id: i.ev_id, signal };
            let b = id.bits();
            let edge = Some(AlarmEdge { time: t, values: i.values.clone() });
            let on = i.on & b != 0;
            self.push(AlarmEvent::Alarm(Alarm {
                id,
                kind,
                state: if on { AlarmState::Coming } else { AlarmState::Going },
                acked: kind == AlarmKind::Notify || i.ack_going & i.ack_coming & b != 0,
                coming: edge.clone().filter(|_| on),
                going: edge.filter(|_| !on),
                ack_time: None,
            }))?;
        }
        Ok(())
    }

    /// An acknowledgement: one event per signal that waited for it (the CPU
    /// also sends the ids that it refused).
    fn acked(&mut self, t: Option<Time>, i: &Indication) -> Result<()> {
        let Some(&old) = self.known.get(&i.ev_id) else { return Ok(()) };
        let k = Known { ack_going: old.ack_going | i.ack_going, ack_coming: old.ack_coming | i.ack_coming, ..old };
        let new = (k.ack_going & k.ack_coming) & !(old.ack_going & old.ack_coming);
        if new != 0 && old.kind != AlarmKind::Notify {
            for signal in signals(old.kind, new) {
                let id = AlarmId { ev_id: i.ev_id, signal };
                self.push(AlarmEvent::Alarm(Alarm {
                    id,
                    kind: old.kind,
                    state: AlarmState::Acknowledged,
                    acked: true,
                    coming: None,
                    going: None,
                    ack_time: t,
                }))?;
            }
        }
        Ok(())
    }

    /// `known` after a message (`kind` None = acknowledgement).
    fn update(&mut self, kind: Option<AlarmKind>, i: &Indication) {
        let k = match (kind, self.known.get(&i.ev_id)) {
            (Some(kind), _) => Known { kind, on: i.on, ack_going: i.ack_going, ack_coming: i.ack_coming },
            (None, Some(&k)) => Known { ack_going: k.ack_going | i.ack_going, ack_coming: k.ack_coming | i.ack_coming, ..k },
            (None, None) => return,
        };
        self.remember(i.ev_id, k);
    }

    fn remember(&mut self, ev_id: u32, k: Known) {
        let used = if k.kind == AlarmKind::S { 0x01 } else { 0xFF };
        if k.on & used == 0 && (k.kind == AlarmKind::Notify || k.ack_going & k.ack_coming & used == used) {
            self.known.remove(&ev_id);
        } else {
            self.known.insert(ev_id, k);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::unhex;

    // captured from a CPU 319-3 in S7-PLCSIM V5.4
    const LIST: &str = "0001ff0900a32600000460000001000101002612262251362047ff04002011223344000000000000000004000000\
        2e00000460000002000101012612262251368037ff0400601122334400000000000000b4000000000000000004000000\
        2400000460000003000101002612262251368037ff0400101122000000000000000004000000\
        2400000460000004000101012612262251368037ff04000811000000000000000004000000";

    fn list_s(s: &str) -> Result<Vec<Alarm>> {
        parse_list(&unhex(s), AlarmKind::S).map(|l| active_of(&l))
    }

    #[test]
    fn list() {
        // a wrong type, or the other family, is an error
        assert!(list_s(&LIST.replacen("26000004", "2600007f", 1)).is_err());
        assert!(parse_list(&unhex(LIST), AlarmKind::Eight).is_err());
        let l = list_s(LIST).unwrap();
        let ids: Vec<String> = l.iter().map(|a| a.id.to_string()).collect();
        assert_eq!(ids, ["0x60000001", "0x60000002", "0x60000003", "0x60000004"]);
        assert_eq!(l.iter().map(|a| a.acked).collect::<Vec<_>>(), [false, true, false, true]);
        assert!(l.iter().all(|a| a.state == AlarmState::Coming && a.going.is_none()));
        assert_eq!(l[0].coming.as_ref().unwrap().values, vec![vec![0x11, 0x22, 0x33, 0x44]]);
        assert_eq!(l[1].coming.as_ref().unwrap().values[0].len(), 12);
        assert_eq!(l[3].coming.as_ref().unwrap().values, vec![vec![0x11]]);
        let t = l[0].coming.as_ref().unwrap().time.unwrap();
        assert!(crate::textfmt::fmt_rfc3339_offset(&t).starts_with("2026-12-26T22:51:36.204"));
        // it went, but waits for acknowledgement
        let l = list_s("0001ff0900282600000460000003000001002612262251368037ff04001011222612262251399037ff0400101122").unwrap();
        assert_eq!((l.len(), l[0].state, l[0].acked), (1, AlarmState::Going, false));
        assert!(l[0].going.as_ref().unwrap().time > l[0].coming.as_ref().unwrap().time);
        // it went and is acknowledged
        let done = "0001ff0900282600000460000003000001012612262251368037ff04001011222612262251399037ff0400101122";
        assert_eq!(list_s(done).unwrap(), vec![]);
        assert_eq!(list_s("00010a000000").unwrap(), vec![]);
        // a short list is an error, not a panic
        let b = unhex(LIST);
        for n in 0..b.len() {
            assert!(parse_list(&b[..n], AlarmKind::S).is_err(), "{n}");
        }
    }

    #[test]
    fn indications() {
        let (t, l) =
            parse_indication(&unhex("26122622513680374001120a16016000000201010101ff0400601122334400000000000000b4"), false).unwrap();
        assert!(t.is_some());
        assert_eq!((l[0].ev_id, l[0].on, l[0].ack_going, l[0].ack_coming, l[0].values[0].len()), (0x6000_0002, 1, 1, 1, 12));
        // three acknowledgements, the CPU refused the second one
        let b = unhex("26122622531245870903120819006000010100011208600099990001 12081900600001020001");
        let (_, l) = parse_indication(&b, true).unwrap();
        assert_eq!(l.iter().map(|i| (i.ev_id, i.ack_going, i.ack_coming)).collect::<Vec<_>>(), [(0x6000_0101, 0, 1), (0x6000_0102, 0, 1)]);
        // ALARM_8 with two values (from the dissector): the first has a fill byte
        let b = unhex("26122622513680370001120a160200000005050503fcff04000811 00 ff0400102233");
        let (_, l) = parse_indication(&b, false).unwrap();
        assert_eq!((l[0].on, l[0].ack_coming, l[0].values.clone()), (5, 0xFC, vec![vec![0x11], vec![0x22, 0x33]]));
        for n in 0..b.len() {
            assert!(parse_indication(&b[..n], false).is_err(), "{n}");
        }
    }

    #[test]
    fn ids() {
        for s in ["0x60000001", "0x00000005/3"] {
            assert_eq!(s.parse::<AlarmId>().unwrap().to_string(), s);
        }
        assert_eq!("60000001".parse::<AlarmId>().unwrap().ev_id, 0x6000_0001);
        for s in ["", "0x", "x", "0x1/0", "0x1/9", "0x1/", "0x1ffffffff", "+1"] {
            assert!(s.parse::<AlarmId>().is_err(), "{s}");
        }
    }
}
