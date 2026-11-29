// The helper's misreadings found by the production QA run of 29 Nov 2026
// (team-tasks/qa-2026-11-29/REPORT.md, H2 to H5 and H8), each with the QA's own words.
//
// Each test was written to fail first, against the helper as it was, to confirm the
// finding; the fix in shared/helper.ts makes it pass. Some test both readers: the rules
// (readByRules) and a model reading as GLM 5 sent it, because replyFor() must not save the
// wrong thing whichever reader read the message.

import { describe, expect, it } from "vitest";
import { goalById } from "@shared/data";
import { deriveStatuses, needsOf } from "@shared/graph";
import { afterSave, readByRules, replyFor, respond, skipsModel, type HelperContext, type Reading } from "@shared/helper";
import type { ChatMessage, Proposal, SubjectId } from "@shared/types";

function ctx(subjectId: SubjectId, over: Partial<HelperContext> = {}): HelperContext {
  return {
    subjectId,
    goal: subjectId === "react-native" ? goalById.get("goal-rn-first-app")! : null,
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

/** A thread whose last helper message asked its one question about one topic. */
function asking(subjectId: SubjectId, kind: "easy" | "hard" | "clicked", topicId: string, outcome: "got" | "partly" | "stuck"): ChatMessage[] {
  const pending: Proposal = { updates: [{ topicId, outcome }], experiences: [], said: "" };
  return [{ id: "q", subjectId, at: "2026-11-29T10:00:00Z", role: "helper", text: "?", asks: { kind, pending } }];
}

/** The topics a reply's confirm card would save, or [] when it has none. */
function cardTopics(reply: ReturnType<typeof replyFor>): string[] {
  const card = reply.cards?.find((c) => c.type === "confirm");
  return card?.type === "confirm" ? card.proposal.updates.map((u) => u.topicId) : [];
}

const model = (over: Partial<Reading>): Reading => ({
  path: "report",
  topicIds: [],
  bigId: null,
  outcome: null,
  experiences: [],
  help: null,
  query: null,
  said: "",
  ...over,
});

describe("H2: answering the helper's question keeps the topic it asked about", () => {
  // Tapped Stack navigation, asked "What felt easy, and was anything hard?".
  const c = ctx("react-native", { messages: asking("react-native", "easy", "rn-stack", "got") });
  const said = "pushing was easy, params confusing";

  it("the rules read it as the answer, not a new report on Route params", () => {
    const reply = respond({ kind: "say", text: said }, c);
    expect(cardTopics(reply)).toEqual(["rn-stack"]);
  });

  it("so does replyFor when the model read it as a report on Route params", () => {
    const reply = replyFor(
      model({ topicIds: ["rn-params"], outcome: "stuck", experiences: [{ kind: "hard", text: "params confusing", line: "Params were confusing." }], said }),
      c,
    );
    expect(cardTopics(reply)).toEqual(["rn-stack"]);
    const card = reply.cards!.find((x) => x.type === "confirm");
    expect(card?.type === "confirm" && card.proposal.updates[0]!.outcome).toBe("got"); // what was tapped
  });

  it("in basic mode: 'Still unclear: when I'd need a dev build' stays on What Expo is", () => {
    const basic = ctx("react-native", { messages: asking("react-native", "hard", "rn-expo", "partly") });
    expect(cardTopics(respond({ kind: "say", text: "Still unclear: when I'd need a dev build" }, basic))).toEqual(["rn-expo"]);
  });

  it("still moves on when the student clearly starts a new report", () => {
    expect(cardTopics(respond({ kind: "say", text: "I'm stuck on Route params now" }, c))).toEqual([]);
    expect(readByRules("finished Route params", c).path).toBe("report");
  });
});

describe("H3: a topic that isn't on the map is never saved on the topic in focus", () => {
  const c = ctx("mongodb", { selected: "mg-find" });

  it("the rules don't pin 'I learned GraphQL' on find and findOne", () => {
    const reply = respond({ kind: "say", text: "I learned GraphQL" }, c);
    expect(cardTopics(reply)).toEqual([]);
    expect(reply.asks).toBeUndefined();
    expect(reply.text).toMatch(/couldn't find/i);
  });

  it("nor does a model reading that names no topic", () => {
    const said = "Also this weekend I learned GraphQL and wired up Apollo Server, it went really well, I'd call it done.";
    const reply = replyFor(model({ outcome: "got", said, experiences: [{ kind: "easy", text: "It went really well", line: "It went well." }] }), c);
    expect(cardTopics(reply)).toEqual([]);
    expect(reply.asks).toBeUndefined();
  });

  it("'finished it' still means the topic open beside the chat", () => {
    // find and findOne is Easy, so Got it goes straight to the confirm card (no question).
    expect(cardTopics(respond({ kind: "say", text: "finished it" }, c))).toEqual(["mg-find"]);
    expect(cardTopics(respond({ kind: "say", text: "done" }, c))).toEqual(["mg-find"]);
  });
});

describe("H4: a misspelt topic asks which one instead of becoming the topic in focus", () => {
  it("'stuck on consumr groups' with Expiry open", () => {
    const reply = respond({ kind: "say", text: "stuck on consumr groups" }, ctx("redis", { selected: "rd-expire" }));
    expect(reply.asks).toBeUndefined();
    expect(cardTopics(reply)).toEqual([]);
    expect(reply.text).toMatch(/couldn't find/i);
  });
});

describe("H5: 'Nothing to add' answers the question, it doesn't ask it again", () => {
  const c = ctx("mongodb", { messages: asking("mongodb", "easy", "mg-compound", "got") });

  it("is never sent to the model while a question waits (a tap-like chip costs no AI)", () => {
    expect(skipsModel("Nothing to add", c)).toBe(true);
    expect(skipsModel("nope", c)).toBe(true);
    expect(skipsModel("Nothing to add", ctx("mongodb"))).toBe(false); // nothing was asked
    expect(skipsModel("the sort field before the range field", c)).toBe(false);
  });

  it("the rules read it as declining, and the confirm card comes next", () => {
    const reply = respond({ kind: "say", text: "Nothing to add" }, c);
    expect(reply.asks).toBeUndefined();
    expect(cardTopics(reply)).toEqual(["mg-compound"]);
  });

  it("a model's 'report' for a decline is read as the answer too", () => {
    const reply = replyFor(model({ outcome: "got", said: "Nothing to add" }), c);
    expect(reply.asks).toBeUndefined();
    expect(cardTopics(reply)).toEqual(["mg-compound"]);
  });
});

describe("H8: a check-in that also asks a question gets a card, not the guide's text", () => {
  it("'blocked' no longer matches the big-topics guide entry ('locked')", () => {
    const c = ctx("react-native");
    const said = "went through js and ui threads today, but why do reanimated animations keep running while js is blocked?";
    const r = readByRules(said, c);
    expect(r.path).not.toBe("app_help");
    const reply = replyFor(r, c);
    expect(reply.text).not.toMatch(/Your map starts with big topics/);
  });
});

// §3 "Helper wording" (QA 29 Nov 2026): the reply after saving Stuck.
describe("after saving Stuck", () => {
  const at = (d: number) => `2026-11-${String(d).padStart(2, "0")}T10:00:00Z`;
  const stuck = (topicId: string) => ({ updates: [{ topicId, outcome: "stuck" as const }], experiences: [], said: "" });

  // A React Native unlock in the record: stuck on rn-flatlist, then its need done, then
  // FlatList done. That is what "Last time, going back to X got you through FlatList" says.
  const flatNeed = needsOf("rn-flatlist")[0]!;
  const unlock = [
    { id: "a", at: at(1), text: "", topicId: "rn-flatlist", outcome: "stuck" as const },
    { id: "b", at: at(2), text: "", topicId: flatNeed, outcome: "got" as const },
    { id: "c", at: at(3), text: "", topicId: "rn-flatlist", outcome: "got" as const },
  ];

  it("never tells a Redis student about a React Native unlock", () => {
    const checkIns = [...unlock, { id: "d", at: at(4), text: "", topicId: "rd-expire", outcome: "stuck" as const }];
    const c = ctx("redis", { checkIns, statuses: deriveStatuses([], checkIns) });
    const reply = afterSave(stuck("rd-expire"), c, new Set());
    expect(reply.text).toMatch(/may be stuck because of/);
    expect(reply.text).not.toMatch(/Last time/);
  });

  it("never names an unlock from an unrelated topic in the same subject", () => {
    const checkIns = [...unlock, { id: "d", at: at(4), text: "", topicId: "rn-params", outcome: "stuck" as const }];
    const c = ctx("react-native", { checkIns, statuses: deriveStatuses([], checkIns) });
    expect(afterSave(stuck("rn-params"), c, new Set()).text).not.toMatch(/Last time/);
  });

  it("says whether to push through the STUCK topic by name, not as if about the suspect", () => {
    const checkIns = [{ id: "d", at: at(4), text: "", topicId: "rn-params", outcome: "stuck" as const }];
    const c = ctx("react-native", { checkIns, statuses: deriveStatuses([], checkIns) });
    const text = afterSave(stuck("rn-params"), c, new Set()).text;
    // "…because of X: … Don't skip this." read as "don't skip X".
    expect(text).not.toMatch(/(yet|shaky|too|going|it)\.\s+(Don't skip|You can skip|On your route)/);
    expect(text).toMatch(/As for Route params: /);
  });
});
