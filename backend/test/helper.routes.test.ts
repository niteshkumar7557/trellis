// The HTTP layer of /api/helper, with the database replaced by fakes. What's checked here:
// what the routes accept, and what they pass on. Real conversations are in
// test/integration/helper.test.ts.

import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler, notFound } from "../src/middlewares/error.middleware.js";
import { readByModel } from "../src/ai/reader.js";
import { findMessages, insertMessage, listMessages, messageExists, typedToday } from "../src/repos/chat.repo.js";
import { usageFor } from "../src/controllers/usage.controller.js";
import helperRoutes from "../src/routes/helper.routes.js";
import { MESSAGE_MAX } from "@shared/types";
import { bearerToken } from "./auth-token.js";

vi.mock("../src/db/index.js", () => ({
  default: {},
  // Runs the work with a fake client, as if inside a transaction.
  inTransaction: vi.fn(async (work: (db: object) => unknown) => work({})),
}));
vi.mock("../src/repos/chat.repo.js", () => ({
  listMessages: vi.fn(),
  findMessages: vi.fn(),
  insertMessage: vi.fn(),
  messageExists: vi.fn(),
  typedToday: vi.fn(),
}));
vi.mock("../src/repos/check-ins.repo.js", () => ({ listCheckIns: vi.fn(async () => []) }));
vi.mock("../src/repos/claims.repo.js", () => ({ listClaims: vi.fn(async () => []) }));
vi.mock("../src/repos/experiences.repo.js", () => ({ listExperiences: vi.fn(async () => []) }));
vi.mock("../src/repos/goals.repo.js", () => ({
  listGoals: vi.fn(async () => [{ subjectId: "react-native", goalId: "goal-rn-first-app", since: "" }]),
}));
vi.mock("../src/repos/opened.repo.js", () => ({ listOpened: vi.fn(async () => []) }));
// The model reader, faked: null (the default here) means "the model didn't read it",
// which is what happens with AI_PROVIDER=off. Its own tests are in reader.test.ts.
vi.mock("../src/ai/reader.js", () => ({ readByModel: vi.fn(async () => null) }));
// The allowance that rides along on every reply. Its own tests: limits.test.ts,
// usage.routes.test.ts and test/integration/ai-calls.test.ts.
const USAGE = { on: true, day: { usedPct: 40, resetsAt: "2026-11-15T00:00:00.000Z" }, week: { usedPct: 12, resetsAt: "2026-11-16T00:00:00.000Z" }, basic: null };
vi.mock("../src/controllers/usage.controller.js", () => ({ usageFor: vi.fn(async () => USAGE) }));

const app = express();
app.use(express.json());
app.use("/api/helper", helperRoutes);
app.use(notFound);
app.use(errorHandler);

const AUTH = { Authorization: bearerToken(4) };
const URL = "/api/helper/react-native/messages";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listMessages).mockResolvedValue({ messages: [], more: false });
  vi.mocked(insertMessage).mockResolvedValueOnce("id-student").mockResolvedValueOnce("id-helper");
  vi.mocked(findMessages).mockResolvedValue([]);
  vi.mocked(typedToday).mockResolvedValue(0);
});

