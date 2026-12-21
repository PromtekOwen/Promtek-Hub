// The customer portal's addresses, all under /c/: the page itself at /c/<link>, what it reads and sends
// beside it, and its own script and styles under /c/_/. Nothing here signs in: Cloudflare Access lets /c/
// through (SETUP.md, Part 25), and the link is checked on every request.
import * as P from './portal.js';

const SECURE = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...SECURE } });
const STATIC = { 'portal.js': ['/portal.js', 'text/javascript'], 'portal.css': ['/portal.css', 'text/css'], 'logo.png': ['/logo-white.png', 'image/png'], 'icon.png': ['/favicon-32.png', 'image/png'] };

function page(body, title = 'Promtek customer portal', status = 200) {
  return new Response(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${title}</title><link rel="icon" href="/c/_/icon.png"><link rel="stylesheet" href="/c/_/portal.css"></head>
<body>${body}</body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, ...SECURE } });
}
const notFound = () => page(`<header class="pt-top"><img src="/c/_/logo.png" alt="Promtek" class="pt-logo"><span class="pt-brand">Customer portal</span></header>
<main class="pt-main"><section class="pt-card pt-gone"><h1>This link isn't working</h1><p>It may have been replaced with a new one. Ask your Promtek contact for the current link.</p></section></main>`, 'Promtek customer portal', 404);

// Sent from the portal's own page, not another site.
function fromElsewhere(request, url) {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = request.headers.get('origin');
  return Boolean(origin && origin !== url.origin);
}

export async function handle(request, env, ctx, url) {
  const [, , token = '', ...rest] = url.pathname.split('/');
  const sub = rest.join('/');
  const method = request.method;
  if (token === '_') {
    const s = STATIC[sub];
    if (!s || method !== 'GET') return new Response('Not found', { status: 404, headers: SECURE });
    const res = await env.ASSETS.fetch(new Request(new URL(s[0], url.origin)));
    return new Response(res.body, { status: res.status, headers: { 'content-type': s[1], 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' } });
  }
  const portal = await P.byToken(env, token).catch(() => null);
  if (!portal) return sub ? json({ error: 'This link isn\'t working. Ask your Promtek contact for the current link.' }, 404) : notFound();
  try {
    if (!sub && method === 'GET') {
      return page(`<div id="portal" data-base="/c/${token}"><header class="pt-top"><img src="/c/_/logo.png" alt="Promtek" class="pt-logo"><span class="pt-brand">Customer portal</span></header>
<main class="pt-main"><p class="pt-loading">Loading…</p></main></div><script src="/c/_/portal.js" defer></script>`);
    }
    if (sub === 'data' && method === 'GET') {
      const data = await P.dashboard(env, portal);
      ctx.waitUntil(P.viewed(env, portal, request).catch((err) => console.warn('Portal view:', err.message)));
      return json(data);
    }
    const doc = /^doc\/(\d+)(?:\/(\d))?$/.exec(sub);
    if (doc && method === 'GET') return await P.document(env, portal, request, doc[1], doc[2] || 0);
    const file = /^file\/(\d+)$/.exec(sub);
    if (file && method === 'GET') return await P.jiraFile(env, portal, request, file[1]);
    if (method === 'POST') {
      if (fromElsewhere(request, url)) return json({ error: 'That didn\'t come from this page.' }, 403);
      if (sub === 'psc') return json(await P.raisePsc(env, portal, request, await request.formData()));
      if (sub === 'quote') return json(await P.requestQuote(env, portal, request, await request.json().catch(() => ({}))));
    }
    return json({ error: 'Not found.' }, 404);
  } catch (err) {
    const status = err.status && err.status < 600 ? err.status : 500;
    if (status >= 500) console.warn('Portal:', err.message);
    // Jira's own wording stays out of the customer's sight.
    const raw = /^Jira \d/.test(err.message || '') || (status >= 500 && !err.status);
    return json({ error: raw ? 'That couldn\'t be done just now. Try again shortly, or contact us directly.' : err.message }, raw && status < 500 ? 502 : status);
  }
}
