// In-memory stand-in for the parts of Supabase that Anchor uses, SYNTHETIC data only:
//   auth (email code → session), GET anchor_records / anchor_data, POST rpc/anchor_push.
// anchor_push here follows supabase/migrations/*_anchor_p1_records.sql
// (tests/db/run.sh checks the SQL itself on a local Postgres).
const OWNER = { id: '00000000-0000-0000-0000-00000000000a', email: 'owner@example.test', aud: 'authenticated', role: 'authenticated' };
const TOKEN = 'test-access-token';

function createFakeSupabase({ legacyRow = null } = {}) {
  const records = new Map();          // key -> {key, fields, kept, updated_at}
  const log = [];
  let clock = 0;
  const serverNow = () => new Date(Date.now() + (clock++)).toISOString();   // strictly increasing
  const state = { offline: false, records, log, legacyRow };

  const C = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  // Like Postgres jsonb: object keys come back reordered (shorter first, then bytewise).
  const jsonb = v => Array.isArray(v) ? v.map(jsonb) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).filter(k => v[k] !== undefined).sort((a, b) => a.length - b.length || C(a, b)).map(k => [k, jsonb(v[k])])) : v;
  function push(batch) {
    if (!Array.isArray(batch)) return { status: 400, body: { code: '22023', message: 'records must be an array' } };
    const maxT = new Date(Date.now() + 10 * 60000).toISOString();
    const out = [];
    for (const rec of batch) {
      const k = rec.key;
      if (!(k === 'config' || /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(k))) return { status: 400, body: { code: '22023', message: 'bad record key' } };
      const row = records.get(k) || { key: k, fields: {}, kept: [], updated_at: serverNow() };
      const before = JSON.stringify([row.fields, row.kept]);
      for (const [f, raw] of Object.entries(rec.fields || {})) {
        if (!raw || !('v' in raw) || typeof raw.t !== 'string' || typeof raw.d !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(raw.t))
          return { status: 400, body: { code: '22023', message: 'bad field' } };
        const iv = { v: jsonb(raw.v), t: raw.t > maxT ? maxT : raw.t, d: raw.d };
        const cv = row.fields[f];
        if (!cv) { row.fields[f] = iv; continue; }
        if (JSON.stringify(cv) === JSON.stringify(iv)) continue;
        const incWins = C(iv.t, cv.t) > 0 || (iv.t === cv.t && C(iv.d, cv.d) > 0);
        const winner = incWins ? iv : cv, loser = incWins ? cv : iv;
        const lv = loser.v;
        const concurrent = cv.d !== iv.d && (raw.b ?? null) !== cv.t;
        const keepable = (typeof lv === 'string' && lv !== '') || (lv !== null && typeof lv === 'object' && !Array.isArray(lv));
        if (concurrent && keepable) {
          if (JSON.stringify(lv) !== JSON.stringify(winner.v) && !row.kept.some(x => x.f === f && JSON.stringify(x.v) === JSON.stringify(lv)))
            row.kept.push({ f, v: lv, t: loser.t, d: loser.d, at: serverNow() });
        }
        row.fields[f] = winner;
      }
      if (!records.has(k) || JSON.stringify([row.fields, row.kept]) !== before) row.updated_at = serverNow();
      records.set(k, row);
      out.push(JSON.parse(JSON.stringify(row)));
    }
    return { status: 200, body: out };
  }

  function select(url) {
    const q = url.searchParams;
    let rows = [...records.values()];
    for (const [col, val] of q.entries()) {
      if (['select', 'order', 'offset', 'limit', 'updated_at'].includes(col)) continue;
      if (col !== 'key' || !val.startsWith('eq.')) throw new Error('fake: unsupported filter ' + col + '=' + val);
      rows = rows.filter(r => r.key === val.slice(3));
    }
    const gt = q.get('updated_at');
    if (gt && gt.startsWith('gt.')) rows = rows.filter(r => r.updated_at > new Date(gt.slice(3)).toISOString());
    rows.sort((a, b) => C(a.updated_at, b.updated_at) || C(a.key, b.key));
    const off = +(q.get('offset') || 0), lim = q.get('limit') ? +q.get('limit') : 1000;
    return JSON.parse(JSON.stringify(rows.slice(off, off + lim)));
  }

  const session = () => ({ access_token: TOKEN, token_type: 'bearer', expires_in: 3600 * 24 * 365,
    expires_at: Math.floor(Date.now() / 1000) + 3600 * 24 * 365, refresh_token: 'test-refresh', user: OWNER });

  // Returns {status, body, headers} or null (not ours).
  function handle(method, urlStr, bodyText, headers) {
    const url = new URL(urlStr);
    const p = url.pathname;
    const authed = (headers['authorization'] || '') === `Bearer ${TOKEN}`;
    log.push({ method, path: p, authed });
    if (p.startsWith('/auth/v1/')) {
      if (p === '/auth/v1/otp') return { status: 200, body: {} };
      if (p === '/auth/v1/verify') {
        const b = JSON.parse(bodyText || '{}');
        return b.token === '123456' ? { status: 200, body: session() } : { status: 403, body: { code: 'otp_expired', msg: 'Token has expired or is invalid' } };
      }
      if (p === '/auth/v1/token') return { status: 200, body: session() };
      if (p === '/auth/v1/user') return authed ? { status: 200, body: OWNER } : { status: 401, body: { msg: 'no' } };
      if (p === '/auth/v1/logout') return { status: 204, body: null };
      return { status: 404, body: { msg: 'not in fake' } };
    }
    if (p === '/rest/v1/rpc/anchor_push') {
      if (!authed) return { status: 401, body: { code: '42501', message: 'permission denied for function anchor_push' } };
      return push(JSON.parse(bodyText || '{}').p_records);
    }
    if (p === '/rest/v1/anchor_records' && method === 'GET') {
      if (!authed) return { status: 401, body: { code: '42501', message: 'permission denied for table anchor_records' } };
      return { status: 200, body: select(url) };
    }
    if (p === '/rest/v1/anchor_data' && method === 'GET') {
      if (!authed) return { status: 401, body: { code: '42501', message: 'permission denied' } };
      return { status: 200, body: state.legacyRow ? [JSON.parse(JSON.stringify(state.legacyRow))] : [] };
    }
    if (p.startsWith('/rest/v1/')) return { status: 403, body: { code: '42501', message: 'not allowed in fake' } };
    return null;
  }
  return Object.assign(state, { handle, push });
}

module.exports = { createFakeSupabase, OWNER, TOKEN };
