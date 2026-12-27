//! Diagnostics from the system status list (SZL): diagnostic buffer, LEDs,
//! cycle time, protection level and memory. All of them only read.
//!
//! Checked with a CPU 319-3 and a CPU 414-3 in S7-PLCSIM V5.4. A simulated
//! S7-1500 has only the LEDs.

use crate::error::{io, Result};
use crate::textfmt::Zone;
use crate::time::Time;
use crate::types::{bcd_byte, dt_time};
use crate::wire::Conn;

/// One entry of the diagnostic buffer (SZL 0x01A0, 20 bytes): <event id>
/// <priority> <OB> <data, 8 bytes> <time, 8 bytes BCD>.
#[derive(Debug, Clone, PartialEq)]
pub struct DiagEvent {
    pub id: u16,
    /// Priority class of the OB that was active, 0xFF = none.
    pub priority: u8,
    /// Number of the OB that was active.
    pub ob: u8,
    /// Data identifier (2), additional information 1 (2) and 2 (4): their
    /// meaning depends on the event.
    pub data: [u8; 8],
    /// CPU time (the CPU has no time zone: local time of this computer).
    /// None: the entry has no valid time.
    pub time: Option<Time>,
}

fn parse_buffer(rec_len: usize, recs: &[u8]) -> Result<Vec<DiagEvent>> {
    if rec_len < 20 && !recs.is_empty() {
        return Err(io(format!("diagnostic buffer: record length {rec_len}")));
    }
    let event = |r: &[u8]| DiagEvent {
        id: u16::from_be_bytes([r[0], r[1]]),
        priority: r[2],
        ob: r[3],
        data: r[4..12].try_into().unwrap(),
        time: event_time(&r[12..20]),
    };
    Ok(recs.chunks_exact(rec_len.max(20)).map(event).filter(|e| e.id != 0).collect())
}

/// A DATE_AND_TIME; None when it is not BCD or not a possible date and time.
fn event_time(b: &[u8]) -> Option<Time> {
    let bcd = b[..7].iter().all(|&x| x >> 4 < 10 && x & 0x0F < 10) && b[7] >> 4 < 10;
    let n = |i: usize| bcd_byte(b[i]) as i8;
    let year = if b[0] < 0x90 { 2000 } else { 1900 } + n(0) as i16;
    let ok = bcd && jiff::civil::Date::new(year, n(1), n(2)).is_ok() && n(3) < 24 && n(4) < 60 && n(5) < 60;
    ok.then(|| dt_time(b, Zone::Local))
}

/// Errors that have an event of their own when they go: the same id with 8 in
/// place of 9. A return with a problem (0x38C2, 0x38C5, 0x38CC…) is not here.
const GONE: [u16; 10] = [0x3821, 0x3822, 0x3823, 0x3842, 0x3861, 0x38B3, 0x38B4, 0x38C1, 0x38C4, 0x38CB];

impl DiagEvent {
    /// The class of the event (first digit of its id).
    pub fn class(&self) -> &'static str {
        match self.id >> 12 {
            0x1 => "OB event",
            0x2 => "synchronous error",
            0x3 => "asynchronous error",
            0x4 => "mode transition",
            0x5 => "run-time event",
            0x6 => "communication event",
            0x7 => "fail-safe or redundancy event",
            0x8 => "module diagnostics",
            0x9 => "standard user event",
            0xA | 0xB => "user event",
            _ => "other",
        }
    }

    /// A short text of a common event, None for another one. An error that went
    /// has the text of the error and " (gone)".
    pub fn text(&self) -> Option<String> {
        if let Some(t) = event_text(self.id) {
            return Some(t.to_string());
        }
        GONE.contains(&self.id).then(|| event_text(self.id | 0x0100)).flatten().map(|t| format!("{t} (gone)"))
    }
}

