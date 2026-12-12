// ─────────────────────────────────────────────────────────────────────────────
// relay/watcher.js — notice new Reyva Online stories
// ─────────────────────────────────────────────────────────────────────────────
// REYVA FORK. VxD's watcher scans Fanvaiy homepages for numeric ids. Reyva's
// site has a JSON list of its newest stories, so this reads that, once per
// edition (Dhivehi, and English — lib/reyva-sites.js):
//
//   GET https://reyvaonline.com/api/articles?lang=dv&pageSize=30
//     → { articles: [{ id, slug, title, link, pubDate, category, image }, …] }
//
// NEW = in the list, never seen before, not carded yet, and not old.
//
// It used to be "pubDate after the newest pubDate seen" (a high-water mark, as
// VxD's feed.js does for maldivesvoice.mv). Reyva had to pull most stories by
// hand, because a high-water mark silently skips any story whose pubDate is not
// later than the newest one it has seen: a draft published late, a story with
// a future or scheduled date (which pushes the mark ahead and hides everything
// until then), dates without a time of day, a pubDate that doesn't parse. And
// a story whose slug isn't numeric was dropped from the list altogether.
//
// So the watcher now remembers which stories it has looked at (relay_seen) and
// cards every one it hasn't, whatever its date says. The date is only used to
// ignore old stories that resurface in the list (MAX_AGE_H), and to card in
// publish order. A story that fails to load is retried on the next checks
// without holding up the others, and given up after MAX_TRIES.
//
// First check of an edition: everything listed is marked seen and nothing is
// carded, so switching the desk (or English) on doesn't flood the group. A desk
// upgrading from the high-water mark keeps it for that one check: stories
// after it are still carded.
// ─────────────────────────────────────────────────────────────────────────────

const db = require('./db');
const reyva = require('../lib/reyva-article');
const sites = require('../lib/reyva-sites');
const { articleFetchOpts } = require('../lib/article-fetch');

const keyOf = brand => 'share:' + brand;     // the old high-water mark; now "this edition is set up"
const PAGE = 30;                              // a few hours of stories, even on a busy day
const MAX_AGE_H = 36;                         // older than this and unseen: a resurfaced story, not news
const MAX_TRIES = 5;                          // checks before a story that won't load is let go

const tries = new Map();                      // `${brand}:${id}` → failed attempts (resets on restart)
const lastRun = {};                           // brand → { at, summary, error } for /status

/* The story's number as its links show it (/article/<id>): a numeric slug,
 * else the number in its link, else a numeric id. Non-numeric slugs used to
 * drop the story from the list entirely. */
function idOf(a) {
  const slug = String(a.slug ?? '').trim();
  if (/^\d+$/.test(slug)) return slug;
  const m = /\/(?:article|news)\/(\d+)/i.exec(String(a.link || a.url || ''));
  if (m) return m[1];
  const id = String(a.id ?? '').trim();
  return /^\d+$/.test(id) ? id : null;
}

/** Newest stories of one edition (default Dhivehi). `at` is NaN when pubDate doesn't parse. */
async function latest(brand = 'reyva') {
  const r = await fetch(sites.listUrl(brand, PAGE),
    articleFetchOpts(15000, { Accept: 'application/json', 'Cache-Control': 'no-cache' }));
  if (!r.ok) throw new Error('article list HTTP ' + r.status);
  const d = await r.json();
  const raw = d.articles || [];
  const list = raw.map(a => ({ id: idOf(a), at: Date.parse(a.pubDate ?? a.publishedAt ?? ''), title: String(a.title || '').trim(), brand }))
    .filter(a => a.id);
  if (list.length < raw.length) console.warn(`[relay/watcher] ${brand}: ${raw.length - list.length} listed stories have no article number — skipped`);
  return list;
}

/** Read one story and add it as a share row. Returns the row (null if it raced in). */
async function addStory(id, brand = 'reyva') {
  const { article, why } = await reyva.readArticle(sites.cardUrl(id, brand));
  if (!article) throw new Error(`#${id}: ${why}`);
  return db.addItem({
    mode: 'share', brand, sourceId: id,
    url: 'https://' + sites.cardUrl(id, brand),          // https://reyvaonline.com/news/<id>
    title: article.title, text: article.text, image: article.imageUrl || null, section: article.section
  });
}

