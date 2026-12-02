import { CRISIS_LINES } from "@/lib/care";

// Real crisis support, shown when something a reader wrote suggests they may be in danger.
// It sits above any verse, never in place of being told plainly where help is. Plain text
// and plain links: a reader in trouble should not have to tap through anything.
export function CrisisSupport({ className = "" }: { className?: string }) {
  return (
    <section
      aria-labelledby="crisis-support-title"
      className={`rounded-[14px] border border-lapis/40 bg-lapis/[0.08] px-5 py-5 ${className}`}
    >
      <h2
        id="crisis-support-title"
        className="font-scripture text-[19px] leading-[1.35] text-parchment"
      >
        You do not have to carry this alone.
      </h2>
      <p className="mt-2 font-body text-[14px] leading-[1.65] text-mist">
        If you might hurt yourself, or you are not safe where you are, please
        reach out to someone now. If you are in danger right now, call your
        local emergency number.
      </p>
      <ul className="mt-4 flex flex-col gap-3">
        {CRISIS_LINES.map((line) => (
          <li key={line.name} className="font-body text-[14px] leading-[1.5]">
            <span className="block font-ui text-[9.5px] font-semibold uppercase tracking-[.16em] text-lapis">
              {line.where}
            </span>
            <span className="text-parchment-2">{line.name}. </span>
            <span className="text-mist">{line.how}</span>
            <span className="mt-1 flex flex-wrap gap-3 font-ui text-[11px] uppercase tracking-[.12em]">
              {line.tel ? (
                <a
                  href={`tel:${line.tel}`}
                  className="text-gold-bright hover:underline"
                >
                  Call
                </a>
              ) : null}
              {line.sms ? (
                <a
                  href={`sms:${line.sms}`}
                  className="text-gold-bright hover:underline"
                >
                  Text
                </a>
              ) : null}
              {line.url ? (
                <a
                  href={line.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-gold-bright hover:underline"
                >
                  Open site
                </a>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
