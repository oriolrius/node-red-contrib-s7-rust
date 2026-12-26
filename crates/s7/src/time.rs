//! Date and time value of the crate: an instant with a UTC offset, and its
//! calendar fields. The calendar covers more than the PLC types need (a DTL with
//! garbage can have the year 65535), so no value from the wire panics or is
//! changed. `jiff` gives the rules of the host's local zone only.

pub use jiff::SignedDuration;

use jiff::tz::{AmbiguousOffset, TimeZone};
use jiff::Timestamp;

use crate::hostzone::host_zone;

const DAY: i64 = 86_400;
/// The Gregorian calendar, and the DST rules of a zone, repeat after 400 years.
const CYCLE: i64 = 146_097 * DAY;
const YEARS: std::ops::RangeInclusive<i64> = -262_142..=262_142;

/// An instant with the UTC offset of the zone it was read or made in.
/// Equality and order are those of the instant.
#[derive(Debug, Clone, Copy)]
pub struct Time {
    secs: i64, // since 1970-01-01 00:00:00 UTC
    nanos: u32,
    offset: i32, // seconds east of UTC
}

impl PartialEq for Time {
    fn eq(&self, o: &Time) -> bool {
        (self.secs, self.nanos) == (o.secs, o.nanos)
    }
}

impl Eq for Time {}

impl PartialOrd for Time {
    fn partial_cmp(&self, o: &Time) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}

impl Ord for Time {
    fn cmp(&self, o: &Time) -> std::cmp::Ordering {
        (self.secs, self.nanos).cmp(&(o.secs, o.nanos))
    }
}

/// Days since 1970-01-01 of a calendar date (month 1–12; the day may be out of
/// range). Algorithm: Howard Hinnant, "chrono-compatible low-level date algorithms".
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// Calendar date (year, month, day) of the days since 1970-01-01.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, doy - (153 * mp + 2) / 5 + 1)
}

/// True for a date that exists.
pub(crate) fn valid_date(y: i64, m: i64, d: i64) -> bool {
    (1..=12).contains(&m) && d >= 1 && YEARS.contains(&y) && civil_from_days(days_from_civil(y, m, d)) == (y, m, d)
}

/// A timestamp in the range of jiff with the same local rules as `secs`.
fn stamp(secs: i64) -> Timestamp {
    let (min, max) = (Timestamp::MIN.as_second() + CYCLE, Timestamp::MAX.as_second() - CYCLE);
    let s = if secs > max {
        max - CYCLE + (secs - max).rem_euclid(CYCLE)
    } else if secs < min {
        min + (secs - min).rem_euclid(CYCLE)
    } else {
        secs
    };
    Timestamp::from_second(s).unwrap_or(Timestamp::UNIX_EPOCH)
}

/// UTC offset (seconds) of the host's local zone at an instant.
fn local_offset(tz: &TimeZone, secs: i64) -> i32 {
    tz.to_offset(stamp(secs)).seconds()
}

/// Instant and UTC offset of a local wall-clock time, given as if it was UTC.
/// Overlap: the later instant. Gap: its first second is the instant of the change;
/// the rest is read with the offset in force at that time in UTC.
fn resolve_local(tz: &TimeZone, wall: i64) -> (i64, i32) {
    let dt = jiff::tz::Offset::UTC.to_datetime(stamp(wall));
    let off = match tz.to_ambiguous_timestamp(dt).offset() {
        AmbiguousOffset::Unambiguous { offset } => offset.seconds(),
        AmbiguousOffset::Fold { after, .. } => after.seconds(),
        AmbiguousOffset::Gap { before, .. } => {
            let before = before.seconds();
            let secs = wall - before as i64;
            if local_offset(tz, secs - 1) != before {
                let secs = wall - local_offset(tz, wall) as i64;
                return (secs, local_offset(tz, secs));
            }
            before
        }
    };
    (wall - off as i64, off)
}

impl Time {
    pub const UNIX_EPOCH: Time = Time { secs: 0, nanos: 0, offset: 0 };

    /// The current time, UTC.
    pub(crate) fn now_utc() -> Time {
        let t = Timestamp::now();
        // the clock of the host is after 1970: the fraction is not negative
        Time { secs: t.as_second(), nanos: t.subsec_nanosecond().unsigned_abs(), offset: 0 }
    }