/** One check of one edition. */
async function tickEdition(brand, w, now = Date.now()) {
  const list = await latest(brand);
  if (!list.length) return `${brand}: empty list`;
  const ids = list.map(a => a.id);
  const dated = list.filter(a => Number.isFinite(a.at));
  const newest = dated.length ? Math.max(...dated.map(a => a.at)) : now;

  // Set up the edition's memory on its first check.
  if (!(await db.seenCount(brand))) {
    const mark = await db.getBaseline(keyOf(brand));
    if (mark == null) {
      await db.markSeen(brand, ids);
      await db.setBaseline(keyOf(brand), newest);
      return `${brand}: ${ids.length} stories noted — cards start with the next story`;
    }
    // Upgrading from the high-water mark: what it had already passed is seen.
    await db.markSeen(brand, list.filter(a => Number.isFinite(a.at) && a.at <= mark).map(a => a.id));
  }

  const seen = await db.seenIds(brand, ids);
  const carded = await db.knownIds(brand, ids, 'share');
  const unseen = list.filter(a => !seen.has(a.id));
  // Carded already (by hand, or a /pull): nothing to do but remember it.
  const done = unseen.filter(a => carded.has(a.id)).map(a => a.id);
  // Old and unseen: an old story bumped back into the list, not a new one.
  const old = unseen.filter(a => !carded.has(a.id) && Number.isFinite(a.at) && a.at < now - MAX_AGE_H * 3600e3).map(a => a.id);
  await db.markSeen(brand, [...done, ...old]);

  const fresh = unseen.filter(a => !carded.has(a.id) && !old.includes(a.id))
    // oldest first; an undated story goes last
    .sort((a, b) => (Number.isFinite(a.at) ? a.at : Infinity) - (Number.isFinite(b.at) ? b.at : Infinity));
  let added = 0, failed = 0;
  for (const a of fresh) {
    const k = `${brand}:${a.id}`;
    try {
      const item = await addStory(a.id, brand);
      await db.markSeen(brand, [a.id]);
      tries.delete(k);
      if (item) { added++; try { await w.onNew(item); } catch (e) { console.error(`[relay] share #${item.id} failed:`, e.message); } }
    } catch (e) {
      // Not loadable yet (often a 404 just after publishing): try again next
      // check, without holding up the stories after it.
      failed++;
      const n = (tries.get(k) || 0) + 1;
      tries.set(k, n);
      if (n >= MAX_TRIES) {
        tries.delete(k);
        await db.markSeen(brand, [a.id]);
        console.warn(`[relay/watcher] ${brand} ${e.message} — gave up after ${n} checks; /pull it by hand`);
      } else console.warn(`[relay/watcher] ${brand} ${e.message} (try ${n}/${MAX_TRIES})`);
    }
  }
  if (newest > ((await db.getBaseline(keyOf(brand))) || 0)) await db.setBaseline(keyOf(brand), newest);
  return `${brand}: ${list.length} listed, ${fresh.length} new, ${added} carded${failed ? `, ${failed} to retry` : ''}`;
}

/**
 * One check of every edition. watchers = [{ mode: 'share', onNew }] (VxD's
 * shape); onNew(item) is called for each new story, oldest first.
 */
async function tick(watchers) {
  const w = (watchers || []).find(x => x.mode === 'share');
  if (!w) return 'no share watcher';
  const out = [];
  for (const brand of sites.BRANDS) {
    try {
      const summary = await tickEdition(brand, w);
      lastRun[brand] = { at: Date.now(), summary, error: null };
      out.push(summary);
    } catch (e) {
      lastRun[brand] = { at: Date.now(), summary: null, error: e.message };
      out.push(`${brand}: ${e.message}`);
      console.error(`[relay/watcher] ${brand}:`, e.message);
    }
  }
  db.pruneSeen().catch(() => {});
  return out.join(' · ');
}

/** /pull <link>: a row for one story now, whatever its age — either edition. */
async function pullUrl(url, { mode = 'share' } = {}) {
  const src = sites.parse(url);
  if (!src) {
    const where = sites.BRANDS.map(b => sites.EDITIONS[b].site).join(' or ');
    throw new Error(`That is not a Reyva article link (${where} …/article/<id> or …/news/<id>).`);
  }
  const { id, brand } = src;
  const had = await db.getBySource(brand, id, mode);
  if (had) return { item: had, existing: true };
  const item = await addStory(id, brand);
  // Pulled by hand: the watcher must not card it again.
  await db.markSeen(brand, [id]).catch(() => {});
  return { item: item || await db.getBySource(brand, id, mode), existing: !item };
}

module.exports = { tick, pullUrl, latest, lastRun, idOf };
