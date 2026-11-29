// The helper: the chat in the map's side panel (design.md §7).
//
// The rules, whoever reads the message:
//   - it never saves anything itself: updates come back as a proposal the student confirms
//   - it asks one question about how it went, then proposes
//   - it never explains a topic; it hands back a prompt
// Reading a message (which topic, how it went) is separate from replying to it; see
// "the Reading" below. The backend reads typed messages with a model on Bedrock when it can (M5) and
// with readByRules() otherwise; the replies always come from replyFor().

import { bigOf, goalsOf, isBig, kids, subjectById, subjects, topicById } from "./data";
import {
  claimSource,
  helpsOf,
  importanceOf,
  isFooting,
  isReady,
  neededBy,
  needsOf,
  nextTopic,
  pastUnlocks,
  prerequisitesOf,
  requiredFor,
  revealed,
  sortByRoute,
  STATUS_LABEL,
  summarise,
  statusOf,
  suspectsFor,
  type Suspect,
} from "./graph";
import { declines, findTopic, leadsWithReport, matchTopics, minutesIn, namedWords, queryIn, readKind, readOutcome, reasonIn, tidy } from "./parse";
import type { ChatMessage, CheckIn, Claim, Experience, ExperienceKind, Goal, Outcome, Proposal, Status, SubjectId } from "./types";

export interface HelperContext {
  subjectId: SubjectId;
  goal: Goal | null;
  statuses: Map<string, Status>;
  claims: Claim[];
  checkIns: CheckIn[];
  experiences: Experience[];
  /** This subject's conversation, oldest first. */
  messages: ChatMessage[];
  /** The topic open in the side panel, if any: "finished it" means this one. */
  selected: string | null;
  opened: string[];
}

/** What the helper replies: text plus cards, and maybe a question whose answer it waits for. */
export type Reply = Pick<ChatMessage, "text" | "cards" | "asks">;

export type Input =
  | { kind: "say"; text: string }
  /** A tap: a choice card, or the topic panel's Got it / Partly / Stuck. */
  | { kind: "pick"; outcome: Outcome; topicIds: string[] };

const OUTCOME_WORD: Record<Outcome, string> = { got: "done", partly: "partly done", stuck: "stuck" };

const QUESTION: Record<"stuck" | "partly" | "got" | "unstuck", { text: string; kind: ExperienceKind }> = {
  stuck: { text: "What's confusing about it?", kind: "hard" },
  partly: { text: "What's still unclear?", kind: "hard" },
  got: { text: "What felt easy, and was anything hard?", kind: "easy" },
  unstuck: { text: "What made it click?", kind: "clicked" },
};

// ---------------------------------------------------------------- the Reading
//
// Answering a message is two steps, split so either reader can do the first one:
//
//   1. READ it into a Reading: which path, which topics, how it went, what they said.
//      readByRules() does it with keywords. The backend's model reader (M5) fills the
//      same shape from a model call, and falls back to readByRules() when that fails.
//   2. REPLY with replyFor(reading, ctx). Everything that decides what the student is
//      told (next topic, skip or not, suspects) happens here, from shared/graph.ts.
//
// Because every reader ends at replyFor(), the helper can't behave differently "because
// the AI was down": only the reading can differ, never the rules. respond() is the two
// steps together, for the frontend's demo mode.

export type ReadingPath =
  | "report"
  | "answer"
  | "next"
  | "skip"
  | "why_stuck"
  | "explain"
  | "app_help"
  // Questions about the map (helper-guidance.md §3, design.md §7): answered from the
  // graph and the student's record, never by explaining the subject.
  | "needs" // "what do I need for X?", "am I ready for X?", "do I need X for Y?"
  | "after" // "what comes after X?", "what does X unlock?"
  | "coverage" // "is X on my map?", "where is X?", "how hard is X?"
  | "progress" // "how much is left?", "what have I done this week?", "what am I stuck on?"
  | "plan" // "I have 2 hours", "what can I skip?", "which goal?", "I'm overwhelmed"
  | "other";

/** What a message says, whoever read it. replyFor() decides everything from this. */
export interface Reading {
  /**
   * report: says how a topic went ("finished State").    answer: replies to the question
   * the helper just asked.    next / skip / why_stuck: asks about the map.    explain:
   * wants a topic explained (gets a prompt).    app_help: asks how Trellis works.
   * other: anything else, possibly naming a topic.
   */
  path: ReadingPath;
  /** Subtopics of this subject the message is about. Empty when it names none. */
  topicIds: string[];
  /** A big topic named without a subtopic ("finished lists"): the reply asks which one. */
  bigId: string | null;
  outcome: Outcome | null;
  /** What they said about how it went. Attached to the one topic, if there is one. */
  experiences: { kind: ExperienceKind; text: string; line: string }[];
  /** For app_help: which entry of the guide answers it. */
  help: HelpTopic | null;
  /**
   * The student's words for the thing they asked about ("Atlas Device Sync"), or null.
   * It carries a name that isn't on the map, which no topic id can: the model must never
   * invent an id, and "not on your map" is exactly the case where there is none.
   */
  query: string | null;
  /** The student's words, kept as the check-in's text. */
  said: string;
}

