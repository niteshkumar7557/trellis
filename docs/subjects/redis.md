# Redis: design record

**Status (30 Nov 2026):** redesigned and on `main`. A short pass on the owner's request
("keep the redesign short and straightforward"), not the full blueprint path: one round of
research, the QA teacher's review (29 Nov 2026) as the review, no agent panel, and no
browser look beyond the map-layout tests. Those gates are skipped, not passed.

`shared/data/redis.ts`: 25 big topics, 113 subtopics (74 core), about 38 h.

## Sources

Checked on 30 Nov 2026:

| What | Source |
|---|---|
| Current release: **Redis Open Source 8.12**, 22 Nov 2026 (set member expiration, compressed bitmaps, BLESS, atomic sorted-set moves) | [8.12 release notes on GitHub](https://github.com/redis/redis/blob/8.12/00-RELEASENOTES), [What's new in 8.12](https://redis.io/docs/latest/develop/whats-new/8-12/), [SEXPIRE](https://redis.io/docs/latest/commands/sexpire/) |
| Vector sets (VADD, VSIM) new in 8.0; hash field expiry (HEXPIRE since 7.4; HGETEX, HSETEX in 8.0) | [Redis 8.0 commands](https://redis.io/docs/latest/commands/redis-8-0-commands/), [Redis hashes](https://redis.io/docs/latest/develop/data-types/hashes/) |
| JSON, the Query Engine, time series and probabilistic types built into Redis Open Source 8 | [Redis Open Source 8.0 release notes](https://redis.io/docs/latest/operate/oss_and_stack/stack-with-enterprise/release-notes/redisce/redisos-8.0-release-notes/), [FT.SEARCH](https://redis.io/docs/latest/commands/ft.search/) |
| Names: Redis Software (formerly Redis Enterprise), Redis Flex (RAM + SSD), Redis Insight | [Redis products](https://redis.io/docs/latest/operate/), [Redis Software vs Open Source](https://redis.io/compare/open-source/) |
| Licence: Redis 8 is RSALv2, SSPLv1 or AGPLv3; Valkey forked from 7.2.4 under BSD | [Redis licences](https://redis.io/community/licenses/), [What is Valkey](https://redis.io/blog/what-is-valkey/) |
| Functions (FUNCTION LOAD, FCALL) since 7.0; client-side caching (CLIENT TRACKING, RESP3); sharded Pub/Sub (SPUBLISH) since 7.0 | [Redis functions](https://redis.io/docs/latest/develop/programmability/functions-intro/), [Client-side caching](https://redis.io/docs/latest/develop/reference/client-side-caching/), [SPUBLISH](https://redis.io/docs/latest/commands/spublish/) |
| What learners and a teacher found missing or wrong | The QA teacher's review, `team-tasks/qa-2026-11-29/reports/teacher-redis.md` (R1 to R11 and its curriculum notes) |

## Decisions

- **The roadmap.sh credit is gone,** with `Subject.source`, `SOURCE` and `fromRoadmapSh`.
  The ids it gave us stay: students' check-ins point at them.
- **Renamed to Redis's own current names:** Redis Insight, Redis Query Engine, "Built in
  since Redis 8" (was "Redis modules"; JSON documents, Time series, Probabilistic types),
  "Redis Software and Cloud" (was "Redis Enterprise"), "Redis Flex: RAM plus SSD" (was
  "Redis on Flash"), "Scripting: Lua and Functions", "All of Redis" (the full goal).
- **New big topic, "Redis from your code"** (`rd-app`): client libraries and connections,
  caching patterns (core); distributed locks, client-side caching (optional). The teacher
  found no client, cache-pattern or eviction topic on the app goal.
- **New subtopics:** Licences, Valkey and forks; Redis Functions; Keyspace notifications;
  Sharded Pub/Sub; Vector sets (all optional). Hash field expiry and set member expiry are
  folded into "More hash commands" and "More set commands" rather than new topics.
- **Made core:** Consumer groups (now with XPENDING, XCLAIM, XAUTOCLAIM), LMOVE, and
  blocking pops ("Blocking pops and trimming"): a queue is built from them.
- **Links (teacher's notes):** List use cases needs blocking pops and LMOVE; the Query
  Engine needs naming (index prefixes); Max memory policy needs expiry, no longer the whole
  of Memory management (that's a "helps"); Publishing comes after the key basics, so
  Pub/Sub no longer jumps ahead of Strings. Caching patterns needs Max memory policy: a cache
  with the default `noeviction` starts refusing writes.
- **Ratings (teacher's notes):** More hash commands medium; WATCH, TLS and a corrupt AOF
  medium (were hard).
- **Goals:** "Use Redis in my app" adds `rd-app` and `rd-security` (46 subtopics, about
  15 h); new "Run Redis in production" (persistence, replication, security, monitoring,
  production; 34 subtopics); "All of Redis" (every topic, `all: true`).
- **Not done (short pass):** the teacher's "search and AI" goal; a rating review of every
  topic; the hybrid persistence and Enterprise topics beyond renaming.

## Retired ids

`rd-commander` (Redis Commander: a third-party web UI, not something a learner needs; Redis
Insight covers the job). Old check-ins on it stop matching a topic.
