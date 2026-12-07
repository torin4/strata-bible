"use client";

import { useAuth } from "@/components/auth/AuthProvider";
import { CrisisSupport } from "@/components/daily/CrisisSupport";
import { openCheckin } from "@/components/daily/DailyCheckIn";
import { JournalComposer } from "@/components/journal/JournalComposer";
import { type DailyNote, noteText } from "@/lib/daily";
import { markNote, subscribeNote } from "@/lib/daily-client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

// Where a daily note's tap lands: under the passage's own response layer, the note's verse
// and its one short question, with a place to answer it straight into the journal. Answering
// marks the day complete, gently; a missed day is never mentioned. If what the reader wrote
// suggested they may be in danger, real crisis support sits above everything else.
export function DailyNoteResponse({
  date,
  readingId,
  readingTitle,
  bookId,
  passageRef,
}: {
  date: string;
  readingId: string;
  readingTitle: string;
  bookId: string;
  passageRef: string;
}) {
  const { user, configured, loading } = useAuth();
  const pathname = usePathname();
  const [note, setNote] = useState<DailyNote | null>(null);
  const [writing, setWriting] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const marked = useRef(false);
  const scrolled = useRef(false);
  const uid = user?.uid ?? null;

  useEffect(() => {
    if (!uid) return;
    return subscribeNote(uid, date, setNote);
  }, [uid, date]);

  const matches =
    note !== null &&
    note.readingId === readingId &&
    note.passageRef === passageRef;

  // Mark the note opened once, and bring its question into view.
  useEffect(() => {
    if (!uid || !matches || !note) return;
    if (!marked.current && !note.openedAt) {
      marked.current = true;
      markNote(uid, date, "openedAt").catch(() => {});
    }
    if (!scrolled.current) {
      scrolled.current = true;
      ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [uid, matches, note, date]);

  if (!configured || loading) return null;

  if (!user) {
    return (
      <p className="mt-6 font-body text-[13px] italic text-mist-2">
        <Link
          href={`/login?next=${encodeURIComponent(`${pathname}?daily=${date}`)}`}
          className="text-lapis transition-colors hover:text-parchment"
        >
          Sign in
        </Link>{" "}
        to see today's note.
      </p>
    );
  }

  if (!matches || !note) return null;

  const complete = Boolean(note.completedAt);
  const { text, cite } = noteText(note);

  return (
    <div ref={ref} className="mt-7 scroll-mt-20">
      {note.care ? <CrisisSupport className="mb-4" /> : null}
      <section className="rounded-[14px] border border-gold/30 bg-gold-soft px-5 py-5">
        <div className="font-ui text-[9.5px] font-semibold uppercase tracking-[.2em] text-gold">
          Today's note
        </div>
        <p className="mt-2 font-scripture text-[16px] italic leading-[1.5] text-parchment-2">
          {text}
          {note.verseText ? (
            <span className="ml-2 font-ui text-[11px] not-italic tracking-[.06em] text-mist">
              {cite}
            </span>
          ) : null}
        </p>
        <p className="mt-3 font-scripture text-[18px] leading-[1.5] text-parchment">
          {note.question}
        </p>

        {complete ? (
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="flex items-center gap-2 font-body text-[13.5px] italic text-mist">
              <span
                aria-hidden="true"
                className="inline-block h-[7px] w-[7px] rounded-full bg-gold-bright"
              />
              Today is complete.
            </span>
            <button
              type="button"
              onClick={openCheckin}
              className="font-ui text-[10px] uppercase tracking-[.16em] text-gold transition-colors hover:text-gold-bright"
            >
              How are you now?
            </button>
          </div>
        ) : writing ? (
          <div className="mt-4">
            <JournalComposer
              autoFocus
              prompt={note.question}
              showPrompt={false}
              context={{ bookId, readingId, readingTitle, passageRef }}
              placeholder="Your response."
              onSaved={() => {
                setWriting(false);
                markNote(user.uid, date, "completedAt").catch(() => {});
              }}
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setWriting(true)}
            className="mt-4 font-ui text-[10px] uppercase tracking-[.16em] text-gold transition-colors hover:text-gold-bright"
          >
            Write a response
          </button>
        )}
      </section>
    </div>
  );
}