/// Common events of an S7-300/400.
fn event_text(id: u16) -> Option<&'static str> {
    Some(match id {
        0x1381 => "manual warm restart requested",
        0x1382 => "automatic warm restart requested",
        0x1383 => "manual hot restart requested",
        0x1384 => "automatic hot restart requested",
        0x1385 => "manual cold restart requested",
        0x1386 => "automatic cold restart requested",
        0x2521 => "BCD conversion error",
        0x2522 => "read outside the length of an area",
        0x2523 => "write outside the length of an area",
        0x2524 => "read from a wrong area",
        0x2525 => "write to a wrong area",
        0x2526 => "wrong timer number",
        0x2527 => "wrong counter number",
        0x2528 => "read from a wrong bit address (alignment)",
        0x2529 => "write to a wrong bit address (alignment)",
        0x2530 => "write to a protected DB",
        0x2531 => "write to a protected instance DB",
        0x2532 => "wrong DB number",
        0x2533 => "wrong instance DB number",
        0x2534 => "wrong FC number",
        0x2535 => "wrong FB number",
        0x253A => "DB not loaded",
        0x253C => "FC not loaded",
        0x253D => "SFC not loaded",
        0x253E => "FB not loaded",
        0x253F => "SFB not loaded",
        0x2942 => "I/O access error, read",
        0x2943 => "I/O access error, write",
        0x3501 => "cycle time exceeded",
        0x3502 => "OB requested while it still runs",
        0x3505 => "time-of-day interrupt skipped, the clock was set",
        0x3507 => "too many OB requests",
        0x3854 => "PROFINET IO submodule inserted",
        0x3855 => "PROFINET IO submodule inserted, but it is not the configured one",
        0x3856 => "PROFINET IO submodule inserted, but its parameters have an error",
        0x3863 => "module inserted, but it has a wrong type",
        0x3864 => "module inserted, but it has a fault (type not readable)",
        0x3865 => "module inserted, but its parameters have an error",
        0x38C2 => "expansion rack is back, but it is not as configured",
        0x38C5 => "distributed I/O: station is back, but with a problem",
        0x38C6 => "expansion rack is back, but the parameters of a module have an error",
        0x38C7 => "distributed I/O: station is back, but the parameters of a module have an error",
        0x38C8 => "distributed I/O: station is back, but it is not as configured",
        0x38CC => "PROFINET IO device is back, but with a problem",
        0x3921 => "backup battery of the central rack failed",
        0x3922 => "backup voltage of the central rack failed",
        0x3923 => "24 V supply of the central rack failed",
        0x3942 => "module error",
        0x3961 => "module removed or not reachable",
        0x39B1 | 0x39B3 => "I/O access error, update of the inputs",
        0x39B2 | 0x39B4 => "I/O access error, update of the outputs",
        0x39C1 => "expansion rack failed",
        0x39C3 => "distributed I/O: master system failed",
        0x39C4 => "distributed I/O: station failed",
        0x39C5 => "distributed I/O: station fault",
        0x39CA => "PROFINET IO system failed",
        0x39CB => "PROFINET IO device failed",
        0x39CC => "PROFINET IO device error",
        0x39CD => "PROFINET IO device is back, but it is not as configured",
        0x39CE => "PROFINET IO device is back, but the parameters of a module have an error",
        0x4300 => "power on, with backup",
        0x4301 => "STOP to STARTUP",
        0x4302 => "STARTUP to RUN",
        0x4303 => "STOP: mode selector",
        0x4304 => "STOP: programming device or SFB 20",
        0x4305 => "HOLD: breakpoint reached",
        0x4306 => "HOLD: breakpoint left",
        0x4307 => "memory reset started by the programming device",
        0x4308 => "memory reset started by the mode selector",
        0x4309 => "memory reset started automatically, power on without backup",
        0x430A => "HOLD to STOP",
        0x430D => "STOP: another CPU (multicomputing)",
        0x430E => "memory reset done",
        0x4541 => "STOP: priority class system",
        0x4542 => "STOP: object management",
        0x4543 => "STOP: test functions",
        0x4544 => "STOP: diagnostic system",
        0x4545 => "STOP: communication system",
        0x4546 => "STOP: memory management",
        0x4547 => "STOP: process image management",
        0x4548 => "STOP: I/O management",
        0x4555 => "no restart, monitoring time elapsed",
        0x4562 => "STOP: programming error, and its OB is not loaded or cannot run",
        0x4563 => "STOP: I/O access error, and its OB is not loaded or cannot run",
        0x4567 => "STOP: H event",
        0x4568 => "STOP: time error, and its OB is not loaded or cannot run",
        0x456A => "STOP: diagnostic interrupt, and its OB is not loaded or cannot run",
        0x456B => "STOP: module removed or inserted, and its OB is not loaded or cannot run",
        0x456C => "STOP: CPU hardware fault, and its OB is not loaded or cannot run",
        0x456D => "STOP: program sequence error, and its OB is not loaded or cannot run",
        0x456E => "STOP: communication error, and its OB is not loaded or cannot run",
        0x456F => "STOP: rack failure, and its OB is not loaded or cannot run",
        0x4570 => "STOP: hardware interrupt, and its OB is not loaded or cannot run",
        0x4571 => "STOP: nesting stack error",
        0x4572 => "STOP: master control relay stack error",
        0x4573 => "STOP: too many nested synchronous errors",
        0x4574 => "STOP: too many nested interrupts",
        0x4575 => "STOP: too many nested blocks",
        0x4576 => "STOP: no memory for local data",
        0x4578 => "STOP: unknown instruction",
        0x457F => "STOP: STP instruction",
        0x494D => "STOP: I/O error",
        0x494E => "STOP: power failure",
        0x494F => "STOP: configuration error",
        0x4959 => "a module is not ready",
        0x49A0 => "STOP: wrong parameters, or configured and actual hardware differ",
        0x530D => "new startup information in STOP",
        _ => return None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LedState {
    Off,
    On,
    Blinking,
}

impl LedState {
    pub fn name(self) -> &'static str {
        match self {
            LedState::Off => "off",
            LedState::On => "on",
            LedState::Blinking => "blinking",
        }
    }
}

/// One LED of the CPU.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Led {
    /// For example "SF", "RUN"; with the rack of an H system "SF rack 1".
    pub name: String,
    pub state: LedState,
}