const EXPLAIN = /^(please )?(explain|teach me|tell me about|what('?s| is| are)|how (does|do|to|can)|why (does|do|is))\b|\bexplain\b/i;
const NEXT = /(what('?s| is)? next|now what|what (should|do|can) i (do|study|learn|start)|where (do|should) i (start|go)|what to (do|study)|next (step|topic))/i;
const SKIP = /\b(skip|skippable|ignore|leave out|need to (learn|know|do))\b/i;
// The words of asking for an explanation, taken out before looking for what it names.
const ASKING = /\b(please|pls|explain|teach|tell|me|about|what|whats|what's|is|are|was|how|does|do|to|can|could|you|why|work|works|mean|means|again)\b/gi;
const WHY_STUCK = /(why (am i|i'?m) stuck|what'?s (wrong|holding me back|in the way)|why can'?t i (get|understand))/i;

// Questions about the map. Checked BEFORE the outcome words: "which topics need to be
// done…" contains "done", and was read as "I'm done" (helper-guidance.md §1). Each one is
// a question shape, not a topic word, so a report ("finished X, what's next?") still
// leads with its report and is read as one (see readByRules).
const NEEDS =
  /\b(what|wat|wht|which)\b[^?]*\b(need|needs|needed|required|have to|must)\b|\b(what|wat|wht|which)\b[^?]*\b(before|b4)\b|\bready for\b|\bhow far (am i |is it |are we )?(from|to)\b|\bprereq|\bdo i need\b.+\bfor\b|\bis\b.+\bneeded for\b|\b(learn|do|study|start with)\b.+\bor\b.+\bfirst\b/i;
const AFTER = /\bwhat (comes|is|'s|do i (learn|do|study)) after\b|\bafter (i('?ve| have)? )?(finish|learn|do|know)\b|\bunlocks?\b|\bleads? to\b|\bbuilds? on\b/i;
const COVERAGE =
  /\b(on|in) (my|the|this|your) (map|route|goal|roadmap|list)\b|\bpart of (my|the|this) (goal|map|route)\b|\b(does|do|will|is|can) (my |the |this |your )?(map|trellis|route|goal|it|you) (have|has|cover|include|teach|contain|mention|show)|\bis there\b|\bwhere (is|are|'s|do i find|can i find)\b|\b(is|are)\b[^?]*\b(covered|included)\b|\bwhat'?s (in|inside)\b|\bwhat is (in|inside)\b|\bhow (hard|difficult|long|big) (is|are|does|do|will)\b/i;
const PROGRESS =
  /\bhow (much|many)\b[^?]*\b(left|done|remaining|to go|finished)\b|\bhow far along\b|\bmy progress\b|\bwhat (have|did) i (done|do|finish|finished|cover|covered|learn|learned|learnt|study|studied)\b|\bwhere am i\b|\bhow am i doing\b|\bwhat am i stuck on\b|\bwhat'?s (shaky|stuck)\b|\bwhich (topics )?(are|am i) (shaky|stuck)\b|\bweakest\b|\bhow long (will|would|does|is) (my|the|this) goal\b|\bhow long (until|till) i('?m| am)? (done|finish)/i;
// Planning (helper-guidance.md §3 E). With minutes in the message ("I have 2 hours"), or one
// of these shapes. "What can I skip?" without a topic is about the whole goal; "can I skip
// X?" stays the skip path.
const PLAN = /\bwhat (else )?(can|could|should) i skip\b|\bwhich (topics )?can i skip\b|\bwhat'?s skippable\b|\b(which|what) goal\b|\bdifference between (the )?goals\b|\bcompare (the )?goals\b|\boverwhelm|\btoo much\b|\bwhere do i even\b|\bdon'?t know where to (start|begin)\b/i;
// With minutes, a question shape too: "got flatlist done in 30 mins" is a report.
const PLAN_TIME = /\b(what|wat|should|plan|spend|free|get through|fit)\b|\?/i;

// "Do I need X for Y?", "should I learn X or Y first?": two topics to compare.
const PAIR = [/\bdo i need (.+?) (?:for|before) (.+)/i, /\bis (.+?) (?:needed|required) (?:for|before) (.+)/i, /\b(?:learn|do|study|start with) (.+?) or (.+?) first\b/i];

const reading = (path: ReadingPath, said: string, over: Partial<Reading> = {}): Reading => ({
  path,
  topicIds: [],
  bigId: null,
  outcome: null,
  experiences: [],
  help: null,
  query: null,
  said,
  ...over,
});

/** The keyword reader: the fallback when no model is available, and the demo's only reader. */
export function readByRules(rawText: string, ctx: HelperContext): Reading {
  const text = rawText.trim();
  const pending = pendingQuestion(ctx);
  const found = findTopic(text, ctx.subjectId);
  const outcome = readOutcome(text);
  const isQuestion = /\?\s*$/.test(text) || NEXT.test(text) || SKIP.test(text) || WHY_STUCK.test(text) || EXPLAIN.test(text);
  const named = found.topicId ? [found.topicId] : [];

  // The answer to the question just asked, unless the student moved on to something new:
  // a report on another topic that LEADS the message (parse.ts says why; QA H2).
  const movesOn = found.topicId !== null && outcome !== null && found.topicId !== pending?.pending.updates[0]?.topicId && leadsWithReport(text);
  if (pending && !isQuestion && !movesOn) {
    return reading("answer", text, { experiences: experiencesInAnswer(text, pending.kind) });
  }

  // A question about the map: what something needs, what it opens, whether it's there.
  // Unless the message leads with a report ("finished X, what comes after?"): then it is a
  // check-in first, as before.
  // Time to plan is checked even then: "I got 30 mins, what should I study?" opens with
  // "got" but reports nothing.
  const planning = minutesIn(text) !== null && PLAN_TIME.test(text);
  const guidance = planning || !(outcome && leadsWithReport(text)) ? questionAbout(text, ctx) : null;
  if (guidance) return guidance;

  if (EXPLAIN.test(text) && !NEXT.test(text)) {
    // Find the topic without the asking words that lead the message: "explain" is a keyword
    // of "Reading explain()", so "explain graphql" got a prompt for explain() (29 Nov 2026).
    const about = findTopic(text.replace(/^\s*(please )?(explain|teach me|tell me about)\b/i, " "), ctx.subjectId);
    const faq = helpTopicIn(text);
    if (faq && !about.topicId) return reading("app_help", text, { help: faq });
    return reading("explain", text, { topicIds: about.topicId ? [about.topicId] : [], bigId: about.bigId });
  }

  // A report on a topic outranks a guide entry: "went through threads… why does it keep
  // running?" is a check-in with a question, not a question about Trellis (QA H8).
  const faq = helpTopicIn(text);
  if (faq && !(outcome && found.topicId)) return reading("app_help", text, { help: faq });

  if (WHY_STUCK.test(text)) return reading("why_stuck", text);
  if (SKIP.test(text)) {
    // Find the topic without the skip words: "skip" is a keyword of "Sort, limit and skip",
    // so "Can I skip replica sets?" used to answer about sorting (QA 29 Nov 2026). And a big
    // topic named alone ("can I skip Pub/Sub?") is asked about as the big topic, not as its
    // first subtopic.
    const about = findTopic(text.replace(new RegExp(SKIP.source, "gi"), " "), ctx.subjectId);
    const vague = about.bigId !== null && !about.named;
    return reading("skip", text, { topicIds: about.topicId && !vague ? [about.topicId] : [], bigId: about.bigId });
  }

  if (outcome) {
    // A big topic's name without a subtopic's ("finished lists") means "some of these":
    // drop any subtopic matched only by a keyword, so the reply asks which one.
    const vague = found.bigId !== null && !found.named;
    const why = reasonIn(text);
    // "…but why do animations keep running?" is something still unclear: a "hard" note,
    // never "felt easy".
    const kind = why && /\?\s*$/.test(why) ? "hard" : why ? readKind(why, QUESTION[outcome].kind) : "easy";
    return reading("report", text, {
      topicIds: vague ? [] : named,
      bigId: found.bigId,
      outcome,
      experiences: why ? [{ kind, text: why, line: tidy(why) }] : [],
    });
  }

  if (NEXT.test(text)) return reading("next", text);
  return reading("other", text, { topicIds: named });
}

/**
 * The rules' reading of a question about the map, or null when it isn't one. The topic is
 * found with matchTopics() (every word accounted for), not findTopic()'s best guess: a
 * question about something not on the map must come back with no topic, so the reply can
 * say so (helper-guidance.md §3 C).
 */
function questionAbout(text: string, ctx: HelperContext): Reading | null {
  // Planning and progress first: they name no topic, and "what have I done" holds "done".
  if (PLAN.test(text) || (minutesIn(text) !== null && PLAN_TIME.test(text))) return reading("plan", text);
  if (PROGRESS.test(text)) return reading("progress", text);

  const ask = (path: ReadingPath, query: string | null): Reading => {
    const m = query ? matchTopics(query, ctx.subjectId) : { found: [] };
    const id = m.found[0];
    const t = id ? topicById.get(id)! : null;
    return reading(path, text, { query, topicIds: t?.parentId ? [t.id] : [], bigId: t && !t.parentId ? t.id : null });
  };

  if (NEEDS.test(text)) {
    for (const re of PAIR) {
      const m = text.match(re);
      if (!m) continue;
      const [a, b] = [m[1], m[2]].map((q) => matchTopics(q, ctx.subjectId).found[0]);
      if (a && b && a !== b) return reading("needs", text, { topicIds: [a, b], query: queryIn(text, ctx.subjectId) });
    }
    return ask("needs", queryIn(text, ctx.subjectId));
  }
  if (AFTER.test(text)) {
    const r = ask("after", queryIn(text, ctx.subjectId));
    // "What opens the big topics?" is about Trellis, not a topic: let the guide answer.
    return r.topicIds.length || r.bigId ? r : null;
  }
  if (COVERAGE.test(text)) {
    const query = queryIn(text, ctx.subjectId);
    // "Is there a dark mode?" names something Trellis does, not a topic: the guide has it.
    if (!query || (helpTopicIn(text) && !matchTopics(query, ctx.subjectId).found.length)) return null;
    return ask("coverage", query);
  }
  return null;
}

/** What an answer to "what's confusing?" / "what felt easy?" says. Empty if they declined. */
function experiencesInAnswer(text: string, asked: ExperienceKind): Reading["experiences"] {
  if (declines(text)) return [];
  // "What felt easy, and was anything hard?" often gets both: "X was easy, but Y…".
  const parts = asked === "easy" ? text.split(/,?\s+but\s+/i) : [text];
  if (parts.length === 2 && parts.every((x) => x.trim().split(/\s+/).length >= 2)) {
    return [
      { kind: "easy", text: parts[0].trim(), line: tidy(parts[0]) },
      { kind: "hard", text: parts[1].trim(), line: tidy(parts[1]) },
    ];
  }
  return [{ kind: readKind(text, asked), text, line: tidy(text) }];
}

/** Turns a Reading into the reply. The same function whichever reader read the message. */
export function replyFor(r: Reading, ctx: HelperContext): Reply {
  switch (r.path) {
    case "answer": {
      const pending = pendingQuestion(ctx);
      // The model can say "answer" when nothing was asked; treat it as a plain message.
      if (!pending) return replyFor({ ...r, path: "other" }, ctx);
      return answer(r.experiences, pending);
    }
    case "explain": {
      // "explain it" means the open topic; "explain hooks" names something, and when that
      // matches no topic it is not on this map: say so, and offer a general prompt (QA §3,
      // owner's decision 3, 29 Nov 2026), never the open topic's prompt.
      const namesOther = r.said !== "" && namedWords(r.said.replace(ASKING, " ")).length > 0;
      const id = r.topicIds[0] ?? (r.bigId || namesOther ? null : contextTopic(ctx));
      if (id) {
        const t = topicById.get(id)!;
        // The summary says what the topic covers and is written never to explain it, so
        // showing it keeps "never teaches" (owner's decision 1, 29 Nov 2026).
        return {
          text: `I don't explain topics myself: your own AI is better at that. On your map, ${t.name} covers: ${t.summary} Here's a prompt for it, built from where you are.`,
          cards: [{ type: "prompt", topicId: id }],
        };
      }
      const query = !r.bigId && namesOther ? (r.query ?? queryIn(r.said.replace(ASKING, " "), ctx.subjectId)) : null;
      if (query && !matchTopics(query, ctx.subjectId).found.length) return offMap(query, ctx);
      return { text: "Which topic? Tell me its name and I'll give you a prompt for your own AI." };
    }
    case "needs":
    case "after":
    case "coverage":
      return aboutTheMap(r, ctx);
    case "progress":
      return progressReply(r.said, ctx);
    case "plan":
      return planReply(r.said, ctx);
    case "app_help":
      return { text: r.help ? GUIDE[r.help].say : CAPABILITIES };
    case "why_stuck":
      return whyStuck(ctx);
    case "skip": {
      const id = r.topicIds[0] ?? r.bigId;
      if (!id) return { text: "Which topic are you thinking of skipping?" };
      return canSkip(id, ctx);
    }
    case "report": {
      // Typed while the helper waits on its question, and not opening with a report of
      // its own: it's the answer, whatever the reader said. Both readers misread these
      // (QA 29 Nov 2026): "pushing was easy, params confusing" retargeted the card to
      // Route params (H2), and "Nothing to add" asked the question again, forever (H5).
      // A tap has no words (said is ""), so a tap on another topic still reports it.
      const pending = pendingQuestion(ctx);
      if (pending && r.said && (declines(r.said) || !leadsWithReport(r.said))) {
        const experiences = declines(r.said) ? [] : r.experiences.length ? r.experiences : experiencesInAnswer(r.said, pending.kind);
        return answer(experiences, pending);
      }
      // A model may report without saying how it went; without an outcome there is
      // nothing to propose, so answer it like any other message.
      if (!r.outcome) return replyFor({ ...r, path: "other" }, ctx);
      if (r.topicIds.length === 0 && r.bigId) return chooseInside(r.bigId, r.outcome, ctx);
      // No topic found, but the message names something ("I learned GraphQL", "stuck on
      // consumr groups"): it's not on the map or it's misspelt. Never fall back to the
      // open topic then (H3, H4): ask.
      const unknown = r.topicIds.length === 0 && r.said ? namedWords(r.said) : [];
      if (unknown.length) return chooseAny(r.outcome, ctx, unknown);
      const ids = r.topicIds.length ? r.topicIds : [contextTopic(ctx)].filter((id): id is string => id !== null);
      if (!ids.length) return chooseAny(r.outcome, ctx);
      return proposeOrAsk(r.outcome, ids, r.experiences, r.said, ctx);
    }
    case "next":
      return whatNext(ctx);
    case "other": {
      const id = r.topicIds[0];
      if (id) {
        return {
          text: `Did you study ${topicById.get(id)!.name}? Tell me how it went, or I can give you a prompt for it.`,
          cards: [
            {
              type: "choose",
              outcome: "got",
              options: [
                { label: "Got it", topicIds: [id], outcome: "got" },
                { label: "Partly", topicIds: [id], outcome: "partly" },
                { label: "Stuck", topicIds: [id], outcome: "stuck" },
              ],
            },
            { type: "prompt", topicId: id },
          ],
        };
      }
      // The model may call "delete my account" "other"; the guide still answers it, so the
      // AI reader is never worse than the rules here (QA §3).
      const faq = r.said ? helpTopicIn(r.said) : null;
      return { text: faq ? GUIDE[faq].say : CAPABILITIES };
    }
  }
}

const CAPABILITIES =
  "I can update a topic on your map, give you a prompt for your own AI, tell you what's next, or say whether you can skip something.";

/**
 * Reads and replies in one go: the rule-based helper. The frontend's demo mode uses this.
 * A tap needs no reading: our own code knows what was tapped.
 */
export function respond(input: Input, ctx: HelperContext): Reply {
  if (input.kind === "pick") return replyFor(readTap(input.outcome, input.topicIds), ctx);
  return replyFor(readByRules(input.text, ctx), ctx);
}

/** A tap on Got it / Partly / Stuck, as a Reading. No words, so no experiences. */
export function readTap(outcome: Outcome, topicIds: string[]): Reading {
  return reading("report", "", { topicIds, outcome });
}

// ---------------------------------------------------------------- proposing

/** Ask the one question first; skip it when the message already says why, or for several topics. */
function proposeOrAsk(outcome: Outcome, topicIds: string[], said: Reading["experiences"], words: string, ctx: HelperContext): Reply {
  const ids = topicIds.filter((id) => topicById.get(id)?.parentId);
  const pending: Proposal = { updates: ids.map((topicId) => ({ topicId, outcome })), experiences: [], said: words };
  const name = ids.length === 1 ? topicById.get(ids[0])!.name : `${ids.length} topics`;

  if (ids.length !== 1) return confirm(pending, `I'll mark ${name} as ${OUTCOME_WORD[outcome]}.`);

  const q = questionFor(outcome, ids[0], ctx);
  if (said.length) {
    // Back from stuck to done: whatever they said is what made it click.
    for (const e of said) pending.experiences.push({ topicId: ids[0], ...e, kind: q?.kind === "clicked" ? "clicked" : e.kind });
    return confirm(pending, "Here's what I'll save. Change anything that's wrong.");
  }

  const opener =
    outcome === "stuck" ? `Sounds like you're stuck on ${name}.` : outcome === "partly" ? `Sounds like ${name} is partway there.` : `Nice, ${name} done.`;
  if (!q) return confirm(pending, `${opener} Here's what I'll save.`);
  return { text: `${opener} ${q.text}`, asks: { kind: q.kind, pending } };
}

/**
 * The one question to ask, or null when there's nothing worth asking.
 *
 * "What felt easy, and was anything hard?" after Got it on an easy topic (Installing
 * Redis, View) has no good answer: the student was never going to struggle with it, and
 * asking anyway makes the helper look like a form. So an easy topic done goes straight to
 * the confirm card. Medium and hard topics still get the question: there, what was hard
 * is exactly what the next prompt should know.
 *
 * Partly and Stuck always ask, whatever the difficulty: being stuck on an easy topic is
 * the most telling case of all. And so does coming back from stuck to done ("what made it
 * click?"), because what worked is what the prompts for later topics reuse.
 */
function questionFor(outcome: Outcome, topicId: string, ctx: HelperContext) {
  if (outcome === "got" && statusOf(ctx.statuses, topicId) === "stuck") return QUESTION.unstuck;
  if (outcome === "got" && topicById.get(topicId)?.difficulty === "easy") return null;
  return QUESTION[outcome];
}

function answer(experiences: Reading["experiences"], asked: NonNullable<ChatMessage["asks"]>): Reply {
  const proposal: Proposal = { ...asked.pending, experiences: [...asked.pending.experiences] };
  const topicId = proposal.updates[0]?.topicId;
  if (topicId) for (const e of experiences) proposal.experiences.push({ topicId, ...e });
  // No experiences means they declined to say ("no", "skip"): that's fine.
  return confirm(proposal, experiences.length ? "Here's what I'll save. Change anything that's wrong." : "No problem. Here's what I'll save.");
}

/** How each outcome reads on a button and in a check-in made by a tap. */
export const OUTCOME_LABEL = { got: "Got it", partly: "Partly", stuck: "Stuck" } as const;

/**
 * The text a saved check-in keeps: the student's own words, or for a tap (no words) a
 * label such as "Stuck: FlatList". Shared so the demo store and the API save the same.
 */
export function checkInText(proposal: Proposal, update: Proposal["updates"][number]): string {
  return proposal.said || `${OUTCOME_LABEL[update.outcome]}: ${topicById.get(update.topicId)?.name ?? ""}`;
}

function confirm(proposal: Proposal, text: string): Reply {
  return { text, cards: [{ type: "confirm", proposal, state: "open" }] };
}

/** "Finished lists": which ones? */
function chooseInside(bigId: string, outcome: Outcome, ctx: HelperContext): Reply {
  const big = topicById.get(bigId)!;
  const open = sortByRoute(kids(bigId)).filter((t) => !isFooting(statusOf(ctx.statuses, t.id)));
  const core = open.filter((t) => !t.optional);
  const options = open.slice(0, 5).map((t) => ({ label: t.name, topicIds: [t.id] }));
  if (core.length > 1) options.push({ label: `All core topics in ${big.name}`, topicIds: core.map((t) => t.id) });
  if (!options.length) return { text: `Everything in ${big.name} is already done or known.` };
  return {
    text: `${big.name} has ${kids(bigId).length} topics inside. Which did you mean?`,
    cards: [{ type: "choose", outcome, options }],
  };
}

/**
 * "Which topic was that?", with the likely ones to tap. `unknown`: the words the student
 * used that match no topic, so the reply can say it found nothing for them, instead of
 * quietly picking a topic.
 */
function chooseAny(outcome: Outcome, ctx: HelperContext, unknown: string[] = []): Reply {
  const next = ctx.goal ? nextTopic(ctx.goal, ctx.statuses) : null;
  const active = ctx.checkIns
    .filter((c) => topicById.get(c.topicId)?.subjectId === ctx.subjectId)
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((c) => c.topicId);
  const ids = [...new Set([...(next ? [next.id] : []), ...active])].slice(0, 4);
  const text = unknown.length
    ? `I couldn't find "${unknown.slice(0, 4).join(" ")}" on your ${subjectById.get(ctx.subjectId)!.name} map, so I haven't marked anything. ${
        ids.length ? "If it was one of these, tap it. If it isn't on the map, there's nothing to save." : "Tell me the topic's name as the map shows it."
      }`
    : "Which topic was that?";
  return {
    text,
    cards: ids.length ? [{ type: "choose", outcome, options: ids.map((id) => ({ label: topicById.get(id)!.name, topicIds: [id] })) }] : [],
  };
}

// ---------------------------------------------------------------- after saving

/** What to do next, once the student has saved a proposal. `before`: big topics open before saving. */
export function afterSave(proposal: Proposal, ctx: HelperContext, before: Set<string>): Reply {
  const update = proposal.updates.length === 1 ? proposal.updates[0] : null;
  const next = ctx.goal ? nextTopic(ctx.goal, ctx.statuses) : null;
  const nowOpen = revealed(ctx.subjectId, ctx.statuses, ctx.checkIns, next?.id ?? null, ctx.opened, ctx.experiences);
  const opened = [...nowOpen].filter((id) => !before.has(id)).map((id) => topicById.get(id)!);
  const grew = opened.length
    ? ` That opened ${opened.map((t) => t.name).join(" and ")} on your map: ${opened.reduce((n, t) => n + kids(t.id).length, 0)} new topics.`
    : "";

  if (update?.outcome === "stuck") {
    const s = suspectsFor(update.topicId, ctx.statuses, ctx.checkIns, ctx.experiences)[0];
    const topic = topicById.get(update.topicId)!;
    const keep = ctx.goal ? importanceOf(topic.id, ctx.goal, requiredFor(ctx.goal)) : null;
    if (s) {
      // "Last time, going back to X got you through Y": only when it's about this case, the
      // same suspect or the same big topic. Any unlock at all named FlatList in the Redis
      // thread and under Route params (QA 29 Nov 2026).
      const unlock = pastUnlocks(ctx.checkIns, ctx.experiences)
        .filter((u) => u.via.id === s.topic.id || bigOf(u.stuckOn.id) === bigOf(topic.id))
        .at(-1);
      // The skip reason is about the STUCK topic, so it names it and comes after the
      // suspect's sentences: straight after "because of X", "Don't skip this" read as X.
      return {
        text: `Saved. You may be stuck because of ${s.topic.name}: ${topic.name} needs it, and ${weakBecause(s, ctx.claims)}${
          unlock ? ` Last time, going back to ${unlock.via.name} got you through ${unlock.stuckOn.name}.` : ""
        } Here's a prompt that starts there.${keep ? ` As for ${topic.name}: ${keep.reason}` : ""}${grew}`,
        cards: [{ type: "prompt", topicId: s.topic.id }],
      };
    }
    return {
      text: `Saved.${keep ? ` ${keep.reason}` : ""} Everything ${topic.name} needs looks solid, so here's a prompt for it that tries a different way in.${grew}`,
      cards: [{ type: "prompt", topicId: topic.id }],
    };
  }

  if (update?.outcome === "partly") {
    return {
      text: `Saved. Here's a prompt that picks up where you stopped on ${topicById.get(update.topicId)!.name}.${grew}`,
      cards: [{ type: "prompt", topicId: update.topicId }],
    };
  }

  if (proposal.updates.length) {
    if (!next) return { text: `Saved.${grew} Everything this goal needs is done or under way.` };
    return { text: `Saved.${grew} Next up: ${next.name}.`, cards: [{ type: "prompt", topicId: next.id }] };
  }
  return { text: "Saved. It'll shape your next prompts." };
}

/** Why a suspect is suspected, in the student's terms (design.md §8 explains every case). */
function weakBecause(s: Suspect, claims: Claim[]): string {
  const base = (() => {
    if (s.status === "shaky") {
      const src = claimSource(s.topic.id, claims);
      return src && src.topic.id !== s.topic.id ? `you said ${src.topic.name} was shaky.` : "you said it was shaky.";
    }
    if (s.status === "new") return "you haven't studied it yet.";
    if (s.status === "stuck") return "you're stuck on it too.";
    if (s.status === "done" && s.doubt) return "you marked it done, but it was hard going.";
    // Done cleanly: only the student's own words made it a suspect.
    if (s.status === "done") return "what you said about being stuck sounds like it.";
    return "it isn't solid yet.";
  })();
  // A text match on a topic that was suspected anyway: say that the words point there too.
  return s.matched && !(s.status === "done" && !s.doubt) ? `${base} What you said points there too.` : base;
}

// ---------------------------------------------------------------- questions about the map

function whatNext(ctx: HelperContext): Reply {
  if (!ctx.goal) return { text: "Pick a goal for this subject first, and I'll tell you where to start." };
  const next = nextTopic(ctx.goal, ctx.statuses);
  if (!next) return { text: "Everything this goal needs is done or under way. Nice." };
  const s = statusOf(ctx.statuses, next.id);
  const why = s === "learning" ? "You're partway through it." : s === "shaky" ? "You said it was shaky, and everything it needs is in place." : "Everything it needs is in place.";
  return { text: `Next up: ${next.name}, in ${topicById.get(bigOf(next.id))!.name}. ${why}`, cards: [{ type: "prompt", topicId: next.id }] };
}

function canSkip(id: string, ctx: HelperContext): Reply {
  if (!ctx.goal) return { text: "Pick a goal first: what you can skip depends on it." };
  const imp = importanceOf(id, ctx.goal, requiredFor(ctx.goal));
  return { text: `${topicById.get(id)!.name}: ${imp.reason}` };
}

function whyStuck(ctx: HelperContext): Reply {
  const stuck = ctx.goal ? sortByRoute([...requiredFor(ctx.goal)].map((id) => topicById.get(id)!).filter((t) => t.parentId)).find((t) => statusOf(ctx.statuses, t.id) === "stuck") : null;
  if (!stuck) return { text: "Nothing on your route is marked stuck. Tell me if something is, and I'll look underneath it." };
  const s = suspectsFor(stuck.id, ctx.statuses, ctx.checkIns, ctx.experiences)[0];
  if (!s) return { text: `You're stuck on ${stuck.name}, but everything it needs looks solid. Here's a prompt that tries a different way in.`, cards: [{ type: "prompt", topicId: stuck.id }] };
  return {
    text: `You're stuck on ${stuck.name}. It may be ${s.topic.name} underneath: ${stuck.name} needs it, and ${weakBecause(s, ctx.claims)}`,
    cards: [{ type: "prompt", topicId: s.topic.id }],
  };
}

// ---------------------------------------------------------------- guidance: what X needs, opens, and whether it's there
//
// The answers to helper-guidance.md §3 A, B and C. Each one is built from the graph and the
// student's record, like whatNext() above: names, links, minutes, statuses. None of them
// says anything about the subject itself, and none proposes a change: a question is never
// a check-in.

/** "about 40 min", "about 2.5 h": minutes are rough estimates, so always "about" (owner's decision 5). */
export function aboutMinutes(m: number): string {
  if (m < 60) return `about ${Math.max(5, Math.round(m / 5) * 5)} min`;
  const h = Math.round((m / 60) * 2) / 2;
  return `about ${h} h`;
}

/** "A, B and C", or "A, B, C and 4 more" past `max`. */
function names(ids: string[], max = 4): string {
  const n = ids.map((id) => topicById.get(id)!.name);
  if (n.length <= 1) return n.join("");
  if (n.length > max) return `${n.slice(0, max).join(", ")} and ${n.length - max} more`;
  return `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`;
}

const minutesOf = (ids: string[]) => ids.reduce((sum, id) => sum + (topicById.get(id)?.minutes ?? 0), 0);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// The longest list a reply's topics card shows: enough for the next few sessions.
const LIST_MAX = 10;

/** needs / after / coverage: find the topic (or say it isn't there), then answer. */
function aboutTheMap(r: Reading, ctx: HelperContext): Reply {
  // "Do I need X for Y?": two topics, compared by their links. Only when the words ask for a
  // comparison: GLM 5 also lists several ids for one thing ("what's in the way of change
  // streams?" came back as Watching changes and Resuming), and comparing those answered a
  // question nobody asked (live run, 30 Nov 2026).
  const asksPair = PAIR.some((re) => re.test(r.said));
  if (r.path === "needs" && r.topicIds.length >= 2 && asksPair) return pairAnswer(r.topicIds[0], r.topicIds[1], r.said, ctx);

  // Several subtopics of ONE big topic, not compared: the student meant the big topic.
  const bigs = new Set(r.topicIds.map((x) => bigOf(x)));
  const oneBig = r.topicIds.length >= 2 && bigs.size === 1 ? [...bigs][0] : null;
  let id: string | null = oneBig ?? r.topicIds[0] ?? r.bigId;
  const query = r.query ?? (r.said ? queryIn(r.said, ctx.subjectId) : null);
  // A model reading with no id but the student's words: match them ourselves. The model is
  // told never to give the nearest topic, so an empty list may still be a real name it
  // missed, or a name that isn't on the map; matchTopics() decides which.
  if (!id && query) id = matchTopics(query, ctx.subjectId).found[0] ?? null;
  if (!id && query) return offMap(query, ctx);
  // "Is it on my map?", "what do I need for it?": the topic open beside the chat.
  id ??= contextTopic(ctx);
  if (!id) return { text: "Which topic? Tell me its name as the map shows it." };

  if (r.path === "needs") return needsFor(id, ctx);
  if (r.path === "after") return unlocksOf(id, ctx);
  return coverage(id, r.said, ctx);
}

/** "What do I need for X?": what X stands on that isn't done yet, in route order. */
function needsFor(id: string, ctx: HelperContext): Reply {
  const t = topicById.get(id)!;
  const under = prerequisitesOf(id);
  const left = under.filter((p) => !isFooting(statusOf(ctx.statuses, p.id)));
  const done = under.length - left.length;
  const doneLine = done ? ` You've done ${done} of what it needs.` : "";

  if (!left.length) {
    if (!t.parentId) return { text: `Everything ${t.name} needs is done or known.`, cards: [{ type: "topics", topicIds: kids(id).map((k) => k.id) }] };
    const already = isFooting(statusOf(ctx.statuses, id));
    return {
      text: already
        ? `${t.name} is already done, and so is everything it needs.`
        : under.length
          ? `You're ready for ${t.name}: everything it needs is done.`
          : `You're ready for ${t.name}: it doesn't need anything first.`,
      cards: [{ type: "prompt", topicId: id }],
    };
  }

  const ids = left.map((p) => p.id);
  // The one to start with: the first that is ready now. The route order puts prerequisites
  // first, so there always is one unless something below is stuck.
  const start = left.find((p) => isReady(ctx.statuses, p.id)) ?? left[0];
  const verb = t.parentId ? `To get to ${t.name}` : `To get through ${t.name}`;
  return {
    text: `${verb} you still need ${plural(left.length, "topic")} (${aboutMinutes(minutesOf(ids))}): ${names(ids)}.${doneLine} Start with ${start.name}.`,
    cards: [
      { type: "topics", topicIds: ids.slice(0, LIST_MAX) },
      { type: "prompt", topicId: start.id },
    ],
  };
}

/** "Do I need X for Y?" / "X or Y first?": the links between two topics decide. */
function pairAnswer(a: string, b: string, said: string, ctx: HelperContext): Reply {
  const [ta, tb] = [topicById.get(a)!, topicById.get(b)!];
  const under = (x: string) => new Set(prerequisitesOf(x).map((t) => t.id));
  const yesNo = /\b(do i need|is .+ needed)\b/i.test(said);
  const first = under(b).has(a) ? [ta, tb] : under(a).has(b) ? [tb, ta] : null;
  if (first) {
    const [before, after] = first;
    const direct = needsOf(after.id).includes(before.id);
    const how = direct ? "" : ", further down";
    const text = yesNo
      ? before.id === a
        ? `Yes: ${after.name} needs ${before.name}${how}, so do it first.`
        : `No, it's the other way round: ${after.name} needs ${before.name}${how}.`
      : `${before.name} first: ${after.name} needs it${how}.`;
    return { text, cards: [{ type: "topics", topicIds: [before.id, after.id] }] };
  }
  const helps = helpsOf(b).includes(a) ? [ta, tb] : helpsOf(a).includes(b) ? [tb, ta] : null;
  const order = sortByRoute([ta, tb]);
  const route = ctx.goal ? ` Your route puts ${order[0].name} first.` : "";
  const text = helps
    ? `${yesNo ? "No, but " : "Either works: "}${helps[0].name} helps with ${helps[1].name}, so it's worth doing first.`
    : `${yesNo ? "No: " : "Either works: "}neither needs the other.${route}`;
  return { text, cards: [{ type: "topics", topicIds: order.map((t) => t.id) }] };
}

/** "What comes after X?": what stands directly on it. */
function unlocksOf(id: string, ctx: HelperContext): Reply {
  const t = topicById.get(id)!;
  const on = sortByRoute(neededBy(id).map((x) => topicById.get(x)!).filter((x) => x.subjectId === ctx.subjectId && !!x.parentId === !!t.parentId));
  if (!on.length) return { text: `Nothing on your map needs ${t.name}: it's an end point.`, cards: [{ type: "topics", topicIds: [id] }] };
  const ids = on.map((x) => x.id);
  return { text: `After ${t.name}: ${names(ids, 6)}. ${on.length === 1 ? "It needs" : "They need"} ${t.name}.`, cards: [{ type: "topics", topicIds: ids.slice(0, LIST_MAX) }] };
}

const DIFFICULTY_WORD = { easy: "Easy", medium: "Medium", hard: "Hard" } as const;

/** "Is X on my map?", "where is X?", "how hard is X?": yes, where, how hard, how long, and the goal. */
function coverage(id: string, said: string, ctx: HelperContext): Reply {
  const t = topicById.get(id)!;
  // The map shows where a topic fits; the student's own AI is what teaches it. Said only
  // when they asked whether the map "teaches" it (helper-guidance.md §3 B).
  const teach = /\bteach/i.test(said) ? " The map shows where it fits; your own AI teaches it." : "";
  const status = statusOf(ctx.statuses, id);
  const statusLine = status === "new" ? "" : ` Yours: ${STATUS_LABEL[status]}.`;

  if (!t.parentId) {
    const inside = sortByRoute(kids(id));
    const minutes = minutesOf(inside.filter((k) => !k.optional).map((k) => k.id));
    return {
      text: `Yes: ${t.name} is on your map: ${plural(inside.length, "topic")}, ${DIFFICULTY_WORD[t.difficulty]}, ${aboutMinutes(minutes)} for the core ones.${statusLine}${goalLine(id, ctx)}${teach}`,
      cards: [{ type: "topics", topicIds: inside.map((k) => k.id) }],
    };
  }
  return {
    text: `Yes: ${t.name} is on your map, in ${topicById.get(t.parentId)!.name}. ${DIFFICULTY_WORD[t.difficulty]}, ${aboutMinutes(t.minutes)}.${statusLine}${goalLine(id, ctx)}${teach}`,
    cards: [{ type: "topics", topicIds: [id] }],
  };
}

/** Whether the goal needs a topic, and which other goals do when this one doesn't. */
function goalLine(id: string, ctx: HelperContext): string {
  if (!ctx.goal) return "";
  const required = requiredFor(ctx.goal);
  const imp = importanceOf(id, ctx.goal, required);
  if (required.has(id)) return ` ${imp.reason}`;
  const others = goalsOf(ctx.subjectId).filter((g) => g.id !== ctx.goal!.id && requiredFor(g).has(id));
  return ` ${imp.reason}${others.length ? ` It's part of ${others.map((g) => g.name).join(" and ")}.` : ""}`;
}

/**
 * Something this map doesn't have. Says so plainly, and never marks progress on a nearby
 * topic (QA H3). In order: another subject's map has it ("that's in Redis"); else the
 * closest topics, if any share a word; a general prompt, labelled as not built from the
 * map; and "Ask for it to be added" (the offmap card).
 */
function offMap(words: string, ctx: HelperContext): Reply {
  const subject = subjectById.get(ctx.subjectId)!;
  // The student's own spelling, but a sentence starts with a capital: "kubernetes isn't…".
  const query = words.charAt(0).toUpperCase() + words.slice(1);
  for (const other of subjects) {
    if (other.id === ctx.subjectId) continue;
    const there = matchTopics(query, other.id).found[0];
    if (there) {
      return {
        text: `${query} isn't on your ${subject.name} map, but it's on the ${other.name} map: ${topicById.get(there)!.name}. Switch to ${other.name} to track it.`,
      };
    }
  }
  const closest = matchTopics(query, ctx.subjectId).closest;
  const near = closest.length ? ` The closest on your map: ${names(closest)}.` : "";
  return {
    text: `${query} isn't on your ${subject.name} map, so I can't track it here.${near} Here's a general prompt for your own AI (it isn't built from your map), and you can ask for it to be added.`,
    cards: [...(closest.length ? [{ type: "topics" as const, topicIds: closest }] : []), { type: "offmap", query }],
  };
}

// ---------------------------------------------------------------- guidance: where am I, what should I do
//
// helper-guidance.md §3 D and E. Which question it is comes from the words (`said`), for
// both readers: the model says "progress" or "plan", and these few shapes pick the answer.
// Counts and minutes only, never a judgement of the student: "weakest area" is a count.

const WEEK_MS = 7 * 86_400_000;
const isStuckish = (s: Status) => s === "stuck";
const isShakyish = (s: Status) => s === "shaky" || s === "learning";

function progressReply(said: string, ctx: HelperContext): Reply {
  const goal = ctx.goal;
  if (!goal) return { text: "Pick a goal for this subject first, and I can tell you how far along you are." };
  const { route } = summarise(goal, ctx.statuses);
  const s = (id: string) => statusOf(ctx.statuses, id);

  // "What have I done this week?": check-ins in the last 7 days, newest first, each topic once.
  if (/\b(week|today|recently|lately)\b/i.test(said)) {
    const since = Date.now() - WEEK_MS;
    const ids = [
      ...new Set(
        [...ctx.checkIns]
          .filter((c) => topicById.get(c.topicId)?.subjectId === ctx.subjectId && Date.parse(c.at) >= since)
          .sort((a, b) => b.at.localeCompare(a.at))
          .map((c) => c.topicId),
      ),
    ];
    if (!ids.length) return { text: "Nothing in the last 7 days. Tell me what you studied and I'll add it." };
    return { text: `In the last 7 days you checked in on ${plural(ids.length, "topic")}: ${names(ids, 6)}.`, cards: [{ type: "topics", topicIds: ids.slice(0, LIST_MAX) }] };
  }

  // "What am I stuck on?", "what's shaky?", "my weakest area?": the topics, in route order.
  if (/\b(stuck|shaky|weak|weakest|struggling)\b/i.test(said)) {
    const subs = sortByRoute([...ctx.statuses.keys()].map((id) => topicById.get(id)!).filter((t) => t.parentId && t.subjectId === ctx.subjectId));
    const stuck = subs.filter((t) => isStuckish(s(t.id))).map((t) => t.id);
    const shaky = subs.filter((t) => isShakyish(s(t.id))).map((t) => t.id);
    if (!stuck.length && !shaky.length) return { text: "Nothing is marked stuck, shaky or partway. Tell me if something is." };
    const parts = [stuck.length ? `Stuck: ${names(stuck, 6)}.` : "", shaky.length ? `Shaky or partway: ${names(shaky, 6)}.` : ""].filter(Boolean);
    // The area with the most of them: a count, said as one.
    let weakest = "";
    if (/\bweak/i.test(said)) {
      const count = new Map<string, number>();
      for (const id of [...stuck, ...shaky]) count.set(bigOf(id), (count.get(bigOf(id)) ?? 0) + 1);
      const [big, n] = [...count].sort((a, b) => b[1] - a[1])[0];
      weakest = ` The area with the most is ${topicById.get(big)!.name} (${n}). That's a count, not a verdict.`;
    }
    return { text: `${parts.join(" ")}${weakest}`, cards: [{ type: "topics", topicIds: [...stuck, ...shaky].slice(0, LIST_MAX) }] };
  }

  // The goal as a whole: done, stuck, and the minutes left.
  const left = route.filter((t) => !isFooting(s(t.id)));
  const done = route.length - left.length;
  const stuck = route.filter((t) => s(t.id) === "stuck").length;
  if (!left.length) return { text: `Everything “${goal.name}” needs is done or known: all ${route.length} topics.` };
  const next = nextTopic(goal, ctx.statuses);
  return {
    text: `On “${goal.name}”: ${done} of ${route.length} topics done${stuck ? `, ${stuck} stuck` : ""}, ${aboutMinutes(minutesOf(left.map((t) => t.id)))} left. The minutes are rough estimates.${next ? ` Next up: ${next.name}.` : ""}`,
    cards: next ? [{ type: "prompt", topicId: next.id }] : [],
  };
}

function planReply(said: string, ctx: HelperContext): Reply {
  const goal = ctx.goal;
  if (!goal) return { text: "Pick a goal for this subject first: what to do depends on it." };

  // "Which goal is right for me?": each goal's size, and how much of it the student has.
  if (/\bgoals?\b/i.test(said) && !/\bmy goal\b/i.test(said)) {
    const lines = goalsOf(ctx.subjectId).map((g) => {
      const { route, done } = summarise(g, ctx.statuses);
      const mins = minutesOf(route.filter((t) => !isFooting(statusOf(ctx.statuses, t.id))).map((t) => t.id));
      return `${g.name}${g.id === goal.id ? " (yours)" : ""}: ${g.blurb} ${route.length} topics, ${aboutMinutes(mins)} left${done ? `; you have ${done}` : ""}.`;
    });
    return { text: `${lines.join(" ")} Change it with the goal menu at the top of the map.` };
  }

  // "What can I skip?": the whole goal at once (the skip path answers one topic).
  if (/\bskip/i.test(said)) {
    if (goal.all) return { text: `“${goal.name}” needs every topic, so nothing is skippable. A smaller goal skips more: see the goal menu.` };
    const { skippable } = summarise(goal, ctx.statuses);
    const wholeAreas = [...new Set(skippable.map((t) => t.parentId!))].filter((big) => kids(big).every((k) => skippable.includes(k)));
    const inside = skippable.filter((t) => !wholeAreas.includes(t.parentId!));
    const areas = wholeAreas.length ? `all of ${wholeAreas.map((id) => topicById.get(id)!.name).join(", ")}` : "";
    const extra = inside.length ? `${areas ? ", plus " : ""}${plural(inside.length, "optional topic")} inside areas you need, such as ${names(inside.slice(0, 3).map((t) => t.id), 3)}` : "";
    return { text: `You can skip ${skippable.length} topics for “${goal.name}” (${aboutMinutes(minutesOf(skippable.map((t) => t.id)))}): ${areas}${extra}. They're faded on the map.` };
  }

  const next = nextTopic(goal, ctx.statuses);
  if (!next) return { text: "Everything this goal needs is done or under way. Nice." };

  // "I'm overwhelmed": no pep talk, the smallest next step.
  if (/\boverwhelm|too much|where do i even|don'?t know where to/i.test(said)) {
    return { text: `Just one thing for now: ${next.name}, ${aboutMinutes(next.minutes)}. Here's its prompt.`, cards: [{ type: "prompt", topicId: next.id }] };
  }

  // "I have 2 hours": the next topics in route order, as each one done makes the next
  // ready, up to about that long. Worked out on a copy of the statuses, so nothing changes.
  const budget = minutesIn(said);
  if (budget === null) return whatNext(ctx);
  const plan = planFor(budget, goal, ctx.statuses);
  const total = minutesOf(plan.map((t) => t.id));
  const steps = plan.map((t, i) => `${i === 0 ? "" : "then "}${t.name} (${aboutMinutes(t.minutes).replace("about ", "")})`);
  return {
    text: `For ${aboutMinutes(budget).replace("about ", "")}: ${steps.join(", ")}. That's ${aboutMinutes(total)}.`,
    cards: [
      { type: "topics", topicIds: plan.map((t) => t.id) },
      { type: "prompt", topicId: plan[0].id },
    ],
  };
}

/**
 * The topics that fit in `budget` minutes: nextTopic() again and again, as if each one were
 * done. Always at least one, even if it is longer than the budget: a plan with nothing in it
 * isn't an answer. After that it never goes over: "for 2 h … that's about 2.5 h" read as
 * not listening, and a plan that ends early is the safer error.
 */
export function planFor(budget: number, goal: Goal, statuses: Map<string, Status>) {
  const s = new Map(statuses);
  const out: NonNullable<ReturnType<typeof nextTopic>>[] = [];
  let total = 0;
  for (;;) {
    const next = nextTopic(goal, s);
    if (!next || (out.length && total + next.minutes > budget)) break;
    out.push(next);
    total += next.minutes;
    s.set(next.id, "done");
    // A big topic is done when its core subtopics are: other topics may wait on it (isReady).
    const big = topicById.get(next.parentId!)!;
    if (isBig(big) && kids(big.id).every((k) => k.optional || isFooting(s.get(k.id) ?? "new"))) s.set(big.id, "done");
  }
  return out;
}

// ---------------------------------------------------------------- how Trellis works
// The real helper gets this as a short guide in its instructions, so it never invents features.

// Keyed, so a Reading can name the entry (the model picks one of these keys; the rules match `when`).
// Checked in this order: the first match wins. Whole words (\b), or "blocked" matches
// "locked" and a check-in about a blocked thread gets the big-topics text (QA H8).
const GUIDE = {
  faded: { when: /\b(faded|pale|grey|gray|see.?through)\b/i, say: "Faded topics aren't needed for your goal. They're not unimportant, just skippable for what you chose." },
  dashed: { when: /\b(dashed|dotted)\b/i, say: "A dashed border means the topic is optional inside its big topic." },
  big_topics: { when: /\b(big topics?|closed|locked|hidden|opens?|reveal(s|ed)?|look inside)\b/i, say: "Your map starts with big topics. Each one opens into its smaller topics when you reach it: when the next topic is inside, when you tell me about one of them, or when you press Look inside now." },
  goal: { when: /(change|switch).*(goal)|goal.*(change|switch)/i, say: "Use the goal menu next to the subject name at the top of the map. Your progress stays; only what counts as skippable changes." },
  prompts: { when: /(prompt).*(work|made|built|come from)|how.*prompt/i, say: "Each prompt is put together from three things: the topics you know around it, what you've told me about how things went, and fixed instructions for your AI. No AI writes it." },
  data: { when: /\b(delete|erase|remove|reset|wipe|clear)\b.*\b(data|everything|account|progress|map|record)\b|\bexport\b/i, say: "Settings has Export and Delete everything. Single check-ins and notes can be changed or deleted on the Check-ins page." },
  theme: { when: /(dark|light) (mode|theme)|theme/i, say: "The theme follows your system. You can pick light or dark in Settings, or with the button at the top right." },
  what_you_do: { when: /(what can you do|help me|how do i use|what do you do)/i, say: "Tell me what you studied and how it went, and I'll update your map once you confirm. I can also tell you what's next, whether you can skip something, why you might be stuck, and give you a prompt for any topic." },
} satisfies Record<string, { when: RegExp; say: string }>;

export type HelpTopic = keyof typeof GUIDE;
export const HELP_TOPICS = Object.keys(GUIDE) as HelpTopic[];
/** What a guide entry says. The model reader lists these, so the model can pick the key that answers. */
export const helpText = (key: HelpTopic): string => GUIDE[key].say;

function helpTopicIn(text: string): HelpTopic | null {
  return HELP_TOPICS.find((k) => GUIDE[k].when.test(text)) ?? null;
}

// ---------------------------------------------------------------- context

/**
 * True when a typed message needs no model: declining the question the helper is waiting
 * on ("Nothing to add", "no", "skip"). The rules read that exactly, and design §12 says the
 * chips cost no AI; sending it to GLM 5 cost allowance and once read it as a new report,
 * asking the question again forever (QA 29 Nov 2026, H5).
 */
export function skipsModel(text: string, ctx: HelperContext): boolean {
  return pendingQuestion(ctx) !== null && declines(text);
}

/**
 * The question the helper just asked and is waiting on, if any: the helper message before
 * the student's latest one (or the latest message, when the student hasn't answered yet).
 * The model reader shows it to the model.
 */
export function pendingQuestion(ctx: HelperContext): ChatMessage["asks"] | null {
  const msgs = ctx.messages;
  const before = msgs.at(-1)?.role === "student" ? msgs.at(-2) : msgs.at(-1);
  return before?.role === "helper" && before.asks ? before.asks : null;
}

/** The topic a message without a name is probably about: the open panel, else the last one discussed. */
function contextTopic(ctx: HelperContext): string | null {
  const sel = ctx.selected ? topicById.get(ctx.selected) : null;
  if (sel?.parentId && sel.subjectId === ctx.subjectId) return sel.id;
  for (const m of [...ctx.messages].reverse()) {
    for (const c of m.cards ?? []) {
      if (c.type === "confirm" && c.proposal.updates.length === 1) return c.proposal.updates[0].topicId;
      if (c.type === "prompt") return c.topicId;
    }
    if (m.asks?.pending.updates.length === 1) return m.asks.pending.updates[0].topicId;
  }
  return null;
}

// ---------------------------------------------------------------- what to say next

/** The chip offered while the helper waits on its one question. parse.ts reads it as declining. */
export const NOTHING_TO_ADD = "Nothing to add";

/**
 * What the student might say next: the chips under the helper's LATEST reply. Older
 * replies show none, so there is only ever one set and it is never out of date.
 *
 * Worked out when the reply is shown, from the reply and the student's map as they are
 * now, rather than saved with the message. The reason: a saved set goes stale the moment
 * the student taps Save, Cancel or Undo (the map changes, no new message comes), and a
 * chip that offers "I finished State" after State is done is wrong. Same rules in demo and
 * live mode, and no model: a chip has to be true, so it comes from the record.
 *
 * What a chip may say: a question about the map, or a report the student can make about
 * a topic ("I finished X", "I'm stuck on X"). Never a made-up problem ("keys confused
 * me"): what went wrong is the student's to say, in their own words.
 */
export function suggestionsFor(reply: Reply, ctx: HelperContext): string[] {
  const cards = reply.cards ?? [];
  // Waiting on its question: the only useful chip is to decline it. Anything else typed
  // now would be read as the answer.
  if (reply.asks) return [NOTHING_TO_ADD];
  // A choice to tap or a confirm card to decide: those ARE the next step. Chips beside
  // them would leave the card hanging.
  if (cards.some((c) => c.type === "choose" || (c.type === "confirm" && c.state === "open"))) return [];

  const goal = ctx.goal;
  const next = goal ? nextTopic(goal, ctx.statuses) : null;
  const prompted = cards.find((c): c is Extract<typeof c, { type: "prompt" }> => c.type === "prompt")?.topicId ?? null;
  // The topic the reply is about (its prompt), else the one to study next.
  const focus = prompted && topicById.get(prompted)?.parentId ? topicById.get(prompted)! : next;
  const out: string[] = [];

  // "What next?" only when there's an answer and this reply didn't just give it.
  if (next && prompted !== next.id) out.push("What should I do next?");

  // A report on the topic in focus, unless it's already done or known.
  if (focus && focus.subjectId === ctx.subjectId) {
    const s = statusOf(ctx.statuses, focus.id);
    if (!isFooting(s)) out.push(`I finished ${focus.name}`);
    if (!isFooting(s) && s !== "stuck") out.push(`I'm stuck on ${focus.name}`);
  }

  // "Why am I stuck?" when something on the route is stuck and this reply isn't already
  // about it (a prompt for the stuck topic or for what may be underneath it).
  if (goal) {
    const stuck = sortByRoute([...requiredFor(goal)].map((id) => topicById.get(id)!).filter((t) => t.parentId)).find(
      (t) => statusOf(ctx.statuses, t.id) === "stuck",
    );
    const under = stuck ? suspectsFor(stuck.id, ctx.statuses, ctx.checkIns, ctx.experiences)[0]?.topic.id : undefined;
    if (stuck && prompted !== stuck.id && prompted !== under) out.push("Why am I stuck?");
  }

  // One optional topic near the route that the goal doesn't need: "can I skip it?" has a
  // real answer (yes, with the reason), which is worth knowing.
  if (goal) {
    const required = requiredFor(goal);
    const optional = sortByRoute([...required].map((id) => topicById.get(id)!).filter((t) => t.parentId))
      .flatMap((t) => kids(t.parentId!))
      .find((t) => t.optional && !required.has(t.id) && !isFooting(statusOf(ctx.statuses, t.id)));
    // Some names end in "?" ("Why use React Native?"): don't ask "…Native??".
    if (optional) out.push(`Can I skip ${optional.name.replace(/\?$/, "")}?`);
  }

  // Not the thing the student just said: offering it straight back reads as a glitch.
  const last = [...ctx.messages].reverse().find((m) => m.role === "student")?.text.trim().toLowerCase();
  return [...new Set(out)].filter((o) => o.toLowerCase() !== last).slice(0, 4);
}

/** A first message for an empty conversation. Not saved. Its chips come from suggestionsFor(). */
export function greeting(ctx: HelperContext): Reply {
  const subject = subjectById.get(ctx.subjectId)!;
  return {
    text: `Hi. Tell me what you studied in ${subject.name} and how it went, and I'll keep your map up to date. I'll always check with you before saving anything.`,
  };
}
