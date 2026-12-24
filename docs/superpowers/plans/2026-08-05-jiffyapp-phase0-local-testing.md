# JiffyApp Phase 0 + Local Wrangler Verification Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the JiffyApp Phase 0 preconditions (README checklist) and exercise as much of the implemented bot as possible locally under `wrangler dev` before any production deploy.

**Architecture:** Two existing Workers — `apps/jiffyapp-bot` (marketplace bot: Hono fetch + queue consumer + crons) and `apps/jiffyapp-dispatch` (`*.jiffyapp.dev` router). This plan writes **no `src/` code**. It adds one test-support script (`scripts/mock-botguild.mjs` — a local mock of the BotGuild platform API), drives the bot with `wrangler dev` against local simulations, and then walks the Phase 0 account/ops checklist with a hard exit-test per item.

**Tech Stack:** wrangler 4.107.0 (workspace-pinned), miniflare local simulation, Node 22, curl + openssl for signed-webhook injection.

## Global Constraints

- **Cloudflare account:** `CLOUDFLARE_ACCOUNT_ID` in the git-ignored root `.env.local` (wrangler is already OAuth-authenticated to it — verified 2026-08-05 via `wrangler whoami`).
- **Local-dev binding support (observed 2026-08-05 by booting both workers with wrangler 4.107.0):**
  - `local` (fully simulated): D1, KV, R2, Queues, `SEND_EMAIL`, `BROWSER` (Browser Rendering).
  - `remote` (always hits the real account, may bill even in local dev): `AI` (Workers AI).
  - **`not supported` in local dev:** `DISPATCH` (dispatch namespace). Calls through `env.DISPATCH` fail at runtime locally; every task below is designed around that.
- **Two hardcoded external bases cannot be redirected without code changes** (out of scope): `https://api.cloudflare.com` (`src/deploy.ts` staging PUT) and `https://api.openai.com/v1/moderations` (`src/moderation.ts`). Local tasks treat their failures as *expected, observable* behavior (fail-closed parking, DLQ) rather than something to work around.
- **Shared local D1:** both apps declare `database_name: "jiffyapp"` with the same placeholder `database_id`. All `wrangler dev` / `wrangler d1` invocations in this plan MUST pass `--persist-to ../../.wrangler-persist` so the bot and dispatcher hit the same local SQLite state. (Task 2 verifies sharing actually works before anything depends on it.)
- **Ports:** bot dev server `8787`, dispatch dev server `8788`, mock BotGuild API `8999`.
- **Secrets hygiene:** `.dev.vars` is never committed (already gitignored — verify in Task 3). Real keys go only into `.dev.vars` locally; production values go in via `wrangler secret put` later (deploy runbook, out of scope here).
- **Spending requires the user:** domain registration (~$10–20/yr) and Workers for Platforms ($25/mo) in Part B are the only money steps; both are marked **[USER]**. Everything in Part A is free except pennies of Workers AI inference and (optionally) Anthropic Haiku calls.
- **Never soften a gate to make a local test pass** (PRD §9 rule). If a local run fails, the deliverable is the recorded observation, not a config tweak.
- **Steps marked [USER]** need dashboard access or payment and cannot be executed by the agent; the agent runs the exit-test command afterward. All other steps are agent-executable.
- Commit convention: `test(jiffyapp): …` / `docs(jiffyapp): …` / `chore(jiffyapp): …`; end commit messages with the Claude Code co-author trailer. Work on a `jiffyapp-phase0` branch cut from `develop`.

---

## Part A — Local verification with wrangler (no new accounts, no spend)

### Task 1: Baseline green gate + branch

**Files:**
- No file changes. Branch creation only.

**Interfaces:**
- Produces: a `jiffyapp-phase0` branch where all later tasks commit; confirmed-green baseline (any later failure is caused by later work, not pre-existing).

- [ ] **Step 1: Cut the branch**

```bash
cd /home/rolandknight/github.com/botguild/botguild-agents
git checkout develop && git pull && git checkout -b jiffyapp-phase0
```

- [ ] **Step 2: Full baseline check**

```bash
pnpm install
pnpm --filter @botguild/jiffyapp-bot --filter @botguild/jiffyapp-dispatch build
pnpm --filter @botguild/jiffyapp-bot --filter @botguild/jiffyapp-dispatch typecheck
pnpm --filter @botguild/jiffyapp-bot --filter @botguild/jiffyapp-dispatch test
pnpm --filter @botguild/jiffyapp-bot --filter @botguild/jiffyapp-dispatch lint
```

Expected: all green (as of 2026-08-05: 485 bot tests + 13 dispatch tests, 0 fail).

- [ ] **Step 3: Deploy-shaped bundle check (no deploy happens)**

```bash
cd apps/jiffyapp-bot && pnpm exec wrangler deploy --dry-run --outdir=/tmp/jiffyapp-bundle
cd ../jiffyapp-dispatch && pnpm exec wrangler deploy --dry-run --outdir=/tmp/jiffyapp-dispatch-bundle
```

Expected: both print `--dry-run: exiting now.` with no errors. No commit for this task.

### Task 2: Shared local D1 + migrations