/// SZL 0x0074 / 0x0019: <index> <on> <blink>.
fn parse_leds(rec_len: usize, recs: &[u8]) -> Result<Vec<Led>> {
    if rec_len < 4 {
        return Err(io(format!("LEDs: record length {rec_len}")));
    }
    // 12: BUS5F with the CPUs 414-3, 416-3 and 416F-3 PN/DP, BUS2F with the others
    const NAMES: [&str; 22] = [
        "SF",
        "INTF",
        "EXTF",
        "RUN",
        "STOP",
        "FRCE",
        "CRST",
        "BAF",
        "USR",
        "USR1",
        "BUS1F",
        "BUS2F/BUS5F",
        "REDF",
        "MSTR",
        "RACK0",
        "RACK1",
        "RACK2",
        "IFM1F",
        "IFM2F",
        "BUS3F",
        "MAINT",
        "DC24V",
    ];
    let led = |r: &[u8]| {
        let mut name = match (r[1] as usize).checked_sub(1).and_then(|i| NAMES.get(i)) {
            Some(n) => n.to_string(),
            None => format!("LED {}", r[1]),
        };
        if r[0] != 0 {
            name += &format!(" rack {}", r[0] & 0x07); // H system: 1111 <master> <rack>
        }
        let state = match (r[2], r[3]) {
            (_, 1..) => LedState::Blinking,
            (0, _) => LedState::Off,
            _ => LedState::On,
        };
        Led { name, state }
    };
    Ok(recs.chunks_exact(rec_len).map(led).collect())
}

/// The first record, which must have `need` bytes or more.
fn record<'a>(rec_len: usize, recs: &'a [u8], need: usize, what: &str) -> Result<&'a [u8]> {
    recs.get(..rec_len).filter(|r| r.len() >= need).ok_or_else(|| io(format!("{what}: record length {rec_len}, {} bytes", recs.len())))
}

/// Cycle times of OB1 in ms.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CycleTime {
    pub last: u16,
    /// Since the last start of the CPU.
    pub min: u16,
    pub max: u16,
}

/// SZL 0x0222 index 1: the start information of OB1. None: OB1 did not run.
fn parse_cycle(rec_len: usize, recs: &[u8]) -> Result<Option<CycleTime>> {
    let r = record(rec_len, recs, 20, "cycle time")?;
    let be = |i: usize| u16::from_be_bytes([r[i], r[i + 1]]);
    Ok((r[0] == 0x11 && r[3] == 1).then(|| CycleTime { last: be(6), min: be(8), max: be(10) }))
}