    /// UTC time from calendar fields; month 1–12, the other fields may be out of
    /// range (they carry over). None when the result is outside the calendar.
    pub(crate) fn from_fields(y: i64, m: i64, d: i64, h: i64, mi: i64, s: i64, ns: i64) -> Option<Time> {
        if !YEARS.contains(&y) || !(1..=12).contains(&m) {
            return None;
        }
        let secs = days_from_civil(y, m, 1)
            .checked_add(d.checked_sub(1)?)?
            .checked_mul(DAY)?
            .checked_add(h.checked_mul(3600)?)?
            .checked_add(mi.checked_mul(60)?)?
            .checked_add(s)?
            .checked_add(ns.div_euclid(1_000_000_000))?;
        if !YEARS.contains(&civil_from_days(secs.div_euclid(DAY)).0) {
            return None;
        }
        Some(Time { secs, nanos: ns.rem_euclid(1_000_000_000) as u32, offset: 0 })
    }

    /// UTC time from Unix nanoseconds.
    pub fn from_unix_nanos(ns: i64) -> Time {
        Time { secs: ns.div_euclid(1_000_000_000), nanos: ns.rem_euclid(1_000_000_000) as u32, offset: 0 }
    }

    /// Unix nanoseconds; the nearest i64 when out of range.
    pub fn unix_nanos(&self) -> i64 {
        let n = self.secs as i128 * 1_000_000_000 + self.nanos as i128;
        n.clamp(i64::MIN as i128, i64::MAX as i128) as i64
    }

    /// The same instant with another UTC offset (seconds east).
    pub fn with_offset(&self, offset: i32) -> Time {
        Time { offset, ..*self }
    }

    /// The same instant in the host's local zone.
    pub(crate) fn to_local(self) -> Time {
        self.with_offset(local_offset(&host_zone(), self.secs))
    }

    /// Takes the UTC fields of `self` as wall-clock fields at a UTC offset.
    pub(crate) fn wall_at_offset(&self, offset: i32) -> Time {
        Time { secs: self.secs - offset as i64, nanos: self.nanos, offset }
    }

    /// Takes the UTC fields of `self` as wall-clock fields of the host's local zone.
    pub(crate) fn wall_in_local(&self) -> Time {
        let (secs, offset) = resolve_local(&host_zone(), self.secs);
        Time { secs, nanos: self.nanos, offset }
    }

    /// `self` − `earlier`.
    pub fn since(&self, earlier: &Time) -> SignedDuration {
        SignedDuration::new(self.secs - earlier.secs, self.nanos as i32 - earlier.nanos as i32)
    }

    /// UTC offset in seconds east.
    pub fn offset(&self) -> i32 {
        self.offset
    }

    fn wall(&self) -> i64 {
        self.secs + self.offset as i64
    }

    /// Calendar date (year, month, day).
    pub fn date(&self) -> (i64, i64, i64) {
        civil_from_days(self.wall().div_euclid(DAY))
    }

    /// Days since 1970-01-01 of the calendar date.
    pub(crate) fn epoch_days(&self) -> i64 {
        self.wall().div_euclid(DAY)
    }

    pub fn hour(&self) -> i64 {
        self.wall().rem_euclid(DAY) / 3600
    }

    pub fn minute(&self) -> i64 {
        self.wall().rem_euclid(3600) / 60
    }

    pub fn second(&self) -> i64 {
        self.wall().rem_euclid(60)
    }

    pub fn nanosecond(&self) -> u32 {
        self.nanos
    }

    /// Weekday: Sunday = 0 (1970-01-01 was a Thursday).
    pub fn weekday(&self) -> u32 {
        (self.epoch_days() + 4).rem_euclid(7) as u32
    }
}

