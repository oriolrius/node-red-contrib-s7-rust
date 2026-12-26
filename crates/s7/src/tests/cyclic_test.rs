//! Cyclic data against the fake CPU.

use std::time::{Duration, Instant};

use super::{opts, start_fake};
use crate::cyclic::{Changes, Cyclic};
use crate::fakecpu::{FakeCpu, AREA_DB, AREA_FLAGS};
use crate::wire::{DialOptions, Item};
use crate::{Client, Error};

fn cyclic(pdu: u16, max: usize) -> (Cyclic, FakeCpu) {
    let (f, addr) = start_fake(pdu);
    f.set_cyclic(true, max);
    let c = Client::new(DialOptions { timeout: Duration::from_millis(300), ..opts(&addr) });
    (Cyclic::open(&c).unwrap(), f)
}

fn wait(c: &mut Cyclic, id: u64) -> Changes {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(3) {
        if let Some(v) = c.next(id, Duration::from_millis(20)).unwrap() {
            return v;
        }
    }
    panic!("no changes");
}

const FAST: Duration = Duration::from_millis(100);

#[test]
fn cyclic_values_and_changes() {
    let (mut c, f) = cyclic(240, 31);
    f.set_mem(AREA_FLAGS, 0, 10, &[1, 2, 0b100, 4]);
    let items = [Item::bytes(AREA_FLAGS, 0, 10, 2), Item::bit(AREA_FLAGS, 0, 12, 2), Item::bytes(AREA_FLAGS, 0, 900, 1)];
    let id = c.subscribe(&items, 5, FAST).unwrap();
    assert_eq!(f.cyclic_jobs(), 1);
    assert_eq!(c.next(id, Duration::ZERO).unwrap().unwrap(), vec![(0, Ok(vec![1, 2])), (1, Ok(vec![1])), (2, Ok(vec![0]))]);
    // nothing changed: notifications come, but no changes
    assert_eq!(c.next(id, Duration::from_millis(250)).unwrap(), None);
    f.set_mem(AREA_FLAGS, 0, 12, &[0]);
    assert_eq!(wait(&mut c, id), vec![(1, Ok(vec![0]))]);
    f.set_mem(AREA_FLAGS, 0, 900, &[7]);
    assert_eq!(wait(&mut c, id), vec![(2, Ok(vec![7]))]);
    c.unsubscribe(id).unwrap();
    assert_eq!(f.cyclic_jobs(), 0);
}

#[test]
fn cyclic_more_jobs_and_subscriptions() {
    let (mut c, f) = cyclic(240, 31);
    // 10 × 50 bytes do not fit in one notification of 240 bytes
    let items: Vec<Item> = (0..10).map(|i| Item::bytes(AREA_DB, 1, i * 100, 50)).collect();
    let a = c.subscribe(&items, 5, FAST).unwrap();
    assert_eq!(f.cyclic_jobs(), 4);
    let first = c.next(a, Duration::ZERO).unwrap().unwrap();
    assert_eq!(first.iter().map(|(i, _)| *i).collect::<Vec<_>>(), (0..10).collect::<Vec<_>>());
    let b = c.subscribe(&[Item::bytes(AREA_FLAGS, 0, 0, 1)], 5, FAST).unwrap();
    assert_eq!(wait(&mut c, b).len(), 1);
    // a change of one subscription arrives also while the other one is read
    f.set_mem(AREA_DB, 1, 950 - 50, &[9]);
    assert_eq!(c.next(b, Duration::from_millis(250)).unwrap(), None);
    let ch = wait(&mut c, a);
    assert_eq!((ch.len(), ch[0].0, ch[0].1.as_ref().unwrap()[0]), (1, 9, 9));
    c.unsubscribe(a).unwrap();
    assert_eq!(f.cyclic_jobs(), 1);
    f.set_mem(AREA_FLAGS, 0, 0, &[5]);
    assert_eq!(wait(&mut c, b), vec![(0, Ok(vec![5]))]);
    drop(c); // the CPU ends the jobs of a closed connection
    let t = Instant::now();
    while f.cyclic_jobs() > 0 && t.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(f.cyclic_jobs(), 0);
}

#[test]
fn cyclic_bad_address_does_not_hide_the_others() {
    let (mut c, f) = cyclic(240, 31);
    f.add_db(7, 10);
    // merged: DB7 bytes 6..12, but the DB has 10 bytes
    let items = [Item::bytes(AREA_DB, 7, 6, 2), Item::bytes(AREA_DB, 7, 10, 2), Item::bytes(AREA_DB, 99, 0, 1)];
    let id = c.subscribe(&items, 5, FAST).unwrap();
    let bad = || Err(Error::Item(0x0A));
    assert_eq!(c.next(id, Duration::ZERO).unwrap().unwrap(), vec![(0, Ok(vec![0, 0])), (1, bad()), (2, bad())]);
    assert_eq!(f.cyclic_jobs(), 1);
    // the DB gets longer, DB99 appears: the tags become good
    f.add_db(7, 20);
    assert_eq!(wait(&mut c, id), vec![(1, Ok(vec![0, 0]))]);
    // a merged item that fails later (the DB is loaded again with another length)
    let id2 = c.subscribe(&items[..2], 5, FAST).unwrap();
    assert_eq!(wait(&mut c, id2).len(), 2);
    f.add_db(7, 10);
    assert_eq!(wait(&mut c, id2), vec![(1, bad())]);
}

#[test]
fn cyclic_refused_and_lost() {
    let (mut c, f) = cyclic(240, 2);
    let items: Vec<Item> = (0..10).map(|i| Item::bytes(AREA_DB, 1, i * 100, 50)).collect();
    // four jobs needed, two free: the two that started are stopped again
    let e = c.subscribe(&items, 5, FAST).unwrap_err();
    assert_eq!(e.userdata_code(), Some(0xD805));
    assert_eq!((f.cyclic_jobs(), c.len()), (0, 0));
    let id = c.subscribe(&items[..1], 5, FAST).unwrap();
    wait(&mut c, id);
    // the CPU sends nothing any more, the TCP connection stays open
    f.set_cyclic_mute(true);
    let t = Instant::now();
    let e = loop {
        match c.next(id, Duration::from_millis(50)) {
            Ok(_) => assert!(t.elapsed() < Duration::from_secs(3)),
            Err(e) => break e,
        }
    };
    assert!(e.to_string().contains("no cyclic data"), "{e}");
    // a CPU without the service
    f.set_cyclic(false, 0);
    assert_eq!(c.subscribe(&items[..1], 5, FAST).unwrap_err().userdata_code(), Some(0x8104));
}
