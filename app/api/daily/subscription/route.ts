import { DEFAULT_SEND_AT, isValidTimeZone, parseSendAt } from "@/lib/daily";
import {
  SUBSCRIBERS,
  type StoredSubscription,
  readSubscriber,
  subscriptionsToPlain,
} from "@/lib/daily-run";
import {
  FirestoreAdminUnconfigured,
  adminGet,
  adminWrite,
  isAdminConfigured,
} from "@/lib/firestore-admin";
import { lookupCaller } from "@/lib/server-auth";
import { b64urlDecode, isAllowedPushEndpoint } from "@/lib/webpush";
import { type NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A reader's daily-note settings and the devices it goes to. The browser cannot write these
// itself (the security rules give clients read-only access to dailySubscribers/{uid}): the
// scheduler POSTs to whatever endpoint is stored, so every endpoint is validated here, under
// the caller's verified identity, before it is saved.

const MAX_DEVICES = 5;

function configured(): boolean {
  return (
    isAdminConfigured() &&
    Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) &&
    Boolean(process.env.VAPID_PRIVATE_KEY)
  );
}

async function caller(req: NextRequest) {
  const idToken = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  return idToken ? lookupCaller(idToken) : null;
}

function parseSubscription(value: unknown): StoredSubscription | null {
  if (!value || typeof value !== "object") return null;
  const v = value as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
  const endpoint = v.endpoint;
  const p256dh = v.keys?.p256dh;
  const auth = v.keys?.auth;
  if (
    typeof endpoint !== "string" ||
    endpoint.length > 1000 ||
    !isAllowedPushEndpoint(endpoint) ||
    typeof p256dh !== "string" ||
    typeof auth !== "string" ||
    p256dh.length > 200 ||
    auth.length > 100
  ) {
    return null;
  }
  const key = b64urlDecode(p256dh);
  if (key.length !== 65 || key[0] !== 0x04) return null;
  if (b64urlDecode(auth).length !== 16) return null;
  return { endpoint, p256dh, auth, addedAt: new Date() };
}

async function readBody(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

function settingsResponse(
  sub: ReturnType<typeof readSubscriber> | null,
  endpoint?: string | null,
) {
  return NextResponse.json({
    configured: true,
    enabled: Boolean(sub?.enabled && sub.subscriptions.length),
    sendAt: sub?.sendAt || DEFAULT_SEND_AT,
    timeZone: sub?.timeZone || null,
    devices: sub?.subscriptions.length ?? 0,
    thisDevice: endpoint
      ? Boolean(sub?.subscriptions.some((s) => s.endpoint === endpoint))
      : null,
  });
}

function failure(err: unknown) {
  if (err instanceof FirestoreAdminUnconfigured) {
    return NextResponse.json({ configured: false }, { status: 503 });
  }
  console.error("daily subscription failed:", err);
  return NextResponse.json({ error: "failed" }, { status: 500 });
}

// The caller's current settings. `?endpoint=` asks whether this browser is one of the devices.
export async function GET(req: NextRequest) {
  if (!configured()) return NextResponse.json({ configured: false });
  const who = await caller(req);
  if (!who)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const doc = await adminGet(`${SUBSCRIBERS}/${who.uid}`);
    return settingsResponse(
      doc ? readSubscriber(doc) : null,
      req.nextUrl.searchParams.get("endpoint"),
    );
  } catch (err) {
    return failure(err);
  }
}

// Turn the note on for this device: store its push subscription with the send time and the
// reader's time zone.
export async function POST(req: NextRequest) {
  if (!configured()) {
    return NextResponse.json({ configured: false }, { status: 503 });
  }
  const who = await caller(req);
  if (!who)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await readBody(req);
  const subscription = parseSubscription(body.subscription);
  const sendAt =
    typeof body.sendAt === "string" && parseSendAt(body.sendAt) !== null
      ? body.sendAt
      : DEFAULT_SEND_AT;
  if (!subscription || !isValidTimeZone(body.timeZone)) {
    return NextResponse.json({ error: "bad-request" }, { status: 400 });
  }
  try {
    const path = `${SUBSCRIBERS}/${who.uid}`;
    const doc = await adminGet(path);
    const existing = doc ? readSubscriber(doc).subscriptions : [];
    const devices = [
      ...existing.filter((s) => s.endpoint !== subscription.endpoint),
      subscription,
    ].slice(-MAX_DEVICES);
    await adminWrite(path, {
      enabled: true,
      sendAt,
      timeZone: body.timeZone as string,
      email: who.email ?? null,
      subscriptions: subscriptionsToPlain(devices),
      updatedAt: new Date(),
    });
    const saved = await adminGet(path);
    return settingsResponse(
      saved ? readSubscriber(saved) : null,
      subscription.endpoint,
    );
  } catch (err) {
    return failure(err);
  }
}

// Change the send time or time zone, or pause the note without forgetting the devices.
export async function PATCH(req: NextRequest) {
  if (!configured()) {
    return NextResponse.json({ configured: false }, { status: 503 });
  }
  const who = await caller(req);
  if (!who)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await readBody(req);
  const update: Record<string, string | boolean | Date> = {
    updatedAt: new Date(),
  };
  if (body.sendAt !== undefined) {
    if (typeof body.sendAt !== "string" || parseSendAt(body.sendAt) === null) {
      return NextResponse.json({ error: "bad-request" }, { status: 400 });
    }
    update.sendAt = body.sendAt;
  }
  if (body.timeZone !== undefined) {
    if (!isValidTimeZone(body.timeZone)) {
      return NextResponse.json({ error: "bad-request" }, { status: 400 });
    }
    update.timeZone = body.timeZone;
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") {
      return NextResponse.json({ error: "bad-request" }, { status: 400 });
    }
    update.enabled = body.enabled;
  }
  try {
    const path = `${SUBSCRIBERS}/${who.uid}`;
    const ok = await adminWrite(path, update, {
      mergeFields: Object.keys(update),
      exists: true,
    });
    if (!ok) return NextResponse.json({ error: "not-found" }, { status: 404 });
    const saved = await adminGet(path);
    return settingsResponse(saved ? readSubscriber(saved) : null);
  } catch (err) {
    return failure(err);
  }
}

// Stop sending to this device (body.endpoint), or to every device when none is named. With
// no devices left the note is off.
export async function DELETE(req: NextRequest) {
  if (!configured()) {
    return NextResponse.json({ configured: false }, { status: 503 });
  }
  const who = await caller(req);
  if (!who)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await readBody(req);
  const endpoint = typeof body.endpoint === "string" ? body.endpoint : null;
  try {
    const path = `${SUBSCRIBERS}/${who.uid}`;
    const doc = await adminGet(path);
    if (!doc) return settingsResponse(null);
    const remaining = endpoint
      ? readSubscriber(doc).subscriptions.filter((s) => s.endpoint !== endpoint)
      : [];
    await adminWrite(
      path,
      {
        subscriptions: subscriptionsToPlain(remaining),
        enabled: remaining.length > 0 && readSubscriber(doc).enabled,
        updatedAt: new Date(),
      },
      { mergeFields: ["subscriptions", "enabled", "updatedAt"] },
    );
    const saved = await adminGet(path);
    return settingsResponse(saved ? readSubscriber(saved) : null);
  } catch (err) {
    return failure(err);
  }
}
