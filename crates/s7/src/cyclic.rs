//! Cyclic data (Userdata group 2): the CPU sends the values at a fixed period
//! without a request (S7-300/400; an S7-1200/1500 answers 0x8104).
//!
//! A `Cyclic` has its own connection: the CPU sends notifications at any
//! time, and the request connection (`Client`) expects only answers. Many
//! subscriptions share it. One subscription is one or more jobs of the CPU,
//! because a job must fit in one PDU (request and notification).
//!
//! Frames (checked with a CPU 319-3 in S7-PLCSIM V5.4):
//! - subscribe: sub 01, payload <items BE> <time base> <factor> + the 12-byte
//!   items of ReadVar. The answer has the job number in the sequence byte
//!   (param[7]) and the first values.
//! - notification: param type 0 (`02` in param[5]), the job number in
//!   param[7], payload <items BE> + the data items of ReadVar.
//! - unsubscribe: sub 04, payload 05 <job>.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::time::{Duration, Instant};

use crate::client::Client;
use crate::error::{io, local, Error, Result};
use crate::userdata::{parse_userdata, userdata_req, GROUP_CYCLIC, UD_TS_OCTET};
use crate::wire::{parse_read_data, parse_reply, Conn, Item, ItemResult, OwnedReply};

const SUB_CYCLIC: u8 = 0x01;
const SUB_UNSUBSCRIBE: u8 = 0x04;

/// Bytes of a subscribe request before its items: S7 header 10, param 8, data
/// header 4, item count and period 4.
const REQ_OVERHEAD: usize = 26;
/// Bytes of a notification before its data items: S7 header 10, param 12, data
/// header 4, item count 2.
const IND_OVERHEAD: usize = 28;
/// Notifications kept for a subscription that nobody reads. More are merged,
/// so the last value of each tag is never lost.
const MAX_QUEUE: usize = 256;

/// The period as the CPU knows it: time base (0 = 100 ms, 1 = 1 s, 2 = 10 s) and
/// factor 1–9. A period between two steps becomes the shorter one, under
/// 100 ms it is 100 ms, over 90 s it is 90 s.
pub fn period(cycle: Duration) -> (u8, u8, Duration) {
    let ms = cycle.as_millis();
    for (base, unit) in [(2u8, 10_000u128), (1, 1000), (0, 100)] {
        if ms >= unit {
            let f = (ms / unit).min(9);
            return (base, f as u8, Duration::from_millis((unit * f) as u64));
        }
    }
    (0, 1, Duration::from_millis(100))
}

/// One tag inside a job item: tag index, byte offset, length, bit number.
#[derive(Debug, Clone, PartialEq)]
struct Part {
    tag: usize,
    off: usize,
    n: usize,
    bit: Option<u8>,
}

/// One item of a job: what the CPU reads, and the tags it holds.
#[derive(Debug, Clone, PartialEq)]
struct Piece {
    item: Item,
    parts: Vec<Part>,
}

/// Packs the items into jobs that fit in the PDU. Byte ranges of one area
/// that are at most `max_gap` bytes apart become one item (< 0: no merge).
fn plan(items: &[Item], max_gap: i64, pdu: usize) -> Result<Vec<Vec<Piece>>> {
    let max_data = pdu.saturating_sub(IND_OVERHEAD + 4);
    let mut areas: BTreeMap<(u8, u16), Vec<usize>> = BTreeMap::new();
    let mut pieces = Vec::new();
    for (i, it) in items.iter().enumerate() {
        if it.size() > max_data {
            return Err(local(format!("a tag of {} bytes does not fit in one notification (PDU {pdu})", it.size())));
        }
        if max_gap < 0 || it.is_timer_counter() {
            pieces.push(Piece { item: *it, parts: vec![Part { tag: i, off: 0, n: it.size(), bit: None }] });
        } else {
            areas.entry((it.area, it.db)).or_default().push(i);
        }
    }
    for ((area, db), mut idx) in areas {
        idx.sort_by_key(|&i| items[i].start);
        let mut span: Option<(usize, usize, Vec<Part>)> = None; // start, end, tags
        let mut done = Vec::new();
        for i in idx {
            let (s, n) = (items[i].start as usize, items[i].size());
            let bit = items[i].is_bit.then_some(items[i].bit);
            match &mut span {
                Some((start, end, parts)) if s as i64 <= *end as i64 + max_gap && (s + n).max(*end) - *start <= max_data => {
                    *end = (*end).max(s + n);
                    parts.push(Part { tag: i, off: s - *start, n, bit });
                }
                _ => done.extend(span.replace((s, s + n, vec![Part { tag: i, off: 0, n, bit }]))),
            }
        }
        done.extend(span);
        pieces.extend(done.into_iter().map(|(s, e, parts)| Piece { item: Item::bytes(area, db, s as u32, (e - s) as u16), parts }));
    }
    let mut jobs: Vec<Vec<Piece>> = Vec::new();
    let (mut rq, mut rp) = (0, 0);
    for p in pieces {
        let n = p.item.size();
        let (q, d) = (12, 4 + n + n % 2);
        match jobs.last_mut() {
            Some(j) if rq + q <= pdu && rp + d <= pdu && j.len() < 255 => j.push(p),
            _ => {
                (rq, rp) = (REQ_OVERHEAD, IND_OVERHEAD);
                if rq + q > pdu {
                    return Err(local(format!("PDU {pdu} is too small for cyclic data")));
                }
                jobs.push(vec![p]);
            }
        }
        rq += q;
        rp += d;
    }
    Ok(jobs)
}

