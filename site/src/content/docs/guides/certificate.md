---
title: Check the PLC certificate
description: Make sure that TLS connects to your PLC. Pinned fingerprint, trusted certificate or project CA.
---

TLS encrypts the data. Without a check of the certificate it does not prove **who** is at the other side: a device between Node-RED and the PLC can show its own
certificate, and read the password. The default is *not checked*.

## Which check?

| | Pinned fingerprint | Trusted certificate or project CA |
|---|---|---|
| The node compares | the SHA-256 of the certificate | the signature, the dates and the name |
| Use it for | one PLC, or some of them | many PLCs of one TIA Portal project |
| A new certificate in the PLC | needs the new fingerprint | works when the same CA signs it |
| An expired certificate | works | does not work |

If you are not sure, use the pinned fingerprint.

## Pin the fingerprint

:::caution[Set the check before the password]
An endpoint without a check sends its login to the device that answers. For the first contact, use an endpoint **without user and password**, and no
flow that writes. Fill in the password after step 5.
:::

1. In the endpoint, turn on **TLS 1.3**. Leave **PLC certificate** at *not checked*, and **User** and **Password** empty. **Deploy**. The
   endpoint connects also when the CPU needs a password: then only the reads fail.
2. Open the endpoint again and select **Read from the PLC**.

   ![The certificate of the PLC in the endpoint form](../../../assets/shots/certificate.png)

3. Compare the SHA-256 with the certificate in TIA Portal: CPU properties → **Protection & Security** → **Certificate manager**. Do not skip this: the certificate
   that you see now can be from another device.
4. Select **Use this certificate**. It fills in the fingerprint and the PEM text. It does not turn on the check.
5. Set **PLC certificate** to *pinned fingerprint*. Deploy. Now you can fill in the password.

When you already have the fingerprint from TIA Portal, steps 1 to 4 are not necessary: turn on **TLS 1.3**, set **PLC certificate** to *pinned fingerprint* (then the
field **SHA-256** shows), and write the fingerprint. Deploy. Then fill in the password.

## Trust the CA of the project

1. In TIA Portal, use the global security settings for the certificate manager, and let the CA of the project sign the certificates of the PLCs.
2. Export the CA certificate in PEM format.
3. In the endpoint, turn on **TLS 1.3**, set **PLC certificate** to *trusted certificate or project CA* and paste the PEM text.
4. The certificate must contain the **Host** of the endpoint. When Node-RED uses another address (NAT, DNS name), write the name or IP address of the certificate in
   **Certificate name**.

The node checks the dates and the signature. It does not check revocation lists (CRL, OCSP).

## When the PLC gets a new certificate

A download of the hardware configuration can make a new certificate. The endpoint then stays disconnected, and the error shows the fingerprint that it got.

1. Open the endpoint and select **Read from the PLC**. It shows the refused certificate, with a warning.
2. Compare it with TIA Portal.
3. Select **Use this certificate**, and deploy.

For a planned change, add the second fingerprint before the download: the field accepts more than one, with commas.

:::note
**Read from the PLC** uses the **deployed** endpoint. When you change the host, deploy first.
:::

You can also read the certificate in a flow, with [s7 info](/node-red-contrib-s7-rust/nodes/info/) → `certificate`. `notAfter` is the last valid date: use it for a warning.
