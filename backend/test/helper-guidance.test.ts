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
import { deriveStatuses, summarise } from "@shared/graph";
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

// ------------------------------------------------------------------ D. where am I

describe("D: where am I", () => {
  const recent = (ids: string[], outcome: CheckIn["outcome"] = "got", daysAgo = 1): CheckIn[] =>
    ids.map((topicId, i) => ({ id: `r${topicId}${i}`, at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(), text: "x", topicId, outcome }));

  it.each(["how much is left?", "how far along am I?", "how long will my goal take?", "what have I done this week?", "what am I stuck on?", "what's my weakest area?"])(
    "%s → progress, nothing proposed",
    (text) => {
      const c = ctx("mongodb");
      expect(readByRules(text, c).path).toBe("progress");
      noCard(say(text, c));
    },
  );

  it('"how much is left?": done of total, and the minutes left, as "about"', () => {
    const route = summarise(goalById.get("goal-mg-node")!, new Map()).route;
    const checkIns = done([route[0].id, route[1].id]);
    const c = ctx("mongodb", { checkIns, statuses: deriveStatuses([], checkIns) });
    expect(say("how much is left?", c).text).toMatch(/^On “Use MongoDB in a Node\.js app”: 2 of \d+ topics done, about [\d.]+ h left\./);
  });

  it('"what have I done this week?": the last 7 days, not older ones', () => {
    const checkIns = [...recent(["mg-what"]), ...recent(["mg-when"], "got", 20)];
    const c = ctx("mongodb", { checkIns, statuses: deriveStatuses([], checkIns) });
    const reply = say("what have I done this week?", c);
    expect(reply.text).toContain(topicById.get("mg-what")!.name);
    expect(reply.text).not.toContain(topicById.get("mg-when")!.name);
  });

  it('"what am I stuck on?" lists the stuck topics (QA mongo TM-11: all of them, not one)', () => {
    const checkIns = recent(["mg-lookup", "mg-transactions"], "stuck");
    const c = ctx("mongodb", { checkIns, statuses: deriveStatuses([], checkIns) });
    const reply = say("what am I stuck on?", c);
    expect(reply.text).toMatch(/\$lookup/);
    expect(reply.text).toMatch(/Multi-document transactions/);
  });
});

// ------------------------------------------------------------------ E. what should I do

describe("E: planning", () => {
  it('"I have 2 hours, what should I do?": ready topics in route order, filled to about 120 min', () => {
    const c = ctx("mongodb");
    expect(readByRules("I have 2 hours, what should I do?", c).path).toBe("plan");
    const reply = say("I have 2 hours, what should I do?", c);
    const list = cardsOf(reply, "topics")[0];
    const ids = list?.type === "topics" ? list.topicIds : [];
    expect(ids.length).toBeGreaterThan(1);
    const minutes = ids.reduce((n, id) => n + topicById.get(id)!.minutes, 0);
    expect(minutes).toBeLessThanOrEqual(140);
    expect(ids[0]).toBe("mg-what"); // the next topic comes first
    expect(reply.text).toMatch(/about/);
  });

  it("the model's plan reading gets the minutes from the words", () => {
    const reply = replyFor(model({ path: "plan", said: "got 45 min, what can i get through" }), ctx("mongodb"));
    const list = cardsOf(reply, "topics")[0];
    const ids = list?.type === "topics" ? list.topicIds : [];
    expect(ids.reduce((n, id) => n + topicById.get(id)!.minutes, 0)).toBeLessThanOrEqual(55);
  });

  it('"what can I skip for my goal?" answers for the whole goal (QA: it asked "which topic?")', () => {
    const c = ctx("mongodb");
    expect(readByRules("what can I skip for my goal?", c).path).toBe("plan");
    expect(say("what can I skip for my goal?", c).text).toMatch(/You can skip \d+ topics/);
  });

  it('"which goal is right for me?" compares the goals with their size', () => {
    const reply = say("which goal is right for me?", ctx("mongodb"));
    expect(reply.text).toMatch(/All of MongoDB/);
    expect(reply.text).toMatch(/Go/);
  });

  it('"I\'m overwhelmed": no pep talk, one small next step', () => {
    const reply = say("I'm overwhelmed, it's too much", ctx("mongodb"));
    expect(reply.text).toMatch(/^Just one thing for now: Documents and collections/);
    expect(cardsOf(reply, "prompt")).toHaveLength(1);
    noCard(reply);
  });
});

// ------------------------------------------------------------------ the evaluation set
//
// More phrasings, each with the path the rules must read (helper-guidance.md §4 "Tests").
// Typos, short forms and Hinglish, as students type with the AI off. The same list can be
// sent to GLM 5 once to measure the model (see team-tasks/helper-guidance.md); here it
// guards the rules, which are what basic mode and the demo run.

describe("evaluation set: the rules read each phrasing as the right kind of question", () => {
  const cases: [string, string, SubjectId][] = [
    ["what topics do i need for aggregation", "needs", "mongodb"],
    ["wat do i need b4 sharding?", "needs", "mongodb"],
    ["prereqs for $lookup?", "needs", "mongodb"],
    ["am i ready for consumer groups", "needs", "redis"],
    ["flatlist se pehle kya chahiye? what do i need before flatlist", "needs", "react-native"],
    ["which topics need to be done before navigation?", "needs", "react-native"],
    ["what comes after state?", "after", "react-native"],
    ["what does replication unlock", "after", "redis"],
    ["is gridfs on my map?", "coverage", "mongodb"],
    ["does the map have hash slots?", "coverage", "redis"],
    ["where is expo router on my map", "coverage", "react-native"],
    ["how hard is aggregation?", "coverage", "mongodb"],
    ["how long is flatlist?", "coverage", "react-native"],
    ["is redux in my map", "coverage", "react-native"],
    ["how much is left", "progress", "redis"],
    ["how many topics have i done?", "progress", "react-native"],
    ["what did i study this week", "progress", "mongodb"],
    ["what's shaky?", "progress", "redis"],
    ["i got 30 mins, what should i study", "plan", "redis"],
    ["have an hour today, plan?", "plan", "react-native"],
    ["what else can i skip", "plan", "mongodb"],
    ["what's the difference between the goals?", "plan", "redis"],
    ["too much stuff, i'm overwhelmed", "plan", "react-native"],
    // The old paths stay where they were.
    ["what's next?", "next", "mongodb"],
    ["can I skip replica sets?", "skip", "mongodb"],
    ["why am i stuck?", "why_stuck", "redis"],
    ["explain flatlist", "explain", "react-native"],
    ["finished flatlist, keys were easy", "report", "react-native"],
    ["is there a dark mode?", "app_help", "mongodb"],
  ];
  it.each(cases)("%s → %s", (text, path, subject) => {
    expect(readByRules(text, ctx(subject)).path).toBe(path);
  });
});
