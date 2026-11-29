// Measures a Bedrock model (READER_MODEL) on the helper's evaluation set (tools/guidance-eval.ts): every phrasing is
// sent to Bedrock once, exactly as the helper sends a typed message, and the Reading it
// gives is turned into the reply by replyFor(). A case passes when the path is right and
// the reply contains its `says` text.
//
//   AI_PROVIDER=bedrock npm run ai:eval        (needs `aws login --profile trellis` first)
//
// Cost: about 80 calls at about $0.003, so about $0.25. Every call is reserved and settled
// in the LOCAL database's ai_calls as a 'read' with no account, so the local site budget
// (AI_DAILY_BUDGET_USD, $0.50 by default) caps it; `npm run ai:spend` shows what it cost.
// Nothing touches production.
//
// Why a script and not a test: it costs money and needs AWS, so it runs by hand when the
// reader's instructions or schema change, never on every `npm test`.

import { goalById } from "@shared/data";
import { readByRules, replyFor, type HelperContext, type Reading } from "@shared/helper";
import type { SubjectId } from "@shared/types";
import { callForJson } from "../src/ai/bedrock.js";
import { checkReading, instructionsFor, MAX_TOKENS, messageFor, READING_SCHEMA, warmUp } from "../src/ai/reader.js";
import config from "../src/config/index.js";
import pool from "../src/db/index.js";
import { EVAL_CASES } from "./guidance-eval.js";

// A first-time student on each subject's first goal: the same set-up the unit test uses.
const GOAL: Record<SubjectId, string> = { mongodb: "goal-mg-node", redis: "goal-rd-app", "react-native": "goal-rn-first-app" };
const ctx = (subjectId: SubjectId): HelperContext => ({
  subjectId,
  goal: goalById.get(GOAL[subjectId])!,
  statuses: new Map(),
  claims: [],
  checkIns: [],
  experiences: [],
  messages: [],
  selected: null,
  opened: [],
});

// Longer than the helper's 6 seconds: this measures what the model reads, not how fast.
const TIMEOUT_MS = 30_000;

async function main() {
  if (config.ai.provider !== "bedrock") {
    console.error("Set AI_PROVIDER=bedrock (and sign in: aws login --profile trellis).");
    process.exit(1);
  }
  // The schema changed with the guidance paths: pay its compile once, with a long timeout.
  console.log("Warming up the schema (can take up to 90 s the first time)…");
  if (!(await warmUp())) console.log("Warm-up failed or was skipped; going on anyway.");

  const rows: { text: string; want: string; got: string; ok: boolean; liveOk: boolean; reply: string; ms: number }[] = [];
  for (const e of EVAL_CASES) {
    const c = ctx(e.subject);
    const started = Date.now();
    const reading: Reading | null = await callForJson({
      purpose: "read",
      userId: null,
      system: instructionsFor(e.subject),
      message: messageFor(e.text, c),
      schema: READING_SCHEMA,
      schemaName: "reading",
      check: (raw) => checkReading(raw, e.text, e.subject),
      timeoutMs: TIMEOUT_MS,
      maxTokens: MAX_TOKENS,
    });
    const ms = Date.now() - started;
    const got = reading?.path ?? "(no reading)";
    const reply = reading ? replyFor(reading, c).text : "";
    const ok = got === e.path && (!e.says || reply.includes(e.says));
    // What production would answer: the model's reading, or the rules' when the model gave
    // none or was slower than the helper waits (helper.controller.ts falls back the same way).
    const used = reading && ms <= config.ai.timeout_ms ? reading : readByRules(e.text, c);
    const live = replyFor(used, c).text;
    const liveOk = used.path === e.path && (!e.says || live.includes(e.says));
    rows.push({ text: e.text, want: e.path, got, ok, liveOk, reply, ms });
    process.stdout.write(ok ? "." : "x");
  }
  console.log("\n");

  const pass = rows.filter((r) => r.ok).length;
  console.log(`${config.ai.reader_model}: ${pass} of ${rows.length} right (${Math.round((pass / rows.length) * 100)}%).`);
  const live = rows.filter((r) => r.liveOk).length;
  console.log(`As the helper would answer (the model within ${config.ai.timeout_ms} ms, else the rules): ${live} of ${rows.length}.`);
  const paths = [...new Set(EVAL_CASES.map((e) => e.path))];
  for (const p of paths) {
    const of = rows.filter((r) => r.want === p);
    console.log(`  ${p.padEnd(10)} ${of.filter((r) => r.ok).length}/${of.length}`);
  }
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  console.log(`Latency: median ${ms[Math.floor(ms.length / 2)]} ms, slowest ${ms.at(-1)} ms (the helper gives up at ${config.ai.timeout_ms} ms).`);
  const misses = rows.filter((r) => !r.ok);
  if (misses.length) {
    console.log("\nMisses:");
    for (const m of misses) console.log(`- "${m.text}"\n    wanted ${m.want}, read ${m.got}\n    reply: ${m.reply.slice(0, 160)}`);
  }
  await pool.end();
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
