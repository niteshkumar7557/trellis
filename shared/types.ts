// The shapes every screen consumes. The backend will serve these same shapes;
// see docs/frontend.md for the contract.

/** One id per subject file in ./data (docs/subject-blueprint.md, "Wire it in"). */
export type SubjectId = "react-native" | "redis" | "mongodb";

export interface Subject {
  id: SubjectId;
  name: string;
  shortName: string;
  blurb: string;
  /**
   * The page the topic list started from, credited on /start. Optional: a subject designed
   * from scratch credits nothing.
   */
  source?: string;
  /**
   * The versions the topics are written for, said in every prompt ("I'm using …") so the
   * student's AI doesn't answer for an old release (QA 29 Nov 2026: no prompt said which
   * React Native, Redis or MongoDB). Update it when a subject's content is brought up to date.
   */
  versions?: string;
}

/**
 * How hard a topic usually is for people learning it, judged from what learners report
 * (forums, course reviews, the questions people ask). It's about the topic, not about
 * this student: their own experience is in check-ins and experiences.
 *
 * Used for two things: a label on the topic, and deciding whether the helper asks "what
 * was hard?" after Got it. On an easy topic that question has no good answer, so it isn't
 * asked (design.md §7).
 */
export type Difficulty = "easy" | "medium" | "hard";

/**
 * The map has two levels. A big topic (`parentId: null`) is a chunk of the subject;
 * its subtopics are what you actually study and check in on. A big topic's subtopics
 * stay hidden until the student reaches it.
 */
export interface Topic {
  id: string;
  subjectId: SubjectId;
  /** The big topic this belongs to; null for a big topic. */
  parentId: string | null;
  name: string;
  /** What the topic covers. Never an explanation of it. */
  summary: string;
  /** Where people commonly slip. Empty for big topics. */
  mistakes: string[];
  minutes: number;
  /**
   * Subtopics only: safe to skip, even when its big topic is on your goal.
   * Core subtopics (false) are the ones not to skip.
   */
  optional: boolean;
  /**
   * Subtopics: set by hand in the subject file's difficulty table. Big topics: the
   * hardest of their core subtopics, worked out in ./data/index.ts (optional ones are left
   * out, because the student can skip them).
   */
  difficulty: Difficulty;
  /** Words a check-in line might use for this topic. */
  keywords: string[];
}

/**
 * `from` needs (or is helped by) `to`. Arrows point from the dependent to its prerequisite.
 * Edges join two big topics, or two subtopics (which may sit in different big topics).
 * Big-topic "needs" edges are worked out from the subtopic ones (./data/index.ts). 
 */
export interface Edge {
  from: string;
  to: string;
  kind: "needs" | "helps";
}

export interface Goal {
  id: string;
  subjectId: SubjectId;
  name: string;
  blurb: string;
  /** Big topics the goal is for. Everything they need comes with them. */
  targets: string[];
  /**
   * Every topic of the subject is needed, optional ones too. For the "All of …" goals: a
   * goal called All can't tell the student "You can skip this" (QA 29 Nov 2026, H7).
   */
  all?: boolean;
}

export type ClaimKind = "know" | "shaky" | "new";

/** What the student said at the sort. Usually about a big topic; its subtopics inherit it. */
export interface Claim {
  topicId: string;
  claim: ClaimKind;
  at: string;
}

export type Outcome = "got" | "partly" | "stuck";

/** A status change on a subtopic. Statuses are worked out from these. */
export interface CheckIn {
  id: string;
  /** ISO date-time. */
  at: string;
  /** What the student said, or a short label when it came from a button. */
  text: string;
  /** Always a subtopic. */
  topicId: string;
  outcome: Outcome;
  /** The chat message that made it, if any. */
  messageId?: string;
}

export type ExperienceKind = "easy" | "hard" | "clicked";

/** What the student told the helper about how a topic went. Used in prompts. */
export interface Experience {
  id: string;
  at: string;
  topicId: string;
  kind: ExperienceKind;
  /** Exactly what the student said. They can see, edit and delete it. */
  text: string;
  /** A clean one-line version for prompts: written by GLM 5 when it read the message, else by tidy() in parse.ts. */
  line: string;
  messageId?: string;
}

/**
 * The student copied a prompt or opened it in an AI. Lets the helper ask "how did State
 * go?" when they come back (design.md §7).
 */