/// Protection of the CPU.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Protection {
    /// The level that is valid now: 1 = no protection, 2 = write protection,
    /// 3 = read and write protection.
    pub level: u16,
    /// The level in the configuration, 0 = no password.
    pub configured: u16,
    /// Position of the mode selector: 1 RUN, 2 RUN-P, 3 STOP, 4 MRES, 0 unknown.
    pub selector: u16,
}

impl Protection {
    pub fn selector_name(&self) -> Option<&'static str> {
        [None, Some("RUN"), Some("RUN-P"), Some("STOP"), Some("MRES")].get(self.selector as usize).copied().flatten()
    }
}

/// SZL 0x0232 index 4: <index> <level of the selector> <configured level>
/// <valid level> <selector>…
fn parse_protection(rec_len: usize, recs: &[u8]) -> Result<Protection> {
    let r = record(rec_len, recs, 10, "protection level")?;
    let be = |i: usize| u16::from_be_bytes([r[i], r[i + 1]]);
    Ok(Protection { configured: be(4), level: be(6), selector: be(8) })
}

/// One memory of the CPU, in bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Memory {
    pub name: &'static str,
    pub size: u32,
    pub used: u32,
    /// None: the CPU does not give it.
    pub largest_free: Option<u32>,
}

/// SZL 0x0013: <index> <code> <size> <mode> <granularity>, then for two areas
/// <size> <used> <largest free>. Memories without a size are left out.
fn parse_memory(rec_len: usize, recs: &[u8]) -> Result<Vec<Memory>> {
    if rec_len < 36 {
        return Err(io(format!("memory: record length {rec_len}")));
    }
    let memory = |r: &[u8]| {
        let name = match u16::from_be_bytes([r[0], r[1]]) {
            1 => "work memory",
            2 => "load memory (integrated)",
            3 => "load memory (card)",
            5 => "backup memory",
            _ => return None, // 4: only the maximum size of a card, 6: communication
        };
        let be = |i: usize| u32::from_be_bytes([r[i], r[i + 1], r[i + 2], r[i + 3]]);
        let used = be(16).saturating_add(be(28));
        // 0 = no information, except when the area is full
        let block = |i: usize| match (be(i), be(i + 4), be(i + 8)) {
            (size, used, 0) if used < size => None,
            (_, _, free) => Some(free),
        };
        let areas = [12, 24].into_iter().filter(|&i| be(i) != 0).map(block).collect::<Option<Vec<_>>>();
        (be(4) != 0).then(|| Memory { name, size: be(4), used, largest_free: areas.and_then(|a| a.into_iter().max()) })
    };
    Ok(recs.chunks_exact(rec_len).filter_map(memory).collect())
}

/// Parser entry for the fuzz crate.
#[cfg(feature = "fuzzing")]
pub(crate) fn fuzz(b: &[u8]) {
    let Some((&n, recs)) = b.split_first() else { return };
    let n = n as usize;
    let _ = parse_buffer(n, recs).map(|l| l.iter().map(|e| (e.class(), e.text())).count());
    let _ = parse_leds(n, recs);
    let _ = parse_cycle(n, recs);
    let _ = parse_protection(n, recs).map(|p| p.selector_name());
    let _ = parse_memory(n, recs);
}

/// None: the CPU does not have this list.
fn optional<T>(r: Result<T>) -> Result<Option<T>> {
    match r {
        Ok(x) => Ok(Some(x)),
        Err(e) if e.is_device_error() => Ok(None),
        Err(e) => Err(e),
    }
}

impl Conn {
    /// The last `count` entries of the diagnostic buffer, the newest first. A
    /// CPU without it (S7-1200/1500 with S7comm) gives a device error.
    pub fn diag_buffer(&mut self, count: u16) -> Result<Vec<DiagEvent>> {
        let (n, recs) = self.read_szl(0x01A0, count)?;
        let mut l = parse_buffer(n, &recs)?;
        l.truncate(count as usize);
        Ok(l)
    }

    /// The LEDs of the CPU; None: the CPU does not have the list.
    pub fn leds(&mut self) -> Result<Option<Vec<Led>>> {
        for id in [0x0074, 0x0019] {
            if let Some((n, recs)) = optional(self.read_szl(id, 0))? {
                return parse_leds(n, &recs).map(Some);
            }
        }
        Ok(None)
    }

