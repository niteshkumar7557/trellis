// The limiter is switched off under Vitest (config.rate_limits), so here it is built with
// `enabled = true` to check that it really limits, and answers in the API's error shape.

import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import { makeLimiter, refreshSessionKey } from "../src/middlewares/rate-limit.middleware.js";

describe("makeLimiter", () => {
  it("lets `limit` requests through, then answers 429 rate_limited", async () => {
    const app = express();
    app.get("/try", makeLimiter(2, 60_000, true), (_req, res) => {
      res.sendStatus(204);
    });
    app.use(errorHandler);

    expect((await request(app).get("/try")).status).toBe(204);
    expect((await request(app).get("/try")).status).toBe(204);
    const third = await request(app).get("/try");
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe("rate_limited");
    expect(third.headers["ratelimit-policy"]).toBeDefined(); // tells the client the rule
  });

  it("does nothing when disabled", async () => {
    const app = express();
    app.get("/try", makeLimiter(1, 60_000, false), (_req, res) => {
      res.sendStatus(204);
    });
    for (let i = 0; i < 3; i++) expect((await request(app).get("/try")).status).toBe(204);
  });

  it("can count per student instead of per address", async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.userId = Number(req.headers["x-user"]);
      next();
    });
    app.get("/try", makeLimiter(1, 60_000, true, (req) => `user:${req.userId}`), (_req, res) => {
      res.sendStatus(204);
    });
    app.use(errorHandler);
    expect((await request(app).get("/try").set("x-user", "1")).status).toBe(204);
    expect((await request(app).get("/try").set("x-user", "1")).status).toBe(429);
    expect((await request(app).get("/try").set("x-user", "2")).status).toBe(204); // same address, other student
  });
});

// The refresh limit counts per session (QA 29 Nov 2026, H1): one person's tabs, or a class
// on one Wi-Fi, must not use up each other's refreshes. Built here with enabled = true and
// the same key function as the real route.
describe("the refresh limit's key", () => {
  it("counts each refresh token on its own, from one address", async () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.post("/refresh", makeLimiter(1, 60_000, true, refreshSessionKey), (_req, res) => {
      res.sendStatus(204);
    });
    app.use(errorHandler);

    const as = (cookie: string) => request(app).post("/refresh").set("Cookie", `refresh_token=${cookie}`);
    expect((await as("aaa")).status).toBe(204);
    expect((await as("aaa")).status).toBe(429); // the same session, again
    expect((await as("bbb")).status).toBe(204); // another student, same address
    // The app sends its token in the body instead.
    const mobile = () => request(app).post("/refresh").set("X-Trellis-Client", "mobile").send({ refreshToken: "ccc" });
    expect((await mobile()).status).toBe(204);
    expect((await mobile()).status).toBe(429);
  });
});