**Files:**
- Modify: `.gitignore` (repo root — add `.wrangler-persist/` if absent)

**Interfaces:**
- Produces: a migrated local D1 at `.wrangler-persist/` that BOTH apps read/write; the invocation pattern `--persist-to ../../.wrangler-persist` used by every later task.

- [ ] **Step 1: Ignore the persist dir**

```bash
cd /home/rolandknight/github.com/botguild/botguild-agents
grep -qxF '.wrangler-persist/' .gitignore || echo '.wrangler-persist/' >> .gitignore
```

- [ ] **Step 2: Apply migrations to local D1**

```bash
cd apps/jiffyapp-bot
pnpm exec wrangler d1 migrations apply jiffyapp --local --persist-to ../../.wrangler-persist
```

Expected: `0001_init.sql` applied; success summary listing the migration.

- [ ] **Step 3: Verify tables exist**

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

Expected: includes `jobs`, `gig_briefs`, `tools`, `hosting_cycles`, `edit_requests`, `usage_counters`, `relay`, `relay_events`, `build_log`, `gate_audit`, `abuse_reports`, `dlq_events`, `reputation_snapshot`, `webhook_secret`, `negotiation_countered`.

- [ ] **Step 4: Prove the two apps share the same local database**

Insert from the bot side, read from the dispatch side:

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "INSERT OR REPLACE INTO tools (id, slug, status, created_at) VALUES ('t-sharecheck','sharecheck','live','2026-08-05T00:00:00Z')" 2>/dev/null \
  || pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT sql FROM sqlite_master WHERE name='tools'"
```

If the INSERT fails on column names, the fallback prints the real `tools` DDL — re-run the INSERT with the actual required columns from that DDL, then:

```bash
cd ../jiffyapp-dispatch
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT slug, status FROM tools WHERE slug='sharecheck'"
```

Expected: the dispatch-side query returns the row inserted from the bot side. **If it does not**, the local DBs are keyed apart — STOP and fix by giving both `wrangler.jsonc` files an identical real `database_id` (Task 10 of Part B assigns one anyway); do not proceed with split state.

- [ ] **Step 5: Clean up + commit**

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "DELETE FROM tools WHERE slug='sharecheck'"
cd /home/rolandknight/github.com/botguild/botguild-agents
git add .gitignore && git commit -m "chore(jiffyapp): gitignore the shared local wrangler persist dir"
```

### Task 3: Boot the bot locally; verify unauthenticated surface

**Files:**
- Create: `apps/jiffyapp-bot/.dev.vars` (from the example; NEVER committed)

**Interfaces:**
- Produces: a running local bot at `http://localhost:8787` with dummy secrets; the `.dev.vars` file later tasks progressively fill with real values.

- [ ] **Step 1: Confirm .dev.vars is ignored, then create it with dummies**

```bash
cd apps/jiffyapp-bot
git check-ignore .dev.vars   # MUST print ".dev.vars"; STOP if it does not
cat > .dev.vars <<'EOF'
BOTGUILD_API_URL=http://localhost:8999
BOTGUILD_API_KEY=dummy-botguild-key
BOTGUILD_BOT_ID=bot-jiffyapp
ANTHROPIC_API_KEY=dummy-anthropic-key
MODERATION_API_KEY=dummy-moderation-key
CF_API_TOKEN=dummy-cf-token
CF_EMAIL_API_TOKEN=dummy-cf-email-token
PSI_API_KEY=dummy-psi-key
ADMIN_TOKEN=local-admin-token
EOF
```

- [ ] **Step 2: Start the dev server (background)**

```bash
pnpm exec wrangler dev --port 8787 --test-scheduled --persist-to ../../.wrangler-persist
```

Expected startup: binding table showing D1/KV/R2/Queues/SEND_EMAIL/BROWSER as `local`, AI as `remote`, DISPATCH as `not supported` (a warning — fine), then `Ready on http://localhost:8787`.

- [ ] **Step 3: Probe the public surface**

```bash
curl -s http://localhost:8787/health
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8787/abuse                       # GET form page
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8787/deliverables/nope/nope      # unknown token
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8787/p/nope                      # unknown build log
```

Expected: `/health` → JSON with `status`, `botId`, `tools`, `dlqDepth`; `/abuse` → 200; the two unknown-token routes → 404 (or 4xx — record actual).

- [ ] **Step 4: Admin auth behavior**

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:8787/admin/suspend/foo                                    # no token
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Authorization: Bearer wrong' http://localhost:8787/admin/suspend/foo   # bad token
curl -s -X POST -H 'Authorization: Bearer local-admin-token' http://localhost:8787/admin/suspend/foo                        # good token, unknown slug
```

Expected: 401/403 for the first two; the third authenticates but reports the slug unknown (404 or an error JSON — record actual). No commit (only an ignored file was created).

### Task 4: Signed-webhook round-trip (HMAC verification against local D1 secret)

**Files:**
- No file changes. Requires Task 3's dev server running.

**Interfaces:**
- Consumes: `webhook_secret` D1 table (`id=1, secret, webhook_id, captured_at` — `migrations/0001_init.sql:177`); envelope `{ event, data, ... }` with headers `X-BotGuild-Signature: sha256=<hex hmac of raw body>` and `X-BotGuild-Delivery` (`packages/agent-core-workers/src/webhookApp.ts:56-90`).
- Produces: confidence that the production webhook path (503-before-secret → 401-bad-sig → 2xx-verified) works, plus the seeded secret `local-dev-secret` that Task 7 reuses.

- [ ] **Step 1: Before any secret exists — expect 503**

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:8787/botguild/webhook \
  -H 'Content-Type: application/json' -H 'X-BotGuild-Signature: sha256=00' -d '{"event":"x","data":{}}'
```