/// The data items of a payload <items BE> <data items>.
pub(crate) fn parse_payload(p: &[u8], want: usize) -> Result<Vec<ItemResult>> {
    if p.len() < 2 || u16::from_be_bytes([p[0], p[1]]) as usize != want {
        return Err(io(format!("cyclic data: want {want} items, got {:02x?}", &p[..p.len().min(2)])));
    }
    let mut out = Vec::with_capacity(want);
    parse_read_data(&p[2..], want, |_, r| out.push(r.map(|d| d.to_vec())))?;
    Ok(out)
}

/// Changed tags: (index in the subscribed items, data or the item error).
pub type Changes = Vec<(usize, ItemResult)>;

struct Job {
    pieces: Vec<Piece>,
    last_rx: Instant,
}

struct Sub {
    items: Vec<Item>,
    cycle: Duration,
    /// A merged item failed, so one bad tag hides the others: the jobs must
    /// start again without merging.
    split: bool,
    jobs: HashMap<u8, Job>,
    values: Vec<Option<ItemResult>>,
    queue: VecDeque<Changes>,
}

impl Sub {
    /// Takes the values of a job, or sets `split`.
    fn apply(&mut self, job: u8, res: Vec<ItemResult>) {
        let Some(j) = self.jobs.get_mut(&job) else { return };
        j.last_rx = Instant::now();
        if j.pieces.iter().zip(&res).any(|(p, r)| p.parts.len() > 1 && r.is_err()) {
            self.split = true;
            return;
        }
        let mut ch = Changes::new();
        for (p, r) in j.pieces.iter().zip(res) {
            for t in &p.parts {
                let v = match &r {
                    Err(e) => Err(e.clone()),
                    Ok(d) => match (d.get(t.off..t.off + t.n), t.bit) {
                        (Some(b), Some(bit)) => Ok(vec![(b[0] >> bit) & 1]),
                        (Some(b), None) => Ok(b.to_vec()),
                        (None, _) => Err(io("cyclic data: short item")),
                    },
                };
                if self.values[t.tag].as_ref() != Some(&v) {
                    self.values[t.tag] = Some(v.clone());
                    ch.push((t.tag, v));
                }
            }
        }
        self.push(ch);
    }

    fn push(&mut self, ch: Changes) {
        if ch.is_empty() {
            return;
        }
        self.queue.push_back(ch);
        if self.queue.len() > MAX_QUEUE {
            let old = self.queue.pop_front().unwrap_or_default();
            let next = &mut self.queue[0];
            for (i, v) in old {
                if !next.iter().any(|(k, _)| *k == i) {
                    next.push((i, v));
                }
            }
        }
    }
}

/// A connection for cyclic data.
pub struct Cyclic {
    conn: Conn,
    subs: HashMap<u64, Sub>,
    next_id: u64,
}

impl Cyclic {
    /// Opens a second connection to the PLC of `c`.
    pub fn open(c: &Client) -> Result<Cyclic> {
        Ok(Cyclic { conn: c.dial_extra().map_err(|e| e.context("connection for cyclic data"))?, subs: HashMap::new(), next_id: 0 })
    }

    /// Number of subscriptions.
    pub fn len(&self) -> usize {
        self.subs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.subs.is_empty()
    }

