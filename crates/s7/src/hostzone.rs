//! The local time zone of the host: the variable TZ (a file of the zone database, an
//! absolute path or a POSIX rule), else /etc/localtime. A TZ that is not valid counts as
//! the zone of the system. The last choice is UTC.

use std::cell::RefCell;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime};

use jiff::tz::TimeZone;

const DIRS: [&str; 4] = ["/usr/share/zoneinfo", "/share/zoneinfo", "/etc/zoneinfo", "/usr/share/lib/zoneinfo"];
const LOCALTIME: &str = "/etc/localtime";
/// How long a zone is used before TZ and /etc/localtime are looked at again.
const RECHECK: Duration = Duration::from_secs(1);

/// What the zone was made from: TZ, or the change time of /etc/localtime (None: no such
/// file; the zone comes from another file and is read again at each check).
#[derive(PartialEq)]
enum Source {
    Env(String),
    File(Option<SystemTime>),
}

struct Cached {
    zone: TimeZone,
    source: Source,
    checked: Instant,
}

thread_local! {
    static CACHE: RefCell<Option<Cached>> = const { RefCell::new(None) };
}

/// The local zone of the host now.
pub(crate) fn host_zone() -> TimeZone {
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if let Some(k) = c.as_ref().filter(|k| k.checked.elapsed() < RECHECK) {
            return k.zone.clone();
        }
        let tz = std::env::var("TZ").ok();
        let source = match &tz {
            Some(s) => Source::Env(s.clone()),
            None => Source::File(fs::symlink_metadata(LOCALTIME).and_then(|m| m.modified()).ok()),
        };
        let zone = match c.take() {
            Some(k) if k.source == source && source != Source::File(None) => k.zone,
            _ => from_tz(tz.as_deref(), &DIRS).or_else(system_zone).unwrap_or(TimeZone::UTC),
        };
        *c = Some(Cached { zone: zone.clone(), source, checked: Instant::now() });
        zone
    })
}

fn from_tz(tz: Option<&str>, dirs: &[&str]) -> Option<TimeZone> {
    match tz {
        Some("") => Some(TimeZone::UTC),
        None | Some("localtime") => read_zone(File::open(LOCALTIME).ok()?),
        Some(s) => match s.strip_prefix(':') {
            Some(name) => read_zone(open_zone(name, dirs)?),
            None => match open_zone(s, dirs) {
                Some(f) => read_zone(f),
                None => TimeZone::posix(&posix_rule(s.trim_matches(|c: char| c.is_ascii_whitespace()))?).ok(),
            },
        },
    }
}

/// The zone of the system by its name (/etc/localtime, /etc/timezone, or the
/// configuration of OpenWrt), when TZ or /etc/localtime cannot be used.
fn system_zone() -> Option<TimeZone> {
    read_zone(open_zone(&iana_time_zone::get_timezone().ok()?, &DIRS[..1])?)
}

/// Opens a file of the zone database ("Europe/Madrid", also "posix/Europe/Madrid") or
/// an absolute path.
fn open_zone(name: &str, dirs: &[&str]) -> Option<File> {
    if Path::new(name).is_absolute() {
        return File::open(name).ok();
    }
    dirs.iter().find_map(|d| File::open(Path::new(d).join(name)).ok())
}

fn read_zone(mut f: File) -> Option<TimeZone> {
    let mut b = Vec::new();
    f.read_to_end(&mut b).ok()?;
    TimeZone::tzif("Local", &b).ok()
}

/// Checks a POSIX rule ("CET-1CEST,M3.5.0,M10.5.0/3") and writes it in the strict form
/// that jiff reads. Numbers can have any count of digits; names have 3 to 7 characters;
/// a rule with DST needs its two dates; no hours below 0 or after 24.
fn posix_rule(s: &str) -> Option<String> {
    let mut c = Rule(s);
    c.name()?;
    let std = c.offset()?;
    let mut out = format!("STD{}", hms(std));
    if c.0.is_empty() {
        return Some(out);
    }
    c.name()?;
    let dst = if c.0.starts_with(',') { std - 3600 } else { c.offset()? };
    out += &format!("DST{}", hms(dst));
    for _ in 0..2 {
        if !c.tag(',') {
            return None;
        }
        out += &format!(",{}/{}", c.day()?, hms(if c.tag('/') { c.time(24)? } else { 7200 }));
    }
    c.0.is_empty().then_some(out)
}

/// Seconds as "[-]hh:mm:ss".
fn hms(secs: i32) -> String {
    let a = secs.abs();
    format!("{}{:02}:{:02}:{:02}", if secs < 0 { "-" } else { "" }, a / 3600, a / 60 % 60, a % 60)
}

/// The part of a POSIX rule that is not read yet.
struct Rule<'a>(&'a str);

