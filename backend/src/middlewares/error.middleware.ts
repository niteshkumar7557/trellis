// Every API error leaves the server in ONE shape (backend-design.md §4):
//
//   { "error": { "code": "not_found", "message": "No route GET /api/nope" } }
//
// Both functions are registered LAST in src/app.ts, after every route:
//   app.use(notFound);      ← reached only when no route answered
//   app.use(errorHandler);  ← reached when anything earlier threw or called next(err)

import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../utils/http-error.js";

/** No route matched this method + path. */
export function notFound(req: Request, res: Response) {
  res.status(404).json({ error: { code: "not_found", message: `No route ${req.method} ${req.path}` } });
}

/**
 * Turns anything thrown in a route into the error shape.
 *
 * Express recognises an ERROR handler by its four parameters, so `_next` must stay even
 * though it's unused. In Express 5, a rejected promise from an `async` handler lands here
 * too, with no try/catch needed.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  // express.json() reports its own failures with a `type` field. Without these two checks
  // they would fall through to the 500 below and look like our bug.
  const bodyParserType = typeof err === "object" && err !== null && "type" in err ? err.type : null;
  if (bodyParserType === "entity.parse.failed") {
    return res.status(400).json({
      error: { code: "invalid_json", message: "The request body is not valid JSON." },
    });
  }
  if (bodyParserType === "entity.too.large") {
    return res.status(413).json({
      error: { code: "too_large", message: "The request body is too large." },
    });
  }

  // A Content-Type charset or a Content-Encoding express.json() can't read ("latin1",
  // "x-foo"): the client's mistake, so 415, not a 500 (QA 29 Nov 2026).
  if (bodyParserType === "charset.unsupported" || bodyParserType === "encoding.unsupported") {
    return res.status(415).json({
      error: { code: "unsupported_body", message: "Send the body as JSON in UTF-8, without an unusual Content-Encoding." },
    });
  }

  // A write by an account that no longer exists. An access token is a JWT that lives 15
  // minutes and isn't looked up (backend-design.md §4), so it outlives DELETE /api/me; the
  // write then breaks the foreign key to users(id) (Postgres 23503). That's a dead
  // session, not our bug: 401, so the client refreshes, finds the session gone too, and
  // signs out. Only a foreign key to users counts: any other one breaking IS a bug.
  if (isMissingUser(err)) {
    return res.status(401).json({ error: { code: "unauthorized", message: "Please sign in again." } });
  }

  if (err instanceof HttpError) {
    const error = { code: err.code, message: err.message, ...(err.details === undefined ? {} : { details: err.details }) };
    return res.status(err.status).json({ error });
  }

  // Anything else is a bug or an outage (the database is down, a typo, ...). Log the real
  // error for us, and tell the client nothing specific: the message could leak SQL,
  // file paths or other internals.
  console.error(err);
  res.status(500).json({ error: { code: "internal", message: "Something went wrong." } });
}

/** A pg error for a row whose user_id points at a deleted user (see errorHandler). */
function isMissingUser(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: unknown; detail?: unknown };
  return e.code === "23503" && typeof e.detail === "string" && /^Key \(user_id\)=.* is not present in table "users"/.test(e.detail);
}
