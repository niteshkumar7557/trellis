// The helper as a guide: questions about the map, not check-ins
// (team-tasks/helper-guidance.md, design.md §7 "Questions about the map").
//
// The wordings are real: the teacher's three questions (helper-guidance.md §1, quoted as
// he typed them) and phrasings from the 29 Nov 2026 QA transcripts
// (team-tasks/qa-2026-11-29/reports/). Each test was written to fail first, against the
// helper before this branch, where these were read as reports or got the capability line.
//
// What every test checks, whichever reader read the message: the reply comes from the map
// (names, links, minutes, statuses) and never marks progress. No confirm card, ever.

import { describe, expect, it } from "vitest";
import { goalById, topicById } from "@shared/data";
import { deriveStatuses } from "@shared/graph";
import { readByRules, replyFor, respond, type HelperContext, type Reading } from "@shared/helper";
import { matchTopics, minutesIn } from "@shared/parse";
import type { CheckIn, SubjectId } from "@shared/types";

function ctx(subjectId: SubjectId, over: Partial<HelperContext> = {}): HelperContext {
  const goal = { mongodb: "goal-mg-node", redis: "goal-rd-app", "react-native": "goal-rn-first-app" }[subjectId];
  return {
    subjectId,
    goal: goalById.get(goal)!,
    statuses: new Map(),
    claims: [],
    checkIns: [],
    experiences: [],
    messages: [],
    selected: null,
    opened: [],
    ...over,
  };
}

const say = (text: string, c: HelperContext) => respond({ kind: "say", text }, c);
const cardsOf = (r: ReturnType<typeof respond>, type: string) => (r.cards ?? []).filter((c) => c.type === type);
const noCard = (r: ReturnType<typeof respond>) => expect(cardsOf(r, "confirm")).toEqual([]);

function done(ids: string[], at = "2026-11-20T10:00:00Z"): CheckIn[] {
  return ids.map((topicId, i) => ({ id: `c${i}`, at, text: "done", topicId, outcome: "got" }));
}

const model = (over: Partial<Reading>): Reading => ({
  path: "other",
  topicIds: [],
  bigId: null,
  outcome: null,
  experiences: [],
  help: null,
  query: null,
  said: "",
  ...over,
});

// ------------------------------------------------------------------ the "need to" guard

describe('"needs to be done" is a question, not "I\'m done" (helper-guidance §4)', () => {
  const c = ctx("mongodb");
  const teacher = "which topics needs to be done if i want to practice concurrency in mongodb?";

  it("the rules read the teacher's question as needs, not a report", () => {
    const r = readByRules(teacher, c);
    expect(r.path).toBe("needs");
    expect(r.outcome).toBeNull();
  });

  it("the reply lists what How MongoDB stores data still needs and proposes nothing", () => {
    const reply = say(teacher, c);
    noCard(reply);
    expect(reply.text).toMatch(/How MongoDB stores data/);
    expect(reply.text).toMatch(/still need/);
    expect(reply.text).toMatch(/about \d/);
    expect(cardsOf(reply, "topics")).toHaveLength(1);
  });

  it.each(["what do i need before transactions?", "am I ready for $lookup?", "how far am i from sharding", "what do i have to learn before change streams"])(
    "%s → needs",
    (text) => {
      expect(readByRules(text, c).path).toBe("needs");
      noCard(say(text, c));
    },
  );
});

// ------------------------------------------------------------------ A. what do I need for X

