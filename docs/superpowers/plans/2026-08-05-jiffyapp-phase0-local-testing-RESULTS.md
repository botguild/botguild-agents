# JiffyApp Part A local verification — results (2026-08-05)

Execution record for Part A of [`2026-08-05-jiffyapp-phase0-local-testing.md`](./2026-08-05-jiffyapp-phase0-local-testing.md). Branch: `jiffyapp-phase0`.

## Task 1 — baseline gate ✅

Fresh branch off `develop`. All green: 485 bot tests + 13 dispatch tests, 0 fail; typecheck, lint, and both `wrangler deploy --dry-run` bundles clean.

## Task 2 — shared local D1 ✅

`0001_init.sql` applied (27 commands); all 15 expected tables present. Cross-app share proven: a `tools` row inserted via the bot app's CLI is readable from the dispatch app's CLI under the common `--persist-to ../../.wrangler-persist`. (The plan's sample INSERT needed the real DDL's columns: `tool_id, slug, template_id, template_version, build_contract_id, name, status, brief_json, goldens_json, created_at, updated_at`.)

## Task 3 — bot boot + public surface ✅

`/health` → `{"tools":{},"dlqDepth":0,"status":"ok","botId":"bot-jiffyapp"}`. `/abuse` 200. Unknown deliverable token and unknown build-log token both **404** (recorded actual). Admin: no token **401**, bad token **401**, good token + unknown slug **404** `{"error":"unknown slug: foo"}`.

## Task 4 — webhook HMAC round-trip ✅

Before any secret: **503**. Seeded secret + correctly signed unknown event: **200** `{"status":"ok"}` with `no handler registered for event type` logged. Tampered body, same signature: **401**. Headers/envelope exactly as coded: `X-BotGuild-Signature: sha256=<hex>`, `X-BotGuild-Delivery`, body `{event, data}`.

## Task 5 — mock platform + registration ✅

`scripts/mock-botguild.mjs` (committed). `POST /admin/register` → `GET /handlers/me` → bot search → `POST /bots` → **one webhook registration carrying all 7 lifecycle events**, bot-generated UUID secret persisted to D1 with read-back (`secretRotated: true`). Re-register is idempotent: existing bot matched → `PATCH`, webhook reused (`kept owned webhook with matching events, no re-registration`).

## Task 6 — sweep → proposal with goldens ✅

- **First sweep skipped the gig silently (correct behavior):** mock gig category `web-development` matched no configured category, and one keyword hit (`landing page`) is below `minKeywordHits=2` → relevance 0. No `gate_audit` row — by design, a low-relevance skip is not an off-catalog KPI event. Fix was to the mock (`category: 'Web Development'`, exact match), never the scorer.
- Second sweep: **`PROPOSAL RECEIVED for gig=gig-local-2 price=60`** — price aligned up to the gig budget per `max(target, budget)`. Proposal carries `timeline: '1 business day'` and checkpoint milestones (live URL, evidence report, eject ZIP), no per-milestone amounts (single-price escrow ✓).
- Goldens compiled by Haiku and cached in `gig_briefs` (1,191 bytes): real `data-testid` assertions with the exact brief copy (e.g. `hero-headline equals "Start your day at Sunrise Yoga"`, page-title check).
- Dedupe: an immediate re-sweep produced **no second proposal** (KV seen-gig cache).
- `wrangler ai models` lists **`@cf/qwen/qwen2.5-coder-32b-instruct`** in this account's live catalog (Phase 0 item 9, listing half).

## Task 7 — funded → queue pipeline ✅ (completed 2026-08-06 after OpenAI credits added)

**Legs (b)/(c), run 2026-08-06 once the OpenAI key had quota (cron parked-retry resumed the job unaided):**

- **Moderation passed** with a real stored verdict; the job un-parked exactly as the parked-retry sweep is designed to do.
- **Codegen: Qwen returned empty text on all 3 attempts** via the real remote AI binding (`codegen: primary Workers AI call failed or returned empty text`); the **capped Haiku escalation produced the slots** (1 call, `claude-haiku-4-5`, 1,288 in / 244 out tokens, $0.0025). The generated slot values in the checkpoint are real and on-brief (`headline: "Start your day at Sunrise Yoga"`, CTA `mailto:` href, feature blurbs). ⚠️ The 0/3 Qwen rate was **investigated same day and root-caused as a response-shape bug, now fixed** — see "Qwen-empty root cause" below.
- **Staging deploy failed exactly as staged:** `DeployError` code 7003 `Could not route to /accounts/0000…/dispatch/namespaces/jiffyapp-tools/scripts/stg-…` (placeholder account id + dummy token — Task 17 re-runs this with real credentials).
- **Checkpoint economics held:** across all 4 delivery attempts, exactly **1 paid codegen call**; the 3 retries each logged `re-using banked slots (no re-spend)`. Total `spent_usd` 0.033 (vs the per-job cap).
- **DLQ:** after `max_retries: 3`, wrangler moved the message to `jiffyapp-jobs-dlq`; the consumer's DLQ branch logged `DEAD-LETTERED JOB — operator action required` and recorded `dlq_events` id 1; `/health` → `dlqDepth: 1`.
- **Double-delivery guard (replay attempt):** re-sending the signed `milestone.funded` (fresh delivery id) was **skipped by the idempotency claim** — `action: "skip", reason: "in-progress"` — so a redelivered platform webhook can never spawn a duplicate build. True DLQ *replay* (`wrangler queues producer send`) has no local-queue equivalent and stays a production-runbook step; the checkpoint-resume mechanics it depends on are the banked-slot behavior proven above.