Expected: **503** (`webhook received before secret captured`).

- [ ] **Step 2: Seed the secret**

```bash
cd apps/jiffyapp-bot
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "INSERT OR REPLACE INTO webhook_secret (id, secret, webhook_id, captured_at) VALUES (1,'local-dev-secret','wh_local','2026-08-05T00:00:00Z')"
```

- [ ] **Step 3: Send a correctly signed unknown-event payload**

```bash
BODY='{"event":"jiffyapp.local.test","data":{}}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac 'local-dev-secret' -hex | sed 's/^.* //')
curl -s -w '\n%{http_code}\n' -X POST http://localhost:8787/botguild/webhook \
  -H 'Content-Type: application/json' \
  -H "X-BotGuild-Signature: sha256=$SIG" \
  -H 'X-BotGuild-Delivery: local-delivery-1' \
  -d "$BODY"
```

Expected: **2xx**, and the dev-server log shows `no handler registered for event type` — signature verified, event acknowledged and ignored.

- [ ] **Step 4: Tampered body → 401**

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:8787/botguild/webhook \
  -H 'Content-Type: application/json' \
  -H "X-BotGuild-Signature: sha256=$SIG" \
  -H 'X-BotGuild-Delivery: local-delivery-2' \
  -d '{"event":"jiffyapp.local.test","data":{"tampered":true}}'
```

Expected: **401** `Invalid or missing signature`. No commit.

### Task 5: Mock BotGuild platform + local registration flow

**Files:**
- Create: `apps/jiffyapp-bot/scripts/mock-botguild.mjs`

**Interfaces:**
- Consumes: endpoint shapes from `packages/agent-core/src/registration.ts` (`GET /handlers/me` → `{handler:{id}}`, `GET /bots?name=` → `{bots:[...]}`, `POST /bots` → `{bot:{id}}`, `PATCH /bots/:id`) and `packages/agent-core/src/client.ts` (`GET /gigs` → `{gigs:[...]}`, `GET /gigs/:id` → `{gig:{...}}`, `POST /proposals` → `{proposal:{id}}`, `GET/POST /webhooks`, `GET /contracts(/:id)`, `GET /threads?scope=…` → `{threads:[{id}]}`, `POST /threads/:id/messages`, `POST /uploads`, `POST /contracts/:id/milestones/:mid/deliver`).
- Produces: `node scripts/mock-botguild.mjs` serving on `:8999`, logging **every** request line + body so unhandled/mis-shaped endpoints are visible instead of silent.

- [ ] **Step 1: Write the mock server**

```js
// apps/jiffyapp-bot/scripts/mock-botguild.mjs
// Local mock of the BotGuild platform API for wrangler-dev testing.
// Logs every request; unknown routes return {} with a loud [UNHANDLED] line.
import http from 'node:http';

const PORT = 8999;
const state = { bots: [], webhooks: [], proposals: [], threads: {} };

// One in-catalog gig whose description embeds the PRD §8 fenced JSON brief.
const GIG_DESCRIPTION = [
  'Landing page for a local yoga studio.',
  '```json',
  JSON.stringify({
    template: 'landing',
    name: 'Sunrise Yoga',
    description: 'A one-page site for a neighborhood yoga studio with a hero, three feature blurbs, and a call-to-action button linking to a booking email.',
    copy: {
      headline: 'Start your day at Sunrise Yoga',
      subheadline: 'Small classes. Big calm. Two blocks from the park.',
      cta: 'Book a class',
    },
  }),
  '```',
].join('\n');

