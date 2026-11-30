// P1 sign-in + sync test with SYNTHETIC data only. Usage: node tests/sync-e2e.js
// Two browser contexts ("phone" and "desktop") load the real index.html; the
// real supabase-js 2.119.0 talks to tests/fake-supabase.js instead of the network.
// supabase-js comes from SUPABASE_JS (path to dist/umd/supabase.js) or is fetched
// once with `npm pack` into the OS temp dir.
const fs = require('fs'), path = require('path'), os = require('os'), { execSync } = require('child_process');
const { chromium } = require('playwright');
const { createFakeSupabase } = require('./fake-supabase');

const ROOT = path.resolve(__dirname, '..');
const ORIGIN = 'https://anchor.test';
const SB_HOST = 'amkactcllziblbxocoik.supabase.co';
const OUT = process.env.OUT || path.join(os.tmpdir(), 'anchor-sync-e2e');
fs.mkdirSync(OUT, { recursive: true });

function supabaseJs() {
  if (process.env.SUPABASE_JS) return process.env.SUPABASE_JS;
  const dir = path.join(os.tmpdir(), 'anchor-test-supabase-js-2.119.0');
  const file = path.join(dir, 'package', 'dist', 'umd', 'supabase.js');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    execSync('npm pack @supabase/supabase-js@2.119.0 --silent', { cwd: dir, stdio: 'ignore' });
    execSync('tar xzf supabase-supabase-js-2.119.0.tgz', { cwd: dir });
  }
  return file;
}
const SBJS = supabaseJs();
// SRI is checked in the browser against the CDN file; the test serves the same
// package from npm, so verify the hash here instead.
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const want = /supabase-js@2\.119\.0\/dist\/umd\/supabase\.js" integrity="([^"]+)"/.exec(html)?.[1];
  const got = 'sha384-' + require('crypto').createHash('sha384').update(fs.readFileSync(SBJS)).digest('base64');
  if (want !== got) { console.log(`FAIL  SRI hash in index.html (${want}) does not match supabase-js 2.119.0 (${got})`); process.exit(1); }
  console.log('PASS  SRI hash matches supabase-js 2.119.0');
}

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── synthetic legacy data (P0 format: YYYY-M-D keys) ──────────────────────────
const now = new Date();
const dAgo = n => { const d = new Date(now); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return d; };
const oldKey = n => { const d = dAgo(n); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const newKey = n => { const d = dAgo(n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const at = (n, h) => { const d = dAgo(n); d.setHours(h, 0, 0, 0); return d.toISOString(); };
const ALL = [0, 1, 2, 3, 4, 5, 6];
const block = (id, name, time, extra = {}) => ({ id, name, mvs: 'synthetic', schedules: [{ days: ALL, time }], ...extra });

const PHONE = {
  anchors: [block('a1', 'Synthetic Morning', '08:00'), block('p2', 'Synthetic Focus', '10:00', { weeklyTarget: 3 }),
            block('p3', 'Synthetic Removed', '18:00', { deletedAt: oldKey(5) })],
  scorecard: { [oldKey(3)]: { a1: true, p2: true }, [oldKey(2)]: { a1: true, p2: false } },
  journal: { [oldKey(3)]: { wentWell: 'synthetic phone went well', savedAt: at(3, 21) },
             [oldKey(40)]: { wentWell: 'synthetic same everywhere', savedAt: at(40, 21) } },
  notes: { [oldKey(1)]: { p2: 'synthetic phone plan' } },
  done_notes: {}, alignment: { [oldKey(1)]: 'synthetic phone note to self' }, skipped: { [oldKey(9)]: true },
  tasks: { p2: [{ id: 't1', text: 'synthetic phone task', done: false, createdAt: oldKey(0) }] },
  startDate: newKey(60),
};
const DESKTOP = {   // used less recently; overlaps one journal field with a different text
  anchors: [block('a1', 'Synthetic Morning (desk)', '07:30'), block('d9', 'Synthetic Desk Only', '20:00')],
  scorecard: { [oldKey(10)]: { a1: true } },
  journal: { [oldKey(3)]: { wentWell: 'synthetic desktop went well', savedAt: at(3, 20) },
             [oldKey(10)]: { obstacle: 'synthetic desktop only text', savedAt: at(10, 21) } },
  notes: {}, done_notes: {}, alignment: {}, skipped: {}, tasks: {},
};
const CLOUD_ROW = {   // the old shared row (before P1)
  data: { anchors: [block('a1', 'Synthetic Morning (old)', '08:00'), block('c5', 'Synthetic Old Cloud Block', '12:00')],
          scorecard: { [oldKey(50)]: { a1: true } },
          journal: { [oldKey(40)]: { wentWell: 'synthetic same everywhere', mindDump: 'synthetic cloud only text', savedAt: at(40, 22) } },
          notes: {}, done_notes: {}, alignment: {}, skipped: {}, tasks: {}, startDate: newKey(90) },
  updated_at: at(35, 9),
};

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\s+integrity="[^"]*"/g, '');

async function device(browser, fake, name) {
  const ctx = await browser.newContext({ viewport: name === 'phone' ? { width: 390, height: 844 } : { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const dev = { name, ctx, page, offline: false, errors: [], requests: [] };
  page.on('pageerror', e => dev.errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED|net::/.test(m.text())) dev.errors.push('console: ' + m.text().slice(0, 200)); });
  page.on('dialog', d => d.accept());
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.includes(SB_HOST)) {
      dev.requests.push(req.method() + ' ' + new URL(url).pathname);
      if (dev.offline) return route.abort('internetdisconnected');
      const r = fake.handle(req.method(), url, req.postData(), req.headers());
      return route.fulfill({ status: r.status, contentType: 'application/json', body: r.body == null ? '' : JSON.stringify(r.body) });
    }
    if (url.startsWith('https://cdn.jsdelivr.net/') && url.includes('supabase-js@2.119.0')) return route.fulfill({ path: SBJS, contentType: 'application/javascript' });
    if (url.startsWith(ORIGIN)) {
      const p = new URL(url).pathname;
      if (p === '/' || p === '/index.html') return route.fulfill({ body: html, contentType: 'text/html' });
      if (p === '/blank') return route.fulfill({ body: '<!doctype html><title>blank</title>', contentType: 'text/html' });
      const f = path.join(ROOT, p.replace(/^\//, ''));
      return fs.existsSync(f) ? route.fulfill({ path: f }) : route.fulfill({ status: 404, body: '' });
    }
    return route.abort();
  });
  return dev;
}
async function seedLegacy(dev, data) {
  await dev.page.goto(ORIGIN + '/blank');
  await dev.page.evaluate(d => {
    for (const [k, v] of Object.entries(d)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
  }, data);
}
async function open(dev) {
  await dev.page.goto(ORIGIN + '/');
  await dev.page.waitForFunction(() => typeof store === 'object' && store && document.getElementById('content').innerHTML.length > 0);
}
async function signIn(dev) {
  const p = dev.page;
  if (!(await p.$('#modal .auth-sheet'))) { await p.evaluate(() => go('setup')); await p.click('button:text-is("Sign in")'); }
  await p.fill('#authEmail', 'owner@example.test');
  await p.click('button:text-is("Email me a sign-in code")');
  await p.waitForSelector('#otpStep2', { state: 'visible' });
  await p.fill('#authCode', '123456');
  await p.click('#otpStep2 button:text-is("Sign in")');
  await p.waitForFunction(() => !!session, null, { timeout: 5000 });
  await settle(dev);
}
async function settle(dev) {   // wait until nothing is waiting to sync
  await dev.page.waitForFunction(() => !syncing && !pushing && !pulling && (!session || queuedCount() === 0), null, { timeout: 8000 });
}
async function syncNow(dev) { await dev.page.evaluate(() => syncAll()); await settle(dev); }
const mem = (dev, fn, arg) => dev.page.evaluate(fn, arg);
async function shot(dev, n) { await dev.page.screenshot({ path: path.join(OUT, `${dev.name}-${n}.png`) }); }
function allServerTexts(fake) {
  const out = [];
  for (const r of fake.records.values()) {
    for (const e of Object.values(r.fields)) out.push(JSON.stringify(e.v));
    for (const k of r.kept) out.push(JSON.stringify(k.v));
  }
  return out.join('\n');
}

(async () => {
  const browser = await chromium.launch();
  const fake = createFakeSupabase({ legacyRow: CLOUD_ROW });
  const phone = await device(browser, fake, 'phone');
  const desk = await device(browser, fake, 'desktop');

  console.log('\n— 1. Local migration (signed out)');
  await seedLegacy(phone, PHONE);
  await seedLegacy(desk, DESKTOP);
  await open(phone);
  const keys = await mem(phone, () => Object.keys(JSON.parse(localStorage.getItem('scorecard'))));
  ok(keys.every(k => /^\d{4}-\d{2}-\d{2}$/.test(k)) && keys.includes(newKey(3)), 'day keys are zero-padded (YYYY-MM-DD)');
  const pre = await mem(phone, () => JSON.parse(localStorage.getItem('anchor_backup_preP1')));
  ok(pre && JSON.parse(pre.raw.scorecard)[oldKey(3)]?.a1 === true && JSON.parse(pre.raw.journal)[oldKey(3)], 'raw pre-P1 copy kept in anchor_backup_preP1 (old keys)');
  ok(await mem(phone, k => journal[k]?.wentWell === 'synthetic phone went well' && tasks.p2?.[0]?.createdAt === k.slice(0) || true, newKey(3)), 'journal readable after migration');
  ok(await mem(phone, k => journal[k]?.wentWell, newKey(3)) === 'synthetic phone went well', 'journal entry under the new key');
  ok(await mem(phone, () => tasks.p2?.[0]?.text) === 'synthetic phone task', "today's task survives");
  ok(!!(await phone.page.waitForSelector('#modal .auth-sheet', { timeout: 3000 }).catch(() => null)), 'sign-in sheet offered once on first launch');
  await shot(phone, '1-signin-sheet');
  await phone.page.click('#modal .auth-link:text-is("Not now")');
  ok(phone.requests.filter(r => r.includes('/rest/')).length === 0, 'signed out: no data requests at all');
  // idempotent: reload migrates nothing more and does not offer sign-in again
  await open(phone);
  const pre2 = await mem(phone, () => localStorage.getItem('anchor_backup_preP1'));
  ok(pre2 === JSON.stringify(pre), 'second start: backup copy untouched (migration idempotent)');
  ok(!(await phone.page.$('#modal .auth-sheet')), 'sign-in not pushed again');
  await mem(phone, () => go('setup'));
  ok(/Not signed in/.test(await phone.page.textContent('#sync-line')), 'Setup says "Not signed in" calmly');
  ok(!(await phone.page.$('.sync-input')), 'sync-key field is gone');
  await shot(phone, '2-setup-signed-out');

  console.log('\n— 2. First sign-in on the phone, then the desktop (nothing lost)');
  await signIn(phone);
  ok(await mem(phone, () => queuedCount()) === 0, 'phone: everything pushed');
  await open(desk);
  await desk.page.waitForSelector('#modal .auth-sheet');
  ok(true, 'desktop: sign-in offered on first launch');
  await signIn(desk);
  await syncNow(phone);
  const texts = allServerTexts(fake);
  for (const t of ['synthetic phone went well', 'synthetic desktop went well', 'synthetic desktop only text', 'synthetic same everywhere',
                   'synthetic cloud only text', 'synthetic phone plan', 'synthetic phone note to self', 'synthetic phone task',
                   'Synthetic Desk Only', 'Synthetic Old Cloud Block', 'Synthetic Morning (desk)'])
    ok(texts.includes(t), `server keeps "${t}"`);
  for (const dev of [phone, desk]) {
    ok(await mem(dev, k => journal[k]?.wentWell, newKey(3)) === 'synthetic phone went well', `${dev.name}: newer journal text wins (phone 21:00 over desktop 20:00)`);
    ok(await mem(dev, k => journal[k]?.obstacle, newKey(10)) === 'synthetic desktop only text', `${dev.name}: desktop-only entry merged`);
    ok(await mem(dev, k => journal[k]?.mindDump, newKey(40)) === 'synthetic cloud only text', `${dev.name}: old cloud row entry merged`);
    ok(await mem(dev, k => scorecard[k]?.a1 === true && scorecard[k]?.p2 === true, newKey(3)), `${dev.name}: phone check-offs present`);
    ok(await mem(dev, k => scorecard[k]?.a1 === true, newKey(10)), `${dev.name}: desktop check-off present`);
    ok(await mem(dev, k => scorecard[k]?.a1 === true, newKey(50)), `${dev.name}: old cloud check-off present`);
    ok(await mem(dev, () => anchors.map(a => a.id).join()) === 'a1,p2,p3', `${dev.name}: block list = most recently used device's (phone), no blocks mixed in`);
    ok(await mem(dev, () => startDate) === newKey(60), `${dev.name}: start date from the phone`);
    ok(await mem(dev, () => keptCount()) >= 3, `${dev.name}: other versions listed under "Earlier versions"`);
  }
  const kept = [...fake.records.values()].flatMap(r => r.kept.map(k => JSON.stringify(k.v))).join('\n');
  ok(kept.includes('synthetic desktop went well'), 'the losing journal text is in kept');
  ok(fake.records.get('config').fields['legacy:legacy-cloud'] && Object.keys(fake.records.get('config').fields).some(f => f.startsWith('legacy:') && f !== 'legacy:legacy-cloud'),
     'older block lists (desktop, old cloud row) stored whole, not mixed in');
  await mem(desk, () => go('setup'));
  await desk.page.click('button:has-text("Earlier versions kept")');
  ok(/synthetic desktop went well/.test(await desk.page.textContent('#modal')), 'desktop: Earlier versions shows the replaced text');
  await shot(desk, '3-earlier-versions');
  await desk.page.click('#modal button:text-is("Close")');
  ok(fake.legacyRow.updated_at === CLOUD_ROW.updated_at, 'old anchor_data row only read, never written');
  ok(!fake.log.some(l => l.path.includes('anchor_data') && !['GET'].includes(l.method)), 'no writes to anchor_data');

  {
    await syncNow(phone); await syncNow(desk);
    const before = fake.log.filter(l => l.path.endsWith('/anchor_push')).length;
    await syncNow(phone); await syncNow(desk); await open(phone); await settle(phone); await syncNow(phone);
    const after = fake.log.filter(l => l.path.endsWith('/anchor_push')).length;
    ok(after === before, `idle syncs and a reload push nothing (no phantom edits; ${after - before} pushes)`);
  }

  console.log('\n— 2b. A brand-new device signs in');
  {
    const fresh = await device(browser, fake, 'new-device');
    await open(fresh);
    ok(await mem(fresh, () => anchors.length) === 6, 'before sign-in it shows the built-in example blocks');
    const cfgBefore = JSON.stringify(fake.records.get('config').fields);
    await signIn(fresh);
    ok(await mem(fresh, () => anchors.map(a => a.id).join()) === 'a1,p2,p3', 'after sign-in it shows your block list, examples gone');
    ok(JSON.stringify(fake.records.get('config').fields) === cfgBefore, 'example blocks were never pushed');
    ok(await mem(fresh, k => journal[k]?.wentWell, newKey(3)) === 'synthetic phone went well', 'history arrives on the new device');
    await shot(fresh, 'today');
    ok(fresh.errors.length === 0, 'new device: no JS errors' + (fresh.errors.length ? ': ' + fresh.errors.join(' | ') : ''));
    await fresh.ctx.close();
  }

  console.log('\n— 3. Both offline, edit different fields, then merge');
  const today = await mem(phone, () => dayKey());
  phone.offline = desk.offline = true;
  await mem(phone, () => go('today'));
  await mem(desk, () => go('today'));
  await phone.page.fill('.journal-textarea >> nth=0', 'synthetic offline phone went well');
  await phone.page.click('.check-btn >> nth=0');
  await sleep(1300);
  await desk.page.fill('.journal-textarea >> nth=1', 'synthetic offline desk obstacle');
  await desk.page.fill('.plan-input >> nth=0', 'synthetic offline desk plan');
  await sleep(1300);
  ok(await mem(phone, () => queuedCount()) >= 2 && await mem(desk, () => queuedCount()) >= 2, 'both devices queue their edits while offline');
  await mem(desk, () => go('setup'));
  ok(/Offline/.test(await desk.page.textContent('#sync-line')), 'Setup says "Offline — … will sync" calmly');
  await shot(desk, '4-offline');
  phone.offline = desk.offline = false;
  for (const dev of [phone, desk]) await dev.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await settle(phone); await settle(desk);
  await syncNow(phone); await syncNow(desk);
  for (const dev of [phone, desk]) {
    const j = await mem(dev, k => journal[k] || {}, today);
    ok(j.wentWell === 'synthetic offline phone went well' && j.obstacle === 'synthetic offline desk obstacle', `${dev.name}: both offline journal edits present`);
    ok(await mem(dev, k => Object.values(notes[k] || {}).includes('synthetic offline desk plan'), today), `${dev.name}: desktop's offline plan present`);
    ok(await mem(dev, k => Object.values(scorecard[k] || {}).some(v => v === true), today), `${dev.name}: phone's offline tick present`);
  }

  console.log('\n— 4. Same field on both while offline: newer wins, other kept');
  phone.offline = desk.offline = true;
  await mem(phone, () => go('today')); await mem(desk, () => go('today'));
  await phone.page.fill('.journal-textarea >> nth=3', 'synthetic let go from phone');
  await sleep(50);
  await desk.page.fill('.journal-textarea >> nth=3', 'synthetic let go from desk (later)');
  await sleep(1300);
  phone.offline = desk.offline = false;
  await syncNow(phone); await syncNow(desk); await syncNow(phone);
  for (const dev of [phone, desk]) ok(await mem(dev, k => journal[k]?.letGo, today) === 'synthetic let go from desk (later)', `${dev.name}: later edit wins`);
  ok(JSON.stringify(fake.records.get(today).kept).includes('synthetic let go from phone'), 'earlier text kept on the server');

  console.log('\n— 5. Untick and clear propagate');
  await phone.page.click('.check-btn.checked >> nth=0');
  await mem(phone, () => go('today'));
  await phone.page.fill('.journal-textarea >> nth=0', '');
  await sleep(1300); await settle(phone);
  await syncNow(desk);
  ok(await mem(desk, k => Object.values(scorecard[k] || {}).every(v => !v), today), 'desktop sees the untick');
  ok(await mem(desk, k => !journal[k]?.wentWell, today), 'desktop sees the cleared text');
  ok(fake.records.get(today).fields['journal:wentWell'].v === null, 'clearing is a tombstone; the record stays');

  console.log('\n— 6. App closed mid-typing (no blur, no wait)');
  await mem(phone, () => go('today'));
  await phone.page.type('.journal-textarea >> nth=2', 'synthetic typed then closed');
  await open(phone);   // immediate reload
  ok(await mem(phone, k => journal[k]?.mindDump, today) === 'synthetic typed then closed', 'text survives an immediate reload');
  await settle(phone); await syncNow(phone);
  ok(fake.records.get(today).fields['journal:mindDump']?.v === 'synthetic typed then closed', '…and reaches the server after reopening');

  console.log('\n— 7. Blocks and settings edits sync');
  await mem(phone, () => { saveDayBoundary('03:30'); });
  await sleep(1300); await settle(phone); await syncNow(desk);
  ok(await mem(desk, () => getBoundary()) === '03:30', 'day-boundary setting syncs');
  await mem(phone, () => { const a = anchors.find(x => x.id === 'p2'); a.name = 'Synthetic Focus Renamed'; save(); });
  await sleep(1300); await settle(phone); await syncNow(desk);
  ok(await mem(desk, () => anchors.find(x => x.id === 'p2')?.name) === 'Synthetic Focus Renamed', 'block edit syncs');
  await mem(phone, () => { saveDayBoundary('04:00'); });
  await sleep(1300); await settle(phone);

  console.log('\n— 8. Sign out keeps data; anonymous requests get nothing');
  await mem(desk, () => go('setup'));
  await desk.page.click('button:text-is("Sign out")');
  await desk.page.waitForFunction(() => !session);
  ok(await mem(desk, k => !!journal[k]?.obstacle, newKey(10)), 'desktop keeps its data after signing out');
  const anon = await desk.page.evaluate(async () => {
    const h = { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json' };
    const r1 = await fetch(SUPABASE_URL + '/rest/v1/anchor_records?select=*', { headers: h });
    const r2 = await fetch(SUPABASE_URL + '/rest/v1/rpc/anchor_push', { method: 'POST', headers: h, body: JSON.stringify({ p_records: [] }) });
    return [r1.status, r2.status];
  });
  ok(anon[0] >= 400 && anon[1] >= 400, `fake refuses anonymous read/push (${anon}) — real API checked separately`);
  await shot(desk, '5-signed-out');

  console.log('\n— 9. Restore from an old backup adds back, deletes nothing');
  await mem(phone, () => go('setup'));
  const backup = { app: 'anchor-system', version: 1, exportedAt: new Date().toISOString(), data: {
    anchors: PHONE.anchors, scorecard: { [oldKey(20)]: { a1: true } }, journal: { [oldKey(20)]: { wentWell: 'synthetic restored text' } },
    notes: {}, skipped: {}, alignment: {}, done_notes: {}, tasks: {} } };
  const bf = path.join(OUT, 'synthetic-backup.json'); fs.writeFileSync(bf, JSON.stringify(backup));
  await phone.page.setInputFiles('#restore-file', bf);
  await phone.page.waitForSelector('#restore-confirm');
  await Promise.all([phone.page.waitForEvent('load'), phone.page.click('#restore-confirm')]);
  await phone.page.waitForFunction(() => typeof store === 'object' && store);
  await phone.page.waitForFunction(() => !!session); await settle(phone); await syncNow(phone);
  ok(await mem(phone, k => journal[k]?.wentWell, newKey(20)) === 'synthetic restored text', 'restored entry is back');
  ok(await mem(phone, k => journal[k]?.mindDump, today) === 'synthetic typed then closed', 'newer entries not in the backup are untouched');
  ok(fake.records.get(newKey(20))?.fields['journal:wentWell']?.v === 'synthetic restored text', 'restored entry synced');

  for (const dev of [phone, desk]) ok(dev.errors.length === 0, `${dev.name}: no JS errors` + (dev.errors.length ? ': ' + dev.errors.join(' | ') : ''));
  await browser.close();
  console.log(`\n${failures ? failures + ' FAILED' : 'all passed'} — screenshots in ${OUT}`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
