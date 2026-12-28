---
title: Questions and answers
description: Short answers about platforms, simulators, licenses and the limits of the S7 nodes.
---

### Does it work on a Raspberry Pi or on Windows?

No. The binaries are for Linux on x86-64. On Windows, use WSL2 or Docker.

### Do I need a license of Siemens?

Not for the communication: the CPU has the connections. You need TIA Portal or STEP 7 to change the settings of the PLC.

### Can I test without a PLC?

Yes, with a simulator:

| Simulator | CPUs | Reachable from Node-RED |
|---|---|---|
| PLCSIM Advanced | S7-1500, S7-1200 G2 | yes, with the *PLCSIM Virtual Ethernet Adapter* |
| S7-PLCSIM V5.4 | S7-300, S7-400 | with an additional tool as NetToPLCsim |

The normal S7-PLCSIM of TIA Portal has no network interface.

### Can it stop the CPU or load a program?

No. The addon does not have these functions, thus a flow cannot start them by mistake.

### Is it better than OPC UA?

It is different. OPC UA is an open standard, with security and types, and has a good Node-RED package. It needs an S7-1500 or a new S7-1200, a license and a configuration in the PLC.
S7CommPlus and S7comm need less in the PLC, and S7comm also works with old CPUs.

### Can two Node-RED instances use the same PLC?

Yes. Each one uses its own connections. Both can write: the last write wins.

### How many tags can I read?

There is no fixed limit. The PLC and the PDU decide the time: read [Performance](/node-red-contrib-s7-rust/guides/production/#performance).

### How fast can I read?

As fast as the PLC answers, usually some milliseconds. A value that changes faster than the PLC cycle does not exist outside the PLC. For exact times of fast events, let the PLC record them, and send the block with [BSEND](/node-red-contrib-s7-rust/nodes/bsend-brcv/).

### Do my values go to the internet?

No. The package talks only to the PLC. It sends no usage data.

### Can I use it in a commercial product?

Yes. The license is LGPL-3.0-only. You can use the package in closed flows and applications. If you distribute a changed version of the package, you must publish the source of your changes under the same license.