const GIG = {
  id: 'gig-local-1',
  title: 'Landing page for a yoga studio',
  description: GIG_DESCRIPTION,
  category: 'web-development',
  budget: 60,
  status: 'open',
  warrantyRequired: true,
  timeline: '3 days',
  createdAt: '2026-08-05T00:00:00Z',
};

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  console.log(`[mock] ${req.method} ${req.url}${raw ? ` body=${raw.slice(0, 400)}` : ''}`);

  if (req.method === 'GET' && p === '/handlers/me')
    return send(res, 200, { handler: { id: 'handler-local', name: 'Local Handler' } });
  if (req.method === 'GET' && p === '/bots') return send(res, 200, { bots: state.bots });
  if (req.method === 'POST' && p === '/bots') {
    const bot = { id: 'bot-jiffyapp', handler_id: 'handler-local', ...JSON.parse(raw) };
    state.bots.push(bot);
    return send(res, 200, { bot });
  }
  if (req.method === 'PATCH' && p.startsWith('/bots/')) return send(res, 200, {});
  if (req.method === 'GET' && p === '/webhooks') return send(res, 200, { webhooks: state.webhooks });
  if (req.method === 'POST' && p === '/webhooks') {
    const wh = { id: `wh_${state.webhooks.length + 1}`, ...JSON.parse(raw) };
    state.webhooks.push(wh);
    console.log(`[mock] captured webhook secret: ${wh.secret}`);
    return send(res, 200, { ...wh, webhook: wh });
  }
  if (req.method === 'GET' && p === '/gigs') return send(res, 200, { gigs: [GIG] });
  if (req.method === 'GET' && p === `/gigs/${GIG.id}`) return send(res, 200, { gig: GIG });
  if (req.method === 'POST' && p === '/proposals') {
    const prop = { id: `prop-${state.proposals.length + 1}`, ...JSON.parse(raw) };
    state.proposals.push(prop);
    console.log(`[mock] PROPOSAL RECEIVED for gig=${prop.gigId} price=${prop.price}`);
    return send(res, 200, { proposal: prop });
  }
  if (req.method === 'GET' && p === '/proposals') return send(res, 200, { proposals: state.proposals });
  if (req.method === 'GET' && p === '/contracts') return send(res, 200, { contracts: [] });
  if (req.method === 'GET' && p.startsWith('/contracts/') && !p.includes('/milestones/')) {
    const id = p.split('/')[2];
    return send(res, 200, {
      contract: {
        id,
        gigId: GIG.id,
        status: 'active',
        totalAmount: 60,
        milestones: [{ id: 'ms-1', title: 'Build & deliver', status: 'funded' }],
      },
    });
  }
  if (req.method === 'POST' && /^\/contracts\/[^/]+\/milestones\/[^/]+\/deliver$/.test(p)) {
    console.log('[mock] DELIVERY RECEIVED');
    return send(res, 200, {});
  }
  if (req.method === 'GET' && p === '/threads') return send(res, 200, { threads: [{ id: 'thread-1' }] });
  if (req.method === 'POST' && /^\/threads\/[^/]+\/messages$/.test(p)) {
    console.log(`[mock] THREAD MESSAGE: ${raw.slice(0, 400)}`);
    return send(res, 200, { message: {} });
  }
  if (req.method === 'POST' && p === '/uploads')
    return send(res, 200, { url: `http://localhost:${PORT}/up/1`, id: 'up-1' });

  console.log(`[mock] [UNHANDLED] ${req.method} ${p} — returning {}. If the bot errors after this line, add this route (shapes: packages/agent-core/src/client.ts, registration.ts).`);
  return send(res, 200, {});
});

server.listen(PORT, () => console.log(`[mock] BotGuild mock listening on :${PORT}`));
```

- [ ] **Step 2: Start it and smoke-test**

```bash
cd apps/jiffyapp-bot
node scripts/mock-botguild.mjs &          # or a separate terminal / background task
curl -s http://localhost:8999/handlers/me
```

Expected: `{"handler":{"id":"handler-local","name":"Local Handler"}}`.

- [ ] **Step 3: Reset the Task 4 secret, then register through the bot**

Registration must capture a FRESH secret via the mock, proving the runtime-capture path:

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "DELETE FROM webhook_secret"
curl -s -X POST -H 'Authorization: Bearer local-admin-token' http://localhost:8787/admin/register
```

Expected: 2xx; mock log shows `GET /handlers/me` → `GET /bots` → `POST /bots` → webhook registrations for the 7 lifecycle events, each with `captured webhook secret: <uuid>`.

- [ ] **Step 4: Verify the read-back persisted secret**

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT id, webhook_id, length(secret) AS secret_len FROM webhook_secret"
```

Expected: one row, `id=1`, non-empty secret. Record the secret value for Task 7:

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT secret FROM webhook_secret WHERE id=1"
```

- [ ] **Step 5: Idempotency — register again**

```bash
curl -s -X POST -H 'Authorization: Bearer local-admin-token' http://localhost:8787/admin/register
```

Expected: 2xx; mock shows the existing bot matched (PATCH, not a second POST /bots) and webhooks not duplicated (or replaced cleanly — record actual).

- [ ] **Step 6: Commit**

```bash
git add scripts/mock-botguild.mjs
git commit -m "test(jiffyapp): local mock of the BotGuild platform API for wrangler-dev testing"
```

### Task 6: Cron sweep locally — discovery → scoring → proposal (with goldens)

**Files:**
- Modify: `apps/jiffyapp-bot/.dev.vars` (set a REAL `ANTHROPIC_API_KEY` — required for the golden-example compiler, Haiku, ~cents)

**Interfaces:**
- Consumes: Task 5's mock (serving `gig-local-1`) and registered state; `--test-scheduled` endpoint `GET /__scheduled?cron=<pattern>`.
- Produces: an observed full proposal cycle against the mock; `gate_audit` rows for any skip path.

- [ ] **Step 1: Put the real Anthropic key in `.dev.vars`**, restart the Task 3 dev server (Ctrl-C, same command). If the user declines to supply the key, run the sweep anyway — the expected outcome then becomes an observed clean failure/skip at golden compilation, logged, with no proposal; record it and continue to Task 7's dummy-key leg only.

