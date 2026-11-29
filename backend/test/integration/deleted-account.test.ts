// A deleted account's access token (QA 29 Nov 2026, §3 API).
//
// An access token is a JWT that lives 15 minutes and isn't looked up anywhere
// (backend-design.md §4), so after DELETE /api/me it still passes requireAuth for up to
// 15 minutes. Reads found nothing and answered 404, but every write broke a foreign key
// (users(id) is gone) and answered 500, which looked like our bug. It should answer 401,
// the same as any other dead session: the frontend then refreshes, the refresh token is
// gone too, and it drops back to signed out.

import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../src/app.js";
import pool from "../../src/db/index.js";
import { deleteUsers, registerStudent } from "./helpers.js";

const DOMAIN = "@deleted-account.test";

let auth: { Authorization: string };

beforeAll(async () => {
  await deleteUsers(DOMAIN);
  const s = await registerStudent(DOMAIN);
  auth = s.auth;
  // Deleted straight in the database: the token in `auth` is still valid.
  await pool.query("DELETE FROM users WHERE id = $1", [s.userId]);
});

afterAll(async () => {
  await deleteUsers(DOMAIN);
  await pool.end();
});

describe("a write with a deleted account's token", () => {
  it.each([
    ["PUT", "/api/goals/react-native", { goalId: "goal-rn-first-app" }],
    ["POST", "/api/claims", { claims: [{ topicId: "rn-state", claim: "know" }] }],
    ["POST", "/api/opened", { topicId: "rn-nav" }],
    ["POST", "/api/subject-requests", { text: "Flutter" }],
    ["POST", "/api/helper/react-native/messages", { pick: { outcome: "got", topicIds: ["rn-state"], label: "Got it" } }],
  ] as const)("%s %s answers 401, not 500", async (method, path, body) => {
    const res = await request(app)[method === "PUT" ? "put" : "post"](path).set(auth).send(body);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("unauthorized");
  });
});
