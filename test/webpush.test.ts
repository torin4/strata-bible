import { generateKeyPairSync, verify } from "node:crypto";
import {
  b64urlDecode,
  b64urlEncode,
  encryptPayload,
  isAllowedPushEndpoint,
  vapidAuthorization,
} from "@/lib/webpush";
import { describe, expect, it } from "vitest";

describe("web push encryption", () => {
  // RFC 8291, Appendix A: the worked example, byte for byte.
  it("matches the RFC 8291 test vector", () => {
    const body = encryptPayload(
      Buffer.from("When I grow up, I want to be a watermelon"),
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      "BTBZMqHH6r4Tts7J_aSIgg",
      {
        senderPrivateKey: b64urlDecode(
          "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
        ),
        salt: b64urlDecode("DGv6ra1nlYgDCS1FRnbzlw"),
      },
    );
    expect(b64urlEncode(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("rejects a malformed subscription key", () => {
    expect(() =>
      encryptPayload(Buffer.from("x"), "AAAA", "BTBZMqHH6r4Tts7J_aSIgg"),
    ).toThrow();
  });
});

describe("VAPID", () => {
  it("signs a JWT the public key verifies, scoped to the push origin", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const jwk = privateKey.export({ format: "jwk" });
    const pub = Buffer.concat([
      Buffer.from([4]),
      b64urlDecode(jwk.x ?? ""),
      b64urlDecode(jwk.y ?? ""),
    ]);
    const header = vapidAuthorization(
      "https://fcm.googleapis.com/fcm/send/abc",
      {
        publicKey: b64urlEncode(pub),
        privateKey: jwk.d ?? "",
        subject: "mailto:test@example.com",
      },
      1_800_000_000,
    );
    const token = /t=([^,]+)/.exec(header)?.[1] ?? "";
    const [h, c, s] = token.split(".");
    expect(
      verify(
        "sha256",
        Buffer.from(`${h}.${c}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        b64urlDecode(s),
      ),
    ).toBe(true);
    const claims = JSON.parse(b64urlDecode(c).toString("utf8"));
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.exp - 1_800_000_000).toBeLessThanOrEqual(24 * 60 * 60);
    expect(header).toContain(`k=${b64urlEncode(pub)}`);
  });
});

describe("push endpoints", () => {
  it("accepts the browsers' push services only", () => {
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(
      true,
    );
    expect(isAllowedPushEndpoint("https://web.push.apple.com/QK8x")).toBe(true);
    expect(
      isAllowedPushEndpoint(
        "https://updates.push.services.mozilla.com/wpush/v2/x",
      ),
    ).toBe(true);
    expect(isAllowedPushEndpoint("https://evil.example.com/push")).toBe(false);
    expect(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/x")).toBe(
      false,
    );
    expect(
      isAllowedPushEndpoint("https://user:pw@fcm.googleapis.com/fcm/send/x"),
    ).toBe(false);
    expect(isAllowedPushEndpoint("not a url")).toBe(false);
  });

  // Chrome Beta, Dev and Canary, and Chromium browsers such as Brave, subscribe here.
  it("accepts Chromium's second FCM host, and nothing that only resembles it", () => {
    expect(isAllowedPushEndpoint("https://jmt17.google.com/fcm/send/x")).toBe(
      true,
    );
    expect(isAllowedPushEndpoint("https://www.google.com/fcm/send/x")).toBe(
      false,
    );
    expect(
      isAllowedPushEndpoint("https://jmt17.google.com.evil.example/fcm/send/x"),
    ).toBe(false);
  });
});