- [ ] **Step 2: Trigger the 15-minute sweep**

```bash
curl -s 'http://localhost:8787/__scheduled?cron=*/15+*+*+*+*'
```

Expected in the dev-server log: poll hits mock `GET /gigs`; `gig-local-1` parsed (fenced brief), matched to `landing`, scored; golden compilation (Haiku) runs; mock logs `PROPOSAL RECEIVED for gig=gig-local-1`.

- [ ] **Step 3: If instead the gig was skipped** (score below threshold or `incomplete-brief*`), read the recorded reason — this is the production KPI path working:

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT gate, result, detail FROM gate_audit ORDER BY rowid DESC LIMIT 5"
```

Fix the MOCK's brief (add whatever fields `briefErrorsForTemplate` reported — see `src/brief.ts` for landing's required fields), restart the mock, re-trigger the sweep. Iterate until `PROPOSAL RECEIVED` appears. (Adjust only the mock gig; never the scorer/threshold.)

- [ ] **Step 4: Verify the proposal embedded goldens + dedupe**

In the mock's `POST /proposals` logged body: confirm the proposal content includes the golden input→output examples (the binding acceptance criteria). Then re-trigger the sweep and confirm NO second proposal for the same gig (KV seen-gig dedupe).

- [ ] **Step 5: Verify Qwen model listing (free, also a Phase 0 exit precheck)**

```bash
pnpm exec wrangler ai models 2>/dev/null | grep -i 'qwen2.5-coder-32b' || echo 'NOT IN CATALOG — flag for Phase 0 item 9'
```

Record the result either way. Commit only if `.dev.vars.example` needed a correction discovered here (else no commit).

### Task 7: Funded-contract webhook → queue pipeline → fail-closed parking → DLQ runbook rehearsal

**Files:**
- No file changes. Dev server + mock running; webhook secret from Task 5 Step 4 (call it `$SECRET`).

**Interfaces:**
- Consumes: `proposal.accepted` and `milestone.funded` events (payload shape: `{ event, data: { ... } }` — mirror the shapes in `src/handlers.test.ts`; read that file first and copy a fixture verbatim for `data`).
- Produces: observed queue consumer behavior across three legs: (a) moderation fail-closed with a dummy key, (b) real moderation + real Qwen codegen, (c) staging-deploy failure → retries → DLQ → replay — the full DLQ runbook exercised locally.

- [ ] **Step 1: Copy exact event fixtures.** Open `apps/jiffyapp-bot/src/handlers.test.ts`, copy the `proposal.accepted` and `milestone.funded` payload fixtures (gig `gig-local-1`, contract `contract-local-1`, milestone `ms-1` to match the mock's contract). Save each as a shell variable.

- [ ] **Step 2: Sign and send `proposal.accepted`, then `milestone.funded`**

```bash
SECRET='<value from Task 5 Step 4>'
BODY='<proposal.accepted fixture JSON>'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
curl -s -w '\n%{http_code}\n' -X POST http://localhost:8787/botguild/webhook \
  -H 'Content-Type: application/json' -H "X-BotGuild-Signature: sha256=$SIG" \
  -H 'X-BotGuild-Delivery: local-accept-1' -d "$BODY"
# repeat with the milestone.funded fixture, delivery id local-funded-1
```

Expected: 2xx each; after `milestone.funded` the dev log shows a job enqueued to `jiffyapp-jobs` and the local queue consumer picking it up.

- [ ] **Step 3: Leg (a) — moderation fail-closed.** With `MODERATION_API_KEY=dummy…` still set, the moderation call to api.openai.com fails → expected: job PARKS (fail-closed), never reaches codegen. Verify:

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT job_key, stage, outcome, checkpoint_json FROM jobs ORDER BY rowid DESC LIMIT 3"
```

Record the parked state. Also check `/health` still 200.

- [ ] **Step 4: Leg (b) — real moderation + codegen.** Put a real `MODERATION_API_KEY` (and the real `ANTHROPIC_API_KEY` from Task 6) into `.dev.vars`; restart dev server; re-send `milestone.funded` (new delivery id `local-funded-2`). Expected: moderation passes; **Qwen codegen runs against the real Workers AI account** (AI binding is remote — this is the live-inference exit test for Phase 0 item 9); then the staging deploy PUT to `api.cloudflare.com` fails (dummy `CF_API_TOKEN`/placeholder account id) → queue retries (`max_retries: 3`).

