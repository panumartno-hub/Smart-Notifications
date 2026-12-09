// นัดงาน push server: one Durable Object per subscribed device.
// deploy trigger: 2026-12-09
// It wakes itself (alarm) at the next reminder time and sends an empty Web Push;
// the app's service worker then fetches the reminder text from /due.
const SUBJECT = 'https://panumartno-hub.github.io/Smart-Notifications/';
const MAX_REM = 400;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json', ...cors } });
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = new TextEncoder();
async function hash(s) { return b64u(await crypto.subtle.digest('SHA-256', enc.encode(s))).slice(0, 40); }
function okEndpoint(u) { try { const x = new URL(u); return x.protocol === 'https:'; } catch { return false; } }

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);
    const keys = env.DEVICE.get(env.DEVICE.idFromName('__vapid__'));
    if (url.pathname === '/vapid') {
      const r = await keys.fetch('https://do/vapid-public');
      return json(await r.json());
    }
    if (req.method !== 'POST') return json({ ok: true, service: 'nadngan-push' });
    let body;
    try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
    const endpoint = body?.subscription?.endpoint || body?.endpoint;
    if (!endpoint || !okEndpoint(endpoint)) return json({ error: 'no endpoint' }, 400);
    const dev = env.DEVICE.get(env.DEVICE.idFromName(await hash(endpoint)));
    if (['/sync', '/due', '/test', '/unsubscribe'].includes(url.pathname)) {
      const r = await dev.fetch('https://do' + url.pathname, { method: 'POST', body: JSON.stringify(body) });
      return json(await r.json(), r.status);
    }
    return json({ error: 'not found' }, 404);
  },
};

export class Device {
  constructor(state, env) { this.state = state; this.env = env; this.st = state.storage; }

  async fetch(req) {
    const p = new URL(req.url).pathname;
    if (p === '/vapid-public') return Response.json({ key: (await this.vapid()).pub });
    if (p === '/vapid-private') return Response.json(await this.vapid());
    const body = await req.json();
    if (p === '/sync') {
      const sub = body.subscription;
      if (!sub?.endpoint) return Response.json({ error: 'no subscription' }, { status: 400 });
      const now = Date.now();
      const rem = (Array.isArray(body.reminders) ? body.reminders : [])
        .filter(r => r && Number.isFinite(r.at) && r.at > now - 60000)
        .map(r => ({ at: r.at, title: String(r.title || '').slice(0, 120), body: String(r.body || '').slice(0, 240), tag: String(r.tag || '').slice(0, 80) }))
        .sort((a, b) => a.at - b.at).slice(0, MAX_REM);
      await this.st.put('sub', sub);
      await this.st.put('rem', rem);
      await this.schedule(rem);
      return Response.json({ ok: true, count: rem.length, next: rem[0]?.at || null });
    }
    if (p === '/due') {
      const due = (await this.st.get('due')) || [];
      await this.st.put('due', []);
      return Response.json({ due });
    }
    if (p === '/test') {
      if (body.subscription?.endpoint) await this.st.put('sub', body.subscription);
      await this.queue([{ at: Date.now(), title: 'ทดสอบการแจ้งเตือน', body: 'ถ้าเห็นข้อความนี้ แอปนัดงานเตือนได้แม้ปิดแอปแล้ว', tag: 'test' }]);
      const r = await this.push();
      return Response.json({ ok: r.ok, status: r.status });
    }
    if (p === '/unsubscribe') { await this.st.deleteAll(); return Response.json({ ok: true }); }
    return Response.json({ error: 'not found' }, { status: 404 });
  }

  async schedule(rem) {
    if (rem.length) await this.st.setAlarm(Math.max(rem[0].at, Date.now() + 1000));
    else await this.st.deleteAlarm();
  }

  async queue(items) {
    const due = (await this.st.get('due')) || [];
    await this.st.put('due', [...due, ...items].slice(-50));
  }

  async alarm() {
    const now = Date.now() + 5000;
    const rem = (await this.st.get('rem')) || [];
    const due = rem.filter(r => r.at <= now);
    const rest = rem.filter(r => r.at > now);
    await this.st.put('rem', rest);
    if (due.length) {
      // drop reminders that are far too late (e.g. after an outage) instead of spamming
      const fresh = due.filter(r => now - r.at < 30 * 60000);
      if (fresh.length) {
        await this.queue(fresh);
        const r = await this.push();
        if (r.status === 404 || r.status === 410) { await this.st.deleteAll(); return; }
      }
    }
    await this.schedule(rest);
  }

  async push() {
    const sub = await this.st.get('sub');
    if (!sub?.endpoint) return { ok: false, status: 0 };
    const keys = await (await this.env.DEVICE.get(this.env.DEVICE.idFromName('__vapid__')).fetch('https://do/vapid-private')).json();
    const jwt = await vapidJwt(new URL(sub.endpoint).origin, keys);
    try {
      const r = await fetch(sub.endpoint, {
        method: 'POST',
        headers: { TTL: '3600', Urgency: 'high', Authorization: `vapid t=${jwt}, k=${keys.pub}`, 'Content-Length': '0' },
      });
      if (!r.ok) console.log('push failed', r.status, await r.text());
      return { ok: r.ok, status: r.status };
    } catch (e) {
      console.log('push error', String(e));
      return { ok: false, status: 0 };
    }
  }

  async vapid() {
    let k = await this.st.get('vapid');
    if (!k) {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      k = { pub: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
      await this.st.put('vapid', k);
    }
    return k;
  }
}

async function vapidJwt(aud, keys) {
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })));
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  return head + '.' + body + '.' + b64u(sig);
}
