// Limits how often one visitor can call a route (backend-design.md §8 "Security").
// The point on auth routes: a password can't be guessed at speed, and nobody can make the
// server spend all its CPU on bcrypt.
//
// express-rate-limit counts in memory. That is right for ONE server: with two, each would
// count separately and you would need a shared store such as Redis. A restart resets the
// counts, which is acceptable for limits measured in minutes.
//
// The visitor is told apart by IP address. Behind CloudFront and Caddy that address
// arrives in the X-Forwarded-For header, which is why src/app.ts sets "trust proxy" to 2
// in production (TRUST_PROXY_HOPS). Without it, every visitor would look like Caddy and
// share one limit.

import type { Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import config from "../config/index.js";
import { HttpError } from "../utils/http-error.js";
import { hashToken } from "../utils/tokens.js";

const MINUTE = 60 * 1000;

/**
 * A limiter for `limit` requests per `windowMs`, per IP address unless `key` says
 * otherwise. `enabled` defaults to the config (off under Vitest); the limiter's own test
 * turns it on.
 */
export function makeLimiter(
  limit: number,
  windowMs: number,
  enabled = config.rate_limits,
  key?: (req: Request) => string,
) {
  return rateLimit({
    windowMs,
    limit,
    ...(key ? { keyGenerator: key } : {}),
    // Sends the standard RateLimit headers, so a client can see how long to wait.
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: () => !enabled,
    // Through next(), so a 429 leaves in the same error shape as everything else.
    handler: (_req, _res, next) => {
      next(new HttpError(429, "rate_limited", "Too many attempts. Wait a few minutes and try again."));
    },
  });
}

// login, register, reset-password: each attempt is a bcrypt hash, and each could be a
// guess. One limiter per route, because one instance keeps one count: shared, a student
// who registered and then mistyped their password twice would be counted three times.
// (The one exception: GET /api/auth/google reuses loginLimiter; see auth.routes.ts.)
//
// 30, not 10 (owner, 29 Nov 2026): a class signing up together on one campus Wi-Fi shares
// one public address, and at 10 the 11th student waited 15 minutes. 30 guesses per 15
// minutes per address is still far too slow to guess a password (bcrypt, 8+ characters).
// The fuller fix, counting per address AND email, is in backend-design.md §12.
const AUTH_ATTEMPTS = 30;
export const registerLimiter = makeLimiter(AUTH_ATTEMPTS, 15 * MINUTE);
export const loginLimiter = makeLimiter(AUTH_ATTEMPTS, 15 * MINUTE);
export const resetLimiter = makeLimiter(AUTH_ATTEMPTS, 15 * MINUTE);

/** Deleting the account checks the password again, so it is a guess like a login. */
export const deleteAccountLimiter = makeLimiter(AUTH_ATTEMPTS, 15 * MINUTE);

/**
 * Helper messages, per STUDENT (not per address: a class on one Wi-Fi shares an address).
 * Must come after requireAuth, which sets req.userId. 30 a minute is far above anyone
 * typing; it stops a script, or a stuck client, sending in a loop.
 */
export const helperLimiter = makeLimiter(30, MINUTE, config.rate_limits, (req) => `user:${req.userId}`);

/**
 * refresh: every open tab calls it on load and every 15 minutes, so it needs more room.
 *
 * Counted per SESSION (the refresh token), not per address. Per address, 60 in 15 minutes
 * was used up by one person with a few tabs on a shared Wi-Fi (QA, 29 Nov 2026: H1), and
 * a whole class shares one address. A refresh can't guess a password, so the only thing to
 * stop is one session refreshing in a loop.
 *
 * The key is the token's hash, never the token itself: the counts sit in memory, and a
 * raw token there would be a live credential. A request with no token is counted by
 * address (it will get a 401 anyway).
 */
export function refreshSessionKey(req: Request): string {
  const token: unknown = req.get("X-Trellis-Client") === "mobile" ? req.body?.refreshToken : req.cookies?.refresh_token;
  return typeof token === "string" ? `session:${hashToken(token)}` : `ip:${ipKeyGenerator(req.ip ?? "")}`;
}
export const refreshSessionLimiter = makeLimiter(60, 15 * MINUTE, config.rate_limits, refreshSessionKey);

/**
 * The per-session count alone would let a script send unlimited made-up tokens, each one
 * a new key. This ceiling per address stops that, and it's set high enough for a class:
 * 40 students with three tabs each, at one load and one timed refresh per tab, is 240.
 */
export const refreshAddressLimiter = makeLimiter(600, 15 * MINUTE);
