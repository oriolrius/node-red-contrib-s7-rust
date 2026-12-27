//! PLC control and memory services. DANGEROUS: STOP and start change the CPU operating
//! mode and stop the machine. The memory services change the load memory. Only tested against the fake CPU; never use them against a
//! production PLC without an explicit operator decision. Frame layouts [std; nodes7, snap7, Wireshark s7comm]:
//!
//! ```text
//! STOP       job 0x29: 29 00 00 00 00 00 <len> "P_PROGRAM"
//! hot start  job 0x28: 28 00 00 00 00 00 00 FD <arglen BE=0> <len> "P_PROGRAM"
//! cold start job 0x28: 28 00 00 00 00 00 00 FD 00 02 "C " <len> "P_PROGRAM"
//! compress   job 0x28: 28 00 00 00 00 00 00 FD 00 00 <len> "_GARB"
//! RAM to ROM job 0x28: 28 00 00 00 00 00 00 FD 00 02 "EP" <len> "_MODU"
//! ```

use std::time::Duration;

use crate::error::{io, Result};
use crate::log::hex_spaced;
use crate::wire::{Conn, OwnedReply};

const PI_PROGRAM: &[u8] = b"P_PROGRAM";
const PI_COMPRESS: &[u8] = b"_GARB";
const PI_RAM_TO_ROM: &[u8] = b"_MODU";
/// The CPU answers a memory service only at its end: wait at least this long.
const MEMORY_TIMEOUT: Duration = Duration::from_secs(15);

pub fn plc_stop_param() -> Vec<u8> {
    let mut p = vec![0x29, 0x00, 0x00, 0x00, 0x00, 0x00, PI_PROGRAM.len() as u8];
    p.extend_from_slice(PI_PROGRAM);
    p
}

pub fn plc_start_param(cold: bool) -> Vec<u8> {
    pi_service_param(PI_PROGRAM, if cold { b"C " } else { b"" })
}

pub fn compress_param() -> Vec<u8> {
    pi_service_param(PI_COMPRESS, b"")
}

pub fn copy_ram_to_rom_param() -> Vec<u8> {
    pi_service_param(PI_RAM_TO_ROM, b"EP")
}

fn pi_service_param(name: &[u8], arg: &[u8]) -> Vec<u8> {
    let mut p = vec![0x28, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFD, 0x00, arg.len() as u8];
    p.extend_from_slice(arg);
    p.push(name.len() as u8);
    p.extend_from_slice(name);
    p
}

/// PLC control replies carry an optional second param byte: 0x02 already in
/// RUN (start), 0x07 already in STOP (stop) [snap7].
fn control_reply(func: u8, r: &OwnedReply) -> Result<bool> {
    let param = &r.param;
    // only an Ack or Ack-Data confirms it, not a Job (an echo of the request)
    if !matches!(r.rosctr, 0x02 | 0x03) {
        return Err(io(format!("unexpected reply type 0x{:02x}", r.rosctr)));
    }
    if param.is_empty() || param[0] != func {
        return Err(io(format!("unexpected reply param {}", hex_spaced(param))));
    }
    Ok(param.len() > 1 && matches!(param[1], 0x02 | 0x07))
}

impl Conn {
    /// Puts the CPU in STOP (PI service P_PROGRAM, job 0x29). Returns true
    /// when the CPU says it was already in STOP.
    pub fn stop_cpu(&mut self) -> Result<bool> {
        let r = self.round_trip_owned(0x01, &plc_stop_param(), &[]).map_err(|e| e.context("stop"))?;
        control_reply(0x29, &r)
    }

    /// Runs the CPU (PI service P_PROGRAM, job 0x28): hot start (warm
    /// restart), or cold start with `cold`. Returns true when the CPU says it
    /// was already in RUN.
    pub fn start_cpu(&mut self, cold: bool) -> Result<bool> {
        let r = self.round_trip_owned(0x01, &plc_start_param(cold), &[]).map_err(|e| e.context("start"))?;
        control_reply(0x28, &r)
    }

    /// Compresses the memory (PI service _GARB; S7-300/400): the CPU moves the blocks
    /// together, so that the free memory is one area.
    pub fn compress(&mut self) -> Result<()> {
        self.memory_service("compress", &compress_param())
    }

    /// Copies the work memory to the load memory (PI service _MODU; S7-300/400). The
    /// actual values of the DBs replace their load values. This cannot be undone.
    pub fn copy_ram_to_rom(&mut self) -> Result<()> {
        self.memory_service("copy RAM to ROM", &copy_ram_to_rom_param())
    }

    fn memory_service(&mut self, what: &str, param: &[u8]) -> Result<()> {
        let r = self.round_trip_slow(0x01, param, MEMORY_TIMEOUT).map_err(|e| e.context(what))?;
        control_reply(0x28, &r).map(|_| ())
    }
}