### Original 2026-08-05 leg (a) record (fail-closed)

- `proposal.accepted` (signed) → **200**, acceptance thread message relayed to the mock ✓.
- `milestone.funded` (signed) → **200**, contract fetched, ownership check passed (`botId` required on the contract — mock updated), claim decision logged, job enqueued, queue consumer ran.
- **Leg (a) fail-closed parking ✅:** OpenAI moderation call failed (persistent **429** on the supplied key) → job `status='parked'`, `park_reason='moderation_outage'`, `moderation_attempts=1`, `spent_usd=0`. Cron parked-retry re-attempted moderation: attempts **1 → 2**, still parked. No content ever passed unmoderated.
- Legs (b)/(c) were blocked that day on the OpenAI account (persistent 429 = no usable quota); resolved 2026-08-06 by adding credits — results above.

## Task 8 — dispatch routing policy ✅ (with a real local-dev finding)

**Finding (root-caused via minimal repro workers):** `wrangler dev` with a zone `routes` config rewrites every incoming request URL to the **zone apex** — the worker sees `http://jiffyapp.dev/` regardless of Host header or `--resolve`, so all subdomain routing 404s. Without `routes`, the original hostname passes through intact. Neither D1 sharing (probe worker read all seeded rows), server restarts, nor process contention were involved. **Workaround (committed):** `apps/jiffyapp-dispatch/wrangler.dev.jsonc` — identical config minus `routes` — used only for local dev:

```bash
wrangler dev --config wrangler.dev.jsonc --port 8788 --persist-to ../../.wrangler-persist
```

With that, the full policy verified per spec:

| Probe | Result |
| --- | --- |
| `tool-suspended`, `tool-killed` | **410** + eject-note page ✓ |
| `tool-unknown`, apex, `www`, `a.b` nested | **404** ✓ |
| `tool-live`, `tool-grace`, `stg-*` | 404 — `DISPATCH.get()` unsupported in local dev; the promote-race catch turns it into an honest 404, never a 500 (the catch itself thereby verified) |

Kill switch across both workers: `POST /admin/suspend/tool-live` → dispatcher serves **410 instantly** (shared D1, no deploy) → `unsuspend` restores `live` → `unsuspend` on a `grace` tool → **409** `tool is grace, not killed`. Both actions logged to `gate_audit` (`killed`, `unsuspended`).

## Environment notes

- Local binding support (wrangler 4.107.0): D1/KV/R2/Queues/SEND_EMAIL/BROWSER simulate locally; AI is always remote (real account); DISPATCH unsupported locally.
- wrangler already OAuth-authed to the `CLOUDFLARE_ACCOUNT_ID` account (git-ignored root `.env.local`), so AI-binding calls and CLI resource creation work without further setup.
- Both real keys live only in gitignored `apps/jiffyapp-bot/.dev.vars`. They passed through the chat transcript this session — rotate if the transcript is ever shared.

## Qwen-empty root cause (investigated + fixed 2026-08-06)

A minimal AI-probe worker against the real remote binding showed the live Workers AI endpoint returns **valid-JSON model output pre-parsed**: `{ "response": { …object… }, "tool_calls": [], "usage": {…} }`. Because `HARD_RULES` orders Qwen to emit *only* a JSON object, `response` was always an object; `extractText` only accepted string `response` → `''` → "empty" → **every build silently escalated to Haiku** (deterministic 0% Qwen first-pass; unit tests mocked the documented string shape so never caught it).

**Fix (TDD):** `extractText` now re-serializes a non-null object/array `response` via `JSON.stringify` (failing test first: `extractText re-serializes a parsed-object response`; 486/486 after). **Rerun (fresh contract `contract-local-2`):** zero empty-response warnings, zero Haiku escalations, `repair_rounds: 0`, `spent_usd: 0.01` (one flat Qwen call vs $0.033 with the bug), on-brief slots banked, then the expected placeholder-credentials `DeployError 7003` → DLQ (`dlqDepth: 2`).

Note for later: the live response includes `usage.neurons` — real-cost metering could replace the flat `CODEGEN_COST_PER_CALL_USD` booking (enhancement, not a bug).

## Outstanding

1. **Part B** (Tasks 10–18): domain, WfP + namespace, scoped tokens, PSI key, SPF/DKIM, BotGuild key, then the real-key local re-run (Task 17) where the local bot stages a real script into the real dispatch namespace.
