import {
  type KeyObject,
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  randomBytes,
  sign,
} from "node:crypto";

// Web Push, server side, with no dependency: message encryption per RFC 8291 (aes128gcm,
// RFC 8188) and VAPID sender identification per RFC 8292. Server only. Kept free of `@/`
// imports so it can be exercised directly against the RFC 8291 test vector.

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string; // base64url, the browser's P-256 public key (65 bytes, uncompressed)
  auth: string; // base64url, the 16-byte auth secret
}

export interface VapidKeys {
  publicKey: string; // base64url, 65-byte uncompressed P-256 point
  privateKey: string; // base64url, 32-byte P-256 scalar
  subject: string; // "mailto:..." or an https URL, so a push service can reach the sender
}

// The record size we declare. A notification payload is far smaller than this, so the
// whole message is a single record.
const RECORD_SIZE = 4096;

export function b64urlDecode(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

export function b64urlEncode(value: Buffer | Uint8Array): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function hmac(key: Buffer, data: Buffer): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

// For tests only: a fixed sender key pair and salt so the output can be checked against
// the RFC's worked example. Production calls leave both unset and get fresh random values.
export interface EncryptOverrides {
  senderPrivateKey?: Buffer;
  salt?: Buffer;
}

// Encrypt a payload for one subscription. Returns the full aes128gcm body: the header
// (salt, record size, sender public key) followed by the single encrypted record.
export function encryptPayload(
  plaintext: Buffer,
  uaPublicB64: string,
  authSecretB64: string,
  overrides: EncryptOverrides = {},
): Buffer {
  const uaPublic = b64urlDecode(uaPublicB64);
  const authSecret = b64urlDecode(authSecretB64);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("Invalid subscription public key.");
  }
  if (authSecret.length !== 16) {
    throw new Error("Invalid subscription auth secret.");
  }

  const ecdh = createECDH("prime256v1");
  if (overrides.senderPrivateKey)
    ecdh.setPrivateKey(overrides.senderPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  // RFC 8291 section 3.4: mix the auth secret and both public keys into the input key.
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    uaPublic,
    asPublic,
  ]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));

  // RFC 8188: derive the content encryption key and nonce from a random salt.
  const salt = overrides.salt ?? randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(
    prk,
    Buffer.from("Content-Encoding: aes128gcm\0\x01", "utf8"),
  ).subarray(0, 16);
  const nonce = hmac(
    prk,
    Buffer.from("Content-Encoding: nonce\0\x01", "utf8"),
  ).subarray(0, 12);

  // A single, final record: the plaintext, then the 0x02 last-record delimiter, no padding.
  if (plaintext.length + 1 + 16 > RECORD_SIZE) {
    throw new Error("Push payload is too large.");
  }
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const record = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, record]);
}

function vapidPrivateKey(keys: VapidKeys): KeyObject {
  const pub = b64urlDecode(keys.publicKey);
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error("Invalid VAPID public key.");
  }
  return createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: keys.privateKey,
      x: b64urlEncode(pub.subarray(1, 33)),
      y: b64urlEncode(pub.subarray(33, 65)),
    },
    format: "jwk",
  });
}

// The VAPID JWT (ES256) for one push service origin. RFC 8292 caps exp at 24 hours.
export function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const audience = new URL(endpoint).origin;
  const header = b64urlEncode(
    Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })),
  );
  const claims = b64urlEncode(
    Buffer.from(
      JSON.stringify({
        aud: audience,
        exp: nowSeconds + 12 * 60 * 60,
        sub: keys.subject,
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: vapidPrivateKey(keys),
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${signingInput}.${b64urlEncode(signature)}, k=${keys.publicKey}`;
}

export type PushResult =
  | { ok: true }
  | { ok: false; gone: boolean; status: number };

// Deliver one encrypted message. `gone` means the push service no longer knows the
// subscription (404/410): the caller should forget it rather than retry.
export async function sendPush(
  subscription: PushSubscriptionKeys,
  payload: unknown,
  keys: VapidKeys,
  options: { ttlSeconds?: number; topic?: string } = {},
): Promise<PushResult> {
  const body = encryptPayload(
    Buffer.from(JSON.stringify(payload), "utf8"),
    subscription.p256dh,
    subscription.auth,
  );
  const headers: Record<string, string> = {
    Authorization: vapidAuthorization(subscription.endpoint, keys),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(options.ttlSeconds ?? 6 * 60 * 60),
    Urgency: "normal",
  };
  // A topic lets the push service replace an undelivered older note with a newer one, so a
  // phone that was off overnight never wakes to a stack of stale notes.
  if (options.topic) headers.Topic = options.topic;
  const res = await fetch(subscription.endpoint, {
    method: "POST",
    headers,
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return { ok: true };
  return {
    ok: false,
    gone: res.status === 404 || res.status === 410,
    status: res.status,
  };
}

// Only push services the browsers actually use are accepted as endpoints. An endpoint is
// client-supplied, and the server POSTs to it, so an open allowlist would let anyone point
// the scheduler at an arbitrary URL.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  // Chromium hands out this host in place of fcm.googleapis.com on every channel but Chrome
  // Stable (Beta, Dev, Canary) and in Chromium-based browsers such as Brave and Vivaldi.
  // Exact host only: no other google.com name is a push service.
  /^jmt17\.google\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return false;
  }
  return PUSH_HOSTS.some((host) => host.test(url.hostname));
}

export function vapidKeysFromEnv(): VapidKeys | null {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}