export interface PromptTake {
  id: string;
  topicId: string;
  via: "copy" | "chatgpt" | "claude";
  at: string;
}

/** Fixed prompt text kept in the database, in layers. */
export interface Instruction {
  id: string;
  /** base: every prompt. status: prompts for topics in that status. topic: one topic's prompts. */
  scope: "base" | "status" | "topic";
  status?: Status;
  topicId?: string;
  /** May use {topic} and {gap}. */
  text: string;
}

/** A change the helper proposes. Nothing is saved until the student confirms it. */
export interface Proposal {
  /** Status updates, one per subtopic. */
  updates: { topicId: string; outcome: Outcome }[];
  /** What the student said about how it went. */
  experiences: { topicId: string; kind: ExperienceKind; text: string; line: string }[];
  /** The student's words that led to it, kept as the check-in text. */
  said: string;
}

/** Something a helper reply carries besides its text. */
export type Card =
  /**
   * "Here's what I'll save": the student can change it, then Save or Cancel.
   * Once saved it records the ids it made, so Undo can take them back.
   */
  | {
      type: "confirm";
      /** Set by the API: Save, Cancel and Undo are addressed by it. The demo store has none. */
      proposalId?: string;
      proposal: Proposal;
      state: "open" | "saved" | "cancelled" | "undone";
      saved?: { checkIns: string[]; experiences: string[] };
    }
  /** A ready prompt for a topic, built when shown so it is always current. */
  | { type: "prompt"; topicId: string }
  /** The helper couldn't tell which topic: one tap picks. */
  | { type: "choose"; outcome: Outcome; options: { label: string; topicIds: string[]; outcome?: Outcome }[] }
  /**
   * A short list of topics the reply is about ("what do I need for X?", "is X on my map?"),
   * each with its status and minutes. Tapping one opens it on the map, whose path highlight
   * then shows the way. Shown, never saved as progress. An older app that doesn't know this
   * card shows nothing for it, so the reply's text always names the topics too.
   */
  | { type: "topics"; topicIds: string[] }
  /**
   * Something the map doesn't cover ("Atlas Device Sync"): a general prompt for the
   * student's own AI, labelled "not on your map", and "Ask for it to be added", which saves
   * the words as a subject request (design.md §7, owner's decisions 3 and 4, 29 Nov 2026).
   */
  | { type: "offmap"; query: string }
  /** Things the student might say next. */
  | { type: "suggest"; options: string[] };

export interface ChatMessage {
  id: string;
  subjectId: SubjectId;
  at: string;
  role: "student" | "helper";
  text: string;
  cards?: Card[];
  /**
   * The question this helper message asked. The student's next message is taken as the
   * answer, and the pending update rides along until they confirm.
   */
  asks?: { kind: ExperienceKind; pending: Proposal };
}

export interface Student {
  id: string;
  name: string;
  email: string;
  joinedAt: string;
  /** False for an account that signs in with Google only. Deleting it then asks no password. */
  hasPassword: boolean;
  goals: { subjectId: SubjectId; goalId: string; since: string }[];
}

/**
 * How much of an account's AI allowance is used (backend-design.md §5 "Cost limits").
 *
 * Percentages and times only, on purpose: the allowance is counted in dollars on the
 * server, and what a message costs is the operator's business, not something a screen
 * should show. The backend builds this in src/ai/limits.ts.
 */
export interface AiUsage {
  /** False when this server runs without the AI: there is no allowance to show. */
  on: boolean;
  /** Whole numbers from 0 to 100. `resetsAt` is an ISO time: when the window starts again. */
  day: { usedPct: number; resetsAt: string };
  week: { usedPct: number; resetsAt: string };
  /**
   * Why typed messages are read by the rules ("basic mode") right now, or null when the AI
   * reads them. "day" and "week": this account's allowance is used. "site": the whole
   * site's daily AI budget is, which is nobody's fault and resets with the day.
   */
  basic: "day" | "week" | "site" | null;
}

/** Derived from claims and check-ins; never stored. */
export type Status ="new" | "know" | "shaky" | "learning" | "stuck" | "done";

/**
 * The longest helper message, in characters. The API refuses longer (helper.controller.ts)
 * and the chat box stops there (Chat.tsx), so one number keeps them in step: the box once
 * let a longer message through, the API answered 400, and the text was lost (QA 29 Nov 2026).
 */
export const MESSAGE_MAX = 2000;