impl Rule<'_> {
    fn tag(&mut self, c: char) -> bool {
        let rest = self.0.strip_prefix(c);
        self.0 = rest.unwrap_or(self.0);
        rest.is_some()
    }

    /// A number up to `max`.
    fn int(&mut self, max: i32) -> Option<i32> {
        let n = self.0.bytes().take_while(u8::is_ascii_digit).count();
        let (d, rest) = self.0.split_at(n);
        self.0 = rest;
        d.parse().ok().filter(|v| *v <= max)
    }

    /// "ABC" or "<+01>".
    fn name(&mut self) -> Option<()> {
        let name;
        if self.tag('<') {
            (name, self.0) = self.0.split_once('>')?;
        } else {
            (name, self.0) = self.0.split_at(self.0.bytes().take_while(u8::is_ascii_alphabetic).count());
        }
        let ok = name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'-');
        (ok && (3..=7).contains(&name.len())).then_some(())
    }

    /// "hh[:mm[:ss]]" in seconds.
    fn time(&mut self, max_hour: i32) -> Option<i32> {
        let h = self.int(max_hour)?;
        let m = if self.tag(':') { self.int(59)? } else { return Some(h * 3600) };
        let s = if self.tag(':') { self.int(59)? } else { 0 };
        Some(h * 3600 + m * 60 + s)
    }

    /// Offset with a sign, positive west of UTC.
    fn offset(&mut self) -> Option<i32> {
        let west = !self.tag('-');
        if west {
            self.tag('+');
        }
        let t = self.time(23)?;
        Some(if west { t } else { -t })
    }

    /// "Mm.w.d", "Jn" (1–365) or "n" (0–365).
    fn day(&mut self) -> Option<String> {
        if self.tag('M') {
            let m = self.int(12)?;
            let w = self.tag('.').then(|| self.int(5))??;
            let d = self.tag('.').then(|| self.int(6))??;
            (m > 0 && w > 0).then(|| format!("M{m}.{w}.{d}"))
        } else if self.tag('J') {
            self.int(365).filter(|n| *n > 0).map(|n| format!("J{n}"))
        } else {
            self.int(365).map(|n| n.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::Timestamp;

    fn offset(z: Option<TimeZone>) -> Option<i32> {
        z.map(|z| z.to_offset(Timestamp::UNIX_EPOCH).seconds())
    }

    /// A TZif file (version 2) with one offset and the same POSIX rule.
    fn tzif(secs: i32, rule: &str) -> Vec<u8> {
        let mut block = b"TZif2".to_vec();
        block.extend([0; 15]);
        for n in [0u32, 0, 0, 0, 1, 4] {
            block.extend(n.to_be_bytes()); // isut, isstd, leap, transitions, types, name bytes
        }
        block.extend(secs.to_be_bytes());
        block.extend([0, 0]);
        block.extend(b"TST\0");
        let mut b = block.clone();
        b.extend(block);
        b.extend(format!("\n{rule}\n").bytes());
        b
    }

    #[test]
    fn tz_variable() {
        let dir = std::env::temp_dir().join(format!("s7rs-zone-{}", std::process::id()));
        fs::create_dir_all(dir.join("posix/Test")).unwrap();
        let file = dir.join("posix/Test/Zone");
        fs::write(&file, tzif(7200, "TST-2")).unwrap();
        fs::write(dir.join("bad"), b"no zone").unwrap();
        let d = ["/nonexistent", dir.to_str().unwrap()];
        let path = file.to_str().unwrap();
        // files: any name below the database, with and without ":", and absolute paths
        for tz in ["posix/Test/Zone", ":posix/Test/Zone", path, &format!(":{path}")] {
            assert_eq!(offset(from_tz(Some(tz), &d)), Some(7200), "{tz}");
        }
        assert_eq!(offset(from_tz(Some(""), &d)), Some(0));
        assert_eq!(offset(from_tz(Some(" CET-1CEST,M3.5.0,M10.5.0/3 "), &d)), Some(3600));
        assert_eq!(offset(from_tz(Some("<+0530>-5:30"), &d)), Some(19_800));
        // not valid: the caller uses the zone of the system
        for tz in ["Foo/Bar", "posix/Test/zone", ":CET-1", "bad", "posix"] {
            assert!(from_tz(Some(tz), &d).is_none(), "{tz}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn posix_rules() {
        for (s, want) in [
            ("UTC+5:3", "STD05:03:00"),
            ("<-03>3", "STD03:00:00"),
            ("ABC5DEF,M3.2.0/2:0,M11.1.0", "STD05:00:00DST04:00:00,M3.2.0/02:00:00,M11.1.0/02:00:00"),
            ("IST-1GMT0,M10.5.0,M3.5.0/1", "STD-01:00:00DST00:00:00,M10.5.0/02:00:00,M3.5.0/01:00:00"),
            ("ABC-0:30DEF,J060/24,0299/1:2:3", "STD-00:30:00DST-01:30:00,J60/24:00:00,299/01:02:03"),
        ] {
            assert_eq!(posix_rule(s).as_deref(), Some(want), "{s}");
            assert!(TimeZone::posix(want).is_ok(), "{want}");
        }
        for s in [
            "",
            "AB5",
            "ABCDEFGH5",
            "<A_C>5",
            "<ABC",
            "ABC",
            "ABC24",
            "ABC5:60",
            "ABC5DEF",
            "ABC5DEF,M3.2.0",
            "ABC5é",
            "éé5",
            "ABC5DEF,M3.2.0/25,M11.1.0",
            "ABC5DEF,M3.2.0/-1,M11.1.0",
            "ABC5DEF,M13.2.0,M11.1.0",
            "ABC5DEF,M3.6.0,M11.1.0",
            "ABC5DEF,M3.2.7,M11.1.0",
            "ABC5DEF,J0,J300",
            "ABC5DEF,1,366",
            "ABC5DEF,1,300,",
            "ABC99999999999",
        ] {
            assert_eq!(posix_rule(s), None, "{s}");
        }
    }
}