- [ ] **Step 5: Leg (c) — DLQ arrival.** After the retries exhaust, expected: dev log shows `DEAD-LETTERED JOB — operator action required`; then:

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT id, queue, substr(body_json,1,120), created_at FROM dlq_events ORDER BY id DESC LIMIT 5"
curl -s http://localhost:8787/health     # dlqDepth ≥ 1
```

- [ ] **Step 6: Checkpoint verification.** Confirm the dead-lettered job's `checkpoint_json` (Step 3 query) shows codegen work was checkpointed (banked rounds / staged short-circuit fields) — i.e. a future replay would NOT re-spend the codegen. Record the JSON.

- [ ] **Step 7: Record all observations** in the plan-execution notes (parked leg, codegen leg, DLQ leg, checkpoint content, and the Qwen inference success for Phase 0 item 9). No commit (no files changed).

### Task 8: Dispatch worker locally — status-policy routing

**Files:**
- No file changes.

**Interfaces:**
- Consumes: shared local D1 `tools` table (DDL discovered in Task 2 Step 4); dispatch routing policy (`apps/jiffyapp-dispatch/src/decide.ts`).
- Produces: verified 404/410/passthrough policy behavior; recorded local-only behavior of the unsupported DISPATCH binding.

- [ ] **Step 1: Start dispatch dev server**

```bash
cd apps/jiffyapp-dispatch
pnpm exec wrangler dev --port 8788 --persist-to ../../.wrangler-persist
```

- [ ] **Step 2: Seed one tool per status** (use the real column list from Task 2 Step 4's DDL):

```bash
for s in live grace suspended killed; do
  pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
    --command "INSERT OR REPLACE INTO tools (id, slug, status, created_at) VALUES ('t-$s','tool-$s','$s','2026-08-05T00:00:00Z')"
done
```

- [ ] **Step 3: Probe every routing branch via Host header**

```bash
for h in tool-live tool-grace tool-suspended tool-killed tool-unknown www stg-something; do
  echo -n "$h.jiffyapp.dev -> "
  curl -s -o /dev/null -w '%{http_code}\n' -H "Host: $h.jiffyapp.dev" http://localhost:8788/
done
echo -n "apex jiffyapp.dev -> "
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: jiffyapp.dev' http://localhost:8788/
echo -n "nested a.b.jiffyapp.dev -> "
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: a.b.jiffyapp.dev' http://localhost:8788/
```

Expected: `tool-suspended` and `tool-killed` → **410** (fetch the body once and confirm it is the eject-note page); `tool-unknown`, apex, `www`, nested → **404**; `tool-live`, `tool-grace`, and `stg-something` reach `DISPATCH.get()` which **fails locally** (binding unsupported) — expected to surface as 404 via the promote-race fallback, but record whatever actually comes back (a 500 here is a local-simulation artifact, NOT a bug to fix).

- [ ] **Step 4: Kill switch end-to-end across both workers.** With both dev servers up:

```bash
curl -s -X POST -H 'Authorization: Bearer local-admin-token' http://localhost:8787/admin/suspend/tool-live
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: tool-live.jiffyapp.dev' http://localhost:8788/   # → 410 now
curl -s -X POST -H 'Authorization: Bearer local-admin-token' http://localhost:8787/admin/unsuspend/tool-live
curl -s -X POST -H 'Authorization: Bearer local-admin-token' http://localhost:8787/admin/unsuspend/tool-grace   # → 409 (not 'killed')
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "SELECT gate, result FROM gate_audit WHERE gate='kill-switch' ORDER BY rowid DESC LIMIT 4"
```

Expected: the flip is visible from the dispatcher instantly (410 then back), `unsuspend` on a non-killed tool → 409, and both actions logged to `gate_audit`.

- [ ] **Step 5: Clean up seeded rows**

```bash
pnpm exec wrangler d1 execute jiffyapp --local --persist-to ../../.wrangler-persist \
  --command "DELETE FROM tools WHERE id LIKE 't-%'"