describe("A: what do I need for X", () => {
  it("lists only what isn't done, in route order, and counts what is", () => {
    const tx = "mg-transactions";
    const c = ctx("mongodb");
    const before = say("what do i need before multi-document transactions?", c);
    const topics = cardsOf(before, "topics")[0];
    expect(topics?.type === "topics" && topics.topicIds.length).toBeGreaterThan(0);
    const first = topics?.type === "topics" ? topics.topicIds[0] : "";
    // Mark the first one done: it drops off the list and is counted as done.
    const c2 = ctx("mongodb", { checkIns: done([first]), statuses: deriveStatuses([], done([first])) });
    const after = say("what do i need before multi-document transactions?", c2);
    const list = cardsOf(after, "topics")[0];
    expect(list?.type === "topics" && list.topicIds).not.toContain(first);
    expect(after.text).toMatch(/You've done 1 /);
    expect(after.text).toContain(topicById.get(tx)!.name);
  });

  it("everything done: says it's ready and gives the prompt for it", () => {
    const c = ctx("mongodb");
    const reply = say("what do i need before multi-document transactions?", c);
    const list = cardsOf(reply, "topics")[0];
    const ids = list?.type === "topics" ? list.topicIds : [];
    // the list is capped for reading; mark the whole chain done by asking until empty
    const all = new Set<string>(ids);
    let s = deriveStatuses([], done([...all]));
    for (let i = 0; i < 10; i++) {
      const more = cardsOf(say("what do i need before multi-document transactions?", ctx("mongodb", { statuses: s })), "topics")[0];
      if (!more || more.type !== "topics") break;
      more.topicIds.forEach((id) => all.add(id));
      s = deriveStatuses([], done([...all]));
    }
    const ready = say("what do i need before multi-document transactions?", ctx("mongodb", { statuses: s }));
    expect(ready.text).toMatch(/ready/i);
    expect(cardsOf(ready, "prompt")).toEqual([{ type: "prompt", topicId: "mg-transactions" }]);
  });

  it('"do I need X for Y" answers from the links, either order', () => {
    const c = ctx("mongodb");
    const yes = say("do i need when you need a transaction for multi-document transactions?", c);
    expect(yes.text).toMatch(/^Yes/);
    const backwards = say("should i learn multi-document transactions or when you need a transaction first?", c);
    expect(backwards.text).toMatch(/When you need a transaction first/);
  });

  it("the model's reading gets the same answer", () => {
    const c = ctx("mongodb");
    const reply = replyFor(model({ path: "needs", topicIds: ["mg-transactions"], said: "what's required for transactions" }), c);
    noCard(reply);
    expect(reply.text).toMatch(/Multi-document transactions/);
  });
});

describe("A: what comes after X", () => {
  it("names what X opens up", () => {
    const c = ctx("mongodb");
    const r = readByRules("what does indexes unlock?", c);
    expect(r.path).toBe("after");
    const reply = say("what comes after when you need a transaction?", c);
    expect(reply.text).toMatch(/Multi-document transactions/);
    noCard(reply);
  });
});

// ------------------------------------------------------------------ B. does my map have X

describe("B: does my map have X", () => {
  const c = ctx("mongodb");

  it("the teacher's question: GridFS is on the map, with where, how hard and how long", () => {
    const reply = say("does my map cover GridFS?", c);
    expect(readByRules("does my map cover GridFS?", c).path).toBe("coverage");
    expect(reply.text).toMatch(/^Yes: Storing files is on your map, in /);
    expect(reply.text).toMatch(/Medium, about 15 min/);
    expect(cardsOf(reply, "topics")).toEqual([{ type: "topics", topicIds: ["mg-gridfs"] }]);
    noCard(reply);
  });

  it('"teach" is corrected gently: the map shows it, your AI teaches it', () => {
    const reply = say("does my map teach change streams?", c);
    expect(reply.text).toMatch(/your own AI teaches/i);
  });

  it.each(["where is change streams on my map?", "is GridFS covered?", "how hard is gridfs?", "is change streams part of my goal?"])("%s → coverage", (text) => {
    expect(readByRules(text, c).path).toBe("coverage");
    noCard(say(text, c));
  });

  it("names the other goals a topic is in when this goal doesn't need it", () => {
    const reply = say("is multi-document transactions part of my goal?", c);
    expect(reply.text).toMatch(/All of MongoDB/);
  });

  it("a big topic: lists what's inside with statuses", () => {
    const reply = say("what's in the aggregation section?", c);
    const list = cardsOf(reply, "topics")[0];
    expect(list?.type === "topics" && list.topicIds.length).toBeGreaterThan(3);
  });
});

// ------------------------------------------------------------------ C. not on the map

describe("C: things the map doesn't cover", () => {
  const c = ctx("mongodb");

  it("the teacher's question: Atlas Device Sync isn't there; says so, and names the closest", () => {
    const reply = say("is Atlas Device Sync in my map?", c);
    expect(reply.text).toMatch(/^Atlas Device Sync isn't on your MongoDB map/);
    expect(reply.text).toMatch(/Atlas, Community, Enterprise/);
    expect(cardsOf(reply, "offmap")).toEqual([{ type: "offmap", query: "Atlas Device Sync" }]);
    noCard(reply);
  });

  it("MongoDB Charts: not there, a general prompt, nothing marked", () => {
    const reply = say("does my map cover MongoDB Charts?", c);
    expect(reply.text).toMatch(/Charts isn't on your MongoDB map/);
    expect(cardsOf(reply, "offmap")).toHaveLength(1);
    noCard(reply);
  });

  it("the model saying coverage with no id but a query gets the honest answer", () => {
    const reply = replyFor(model({ path: "coverage", query: "Atlas Triggers", said: "Atlas Triggers?" }), c);
    expect(reply.text).toMatch(/Atlas Triggers isn't on your MongoDB map/);
  });

  it("a Redis topic asked in the MongoDB thread: that's in Redis (QA mongo F6)", () => {
    const reply = say("is consumer groups on my map?", c);
    expect(reply.text).toMatch(/Redis/);
    expect(reply.text).toMatch(/Consumer groups/);
    noCard(reply);
  });

  it('"explain GraphQL" gets the off-map answer and a general prompt, not "Which topic?"', () => {
    const reply = say("explain graphql", c);
    expect(reply.text).toMatch(/isn't on your MongoDB map/);
    expect(cardsOf(reply, "offmap")).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ F. what is X (owner: show the summary)

describe('"what is X" shows the topic\'s summary and a prompt (owner\'s decision 1)', () => {
  it("summary line plus the prompt card", () => {
    const c = ctx("mongodb");
    const reply = say("what is gridfs?", c);
    expect(reply.text).toContain(topicById.get("mg-gridfs")!.summary);
    expect(cardsOf(reply, "prompt")).toEqual([{ type: "prompt", topicId: "mg-gridfs" }]);
  });
});

// ------------------------------------------------------------------ matching words to topics

describe("matchTopics", () => {
  it("finds a topic by a keyword, a plural, a typo of one letter", () => {
    expect(matchTopics("concurrency", "mongodb").found[0]).toBe("mg-storage");
    expect(matchTopics("transaction", "mongodb").found).toContain("mg-transactions");
    expect(matchTopics("gridsf", "mongodb").found).toEqual([]);
    expect(matchTopics("gridfss", "mongodb").found[0]).toBe("mg-gridfs");
  });

  it("an unknown name finds nothing; a half-known one finds the closest only", () => {
    expect(matchTopics("Charts", "mongodb")).toMatchObject({ found: [], closest: [] });
    const sync = matchTopics("Atlas Device Sync", "mongodb");
    expect(sync.found).toEqual([]);
    expect(sync.closest).toContain("mg-editions");
  });
});

describe("minutesIn", () => {
  it.each([
    ["I have 2 hours, what should I do?", 120],
    ["got 90 min today", 90],
    ["i have an hour", 60],
    ["1.5 hrs free", 90],
    ["half an hour", 30],
    ["what next", null],
  ])("%s → %s", (text, n) => expect(minutesIn(text)).toBe(n));
});
