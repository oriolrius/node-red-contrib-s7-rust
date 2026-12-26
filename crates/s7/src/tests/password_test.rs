//! Password of the protection level against the fake CPU.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::{hex, opts, start_fake, unhex};
use crate::endpoint::{dial_options, EndpointConfig};
use crate::fakecpu::AREA_DB;
use crate::security::Password;
use crate::wire::{Conn, DialOptions, Item};
use crate::{Alarms, Client, Cyclic, Error};

/// "s7test" as the simulated CPU 319-3 got it in the probe.
const MASKED: &str = "2662075221735406";

fn config(cpu: &str, password: &str) -> EndpointConfig {
    EndpointConfig { host: "plc".into(), cpu: cpu.into(), password: password.into(), ..Default::default() }
}

#[test]
fn password_bytes() {
    assert_eq!(hex(&Password::from("s7test").encode().unwrap()), MASKED);
    assert_eq!(hex(&Password::from("").encode().unwrap()), "7575000075750000");
    assert!(Password::from("12345678").encode().is_ok());
    for bad in ["123456789", "contra\u{20ac}"] {
        let e = dial_options(&config("300", bad)).unwrap_err();
        assert!(matches!(e.root(), Error::Local(_)) && !e.to_string().contains(bad), "{e}");
    }
    // never in a debug text
    assert!(!format!("{:?} {:?}", config("300", "s7test"), dial_options(&config("400", "s7test")).unwrap().0).contains("s7test"));
    // the S7-1200/1500 do not have this service: a stored password must not stop the connection
    for (cpu, used) in [("300", true), ("400", true), ("", true), ("1500", false), ("1200", false), ("logo", false)] {
        assert_eq!(!dial_options(&config(cpu, "s7test")).unwrap().0.password.is_empty(), used, "{cpu}");
    }
}

#[test]
fn password_on_every_connection() {
    let (f, addr) = start_fake(240);
    f.add_db(1, 4);
    f.set_password(&unhex(MASKED));
    f.set_cyclic(true, 4);
    f.set_alarms(true);
    let frames = Arc::new(Mutex::new(Vec::new()));
    let fr = frames.clone();
    let trace: crate::wire::TraceFn = Arc::new(move |_, b| fr.lock().unwrap().push(hex(b)));
    let c = Client::new(DialOptions { password: "s7test".into(), trace: Some(trace), ..opts(&addr) });
    let read = || c.run(|cn| cn.read(&[Item::bytes(AREA_DB, 1, 0, 4)]));
    read().unwrap();
    let _cyc = Cyclic::open(&c).unwrap();
    let _al = Alarms::open(&c).unwrap();
    assert_eq!(f.logins(), [true; 3]);
    f.drop_connections();
    read().unwrap(); // again after a reconnect
    assert_eq!(f.logins(), [true; 4]);
    let frames = frames.lock().unwrap();
    assert!(!frames.is_empty() && !frames.iter().any(|x| x.contains(MASKED)), "the trace shows the password");
}

#[test]
fn password_refused() {
    let (f, addr) = start_fake(240);
    f.add_db(1, 4);
    f.set_password(&unhex(MASKED));
    let c = Client::new(DialOptions { password: "other".into(), ..opts(&addr) });
    for _ in 0..5 {
        let e = c.run(|cn| cn.read(&[Item::bytes(AREA_DB, 1, 0, 4)])).unwrap_err();
        assert_eq!(e.userdata_code(), Some(0xD602), "{e}");
        assert!(e.to_string().contains("password not correct"), "{e}");
        assert!(Cyclic::open(&c).is_err());
    }
    // one attempt only, the next one after PASSWORD_RETRY
    assert_eq!((f.logins(), f.conns()), (vec![false], 1));
}

#[test]
fn password_not_needed() {
    let (f, addr) = start_fake(240);
    // the CPU has no password (0xD605): the connection works
    Conn::dial(&DialOptions { password: "s7test".into(), timeout: Duration::from_secs(2), ..opts(&addr) }).unwrap();
    // no password in the options: no request
    Conn::dial(&opts(&addr)).unwrap();
    assert_eq!(f.logins(), [false]);
}