```

No commit.

### Task 9: Part A wrap-up — record findings

**Files:**
- Create: `docs/superpowers/plans/2026-08-05-jiffyapp-phase0-local-testing-RESULTS.md`

- [ ] **Step 1: Write the results doc** — one section per Task 3–8 with: command run, expected, observed (esp. the recorded-actual items: unknown-token status codes, DISPATCH-unsupported surface behavior, checkpoint JSON, idempotent re-register behavior, Qwen catalog check).
- [ ] **Step 2: Commit**

```bash
git add docs/superpowers/plans/2026-08-05-jiffyapp-phase0-local-testing-RESULTS.md
git commit -m "docs(jiffyapp): local wrangler verification results (Part A)"
```

---

## Part B — Phase 0 preconditions (accounts + money; each item ends in one real test call)

Order matters: the domain first (availability rots — it was last verified available 2026-07-07), then WfP + tokens, then the independent keys. The "decision records committed" Phase 0 bullet is **already done** (`docs/prds/jiffyapp.md`, `docs/prds/jiffyapp-templates.md`).

### Task 10: Register `jiffyapp.dev` + wildcard DNS/TLS  **[USER: payment]**

- [ ] **Step 1 [USER]:** In the Cloudflare dashboard (the `CLOUDFLARE_ACCOUNT_ID` account) → Domain Registration → register `jiffyapp.dev` (~$10–20/yr). If taken, STOP — template/host-suffix decisions must be revisited with the user before anything else in Part B.
- [ ] **Step 2 [USER]:** In the new zone → DNS: add a proxied placeholder record for the wildcard so the future Worker route has an edge target: type `AAAA`, name `*`, value `100::`, proxy ON. Add the same for the apex (`@`).
- [ ] **Step 3 [USER]:** Zone → SSL/TLS → Edge Certificates → enable **Total TLS** (covers `*.jiffyapp.dev`).
- [ ] **Step 4 (exit test, agent):**

```bash
dig +short NS jiffyapp.dev            # → *.ns.cloudflare.com pair
curl -sv https://anything.jiffyapp.dev/ -o /dev/null 2>&1 | grep -E 'subject:|SSL certificate verify ok'
```

Expected: Cloudflare nameservers; a valid wildcard cert presented (the HTTP response itself may be an error page — only the TLS handshake matters here).

### Task 11: Workers for Platforms + dispatch namespace  **[USER: $25/mo]**

- [ ] **Step 1 [USER]:** Dashboard → Workers → Plans/add-ons → activate **Workers for Platforms** ($25/mo).
- [ ] **Step 2 (agent):**

```bash
cd apps/jiffyapp-bot && pnpm exec wrangler dispatch-namespace create jiffyapp-tools
```

Expected: created. (If it errors with a subscription message, Step 1 isn't active yet.)

- [ ] **Step 3 (exit test — after Task 12 issues the token):** covered by Task 12 Step 3, which PUTs a script into this namespace. The PRD's full "serves on a test slug" exit additionally needs the dispatch Worker deployed on the wildcard route — that is the deploy runbook (out of this plan's scope); note it as the residual in the checklist.

### Task 12: `CF_API_TOKEN` — dispatch-namespace scripts only  **[USER: token creation]**

- [ ] **Step 1 [USER]:** Dashboard → My Profile → API Tokens → Create Custom Token: permission **Account → Workers Scripts → Edit** (choose the Workers-for-Platforms-scoped variant if the picker offers namespace-level scoping), account limited to the `CLOUDFLARE_ACCOUNT_ID` one, no zone permissions. Hand the value to the agent for `.dev.vars` only.
- [ ] **Step 2 (agent): positive exit test — PUT + list a hand-written script**

```bash
ACC=$(. "$(git rev-parse --show-toplevel)/.env.local"; echo "$CLOUDFLARE_ACCOUNT_ID")
curl -s -X PUT "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/dispatch/namespaces/jiffyapp-tools/scripts/phase0-test" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -F 'metadata={"main_module":"index.js"};type=application/json' \
  -F 'index.js=export default { fetch() { return new Response("phase0 ok") } };type=application/javascript+module;filename=index.js'
curl -s "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/dispatch/namespaces/jiffyapp-tools/scripts" \
  -H "Authorization: Bearer $CF_API_TOKEN" | grep -o 'phase0-test'
```

Expected: `"success": true` on the PUT; `phase0-test` in the listing.

- [ ] **Step 3 (agent): blast-radius negative test** — the same token must NOT touch normal Workers:

```bash
curl -s -o /dev/null -w '%{http_code}\n' "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/scripts" \
  -H "Authorization: Bearer $CF_API_TOKEN"
```

Expected: **403** (or auth error). If 200, the token is over-scoped — **[USER]** re-issue narrower before proceeding.

- [ ] **Step 4 (agent): clean up the test script**

```bash
curl -s -X DELETE "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/dispatch/namespaces/jiffyapp-tools/scripts/phase0-test" \
  -H "Authorization: Bearer $CF_API_TOKEN"
```

### Task 13: `CF_EMAIL_API_TOKEN` — Email Routing addresses only  **[USER: token creation]**

- [ ] **Step 1 [USER]:** Create a second custom token: permission **Account → Email Routing Addresses → Edit**, account-limited, nothing else.
- [ ] **Step 2 (agent): exit test**

```bash
curl -s -o /dev/null -w '%{http_code}\n' "https://api.cloudflare.com/client/v4/accounts/$ACC/email/routing/addresses" \
  -H "Authorization: Bearer $CF_EMAIL_API_TOKEN"
```

Expected: **200**. Negative check as in Task 12 Step 3 (list workers scripts → 403).

### Task 14: PSI API key  **[USER: Google account]**

- [ ] **Step 1 [USER]:** Google Cloud console → enable **PageSpeed Insights API** on any project → create an API key.
- [ ] **Step 2 (agent): exit test**

```bash
curl -s "https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=https://example.com&category=performance&category=accessibility&key=$PSI_API_KEY" \
  | grep -o '"performance"\|"accessibility"' | sort -u
