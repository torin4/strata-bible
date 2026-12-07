"use client";

import { useAuth } from "@/components/auth/AuthProvider";
import { CrisisSupport } from "@/components/daily/CrisisSupport";
import { suggestsRisk } from "@/lib/care";
import {
  CHECKIN_NOTE_MAX,
  type DailyNote,
  MOODS,
  type MoodKey,
  checkinDue,
  localDate,
} from "@/lib/daily";
import {
  type Checkin,
  type DailyState,
  clearDailyNotifications,
  currentPushEndpoint,
  deviceTimeZone,
  saveCheckin,
  setDailyState,
  subscribeDailyState,
  subscribeLatestCheckin,
  subscribeNote,
} from "@/lib/daily-client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

// Anywhere else (the menu, a note's page) can ask for the check-in with this event.
export const OPEN_CHECKIN_EVENT = "strata:checkin";

export function openCheckin(): void {
  window.dispatchEvent(new Event(OPEN_CHECKIN_EVENT));
}

// Pages where the check-in may open on its own, or wait as a small reminder. Never on sign
// in, settings, legal pages, or pricing, where it would be in the way.
function isEligiblePath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/find" ||
    pathname === "/journal" ||
    pathname === "/highlights" ||
    pathname.startsWith("/book/") ||
    pathname.startsWith("/read/")
  );
}

// "How are you right now?" About once a week a signed-in reader is asked, once, with a tap on
// a chip and an optional sentence: when they have not checked in for a week and have not
// turned it down in that time. Skipping is fine: the question waits as a small reminder for
// the rest of that day, then not again for a week. They can check in sooner from the menu.
// The answer shapes the notes for the week after it. It is stored privately under their
// account and they can delete it in Settings.
export function DailyCheckIn() {
  const { user, configured } = useAuth();
  const pathname = usePathname();
  const uid = user?.uid ?? null;
  const [today, setToday] = useState<string | null>(null);
  // Their most recent check-in, from any day.
  const [checkin, setCheckin] = useState<Checkin | null | undefined>(undefined);
  const [state, setState] = useState<DailyState | null | undefined>(undefined);
  const [note, setNote] = useState<DailyNote | null>(null);
  const [open, setOpen] = useState(false);
  const autoShown = useRef(false);

  // The reader's own calendar day, computed in the browser so it matches their clock.
  useEffect(() => {
    setToday(localDate(deviceTimeZone()));
  }, []);

  useEffect(() => {
    if (!uid || !today) return;
    setCheckin(undefined);
    setState(undefined);
    const offCheckin = subscribeLatestCheckin(uid, setCheckin);
    const offState = subscribeDailyState(uid, setState);
    const offNote = subscribeNote(uid, today, setNote);
    return () => {
      offCheckin();
      offState();
      offNote();
    };
  }, [uid, today]);

  // Note the day's first open, which tells tomorrow's writer the reader was here.
  useEffect(() => {
    if (!uid || !today || !state) return;
    if (state.lastOpenDate !== today) {
      setDailyState(uid, { lastOpenDate: today }).catch(() => {});
    }
  }, [uid, today, state]);

  // The app is open, so the day's notification can leave the lock screen: its verse is on
  // the home page. Again whenever the app comes back to the front.
  useEffect(() => {
    const clear = () => {
      if (document.visibilityState === "visible") {
        clearDailyNotifications().catch(() => {});
      }
    };
    clear();
    document.addEventListener("visibilitychange", clear);
    return () => document.removeEventListener("visibilitychange", clear);
  }, []);

  // Open on its own about once a week: no check-in and no "Not now" in the past week, on an
  // ordinary page, and not when a note's tap has just brought them to its question.
  useEffect(() => {
    if (autoShown.current || !uid || !today) return;
    if (checkin === undefined || !state) return;
    if (!checkinDue(today, checkin?.date, state.skippedOn)) return;
    if (!isEligiblePath(pathname)) return;
    if (new URLSearchParams(window.location.search).has("daily")) return;
    autoShown.current = true;
    setOpen(true);
  }, [uid, today, checkin, state, pathname]);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_CHECKIN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHECKIN_EVENT, onOpen);
  }, []);

  const checkedInToday = checkin?.date === today;

  const skip = useCallback(() => {
    setOpen(false);
    if (uid && today && !checkedInToday) {
      setDailyState(uid, { skippedOn: today }).catch(() => {});
    }
  }, [uid, today, checkedInToday]);

  if (!configured || !uid || !today) return null;

  // The reminder only on the day the weekly question was put off.
  const waiting =
    checkin !== undefined &&
    !checkedInToday &&
    state?.skippedOn === today &&
    checkinDue(today, checkin?.date, null) &&
    isEligiblePath(pathname) &&
    !open;

  return (
    <>
      {waiting ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-[calc(1rem+var(--safe-bottom))] right-4 z-20 rounded-full border border-gold/40 bg-deep/90 px-4 py-2 font-ui text-[10.5px] uppercase tracking-[.14em] text-gold-bright backdrop-blur transition-colors hover:border-gold/70"
        >
          How are you today?
        </button>
      ) : null}
      {open ? (
        <CheckInSheet
          uid={uid}
          today={today}
          existing={checkedInToday ? (checkin ?? null) : null}
          previous={note?.openedAt ? note.ref : null}
          onClose={() => setOpen(false)}
          onSkip={skip}
        />
      ) : null}
    </>
  );
}