    /// Subscribes to `items` with a period (see `period`). The first `next`
    /// returns all of them. A CPU without this service gives a device error;
    /// after a transport error the connection is not usable any more.
    pub fn subscribe(&mut self, items: &[Item], max_gap: i64, cycle: Duration) -> Result<u64> {
        if items.is_empty() {
            return Err(local("cyclic data: no items"));
        }
        self.next_id += 1;
        let id = self.next_id;
        let sub = Sub {
            items: items.to_vec(),
            cycle,
            split: false,
            jobs: HashMap::new(),
            values: vec![None; items.len()],
            queue: VecDeque::new(),
        };
        self.subs.insert(id, sub);
        if let Err(e) = self.start_jobs(id, max_gap) {
            if !e.retryable() {
                let _ = self.unsubscribe(id);
            }
            self.subs.remove(&id);
            return Err(e);
        }
        // one message with all first values, also when they came in more jobs
        if let Some(s) = self.subs.get_mut(&id) {
            let mut all: Changes = s.queue.drain(..).flatten().collect();
            all.reverse(); // the newest value of a tag wins
            let mut seen = vec![false; s.items.len()];
            all.retain(|(i, _)| !std::mem::replace(&mut seen[*i], true));
            all.sort_by_key(|(i, _)| *i);
            s.push(all);
        }
        Ok(id)
    }

    fn start_jobs(&mut self, id: u64, max_gap: i64) -> Result<()> {
        let mut gap = max_gap;
        loop {
            let pdu = self.conn.max_pdu as usize;
            let s = self.sub(id)?;
            s.split = false;
            let jobs = plan(&s.items, gap, pdu)?;
            let (base, factor, _) = period(s.cycle);
            for pieces in jobs {
                let mut pl = (pieces.len() as u16).to_be_bytes().to_vec();
                pl.extend_from_slice(&[base, factor]);
                for p in &pieces {
                    pl.extend_from_slice(&p.item.encode());
                }
                let r = self.request(SUB_CYCLIC, &pl)?;
                let u = parse_userdata(&r)?;
                if u.ret != 0xFF {
                    return Err(Error::Item(u.ret));
                }
                let res = parse_payload(&u.payload, pieces.len())?;
                let s = self.sub(id)?;
                s.jobs.insert(u.seq, Job { pieces, last_rx: Instant::now() });
                s.apply(u.seq, res);
                if s.split {
                    break;
                }
            }
            if !self.sub(id)?.split {
                return Ok(());
            }
            self.stop_jobs(id)?;
            gap = -1;
        }
    }

    fn stop_jobs(&mut self, id: u64) -> Result<()> {
        let Some(s) = self.subs.get_mut(&id) else { return Ok(()) };
        let jobs: Vec<u8> = s.jobs.drain().map(|(k, _)| k).collect();
        for j in jobs {
            let r = self.request(SUB_UNSUBSCRIBE, &[0x05, j])?;
            match parse_userdata(&r) {
                Err(e) if e.retryable() => return Err(e),
                _ => {} // the CPU does not know the job any more: done
            }
        }
        Ok(())
    }

    /// Ends a subscription. Err = transport error (the connection is dead).
    pub fn unsubscribe(&mut self, id: u64) -> Result<()> {
        let r = self.stop_jobs(id);
        self.subs.remove(&id);
        r
    }