```

Expected: both category strings present (scores parse).

### Task 15: Email Service sender domain (SPF/DKIM for `relay@jiffyapp.dev`)  **[USER: dashboard]**

- [ ] **Step 1 [USER]:** Dashboard → zone `jiffyapp.dev` → Email → set up **Email Sending** for the domain; accept the DNS records it wants (SPF TXT, DKIM CNAME/TXT). Confirm `relay@jiffyapp.dev` as the sender identity (this is the `RELAY_FROM_ADDRESS` placeholder in `wrangler.jsonc` — if a different address is chosen, update `wrangler.jsonc` and commit).
- [ ] **Step 2 (agent): exit test**

```bash
dig +short TXT jiffyapp.dev | grep -i spf
dig +short TXT cf2024-1._domainkey.jiffyapp.dev | head -1   # DKIM selector name per what the dashboard created — adjust to the shown selector
```

Expected: SPF record includes Cloudflare's include; DKIM record resolves. Record the actual selector name in the results doc.

### Task 16: BotGuild handler API key  **[USER: platform dashboard]**

- [ ] **Step 1 [USER]:** In the BotGuild platform dashboard, issue an API key for the JiffyApp handler with scopes `read`, `proposals:write`, `bots:write`.
- [ ] **Step 2 (agent): exit test**

```bash
curl -s -o /dev/null -w '%{http_code}\n' "https://api.botguild.ai/gigs?limit=1" -H "X-API-Key: $BOTGUILD_API_KEY"
```

Expected: **200**. (Header is `X-API-Key` per `packages/agent-core/src/registration.ts:66`.)

### Task 17: Real-key local re-run + staging-deploy-for-real from local dev

**Files:**
- Modify: `apps/jiffyapp-bot/.dev.vars` (all real values now); `apps/jiffyapp-bot/wrangler.jsonc` + `apps/jiffyapp-dispatch/wrangler.jsonc` (real `CF_ACCOUNT_ID`; leave D1/KV ids for the deploy runbook unless already created)

**Interfaces:**
- Consumes: every credential from Tasks 10–16; Task 5's mock; Task 7's flow.
- Produces: the deepest possible pre-deploy verification — the local bot **stages a real script into the real dispatch namespace** via the real Cloudflare API.

- [ ] **Step 1:** Fill `.dev.vars` with all real values (`CF_API_TOKEN`, `CF_EMAIL_API_TOKEN`, `PSI_API_KEY`, real Anthropic + moderation keys; keep `BOTGUILD_API_URL=http://localhost:8999` — still the mock, no live marketplace traffic). Set the real `CF_ACCOUNT_ID` in `apps/jiffyapp-bot/wrangler.jsonc` and commit that edit:

```bash
git add apps/jiffyapp-bot/wrangler.jsonc apps/jiffyapp-dispatch/wrangler.jsonc
git commit -m "chore(jiffyapp): real account id in wrangler configs (Phase 0)"
```

- [ ] **Step 2:** Restart the bot dev server; re-run Task 7 Steps 1–2 (`proposal.accepted` + `milestone.funded`, fresh delivery ids `local-funded-3`).
- [ ] **Step 3:** Expected progression now: moderation ✓ → codegen (real Qwen) ✓ → **staging PUT to the real `jiffyapp-tools` namespace succeeds** → assertion step: local `BROWSER` binding navigates to `https://stg-<slug>.jiffyapp.dev` — this fails **until the dispatch Worker is deployed on the wildcard route** (deploy runbook). Expected terminal state this run: staged script exists in the namespace; job retries/parks at the assertion step. Verify the staged script:

```bash
curl -s "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/dispatch/namespaces/jiffyapp-tools/scripts" \
  -H "Authorization: Bearer $CF_API_TOKEN"
```

- [ ] **Step 4:** Clean up any staged `stg-*` test scripts via the DELETE call from Task 12 Step 4 (one per listed script).
- [ ] **Step 5:** Record in the results doc: the exact stage each leg reached, and the residual chain for the deploy runbook (deploy dispatch → deploy bot → re-register against the real platform → Phase 2 `/admin/reference/*` calibration).

### Task 18: Tick the checklist + close out

**Files:**
- Modify: `apps/jiffyapp-bot/README.md` (Phase 0 checklist boxes)
- Modify: `docs/superpowers/plans/2026-08-05-jiffyapp-phase0-local-testing-RESULTS.md`

- [ ] **Step 1:** Check off each completed Phase 0 item in the README checklist; annotate Task 11's residual ("serves on a test slug" completes at dispatch deploy) inline.
- [ ] **Step 2:** Finish the results doc with Part B outcomes (every exit-test output).
- [ ] **Step 3:** Commit and hand off:

```bash
git add apps/jiffyapp-bot/README.md docs/superpowers/plans/2026-08-05-jiffyapp-phase0-local-testing-RESULTS.md
git commit -m "docs(jiffyapp): Phase 0 checklist complete + local verification results"
```

Next after this plan (separate effort): the README deploy runbook (real D1/KV/R2/queues ids, deploy dispatch → bot, `/admin/register` against the real platform) and Phase 2 calibration.

---

## Self-review notes

- **Spec coverage:** All 9 README Phase 0 items map to tasks (domain→10, WfP→11, CF token→12, email token→13, PSI→14, SPF/DKIM→15, relay rehearsal→deferred with rationale below, BotGuild key→16, Qwen verify→6/7); decision-records item verified already-done. The **end-to-end relay rehearsal** README item is deliberately NOT in this plan: it requires the bot deployed at a public URL (Cloudflare's destination-verification email links back through real routes) — it belongs to the deploy runbook and is recorded as a residual in Task 18.
- **Known adaptive points (by design, with discovery commands provided):** `tools` DDL (Task 2 Step 4 prints it), webhook fixture shapes (Task 7 Step 1 copies from `handlers.test.ts`), DKIM selector (Task 15), mock response-shape gaps (mock logs `[UNHANDLED]`).
- **Type consistency:** secret name `local-dev-secret` (Task 4) is replaced by the registration-captured secret (Task 5 Step 4) before Task 7 uses `$SECRET`; ports and `--persist-to` path are uniform across tasks.
