#!/usr/bin/env node
// Generates the VAPID key pair the daily note signs its pushes with (RFC 8292). Run once:
//   node scripts/generate-vapid-keys.mjs
// then set the two printed values as Vercel environment variables. Keep the private key
// secret; the public key is shipped to the browser to subscribe. Changing the pair later
// invalidates every existing subscription, so readers would have to turn the note on again.
import { generateKeyPairSync } from "node:crypto";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = privateKey.export({ format: "jwk" });
const b64 = (s) => Buffer.from(s, "base64");
const publicKey = Buffer.concat([Buffer.from([4]), b64(jwk.x), b64(jwk.y)])
  .toString("base64")
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/, "");

console.log(`NEXT_PUBLIC_VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${jwk.d}`);