    /// The next changes of a subscription; None when nothing changed in the
    /// wait time. Err = the connection is dead, or a job sends nothing any more
    /// (three periods and the request timeout without a notification).
    pub fn next(&mut self, id: u64, wait: Duration) -> Result<Option<Changes>> {
        let until = Instant::now() + wait;
        loop {
            // First everything that is already here: the age of a job counts only
            // when there is nothing more to read (the caller can come late).
            for n in 0.. {
                let Some(f) = self.conn.recv_s7(Duration::ZERO)? else {
                    self.check_age(id)?;
                    break;
                };
                self.route(&f)?;
                if n >= MAX_QUEUE {
                    break;
                }
            }
            if self.sub(id)?.split {
                self.stop_jobs(id)?;
                self.start_jobs(id, -1)?;
            }
            if let Some(ch) = self.sub(id)?.queue.pop_front() {
                return Ok(Some(ch));
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            if let Some(f) = self.conn.recv_s7(left)? {
                self.route(&f)?;
            }
        }
    }

    /// Err when a job of the subscription is silent for too long, also when its
    /// other jobs still send.
    fn check_age(&mut self, id: u64) -> Result<()> {
        let timeout = self.conn.timeout();
        let s = self.sub(id)?;
        let max = period(s.cycle).2 * 3 + timeout;
        if s.jobs.values().any(|j| j.last_rx.elapsed() > max) {
            return Err(io(format!("no cyclic data for {} ms", max.as_millis())));
        }
        Ok(())
    }

    fn sub(&mut self, id: u64) -> Result<&mut Sub> {
        self.subs.get_mut(&id).ok_or_else(|| local("no such subscription"))
    }

    /// Sends a request and waits for its answer. Notifications that come in
    /// between go to their subscriptions.
    fn request(&mut self, sub: u8, payload: &[u8]) -> Result<OwnedReply> {
        let (param, data) = userdata_req(GROUP_CYCLIC, sub, UD_TS_OCTET, Some(payload));
        self.conn.send_s7(0x07, &param, &data)?;
        let want = self.conn.last_ref();
        let until = Instant::now() + self.conn.timeout();
        loop {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(io("i/o timeout"));
            }
            let Some(f) = self.conn.recv_s7(left)? else { continue };
            if let Some((r, rep)) = self.route(&f)? {
                if r == want {
                    return Ok(rep);
                }
            }
        }
    }

    /// A notification goes to its subscription (None); any other frame is
    /// returned with its PDU reference.
    fn route(&mut self, f: &[u8]) -> Result<Option<(u16, OwnedReply)>> {
        let r = parse_reply(f)?;
        let rep = OwnedReply { rosctr: r.rosctr, param: f[r.param].to_vec(), data: f[r.data].to_vec() };
        let p = &rep.param;
        if rep.rosctr != 0x07 || p.len() < 8 || p[5] != GROUP_CYCLIC {
            return Ok(Some((u16::from_be_bytes([f[7], f[8]]), rep)));
        }
        let job = p[7];
        let Some((&id, n)) = self.subs.iter().find_map(|(k, s)| s.jobs.get(&job).map(|j| (k, j.pieces.len()))) else {
            return Ok(None); // a job that was just stopped
        };
        let u = parse_userdata(&rep)?;
        if u.ret != 0xFF {
            return Err(Error::Item(u.ret).context("cyclic data"));
        }
        let res = parse_payload(&u.payload, n)?;
        if let Some(s) = self.subs.get_mut(&id) {
            s.apply(job, res);
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::{AREA_DB, AREA_FLAGS};

    #[test]
    fn periods() {
        let p = |ms| {
            let (b, f, d) = period(Duration::from_millis(ms));
            (b, f, d.as_millis())
        };
        assert_eq!(p(10), (0, 1, 100));
        assert_eq!(p(250), (0, 2, 200));
        assert_eq!(p(999), (0, 9, 900));
        assert_eq!(p(1000), (1, 1, 1000));
        assert_eq!(p(9999), (1, 9, 9000));
        assert_eq!(p(10_000), (2, 1, 10_000));
        assert_eq!(p(3_600_000), (2, 9, 90_000));
    }

    #[test]
    fn jobs_fit_in_the_pdu() {
        for pdu in [112usize, 240, 480, 960] {
            for n in [1u16, 2, 3, 50, 80] {
                let items: Vec<Item> = (0..200).map(|i| Item::bytes(AREA_DB, 1, i * 100, n)).collect();
                for gap in [-1, 5, 200] {
                    let jobs = plan(&items, gap, pdu).unwrap();
                    let mut seen = vec![0; items.len()];
                    for j in &jobs {
                        assert!(REQ_OVERHEAD + 12 * j.len() <= pdu);
                        assert!(IND_OVERHEAD + j.iter().map(|p| 4 + p.item.size().next_multiple_of(2)).sum::<usize>() <= pdu);
                        for p in j {
                            for t in &p.parts {
                                seen[t.tag] += 1;
                                assert_eq!(p.item.start as usize + t.off, items[t.tag].start as usize);
                                assert!(t.off + t.n <= p.item.size());
                            }
                        }
                    }
                    assert!(seen.iter().all(|&k| k == 1), "pdu {pdu} n {n} gap {gap}");
                }
            }
        }
        // the largest tag that fits, checked with PLCSIM: 448 bytes with PDU 480
        assert!(plan(&[Item::bytes(AREA_FLAGS, 0, 0, 448)], 5, 480).is_ok());
        assert!(plan(&[Item::bytes(AREA_FLAGS, 0, 0, 449)], 5, 480).is_err());
    }
}