    /// The cycle times of OB1; None: the CPU does not have the list, or OB1
    /// did not run.
    pub fn cycle_time(&mut self) -> Result<Option<CycleTime>> {
        match optional(self.read_szl(0x0222, 1))? {
            Some((n, recs)) => parse_cycle(n, &recs),
            None => Ok(None),
        }
    }

    /// The protection level; None: the CPU does not have the list.
    pub fn protection(&mut self) -> Result<Option<Protection>> {
        optional(self.read_szl(0x0232, 4))?.map(|(n, recs)| parse_protection(n, &recs)).transpose()
    }

    /// The memories; None: the CPU does not have the list.
    pub fn memory(&mut self) -> Result<Option<Vec<Memory>>> {
        optional(self.read_szl(0x0013, 0))?.map(|(n, recs)| parse_memory(n, &recs)).transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fakecpu::FakeCpu;
    use crate::tests::{opts, start_fake, unhex};

    // captured from a CPU 414-3 in S7-PLCSIM V5.4
    const BUFFER: &str = "4302ff68c7000000002377232612271027427281\
                          13811b64c7724303002377232612271027427271\
                          4301ff46c7724303002377232612271027426811\
                          530dff04c7770040002377232612271027426811";

    fn fill(f: &FakeCpu) {
        f.set_szl(0x01A0, 20, &unhex(BUFFER));
        f.set_szl(0x0019, 4, &unhex("00010000000201000003000100040100"));
        f.set_szl(0x0222, 28, &unhex("11030101c858000a000a001126122710294871510010000800000000"));
        f.set_szl(0x0232, 40, &unhex("00040002000100010001000000005656000000000c04087a04000000000000000000000000000000"));
        f.set_szl(
            0x0013,
            36,
            &unhex(
                "000100017fffffff000100007fffffff000172147ffe8deb000000000000000000000000\
                 000200017fffffff000100007fffffff00000b2a7ffff4d5000000000000000000000000\
                 000300010000000000010000000000000000000000000000000000000000000000000000",
            ),
        );
    }

    #[test]
    fn s7_400() {
        let (f, addr) = start_fake(240);
        fill(&f);
        let mut c = Conn::dial(&opts(&addr)).unwrap();
        let l = c.diag_buffer(4).unwrap();
        assert_eq!(l.iter().map(|e| e.id).collect::<Vec<_>>(), [0x4302, 0x1381, 0x4301, 0x530D]);
        assert_eq!((l[0].class(), l[0].text().unwrap().as_str(), l[0].priority), ("mode transition", "STARTUP to RUN", 0xFF));
        assert_eq!((l[1].priority, l[1].ob, l[1].data), (0x1B, 0x64, [0xC7, 0x72, 0x43, 0x03, 0, 0x23, 0x77, 0x23]));
        assert!(crate::textfmt::fmt_rfc3339_offset(&l[0].time.unwrap()).starts_with("2026-12-27T10:27:42.728"));
        assert_eq!(c.diag_buffer(2).unwrap().len(), 2); // a CPU that sends more
        let led = |n: &str, state| Led { name: n.into(), state };
        assert_eq!(
            c.leds().unwrap().unwrap(),
            [led("SF", LedState::Off), led("INTF", LedState::On), led("EXTF", LedState::Blinking), led("RUN", LedState::On)]
        );
        assert_eq!(c.cycle_time().unwrap(), Some(CycleTime { last: 10, min: 10, max: 17 }));
        let p = c.protection().unwrap().unwrap();
        assert_eq!((p, p.selector_name()), (Protection { level: 1, configured: 1, selector: 1 }, Some("RUN")));
        let m = c.memory().unwrap().unwrap();
        assert_eq!(m.len(), 2);
        assert_eq!(m[0], Memory { name: "work memory", size: 0x7FFF_FFFF, used: 0x17214, largest_free: Some(0x7FFE_8DEB) });
    }

    #[test]
    fn cpu_without_the_lists() {
        let (_f, addr) = start_fake(240);
        let mut c = Conn::dial(&opts(&addr)).unwrap();
        assert!(c.diag_buffer(10).unwrap_err().is_device_error());
        assert_eq!((c.leds().unwrap(), c.cycle_time().unwrap()), (None, None));
        assert_eq!((c.protection().unwrap(), c.memory().unwrap()), (None, None));
    }

    #[test]
    fn odd_records() {
        let e = |id: u16| DiagEvent { id, priority: 1, ob: 1, data: [0; 8], time: None };
        assert_eq!(e(0x38C4).text().unwrap(), "distributed I/O: station failed (gone)");
        assert_eq!(e(0x39C4).text().unwrap(), "distributed I/O: station failed");
        assert_eq!((e(0xA123).text(), e(0xA123).class()), (None, "user event"));
        assert_eq!(e(0x4201).text(), None);
        // an H system: rack 1 is the master
        assert_eq!(parse_leds(4, &unhex("f9040100")).unwrap()[0].name, "RUN rack 1");
        assert_eq!(parse_leds(4, &unhex("00630000")).unwrap()[0].name, "LED 99");
        assert_eq!(parse_cycle(28, &[0; 28]).unwrap(), None);
        assert_eq!(parse_buffer(0, &[]).unwrap(), []);
        for (r, recs) in [(0, vec![0; 40]), (19, vec![0; 40])] {
            assert!(parse_buffer(r, &recs).is_err());
        }
        assert!(parse_leds(0, &[]).is_err() && parse_memory(35, &[0; 35]).is_err());
        assert!(parse_cycle(20, &[0x11; 19]).is_err() && parse_protection(10, &[0; 9]).is_err());
    }

    // review of #60
    #[test]
    fn return_with_a_problem() {
        let text = |id: u16| DiagEvent { id, priority: 1, ob: 1, data: [0; 8], time: None }.text().unwrap_or_default();
        for id in [0x38C2, 0x38C5, 0x38C6, 0x38C7, 0x38C8, 0x38CC, 0x39CD, 0x39CE] {
            assert!(text(id).contains("is back, but") && !text(id).contains("gone"), "{id:04x}: {}", text(id));
        }
        for id in GONE {
            assert!(text(id).ends_with(" (gone)"), "{id:04x}: {}", text(id));
        }
        assert_eq!(text(0x38CA), ""); // not an event of the manual
    }

    #[test]
    fn short_records() {
        let (f, addr) = start_fake(240);
        f.set_szl(0x0222, 10, &unhex("11030101c858000a000900112612271029487151"));
        f.set_szl(0x0232, 6, &unhex("000400020003000100010000"));
        let mut c = Conn::dial(&opts(&addr)).unwrap();
        assert!(c.cycle_time().unwrap_err().to_string().contains("record length 10"));
        assert!(c.protection().unwrap_err().to_string().contains("record length 6"));
    }

    #[test]
    fn bus_led_and_free_blocks() {
        assert_eq!(parse_leds(4, &unhex("000c0100")).unwrap()[0].name, "BUS2F/BUS5F");
        // two areas: size, used, largest free block
        let free = |a: [u32; 3], b: [u32; 3]| {
            let mut r = unhex("00010003");
            (a[0] + b[0]).to_be_bytes().iter().for_each(|x| r.push(*x));
            r.extend([0, 4, 0, 0]);
            a.iter().chain(&b).for_each(|x| r.extend(x.to_be_bytes()));
            parse_memory(36, &r).unwrap()[0].largest_free
        };
        assert_eq!(free([65536, 16384, 0], [0; 3]), None);
        assert_eq!(free([65536, 16384, 8192], [0; 3]), Some(8192));
        assert_eq!(free([0; 3], [65536, 16384, 8192]), Some(8192));
        assert_eq!(free([65536, 16384, 8192], [65536, 0, 0]), None);
        assert_eq!(free([65536, 16384, 8192], [65536, 0, 65536]), Some(65536));
        assert_eq!(free([65536, 65536, 0], [0; 3]), Some(0)); // full
    }

    #[test]
    fn wrong_times() {
        let time = |t: &str| parse_buffer(20, &unhex(&format!("4302ff68c700000000237723{t}"))).unwrap()[0].time;
        // month 13, 30 February, 29 February 2027, 24 h, 60 min, 60 s, not BCD, zero
        for t in [
            "2613271027427281",
            "2602301027427281",
            "2702291027427281",
            "2612272427427281",
            "2612271060427281",
            "2612271027607281",
            "261a271027427281",
            "2612271027427fa1",
            "26122710274272a1",
            "0000000000000000",
        ] {
            assert_eq!(time(t), None, "{t}");
        }
        assert!(time("2802291027427281").is_some() && time("9912312359599997").is_some());
    }
}
