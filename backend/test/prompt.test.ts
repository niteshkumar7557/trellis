// MS.2: which notes go into a prompt (shared/prompt.ts experiencesFor, design.md §9).
// FlatList directly needs ScrollView, "Conditional rendering, lists" and "Objects and
// arrays in state"; Components is two steps down.

import { describe, expect, it } from "vitest";
import { topicById } from "@shared/data";
import { buildPrompt, experiencesFor, generalPrompt } from "@shared/prompt";
import { instructions } from "@shared/data/instructions";
import type { Experience, Status } from "@shared/types";

const flatList = topicById.get("rn-flatlist")!;
let n = 0;
const note = (topicId: string, kind: Experience["kind"], day: number): Experience => ({
  id: `e${++n}`,
  topicId,
  kind,
  text: `${kind} ${day}`,
  line: `${kind} ${day}`,
  at: `2026-11-${String(day).padStart(2, "0")}T00:00:00Z`,
});
const ids = (list: Experience[]) => list.map((e) => `${e.topicId}:${e.kind}:${e.at.slice(8, 10)}`);
const learning = new Map<string, Status>([["rn-flatlist", "learning"]]);

describe("experiencesFor", () => {
  it("takes at most 4 of the topic's own notes, newest first", () => {
    const own = [1, 2, 3, 4, 5].map((d) => note("rn-flatlist", "easy", d));
    expect(ids(experiencesFor(flatList, own, learning))).toEqual(["rn-flatlist:easy:05", "rn-flatlist:easy:04", "rn-flatlist:easy:03", "rn-flatlist:easy:02"]);
  });

  it("keeps a hard note while the topic isn't done, and drops it once it is", () => {
    const own = [note("rn-flatlist", "hard", 1), note("rn-flatlist", "easy", 2)];
    expect(ids(experiencesFor(flatList, own, learning))).toEqual(["rn-flatlist:easy:02", "rn-flatlist:hard:01"]);
    const done = new Map<string, Status>([["rn-flatlist", "done"]]);
    expect(ids(experiencesFor(flatList, own, done))).toEqual(["rn-flatlist:easy:02"]);
  });

  it("adds at most 2 notes from the topics right underneath: clicked first, then easy, newest first", () => {
    const below = [note("rn-jsx-lists", "easy", 9), note("rn-state-updates", "clicked", 3), note("rn-scrollview", "clicked", 5), note("rn-jsx-lists", "easy", 8)];
    expect(ids(experiencesFor(flatList, below, learning))).toEqual(["rn-scrollview:clicked:05", "rn-state-updates:clicked:03"]);
  });

  it("never brings a hard note from another topic, and nothing from further down", () => {
    const other = [note("rn-jsx-lists", "hard", 9), note("rn-components", "clicked", 9)]; // Components is two steps down
    expect(experiencesFor(flatList, other, learning)).toEqual([]);
  });

  it("puts the topic's own notes before the ones from underneath", () => {
    const mixed = [note("rn-state-updates", "clicked", 9), note("rn-flatlist", "hard", 1)];
    expect(ids(experiencesFor(flatList, mixed, learning))).toEqual(["rn-flatlist:hard:01", "rn-state-updates:clicked:09"]);
  });
});

// QA 29 Nov 2026: no prompt said which version, so the student's AI could answer for an
// old React Native, Redis with modules, or MongoDB before 9.0.
describe("buildPrompt: the versions line", () => {
  it.each([
    ["rn-flatlist", "React Native 0.88"],
    ["rd-str-setget", "Redis Open Source 8.12"],
    ["mg-find", "MongoDB 9.0"],
  ])("%s says %s", (id, version) => {
    const text = buildPrompt(topicById.get(id)!, new Map(), [], [], []).text;
    expect(text).toContain(`I'm using ${version}`);
  });
});

// QA 29 Nov 2026 §3 "Prompts".
describe("buildPrompt: the QA's prompt findings", () => {
  it("a shaky topic doesn't open with 'Next I want to learn'", () => {
    const text = buildPrompt(flatList, new Map([["rn-flatlist", "shaky"]]), [], [], []).text;
    expect(text).not.toMatch(/Next I want to learn/);
    expect(text).toMatch(/I've met FlatList before, but I'm shaky on it/);
  });

  it("never says it's comfortable with the topic it calls the real gap", () => {
    // Every prerequisite done, one with doubt (a hard note), so it is the suspect.
    const below = ["rn-scrollview", "rn-jsx-lists", "rn-state-updates", "rn-view", "rn-components", "rn-js-modern", "rn-state"];
    const statuses = new Map<string, Status>([...below.map((id) => [id, "done"] as [string, Status]), ["rn-flatlist", "stuck"]]);
    const hard = note("rn-scrollview", "hard", 1);
    const text = buildPrompt(flatList, statuses, [{ id: "c", topicId: "rn-flatlist", outcome: "stuck", at: "2026-11-05T00:00:00Z", text: "" }], [hard], []).text;
    const gap = text.match(/my real gap is ([^.]+)\./)?.[1];
    expect(gap).toBeDefined();
    expect(text).not.toMatch(new RegExp(`comfortable with[^.]*${gap}`));
  });

  it("keeps each trap separate when one contains a comma", () => {
    const tx = topicById.get("mg-transactions")!;
    const text = buildPrompt(tx, new Map(), [], [], []).text;
    expect(text).toMatch(/Watch for the usual traps: leaving out the session on one operation, so it runs outside the transaction; running transactions on a standalone server\./);
  });
});

describe("generalPrompt: something the map doesn't cover", () => {
  const text = generalPrompt("mongodb", "Atlas Device Sync", instructions);

  it("names the thing, the subject and its versions, and says it isn't from the map", () => {
    expect(text).toMatch(/^I'm learning MongoDB and I want to learn about Atlas Device Sync\./);
    expect(text).toMatch(/I'm using /);
    expect(text).toMatch(/isn't on my study map/);
  });

  it("carries the base instructions only: no status lines, no topic traps", () => {
    const base = instructions.filter((i) => i.scope === "base");
    for (const b of base) expect(text).toContain(b.text.replaceAll("{topic}", "Atlas Device Sync"));
    expect(text).not.toMatch(/usual traps/);
  });
});
