//! Password of the CPU protection level (S7-300/400): Userdata function group 5,
//! subfunction 0x01. It is valid for one connection, until the connection ends.
//! The password goes to the CPU masked, not encrypted: everybody who can read
//! the network traffic can read it.

use std::fmt;
use std::time::Duration;

use crate::error::{io, local, Error, Result};
use crate::userdata::{userdata_err, userdata_req, UD_TS_OCTET};
use crate::wire::Conn;

const GROUP_SECURITY: u8 = 0x05;
const SUB_PASSWORD: u8 = 0x01;

/// After a refused password the client does not connect again before this time.
pub(crate) const PASSWORD_RETRY: Duration = Duration::from_secs(30);

/// A CPU password. `Debug` does not show it.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct Password(String);

impl Password {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The 8 bytes of the request: filled with spaces, each byte XOR 0x55 and
    /// XOR the masked byte two places before.
    pub(crate) fn encode(&self) -> Result<[u8; 8]> {
        let mut b = [b' '; 8];
        for (i, c) in self.0.chars().enumerate() {
            // the text of the error must not show the password
            let c = u8::try_from(c).map_err(|_| local("CPU password: only Latin-1 characters are possible"))?;
            *b.get_mut(i).ok_or_else(|| local("CPU password: more than 8 characters"))? = c;
        }
        for i in 0..8 {
            b[i] ^= 0x55 ^ if i > 1 { b[i - 2] } else { 0 };
        }
        Ok(b)
    }
}

impl From<&str> for Password {
    fn from(s: &str) -> Self {
        Password(s.to_string())
    }
}

impl fmt::Debug for Password {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(if self.is_empty() { "none" } else { "***" })
    }
}

impl Conn {
    /// Gives the password of the protection level to the CPU. The access rights
    /// are valid for this connection only.
    pub(crate) fn login(&mut self, password: &Password) -> Result<()> {
        let (param, data) = userdata_req(GROUP_SECURITY, SUB_PASSWORD, UD_TS_OCTET, Some(&password.encode()?));
        let r = self.round_trip_owned(0x07, &param, &data)?;
        if r.rosctr != 0x07 || r.param.len() < 12 {
            return Err(io("CPU password: unexpected answer"));
        }
        match userdata_err(&r.param) {
            // this connection has the rights already, or the CPU has no password
            None | Some(Error::Userdata(0xD603..=0xD605)) => Ok(()),
            Some(e) => Err(e.context("CPU password")),
        }
    }
}
