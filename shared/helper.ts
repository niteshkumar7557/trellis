// The helper: the chat in the map's side panel (design.md §7).
//
// The rules, whoever reads the message:
//   - it never saves anything itself: updates come back as a proposal the student confirms
//   - it asks one question about how it went, then proposes
//   - it never explains a topic; it hands back a prompt
// Reading a message (which topic, how it went) is separate from replying to it; see
// "the Reading" below. The backend reads typed messages with GLM 5 when it can (M5) and
// with readByRules() otherwise; the replies always come from replyFor().

import { bigOf, kids, subjectById, topicById } from "./data";
import {
  claimSource,
  importanceOf,
  isFooting,
  nextTopic,
  pastUnlocks,
  requiredFor,
  revealed,
  sortByRoute,
  statusOf,
  suspectsFor,
  type Suspect,
} from "./graph";
import { declines, findTopic, leadsWithReport, namedWords, readKind, readOutcome, reasonIn, tidy } from "./parse";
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
//      same shape from a GLM 5 call, and falls back to readByRules() when that fails.
//   2. REPLY with replyFor(reading, ctx). Everything that decides what the student is
//      told (next topic, skip or not, suspects) happens here, from shared/graph.ts.
//
// Because every reader ends at replyFor(), the helper can't behave differently "because
// the AI was down": only the reading can differ, never the rules. respond() is the two
// steps together, for the frontend's demo mode.

export type ReadingPath = "report" | "answer" | "next" | "skip" | "why_stuck" | "explain" | "app_help" | "other";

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
  /** The student's words, kept as the check-in's text. */
  said: string;
}

const EXPLAIN = /^(please )?(explain|teach me|tell me about|what('?s| is| are)|how (does|do|to|can)|why (does|do|is))\b|\bexplain\b/i;
const NEXT = /(what('?s| is)? next|now what|what (should|do|can) i (do|study|learn|start)|where (do|should) i (start|go)|what to (do|study)|next (step|topic))/i;
const SKIP = /\b(skip|skippable|ignore|leave out|need to (learn|know|do))\b/i;
// The words of asking for an explanation, taken out before looking for what it names.
const ASKING = /\b(please|pls|explain|teach|tell|me|about|what|whats|what's|is|are|was|how|does|do|to|can|could|you|why|work|works|mean|means|again)\b/gi;
const WHY_STUCK = /(why (am i|i'?m) stuck|what'?s (wrong|holding me back|in the way)|why can'?t i (get|understand))/i;

const reading = (path: ReadingPath, said: string, over: Partial<Reading> = {}): Reading => ({
  path,
  topicIds: [],
  bigId: null,
  outcome: null,
  experiences: [],
  help: null,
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

  if (EXPLAIN.test(text) && !NEXT.test(text)) {
    const faq = helpTopicIn(text);
    if (faq && !found.topicId) return reading("app_help", text, { help: faq });
    return reading("explain", text, { topicIds: named, bigId: found.bigId });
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
      // matches no topic it gets "Which topic?", not the open topic's prompt (QA §3).
      const namesOther = r.said !== "" && namedWords(r.said.replace(ASKING, " ")).length > 0;
      const id = r.topicIds[0] ?? (r.bigId || namesOther ? null : contextTopic(ctx));
      if (id) {
        return {
          text: `I don't explain topics myself: your own AI is better at that. Here's a prompt for ${topicById.get(id)!.name}, built from where you are.`,
          cards: [{ type: "prompt", topicId: id }],
        };
      }
      return { text: "Which topic? Tell me its name and I'll give you a prompt for your own AI." };
    }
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

// ---------------------------------------------------------------- how Trellis works
// The real helper gets this as a short guide in its instructions, so it never invents features.

// Keyed, so a Reading can name the entry (GLM 5 picks one of these keys; the rules match `when`).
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
/** What a guide entry says. The model reader lists these, so GLM 5 can pick the key that answers. */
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
 * The model reader shows it to GLM 5.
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
