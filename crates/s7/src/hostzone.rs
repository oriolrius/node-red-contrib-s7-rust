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

/// What the zone was made from: TZ, or the change time of /etc/localtime.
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
            Some(k) if k.source == source => k.zone,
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
                None => TimeZone::posix(s.trim_ascii()).ok(),
            },
        },
    }
}

/// The zone of the system by its name, when TZ or /etc/localtime cannot be used.
fn system_zone() -> Option<TimeZone> {
    if fs::read_link(LOCALTIME).is_ok() {
        if let Some(z) = File::open(LOCALTIME).ok().and_then(read_zone) {
            return Some(z);
        }
    }
    let name = fs::read_to_string("/etc/timezone").ok()?;
    read_zone(open_zone(name.trim(), &DIRS[..1])?)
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
}
