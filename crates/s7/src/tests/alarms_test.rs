//! Alarms (Userdata group 4) against the fake CPU.

use std::time::{Duration, Instant};

use super::{opts, start_fake, unhex};
use crate::fakecpu::FakeCpu;
use crate::wire::{Conn, DialOptions};
use crate::{Alarm, AlarmEvent, AlarmId, AlarmKind, AlarmState, Alarms, Client, Error};

fn start() -> (Alarms, Conn, FakeCpu) {
    let (f, addr) = start_fake(240);
    f.set_alarms(true);
    let o = || DialOptions { timeout: Duration::from_millis(300), ..opts(&addr) };
    (Alarms::open(&Client::new(o())).unwrap(), Conn::dial(&o()).unwrap(), f)
}

/// The next events, as many as `n`, and no more in the next 50 ms.
fn events(a: &mut Alarms, n: usize) -> Vec<AlarmEvent> {
    let t = Instant::now();
    let mut out = Vec::new();
    while out.len() < n && t.elapsed() < Duration::from_secs(3) {
        out.extend(a.next(Duration::from_millis(20)).unwrap());
    }
    out.extend(a.next(Duration::from_millis(50)).unwrap());
    assert_eq!(out.len(), n, "{out:?}");
    out
}

fn one(a: &mut Alarms) -> Alarm {
    match events(a, 1).remove(0) {
        AlarmEvent::Alarm(x) => x,
        e => panic!("{e:?}"),
    }
}

fn id(n: u32) -> AlarmId {
    AlarmId { ev_id: 0x6000_0000 + n, signal: 0 }
}

#[test]
fn alarm_s_and_sq() {
    let (mut a, mut c, f) = start();
    assert_eq!(a.active().unwrap(), (vec![], vec![]));
    // with acknowledgement: comes, goes, is acknowledged
    f.raise_alarm(id(1).ev_id, true, true, &[1, 2, 3]);
    let x = one(&mut a);
    assert_eq!((x.id, x.kind, x.state, x.acked), (id(1), AlarmKind::S, AlarmState::Coming, false));
    assert_eq!(x.coming.unwrap().values, vec![vec![1, 2, 3]]);
    f.raise_alarm(id(1).ev_id, false, true, &[4]);
    let x = one(&mut a);
    assert_eq!((x.state, x.acked, x.coming), (AlarmState::Going, false, None));
    assert_eq!(c.active_alarms().unwrap()[0].state, AlarmState::Going); // the CPU keeps it
    assert_eq!(a.acknowledge(&[id(9), id(1)]).unwrap(), [0x0A, 0xFF]);
    let x = one(&mut a); // not the refused one
    assert_eq!((x.id, x.state, x.acked), (id(1), AlarmState::Acknowledged, true));
    assert_eq!(c.active_alarms().unwrap(), vec![]);
    // without acknowledgement
    f.raise_alarm(id(2).ev_id, true, false, &[]);
    assert!(one(&mut a).acked);
    f.raise_alarm(id(2).ev_id, false, false, &[]);
    assert_eq!(one(&mut a).state, AlarmState::Going);
    assert_eq!(f.errors(), Vec::<String>::new());
}

#[test]
fn alarm_list_in_more_data_units() {
    let (mut a, mut c, f) = start();
    for n in 0..60 {
        f.raise_alarm(id(n).ev_id, true, n % 2 == 0, &vec![n as u8; (n % 5) as usize]);
    }
    let l = c.active_alarms().unwrap();
    assert_eq!(l.iter().map(|x| x.id).collect::<Vec<_>>(), (0..60).map(id).collect::<Vec<_>>());
    assert_eq!(l[13].coming.as_ref().unwrap().values, vec![vec![13; 3]]);
    assert!(f.follow_ups() > 0);
    // the alarms that come before the answer stay in the queue
    assert_eq!(a.active().unwrap(), (l.clone(), vec![]));
    assert_eq!(events(&mut a, 60).len(), 60);
    // more ids than one request of 240 bytes takes
    let ids: Vec<AlarmId> = l.iter().map(|x| x.id).collect();
    assert_eq!(a.acknowledge(&ids).unwrap(), vec![0xFF; 60]);
    assert_eq!(events(&mut a, 30).len(), 30); // the others needed none
}

#[test]
fn alarm_mode_change_and_lost_connection() {
    let (mut a, _c, f) = start();
    f.restart();
    assert_eq!(events(&mut a, 3), [0, 1, 2].map(AlarmEvent::Mode));
    // a message that nobody knows does not end the connection
    f.send_alarm(0x12, &[1; 11]);
    assert!(matches!(events(&mut a, 1)[0], AlarmEvent::Unknown(_)));
    f.drop_connections();
    let t = Instant::now();
    while a.next(Duration::from_millis(20)).is_ok() {
        assert!(t.elapsed() < Duration::from_secs(2));
    }
}

