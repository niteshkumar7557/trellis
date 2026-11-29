// The QA run's Medium findings (team-tasks/qa-2026-11-29/REPORT.md §3), each with the
// QA's own words. Written to fail first, against the helper as it was.

import { describe, expect, it } from "vitest";
import { goalById } from "@shared/data";
import { findTopic, mentions } from "@shared/parse";
import { readByRules, replyFor, respond, type HelperContext, type Reading } from "@shared/helper";
import type { SubjectId } from "@shared/types";

function ctx(subjectId: SubjectId, over: Partial<HelperContext> = {}): HelperContext {
  const goal = { "react-native": "goal-rn-first-app", mongodb: "goal-mg-node", redis: "goal-rd-app" }[subjectId];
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
const model = (over: Partial<Reading>): Reading => ({ path: "other", topicIds: [], bigId: null, outcome: null, experiences: [], help: null, query: null, said: "", ...over });

describe("keywords match plurals", () => {
  it("'hash slots' matches the keyword 'hash slot', 'indexes' matches 'index'", () => {
    expect(mentions("explain how hash slots work", "hash slot")).toBe(true);
    expect(mentions("explain indexes", "index")).toBe(true);
    expect(mentions("the queries are slow", "query")).toBe(true);
    // Still whole words: "address" doesn't mention "res".
    expect(mentions("address", "res")).toBe(false);
  });
});

describe("questions about skipping", () => {
  it("'Can I skip replica sets?' doesn't match Sort, limit and skip on the word skip", () => {
    const found = readByRules("Can I skip replica sets?", ctx("mongodb"));
    expect(found.path).toBe("skip");
    expect(found.topicIds).not.toContain("mg-sort-limit");
  });

  it("'Can I skip <big topic>?' answers for the big topic, not its first subtopic", () => {
    const r = respond({ kind: "say", text: "can I skip Pub/Sub?" }, ctx("redis"));
    expect(r.text.startsWith("Pub/Sub")).toBe(true);
  });
});

describe("an unrelated question in basic mode", () => {
  it("'explain hooks' with FlatList open asks which topic, not FlatList's prompt", () => {
    const r = respond({ kind: "say", text: "explain hooks" }, ctx("react-native", { selected: "rn-flatlist" }));
    expect(r.cards?.some((c) => c.type === "prompt" && c.topicId === "rn-flatlist")).toBeFalsy();
  });
  it("'explain it' still means the open topic", () => {
    const r = respond({ kind: "say", text: "explain it" }, ctx("react-native", { selected: "rn-flatlist" }));
    expect(r.cards?.some((c) => c.type === "prompt" && c.topicId === "rn-flatlist")).toBe(true);
  });
});

describe("the AI reader is no worse than the rules on how Trellis works", () => {
  it.each(["delete my account", "reset my progress"])("'%s' read as 'other' still points to Settings", (said) => {
    expect(replyFor(model({ said }), ctx("redis")).text).toMatch(/Settings/);
  });
});

describe("findTopic keeps working", () => {
  it("still finds a topic by a plural of its name", () => {
    expect(findTopic("I'm stuck on consumer groups", "redis").topicId).toBe("rd-consumer-groups");
  });
});
