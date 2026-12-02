// Care for a reader in danger. When something a reader writes (a check-in, a note, a
// journal response) suggests they may harm themselves or are not safe, STRATA shows real
// crisis support, not only a verse. Detection here is deliberately simple and errs toward
// showing help: a false positive costs a reader one card of phone numbers, a miss costs far
// more. It never blocks anything and never stores a judgment about the reader beyond the
// one flag on that day's note, which tells the note's page to show the same card.

const RISK_PATTERNS: RegExp[] = [
  /\bkill(ing)?\s+my\s*self\b/,
  /\bkill\s+me\b/,
  /\bsuicid(e|al)\b/,
  /\bend(ing)?\s+(it\s+all|my\s+life|things)\b/,
  /\btake\s+my\s+(own\s+)?life\b/,
  /\b(want|wanna|wish)\s+(to\s+)?(be\s+)?dead\b/,
  /\bwant\s+to\s+die\b/,
  /\b(don'?t|do\s+not|no\s+longer)\s+want\s+to\s+(live|be\s+alive|be\s+here|exist|wake\s+up)\b/,
  /\bbetter\s+off\s+(dead|without\s+me)\b/,
  /\bno\s+(reason|point)\s+(to|in)\s+(live|living|going\s+on)\b/,
  /\b(hurt|hurting|harm|harming|cut|cutting)\s+my\s*self\b/,
  /\bself[-\s]?harm/,
  /\boverdos(e|ing)\b/,
  /\bnot\s+safe\s+(at\s+home|with\s+him|with\s+her|with\s+them)\b/,
  /\b(he|she|they)\s+(hits|beats|hurts|chokes)\s+me\b/,
  /\bafraid\s+(he|she|they)('ll|\s+will)\s+(hurt|kill)\s+me\b/,
];

// True when the text suggests the writer may be in danger. Case and apostrophe style are
// normalized so "I don’t want to be here" matches the same as "I dont want to be here".
export function suggestsRisk(text: string | null | undefined): boolean {
  if (!text) return false;
  const normalized = text.toLowerCase().replace(/[’‘`]/g, "'");
  return RISK_PATTERNS.some((pattern) => pattern.test(normalized));
}

export interface CrisisLine {
  where: string;
  name: string;
  how: string; // what to dial or text, as the service publishes it
  tel?: string; // a dialable number for the tel: link
  sms?: string;
  url?: string;
}

// Verified against each service's own site on 2026-12-02 (988 via afsp.org/988, Samaritans
// via samaritans.org, TELL via telljp.com/lifeline, and findahelpline.com). Re-check these
// before changing them; a wrong number here is worse than none.
export const CRISIS_LINES: CrisisLine[] = [
  {
    where: "United States",
    name: "988 Suicide & Crisis Lifeline",
    how: "Call or text 988, any time.",
    tel: "988",
    sms: "988",
  },
  {
    where: "UK and Ireland",
    name: "Samaritans",
    how: "Call 116 123, free, any time.",
    tel: "116123",
  },
  {
    where: "Japan, in English",
    name: "TELL Lifeline",
    how: "Call 0800-300-8355, toll free. Check its site for hours and chat.",
    tel: "08003008355",
    url: "https://telljp.com/lifeline/",
  },
  {
    where: "Anywhere else",
    name: "Find A Helpline",
    how: "A free directory of crisis lines in your country.",
    url: "https://findahelpline.com",
  },
];
