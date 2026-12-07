"use client";

import { useAuth } from "@/components/auth/AuthProvider";
import { type DailyNote, localDate, noteHref, noteText } from "@/lib/daily";
import { deviceTimeZone, subscribeNote } from "@/lib/daily-client";
import Link from "next/link";
import { useEffect, useState } from "react";

// The day's verse on the home page, the same one the notification carried, so a reader who
// opens the app another way still has it (and the notification can be cleared). Shown once
// the note has gone out, never before its time. Renders nothing signed out or on a day with
// no note.
export function TodaysVerse({ className = "" }: { className?: string }) {
  const { user, configured } = useAuth();
  const uid = user?.uid ?? null;
  const [note, setNote] = useState<DailyNote | null>(null);

  useEffect(() => {
    if (!uid) {
      setNote(null);
      return;
    }
    return subscribeNote(uid, localDate(deviceTimeZone()), setNote);
  }, [uid]);

  if (!configured || !uid || !note) return null;
  if (note.status === "scheduled" || note.status === "sending") return null;

  const { text, cite } = noteText(note);
  if (!text) return null;

  return (
    <Link
      href={noteHref(note)}
      className={`group block rounded-[18px] border border-gold/30 bg-gold-soft px-[22px] py-5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-gold/55 ${className}`}
    >
      <div className="font-ui text-[9.5px] font-semibold uppercase tracking-[.2em] text-gold">
        Today's verse
      </div>
      <p className="mt-2.5 font-scripture text-[18px] leading-[1.5] text-parchment">
        {text}
      </p>
      <div className="mt-2 font-ui text-[11px] tracking-[.06em] text-mist">
        {cite}
      </div>
      <div className="mt-3 font-ui text-[12px] tracking-[.06em] text-lapis group-hover:text-parchment">
        {note.completedAt
          ? "Read the passage ›"
          : "Read the passage and respond ›"}
      </div>
    </Link>
  );
}
