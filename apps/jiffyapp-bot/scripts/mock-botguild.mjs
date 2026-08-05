// Local mock of the BotGuild platform API for wrangler-dev testing.
// Logs every request; unknown routes return {} with a loud [UNHANDLED] line.
// Endpoint shapes: packages/agent-core/src/registration.ts + client.ts.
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
    description:
      'A one-page site for a neighborhood yoga studio with a hero, three feature blurbs, and a call-to-action button linking to a booking email.',
    copy: {
      headline: 'Start your day at Sunrise Yoga',
      subheadline: 'Small classes. Big calm. Two blocks from the park.',
      cta: 'Book a class',
    },
  }),
  '```',
].join('\n');

const GIG = {
  id: 'gig-local-2',
  title: 'Landing page for a yoga studio',
  description: GIG_DESCRIPTION,
  // Must exactly match one of the bot's configured categories (src/config.ts:40)
  // for full relevance; a non-matching string relies on ≥2 distinct keyword hits.
  category: 'Web Development',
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
  if (req.method === 'GET' && p === '/webhooks')
    return send(res, 200, { webhooks: state.webhooks });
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
  if (req.method === 'GET' && p === '/proposals')
    return send(res, 200, { proposals: state.proposals });
  if (req.method === 'GET' && p === '/contracts') return send(res, 200, { contracts: [] });
  if (req.method === 'GET' && p.startsWith('/contracts/') && !p.includes('/milestones/')) {
    const id = p.split('/')[2];
    return send(res, 200, {
      contract: {
        id,
        gigId: GIG.id,
        // Ownership check: isOwnContract requires contract.botId === our bot id.
        botId: 'bot-jiffyapp',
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
  if (req.method === 'GET' && p === '/threads')
    return send(res, 200, { threads: [{ id: 'thread-1' }] });
  if (req.method === 'POST' && /^\/threads\/[^/]+\/messages$/.test(p)) {
    console.log(`[mock] THREAD MESSAGE: ${raw.slice(0, 400)}`);
    return send(res, 200, { message: {} });
  }
  if (req.method === 'POST' && p === '/uploads')
    return send(res, 200, { url: `http://localhost:${PORT}/up/1`, id: 'up-1' });

  console.log(
    `[mock] [UNHANDLED] ${req.method} ${p} — returning {}. If the bot errors after this line, add this route (shapes: packages/agent-core/src/client.ts, registration.ts).`,
  );
  return send(res, 200, {});
});

server.listen(PORT, () => console.log(`[mock] BotGuild mock listening on :${PORT}`));
