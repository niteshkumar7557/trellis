// The rule-based reader's building blocks: which topic a message is about, and how it went.
// It matches topic names and keywords as whole words, and a few phrases for the outcome.
//
// This is the reader that always works: the demo runs only this, and the backend falls
// back to it whenever GLM 5 on Bedrock can't read a message (the AI is off, slow, failed,
// sent something unusable, or a spending limit is reached; docs/backend-design.md §5).
// Either way the student confirms everything before it is saved.

import { bigTopicsOf, subtopicsOf, topicById } from "./data";
import type { Outcome, SubjectId } from "./types";

const STUCK = /(stuck|didn'?t get|don'?t get|do not get|no idea|lost me|confus|makes? no sense|got nowhere|can'?t (get|figure|understand)|cannot|gave up|hard to follow|difficult|difficulty|struggl|hard time|not working|doesn'?t work|isn'?t working|broken)/i;
const PARTLY = /(kind of|kinda|sort of|partly|partially|blurry|halfway|half way|not sure|mostly|bit unclear|still unclear|somewhat|some of it)/i;
const GOT = /\b(finished|completed?|done( with)?|got it|got|learned|learnt|understood|figured (it )?out|makes sense|made sense|did|studied|covered|read|went through|nailed)\b/i;

/**
 * Whole-word match, so "res" does not fire inside "address". A plural counts too ("hash
 * slots" for "hash slot", "indexes" for "index", "queries" for "query"): keywords are
 * written in the singular, and students write either (QA 29 Nov 2026: "explain how hash
 * slots work" got a prompt for a different topic).
 */
export function mentions(line: string, keyword: string): boolean {
  const k = keyword.toLowerCase();
  const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const forms = [`${escape(k)}(?:s|es)?`];
  if (/[^aeiou]y$/.test(k)) forms.push(`${escape(k.slice(0, -1))}ies`);
  return new RegExp(`(^|[^a-z0-9])(?:${forms.join("|")})($|[^a-z0-9])`).test(` ${line.toLowerCase()} `);
}

/** How it went, if the message says. Stuck wins over partly, partly over got. */
export function readOutcome(text: string): Outcome | null {
  if (STUCK.test(text)) return "stuck";
  if (PARTLY.test(text)) return "partly";
  if (GOT.test(text)) return "got";
  return null;
}

export interface Found {
  /** The best subtopic, if any word points at one. */
  topicId: string | null;
  /** Its name was said outright (not just a keyword). */
  named: boolean;
  /** A big topic named in the message. */
  bigId: string | null;
}

/** The topic a message is about, in one subject. */
export function findTopic(text: string, subjectId: SubjectId): Found {
  let best: { id: string; score: number; named: boolean } | null = null;
  for (const t of subtopicsOf(subjectId)) {
    let score = 0;
    const named = mentions(text, t.name);
    if (named) score += t.name.length + 5;
    for (const k of t.keywords) if (mentions(text, k)) score += k.length;
    if (score && (!best || score > best.score)) best = { id: t.id, score, named };
  }
  const big = bigTopicsOf(subjectId)
    .filter((b) => mentions(text, b.name))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return { topicId: best?.id ?? null, named: best?.named ?? false, bigId: big?.id ?? null };
}

/** The part of a message that says why, e.g. "got flatlist, keys confused me" → "keys confused me". */
export function reasonIn(text: string): string | null {
  const m = text.match(/(?:,|;|:|—| - |\bbecause\b|\bbut\b|\bsince\b|\bas\b)\s*(.+)$/i);
  if (!m) return null;
  const rest = m[1].trim();
  return rest.split(/\s+/).length >= 3 ? rest : null;
}

const HARD_WORDS = /(hard|difficult|confus|tricky|struggl|took (me )?(a while|ages|long)|slow|didn'?t get|not sure|unclear|weird|lost)/i;
const CLICK_WORDS = /(clicked|realis|realiz|once i|turned out|the trick|makes sense now|it was just)/i;

/** What kind of experience an answer is, given the question that was asked. */
export function readKind(text: string, asked: "easy" | "hard" | "clicked"): "easy" | "hard" | "clicked" {
  if (asked === "clicked") return "clicked";
  if (asked === "hard") return "hard";
  if (CLICK_WORDS.test(text)) return "clicked";
  return HARD_WORDS.test(text) ? "hard" : "easy";
}

const FILLER = /\b(lol|lmao|idk|tbh|ngl|um+|uh+|like,|basically|honestly|kinda|sorta)\b/gi;

/**
 * A clean one-line version for prompts. When GLM 5 reads a message it writes this line
 * itself; the rules, and the server when a student edits a note, make it here.
 */
export function tidy(text: string): string {
  const t = text.replace(FILLER, " ").replace(/\s+/g, " ").trim().replace(/[\s.!?]+$/, "");
  if (!t) return "";
  // Leave code-like first words alone: "useState", "iOS", "redis-cli".
  const first = t.split(/\s/)[0];
  const keep = /[A-Z]/.test(first.slice(1)) || /[-_./()]/.test(first);
  return `${keep ? t : t.charAt(0).toUpperCase() + t.slice(1)}.`;
}

/** "Not now", "nothing", "skip": the student would rather not answer. */
export const declines = (text: string) =>
  /^(no|nope|nah|nothing|nothing to add|none|skip|pass|not now|later|idk|dunno|n\/a|-)[.!]?$/i.test(text.trim());

export const nameOf = (id: string) => topicById.get(id)?.name ?? id;

// ---------------------------------------------------------------- a new report, or an answer?
//
// While the helper waits on its one question ("What's confusing about it?"), the answer
// is full of outcome words and often names something nearby: "pushing was easy, params
// confusing" is about Stack navigation, though "params" is Route params' keyword and
// "confusing" is a stuck word. Reading that as a new report retargeted the card (QA
// 29 Nov 2026, H2). A student who really moves on says so up front: "finished Route
// params", "I'm stuck on Tabs now", "also did FlatList". So only a message that LEADS
// with a report counts as moving on.
//
// The trade-off: "Route params is done" while asked about Stack navigation is read as the
// answer, and lands as a note on Stack navigation. The card shows the topic and the note
// before anything is saved, so that slip is visible and one Cancel away; a retargeted card
// hid the topic the student had just picked.
const LEADS =
  /^\s*(?:(?:ok(?:ay)?|also|and|now|actually|btw|next|then|so|update)[,:]?\s+)*(?:i\s*(?:'?ve|'?m|am|have|just)?\s+)?(?:just\s+|also\s+|now\s+|finally\s+)?(?:finished|completed?|done\b|got\b|learn(?:ed|t)|understood|did\b|studied|covered|went through|stuck|lost|confused|partly|halfway|started)/i;

/** True when a message opens with a report of its own ("finished X", "I'm stuck on Y"). */
export const leadsWithReport = (text: string) => LEADS.test(text);

// ---------------------------------------------------------------- words that name nothing we know
//
// "finished it" means the topic open beside the chat. "I learned GraphQL" doesn't: it
// names something, and that something isn't on the map. Saving it on the open topic made
// GraphQL progress on find and findOne (QA 29 Nov 2026, H3), and a typo did the same
// ("stuck on consumr groups" became Expiry, H4). So the open topic is used only when the
// message names nothing else: when, after the outcome words and the reason are taken out,
// only these little words are left.
const LITTLE = new Set(
  (
    "i i'm im i've ive me my we it it's its this that these those them one ones the a an " +
    "is am are was were be been have has had do with on of in at to for about from up out " +
    "and or so but too also just now then finally today yesterday tonight earlier again already still " +
    "all whole fully mostly completely totally properly really pretty quite very much more some bit little " +
    "well good great fine nice ok okay alright yes yeah yep sure guess think thing things stuff " +
    "topic lesson chapter part section module video tutorial exercise " +
    "went going go call say said feel felt seems seemed easy hard " +
    // Hinglish, as students type it with the AI off: "ho gaya", "samajh aa gaya".
    "ho hogaya hogya gaya gya kar liya liye kiya maine mera mujhe ye yeh wo woh bhi aaj abhi hai tha thi samajh aa"
  ).split(" "),
);

/**
 * The words of a report that are neither outcome words, nor the reason, nor little words
 * like "it" or "today": what the student named. Empty for "finished it" or "done, the keys
 * were confusing"; ["graphql"] for "I learned GraphQL".
 */
export function namedWords(text: string): string[] {
  const reason = reasonIn(text);
  const head = reason ? text.slice(0, text.lastIndexOf(reason)) : text;
  const g = (r: RegExp) => new RegExp(r.source, "gi");
  return head
    .replace(g(STUCK), " ")
    .replace(g(PARTLY), " ")
    .replace(g(GOT), " ")
    .toLowerCase()
    .split(/[^a-z0-9'+#.-]+/)
    .map((w) => w.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter((w) => w && !LITTLE.has(w));
}
