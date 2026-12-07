"use client";

import { useAuth } from "@/components/auth/AuthProvider";
import { DEFAULT_SEND_AT } from "@/lib/daily";
import {
  type DailySettings,
  deleteAllCheckins,
  disableDaily,
  enableDaily,
  getDailySettings,
  isIos,
  isStandalone,
  pushSupported,
  updateDailyTime,
} from "@/lib/daily-client";
import { useEffect, useState } from "react";

const REASON: Record<
  "unsupported" | "install-first" | "denied" | "failed",
  string
> = {
  "install-first":
    "On iPhone, add STRATA to your Home Screen first: tap Share, then Add to Home Screen. Open STRATA from there and turn this on.",
  unsupported: "This browser cannot show notifications from STRATA.",
  denied:
    "Notifications are blocked for STRATA. Allow them in your browser or phone settings, then try again.",
  failed: "Could not turn it on. Please try again.",
};

// Settings for the daily note: on or off for this device, the time it arrives, and a way to
// delete every check-in. Lives in Profile & settings under the #daily anchor.
export function DailyNoteSettings() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<DailySettings | null>(null);
  const [time, setTime] = useState(DEFAULT_SEND_AT);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [ios, setIos] = useState(false);
  const [standalone, setStandalone] = useState(true);
  const [supported, setSupported] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setIos(isIos());
    setStandalone(isStandalone());
    setSupported(pushSupported());
  }, []);

  useEffect(() => {
    if (!user) return;
    getDailySettings()
      .then((s) => {
        setSettings(s);
        setTime(s.sendAt || DEFAULT_SEND_AT);
      })
      .catch(() => setSettings(null));
  }, [user]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch {
      setMessage("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const onHere = Boolean(settings?.enabled && settings.thisDevice);
  const needsInstall = ios && !standalone;

  return (
    <section
      id="daily"
      className="mt-5 scroll-mt-20 rounded-[14px] border border-line bg-deep px-6 py-6"
    >
      <h2 className="mb-3 font-ui text-[10px] font-semibold uppercase tracking-[.2em] text-gold">
        Daily note
      </h2>
      <p className="font-body text-[13px] leading-[1.6] text-mist-2">
        Each morning, one verse of Scripture chosen for you, from how you said
        you were this week and what you have been reading. It also waits on the
        home page. Tap it to read the passage and answer one short question.
      </p>

      {!user ? (
        <p className="mt-3 font-body text-[12px] italic text-mist-2">
          Sign in to turn this on.
        </p>
      ) : settings && !settings.configured ? (
        <p className="mt-3 font-body text-[12px] italic text-mist-2">
          The daily note is not set up yet.
        </p>
      ) : (
        <>
          <div className="mt-4 flex items-center justify-between gap-5">
            <div className="font-body text-[15px] text-parchment-2">
              {onHere
                ? "On for this device"
                : settings?.enabled
                  ? "On for another device"
                  : "Off"}
            </div>
            {onHere ? (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    setSettings(await disableDaily());
                  })
                }
                className="shrink-0 rounded-[10px] border border-line px-4 py-2 font-ui text-[11px] uppercase tracking-[.14em] text-mist transition-colors hover:text-parchment disabled:opacity-50"
              >
                Turn off
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || !supported || needsInstall}
                onClick={() =>
                  run(async () => {
                    const result = await enableDaily(time);
                    if (result.ok) setSettings(result.settings);
                    else setMessage(REASON[result.reason]);
                  })
                }
                className="shrink-0 rounded-[10px] bg-gold px-4 py-2 font-ui text-[11px] uppercase tracking-[.14em] text-deep transition-colors hover:bg-gold-bright disabled:opacity-40"
              >
                {busy ? "Working" : "Turn on"}
              </button>
            )}
          </div>

          {needsInstall && !onHere ? (
            <p className="mt-3 font-body text-[13px] leading-[1.6] text-mist">
              {REASON["install-first"]}
            </p>
          ) : !supported && !onHere ? (
            <p className="mt-3 font-body text-[13px] leading-[1.6] text-mist">
              {REASON.unsupported}
            </p>
          ) : null}

          <label className="mt-5 flex items-center justify-between gap-5">
            <span className="font-body text-[15px] text-parchment-2">
              Arrives at
            </span>
            <input
              type="time"
              value={time}
              step={900}
              onChange={(e) => {
                const value = e.target.value;
                setTime(value);
                if (settings?.enabled && /^\d{2}:\d{2}$/.test(value)) {
                  run(async () => {
                    setSettings(await updateDailyTime(value));
                  });
                }
              }}
              className="rounded-[10px] border border-line bg-parchment/[0.03] px-3 py-2 font-ui text-[13px] text-parchment focus:border-gold/40 focus:outline-none"
            />
          </label>
          <p className="mt-1 font-body text-[12px] italic text-mist-2">
            Your phone's time zone. It can arrive up to half an hour after the
            time you pick.
          </p>

          <div className="mt-5 border-t border-line pt-4">
            {confirmDelete ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-body text-[13.5px] text-mist">
                  Delete every check-in? This cannot be undone.
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const n = await deleteAllCheckins(user.uid);
                      setConfirmDelete(false);
                      setMessage(
                        n === 1
                          ? "Deleted 1 check-in."
                          : `Deleted ${n} check-ins.`,
                      );
                    })
                  }
                  className="font-ui text-[10.5px] uppercase tracking-[.14em] text-psyche transition-colors hover:text-parchment"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="font-ui text-[10.5px] uppercase tracking-[.14em] text-mist transition-colors hover:text-parchment"
                >
                  Keep
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="font-ui text-[10.5px] uppercase tracking-[.14em] text-mist transition-colors hover:text-gold-bright"
              >
                Delete my check-ins
              </button>
            )}
            <p className="mt-1 font-body text-[12px] italic text-mist-2">
              Your check-ins are private and used only for your own notes.
            </p>
          </div>
        </>
      )}

      {message ? (
        <output className="mt-3 block font-body text-[13px] italic text-mist">
          {message}
        </output>
      ) : null}
    </section>
  );
}