#[test]
fn alarm_8_signals() {
    let (mut a, _c, f) = start();
    let msg =
        |on: &str, going: &str, coming: &str| unhex(&format!("26122622513620470001120a160100000005{on}{on}{going}{coming}ff0400080a"));
    let list = |e: Vec<AlarmEvent>| -> Vec<(String, AlarmState, bool)> {
        e.into_iter()
            .map(|e| match e {
                AlarmEvent::Alarm(a) => (a.id.to_string(), a.state, a.acked),
                e => panic!("{e:?}"),
            })
            .collect()
    };
    // signals 1 and 3 come, then 1 goes and 8 comes
    f.send_alarm(0x05, &msg("05", "ff", "fa"));
    let s = |t: &str| t.to_string();
    assert_eq!(list(events(&mut a, 2)), [(s("0x00000005/1"), AlarmState::Coming, false), (s("0x00000005/3"), AlarmState::Coming, false)]);
    f.send_alarm(0x05, &msg("84", "fe", "7a"));
    assert_eq!(list(events(&mut a, 2)), [(s("0x00000005/1"), AlarmState::Going, false), (s("0x00000005/8"), AlarmState::Coming, false)]);
    f.send_alarm(0x0C, &unhex("2612262251362047090112081900000000050104"));
    assert_eq!(list(events(&mut a, 1)), [(s("0x00000005/3"), AlarmState::Acknowledged, true)]);
}

// captured from a CPU 414-3 in S7-PLCSIM V5.4: ALARM (SFB 33) has its own subfunction
#[test]
fn alarm_of_sfb_33() {
    let (mut a, _c, f) = start();
    f.send_alarm(0x04, &unhex("26122710185412214001120a1602000000060100fefeff04002011223344ff0400100000"));
    let x = one(&mut a);
    assert_eq!((x.id.to_string(), x.kind, x.state, x.acked), ("0x00000006/1".into(), AlarmKind::Eight, AlarmState::Coming, false));
    assert_eq!(x.coming.unwrap().values, [vec![0x11, 0x22, 0x33, 0x44], vec![0, 0]]);
}

#[test]
fn alarms_refused() {
    let (_f, addr) = start_fake(240); // like an S7-1500
    let e = Alarms::open(&Client::new(opts(&addr))).err().unwrap();
    assert!(e.is_device_error(), "{e}");
    assert!(matches!(Conn::dial(&opts(&addr)).unwrap().active_alarms(), Err(Error::Userdata(0x8104))));
}

// review of #55
#[test]
fn alarm_between_the_lists_is_not_lost() {
    let (mut a, _c, f) = start();
    f.alarm_between_lists(0x11, &unhex("26122622513620470001120a16016000000101010100ff0400080a"));
    let (list, later) = a.active().unwrap();
    assert_eq!(list, vec![]);
    assert_eq!(later.len(), 1);
    assert!(matches!(&later[0], AlarmEvent::Alarm(x) if x.id == id(1) && x.state == AlarmState::Coming));
    assert_eq!(a.take(), later); // for the receivers that were there before
                                 // its acknowledgement gives an event: it is a known alarm
    f.send_alarm(0x0C, &unhex("2612262251362047090112081900600000010001"));
    assert_eq!(one(&mut a).state, AlarmState::Acknowledged);
}

// review of #55: signal 1 waits only for the acknowledgement of its going event
#[test]
fn alarm_8_list_keeps_both_acknowledgements() {
    let (mut a, mut c, f) = start();
    f.set_alarm8_list(&unhex("0001ff09000c0a000002000000050000feff"));
    let (l, _) = a.active().unwrap();
    assert_eq!(l, c.active_alarms().unwrap());
    assert_eq!((l.len(), l[0].id.to_string(), l[0].state, l[0].acked), (1, "0x00000005/1".into(), AlarmState::Going, false));
    f.send_alarm(0x0C, &unhex("2612262251362047090112081900000000050100"));
    assert_eq!(one(&mut a).state, AlarmState::Acknowledged);
}

// review of #55: messages without an event do not keep the caller
#[test]
fn alarm_flood_returns_to_the_caller() {
    let (mut a, _c, f) = start();
    let p = unhex("2612262251362047090112081900000000050100");
    let done = std::sync::atomic::AtomicBool::new(false);
    std::thread::scope(|s| {
        s.spawn(|| {
            for _ in 0..200_000 {
                if done.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                f.send_alarm(0x0C, &p);
            }
        });
        std::thread::sleep(Duration::from_millis(50));
        for _ in 0..5 {
            let t = Instant::now();
            assert_eq!(a.next(Duration::from_millis(10)).unwrap(), vec![]);
            assert!(t.elapsed() < Duration::from_millis(200), "{:?}", t.elapsed());
        }
        done.store(true, std::sync::atomic::Ordering::SeqCst);
        f.drop_connections(); // the sender can wait for a full socket
    });
}

// review of #55: more events than the queue takes, in one burst
#[test]
fn alarm_burst_keeps_all_events() {
    let (mut a, _c, f) = start();
    for n in 0..200 {
        let on = if n % 2 == 0 { "ff" } else { "00" };
        let items: String = (1..=10).map(|i| format!("120a1600{i:08x}{on}{on}ffff")).collect();
        f.send_alarm(0x05, &unhex(&format!("2612262251362047000a{items}")));
    }
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(events(&mut a, 200 * 80).len(), 16_000);
}
