# Security policy

## Supported versions

Only the latest minor release gets security fixes.

## Report a vulnerability

Do not open a public issue. Use GitHub private vulnerability reporting:
<https://github.com/oriolrius/node-red-contrib-s7-rust/security/advisories/new>
(**Security → Report a vulnerability** in this repository). You get an answer within 7 days.

Published advisories: <https://github.com/oriolrius/node-red-contrib-s7-rust/security/advisories>.

Include the version, the PLC model and firmware, and a capture or the steps to reproduce.
We fix confirmed issues in a new release and credit the reporter in the advisory, unless the
reporter asks us not to.

## Scope notes

- **S7comm** has no encryption and does not authenticate the PLC. The password of an S7-300/400 is
  masked, not encrypted. Keep PLC networks separate from untrusted networks.
- **S7CommPlus with TLS** does not check the PLC certificate by default: it then protects only
  against passive capture. The endpoint option "PLC certificate" adds the check (pinned fingerprint,
  or a trusted certificate / project CA). There is no revocation check (CRL, OCSP).
- **S7CommPlus without TLS** is not encrypted.
- Passwords are Node-RED credentials. Set `credentialSecret` in the Node-RED settings.
- The admin API routes use the Node-RED admin authentication (permission `s7rs-endpoint.read`)
  and allow read-only actions only. Without `adminAuth`, everyone who can open the editor can use them.
- The addon cannot stop or start the CPU, and cannot load or read program blocks.

How to use the nodes safely: <https://oriolrius.github.io/node-red-contrib-s7-rust/guides/security/>.