describe("POST /api/helper/:subjectId/messages", () => {
  it("needs a token, and a real subject", async () => {
    expect((await request(app).post(URL).send({ text: "hi" })).status).toBe(401);
    expect((await request(app).post("/api/helper/cobol/messages").set(AUTH).send({ text: "hi" })).status).toBe(404);
  });

  it("stores the typed message as read by the rules, then the reply", async () => {
    const res = await request(app).post(URL).set(AUTH).send({ text: "  what should I do next?  " });
    expect(res.status).toBe(201);
    const [student, helper] = vi.mocked(insertMessage).mock.calls;
    expect(student![3]).toEqual({ role: "student", text: "what should I do next?", readBy: "rules" });
    expect(helper![3]).toMatchObject({ role: "helper", text: expect.stringMatching(/^Next up: /) });
    expect(findMessages).toHaveBeenCalledWith(4, ["id-student", "id-helper"]);
  });

  it("answers with the account's AI usage beside the messages, so the meter moves with the reply", async () => {
    const res = await request(app).post(URL).set(AUTH).send({ text: "what should I do next?" });
    expect(res.body.usage).toEqual(USAGE);
    expect(usageFor).toHaveBeenCalledWith(4);
  });

  it("uses the model's Reading when there is one, and stores the message as read by the model", async () => {
    vi.mocked(readByModel).mockResolvedValueOnce({
      path: "next",
      topicIds: [],
      bigId: null,
      outcome: null,
      experiences: [],
      help: null,
      query: null,
      said: "I'm lost on what comes after FlatList",
    });
    await request(app).post(URL).set(AUTH).send({ text: "I'm lost on what comes after FlatList" });
    expect(readByModel).toHaveBeenCalledWith("I'm lost on what comes after FlatList", expect.objectContaining({ subjectId: "react-native" }), 4);
    const [student, helper] = vi.mocked(insertMessage).mock.calls;
    expect(student![3]).toMatchObject({ readBy: "model" });
    // The rules would have read "lost" as stuck; the model's "next" gives the next topic.
    expect(helper![3]).toMatchObject({ text: expect.stringMatching(/^Next up: /) });
  });

  it("stores a tap with its label as the student's words, read by nobody", async () => {
    await request(app)
      .post(URL)
      .set(AUTH)
      .send({ pick: { outcome: "got", topicIds: ["rn-state"], label: "Got it" } });
    const [student, helper] = vi.mocked(insertMessage).mock.calls;
    expect(student![3]).toEqual({ role: "student", text: "Got it", readBy: "tap" });
    expect(readByModel).not.toHaveBeenCalled(); // taps never cost a model call
    expect(helper![3]).toMatchObject({ asks: { kind: "easy" } }); // "Nice, State done. What felt easy…?"
  });

  it("refuses typed text at the daily limit with 429 daily_limit, and still takes a tap", async () => {
    vi.mocked(typedToday).mockResolvedValue(100);
    const res = await request(app).post(URL).set(AUTH).send({ text: "what's next?" });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("daily_limit");
    expect(res.body.error.message).toMatch(/buttons still work/);
    expect(readByModel).not.toHaveBeenCalled();
    expect(insertMessage).not.toHaveBeenCalled();

    const tap = await request(app)
      .post(URL)
      .set(AUTH)
      .send({ pick: { outcome: "got", topicIds: ["rn-state"], label: "Got it" } });
    expect(tap.status).toBe(201);
  });

  it("takes the 100th typed message of the day", async () => {
    vi.mocked(typedToday).mockResolvedValue(99);
    expect((await request(app).post(URL).set(AUTH).send({ text: "what's next?" })).status).toBe(201);
  });

  it("refuses a tap on another subject's topic", async () => {
    const res = await request(app)
      .post(URL)
      .set(AUTH)
      .send({ pick: { outcome: "got", topicIds: ["rd-strings"], label: "Got it" } });
    expect(res.status).toBe(400);
    expect(insertMessage).not.toHaveBeenCalled();
  });

  it("refuses an empty message, one over 2,000 characters, or a body that is both", async () => {
    for (const body of [
      { text: "   " },
      { text: "x".repeat(MESSAGE_MAX + 1) },
      { text: "hi", pick: { outcome: "got", topicIds: ["rn-state"], label: "Got it" } },
      {},
    ]) {
      expect((await request(app).post(URL).set(AUTH).send(body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("accepts a message of exactly MESSAGE_MAX characters, the chat box's own limit", async () => {
    // The box stops at MESSAGE_MAX (Chat.tsx). If the two ever differ, a full box is lost
    // to a 400 again (QA 29 Nov 2026).
    expect((await request(app).post(URL).set(AUTH).send({ text: "x".repeat(MESSAGE_MAX) })).status).toBe(201);
  });

  it("ignores a selected topic that isn't in this subject", async () => {
    await request(app).post(URL).set(AUTH).send({ text: "finished it", selected: "rd-strings" });
    // With no usable topic, the reply asks which one instead of proposing.
    expect(vi.mocked(insertMessage).mock.calls[1]![3]).toMatchObject({ text: "Which topic was that?" });
  });
});

describe("GET /api/helper/:subjectId/messages", () => {
  it("pages with a cursor and a limit", async () => {
    vi.mocked(messageExists).mockResolvedValue(true);
    const before = "6f1c2c1e-3b8e-4a8e-9d55-0e7f1b2a3c4d";
    const res = await request(app).get(`${URL}?before=${before}&limit=10`).set(AUTH);
    expect(res.status).toBe(200);
    expect(listMessages).toHaveBeenCalledWith(4, "react-native", 10, {}, before);
  });

  it("answers 404 for a cursor that isn't theirs, and 400 for a bad limit", async () => {
    vi.mocked(messageExists).mockResolvedValue(false);
    expect((await request(app).get(`${URL}?before=6f1c2c1e-3b8e-4a8e-9d55-0e7f1b2a3c4d`).set(AUTH)).status).toBe(404);
    expect((await request(app).get(`${URL}?before=nope`).set(AUTH)).status).toBe(404);
    expect((await request(app).get(`${URL}?limit=500`).set(AUTH)).status).toBe(400);
  });
});