function CheckInSheet({
  uid,
  today,
  existing,
  previous,
  onClose,
  onSkip,
}: {
  uid: string;
  today: string;
  existing: Checkin | null;
  previous: string | null;
  onClose: () => void;
  onSkip: () => void;
}) {
  // One tap on a chip saves the answer. The sentence is a second, optional step.
  const [mood, setMood] = useState<MoodKey | null>(existing?.mood ?? null);
  const [text, setText] = useState(existing?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"ask" | "picked" | "care">("ask");
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    firstRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") (stage === "ask" ? onSkip : onClose)();
    };
    document.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [stage, onClose, onSkip]);

  useEffect(() => {
    currentPushEndpoint()
      .then((endpoint) => setPushOn(Boolean(endpoint)))
      .catch(() => setPushOn(false));
  }, []);

  const pick = async (key: MoodKey) => {
    setMood(key);
    setBusy(true);
    setError(null);
    try {
      await saveCheckin(uid, today, key, text);
      setStage("picked");
    } catch {
      setError("Could not save. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const addSentence = async () => {
    if (!mood) return;
    setBusy(true);
    setError(null);
    try {
      await saveCheckin(uid, today, mood, text);
      if (suggestsRisk(text)) setStage("care");
      else onClose();
    } catch {
      setError("Could not save. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  // The X and a tap outside the sheet do what Not now / Done do. Not on the care screen's
  // backdrop: a stray tap should not throw away the crisis numbers.
  const dismiss = stage === "ask" ? onSkip : onClose;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={stage === "care" ? undefined : dismiss}
        className="absolute inset-0 cursor-default bg-shell/80 backdrop-blur-sm"
      />
      <dialog
        open
        aria-modal="true"
        aria-labelledby="checkin-title"
        className="relative m-0 max-h-[calc((100dvh-var(--safe-top)-1rem)/var(--app-zoom))] w-full max-w-[34rem] overflow-y-auto overscroll-contain rounded-t-[20px] border border-line bg-deep px-5 pb-[calc(1.5rem+var(--safe-bottom))] pt-6 text-parchment sm:rounded-[20px] sm:px-6 sm:py-7"
      >
        <button
          type="button"
          aria-label="Close"
          onClick={dismiss}
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full text-mist transition-colors hover:text-gold-bright"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M2 2l10 10M12 2L2 12"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
          </svg>
        </button>
        {stage === "care" ? (
          <>
            <CrisisSupport className="mt-6" />
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="rounded-[10px] border border-line px-5 py-2.5 font-ui text-[11px] uppercase tracking-[.14em] text-mist transition-colors hover:text-parchment"
              >
                Close
              </button>
            </div>
          </>
        ) : stage === "picked" ? (
          <>
            <h2
              id="checkin-title"
              className="pr-10 font-scripture text-[22px] leading-[1.3] text-parchment"
            >
              Thank you.
            </h2>
            <p className="mt-2 font-body text-[15px] leading-[1.65] text-mist">
              Your verses this week will start from here, and from what you
              read.
            </p>
            <label className="mt-5 block">
              <span className="mb-2 block font-ui text-[10px] uppercase tracking-[.14em] text-mist-2">
                Want to add a sentence? (optional, only you see it)
              </span>
              <textarea
                rows={2}
                maxLength={CHECKIN_NOTE_MAX}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="A sentence is enough."
                className="w-full resize-none rounded-[10px] border border-line bg-parchment/[0.03] px-4 py-3 font-body text-[15px] leading-[1.6] text-parchment placeholder:text-mist-2 focus:border-gold/40 focus:outline-none"
              />
            </label>
            {pushOn === false ? (
              <p className="mt-3 font-body text-[13.5px] leading-[1.6] text-mist-2">
                <Link
                  href="/settings#daily"
                  onClick={onClose}
                  className="text-lapis transition-colors hover:text-parchment"
                >
                  Get a verse on your phone each morning
                </Link>
                .
              </p>
            ) : null}
            {error ? (
              <p
                role="alert"
                className="mt-2 font-body text-[12.5px] italic text-psyche"
              >
                {error}
              </p>
            ) : null}
            <div className="mt-5 flex items-center justify-end gap-3">
              {text.trim() !== (existing?.note ?? "").trim() && text.trim() ? (
                <button
                  type="button"
                  onClick={addSentence}
                  disabled={busy}
                  className="rounded-[10px] bg-gold px-5 py-2.5 font-ui text-[11px] uppercase tracking-[.14em] text-deep transition-colors hover:bg-gold-bright disabled:opacity-40"
                >
                  {busy ? "Saving" : "Save"}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-[10px] bg-gold px-5 py-2.5 font-ui text-[11px] uppercase tracking-[.14em] text-deep transition-colors hover:bg-gold-bright"
                >
                  Done
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            {previous ? (
              <div className="mb-2 pr-10 font-ui text-[9.5px] font-semibold uppercase tracking-[.18em] text-gold">
                After {previous}
              </div>
            ) : null}
            <h2
              id="checkin-title"
              className="pr-10 font-scripture text-[24px] leading-[1.25] text-parchment"
            >
              How are you right now?
            </h2>
            <p className="mt-1 font-body text-[13.5px] italic leading-[1.6] text-mist-2">
              Your verses this week will begin here. Only you see this.
            </p>
            <fieldset
              aria-label="How you are"
              disabled={busy}
              className="m-0 mt-5 grid min-w-0 grid-cols-2 gap-2 border-0 p-0 sm:grid-cols-3"
            >
              {MOODS.map((m, i) => {
                const active = mood === m.key;
                return (
                  <button
                    key={m.key}
                    ref={i === 0 ? firstRef : undefined}
                    type="button"
                    aria-pressed={active}
                    onClick={() => pick(m.key)}
                    className={`min-w-0 rounded-[10px] border px-3 py-2.5 text-left font-ui text-[12px] tracking-[.02em] transition-colors disabled:opacity-50 ${
                      active
                        ? "border-gold/60 bg-gold-soft text-gold-bright"
                        : "border-line text-parchment-2 hover:border-gold/40"
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </fieldset>
            {error ? (
              <p
                role="alert"
                className="mt-2 font-body text-[12.5px] italic text-psyche"
              >
                {error}
              </p>
            ) : null}
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={onSkip}
                className="px-3 py-2.5 font-ui text-[11px] uppercase tracking-[.14em] text-mist transition-colors hover:text-parchment"
              >
                Not now
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