impl std::ops::Add<SignedDuration> for Time {
    type Output = Time;
    fn add(self, d: SignedDuration) -> Time {
        let n = self.nanos as i64 + d.subsec_nanos() as i64;
        Time {
            secs: self.secs.saturating_add(d.as_secs()).saturating_add(n.div_euclid(1_000_000_000)),
            nanos: n.rem_euclid(1_000_000_000) as u32,
            offset: self.offset,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zone(posix: &str) -> TimeZone {
        TimeZone::posix(posix).unwrap()
    }

    fn at(y: i64, m: i64, d: i64, h: i64, mi: i64) -> i64 {
        Time::from_fields(y, m, d, h, mi, 0, 0).unwrap().secs
    }

    #[test]
    fn calendar() {
        for (y, m, d, days, wd) in [(1970, 1, 1, 0, 4), (2000, 2, 29, 11_016, 2), (1969, 12, 31, -1, 3), (2026, 11, 3, 20_760, 2)] {
            let t = Time::from_fields(y, m, d, 23, 59, 59, 0).unwrap();
            assert_eq!((t.epoch_days(), t.weekday(), t.date()), (days, wd, (y, m, d)));
        }
        // every day of two cycles, over the year 0
        let (mut last, start) = (civil_from_days(-800_000), -799_999);
        for z in start..start + 2 * 146_097 {
            let (y, m, d) = civil_from_days(z);
            assert!((y, m, d) > last && valid_date(y, m, d));
            assert_eq!(days_from_civil(y, m, d), z);
            last = (y, m, d);
        }
        assert!(!valid_date(2026, 2, 29) && valid_date(2028, 2, 29) && !valid_date(2100, 2, 29) && !valid_date(2026, 13, 1));
    }

    /// (hour, minute, offset) of a local wall-clock time.
    fn local(tz: &TimeZone, wall: i64) -> (i64, i64, i32) {
        let (secs, offset) = resolve_local(tz, wall);
        let t = Time { secs, nanos: 0, offset };
        (t.hour(), t.minute(), offset)
    }

    #[test]
    fn local_overlap_and_gap() {
        let madrid = zone("CET-1CEST,M3.5.0,M10.5.0/3");
        // overlap (25 Oct 2026, 02:00–03:00 twice): the later instant, +01:00
        assert_eq!(local(&madrid, at(2026, 10, 25, 1, 59)), (1, 59, 7200));
        assert_eq!(local(&madrid, at(2026, 10, 25, 2, 30)), (2, 30, 3600));
        // gap (29 Mar 2026, 02:00–03:00 does not exist)
        assert_eq!(local(&madrid, at(2026, 3, 29, 2, 0)), (2, 0, 3600));
        assert_eq!(local(&madrid, at(2026, 3, 29, 2, 30)), (1, 30, 3600));
        assert_eq!(local(&madrid, at(2026, 3, 29, 3, 0)), (3, 0, 7200));
        // the same rule south of the equator, before and after 2038 (chrono changed it there)
        let sydney = zone("AEST-10AEDT,M10.1.0,M4.1.0/3");
        for (y, d) in [(2026, 4), (2038, 3)] {
            assert_eq!(local(&sydney, at(y, 10, d, 2, 0)), (2, 0, 36_000));
            assert_eq!(local(&sydney, at(y, 10, d, 2, 30)), (1, 30, 36_000));
            assert_eq!(local(&sydney, at(y, 10, d, 3, 0)), (3, 0, 39_600));
        }
        // Chatham Islands: the change is at 02:45
        let chatham = zone("<+1245>-12:45<+1345>,M9.5.0/2:45,M4.1.0/3:45");
        assert_eq!(local(&chatham, at(2038, 9, 26, 2, 44)), (2, 44, 45_900));
        assert_eq!(local(&chatham, at(2038, 9, 26, 2, 45)), (2, 45, 45_900));
        assert_eq!(local(&chatham, at(2038, 9, 26, 3, 0)), (2, 0, 45_900));
        assert_eq!(local(&chatham, at(2038, 9, 26, 3, 45)), (3, 45, 49_500));
        let ny = zone("EST5EDT,M3.2.0,M11.1.0");
        assert_eq!(local(&ny, at(2026, 3, 8, 2, 0)), (2, 0, -5 * 3600));
        assert_eq!(local(&ny, at(2026, 3, 8, 2, 30)), (3, 30, -4 * 3600));
        assert_eq!(local(&ny, at(2026, 11, 1, 1, 30)), (1, 30, -5 * 3600));
    }

    /// Years outside the range of jiff keep the DST rules (garbage in a DTL).
    #[test]
    fn local_far_years() {
        let madrid = zone("CET-1CEST,M3.5.0,M10.5.0/3");
        for y in [9_600, 9_999, 10_000, 12_345, 65_535] {
            assert_eq!(local(&madrid, at(y, 7, 1, 12, 0)), (12, 0, 7200), "summer {y}");
            assert_eq!(local(&madrid, at(y, 1, 1, 12, 0)), (12, 0, 3600), "winter {y}");
        }
        let t = Time::from_fields(65_535, 7, 1, 12, 0, 0, 5).unwrap();
        assert_eq!((t.date(), t.hour(), t.nanosecond()), ((65_535, 7, 1), 12, 5));
        assert_eq!(t.unix_nanos(), i64::MAX);
        assert!(Time::from_fields(i64::MAX, 1, 1, 0, 0, 0, 0).is_none());
        assert!(Time::from_fields(2026, 1, i64::MAX, 0, 0, 0, 0).is_none());
    }
}
