// ─────────────────────────────────────────────────────────────────────────────
// lib/reyva-sites.js — Reyva's two editions: Dhivehi and English
// ─────────────────────────────────────────────────────────────────────────────
// REYVA. Reyva Online publishes in Dhivehi at reyvaonline.com and in English on
// a second address. Each edition is its own masthead here, the way VxD keeps
// voice (Dhivehi) and voice_en (English) apart:
//
//   reyva     reyvaonline.com     lang dv   right-to-left, Thaana card
//   reyva_en  REYVA_EN_SITE       lang en   left-to-right, Latin card
//
// The English site is reyvaonline.com/eng (Reyva, 2026-12-12), on by default.
// REYVA_EN_SITE overrides it — the site as its article links show it, without
// https:// (a host, or a host with a path) — and REYVA_EN_SITE=off turns
// English off.
//
// Articles are read from the same JSON API the Dhivehi site uses, asking for
// lang=en (REYVA_EN_API overrides the API root if the English site has its own).
// Article links on both editions are …/article/<id> or …/news/<id>.
//
// Everything that has to tell the editions apart — the studio's link box, the
// Telegram desk, the card's printed link — asks this file, so they can't drift.
// ─────────────────────────────────────────────────────────────────────────────

const env = k => (process.env[k] || '').trim();

/** "https://www.Reyva.com/en/" → "reyva.com/en". */
const normSite = s => String(s || '').trim().toLowerCase()
  .replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');

const DV_SITE = 'reyvaonline.com';
const DV_API = 'https://reyvaonline.com/api/articles';
const EN_SITE_DEFAULT = 'reyvaonline.com/eng';

function editions() {
  const out = { reyva: { brand: 'reyva', site: DV_SITE, lang: 'dv', api: DV_API } };
  const raw = env('REYVA_EN_SITE');
  const en = /^(off|0|no|false|none)$/i.test(raw) ? '' : normSite(raw || EN_SITE_DEFAULT);
  if (en && en !== DV_SITE) {
    out.reyva_en = { brand: 'reyva_en', site: en, lang: 'en', api: (env('REYVA_EN_API') || DV_API).replace(/\/+$/, '') };
  }
  return out;
}
// Read once: the variables only change with a redeploy.
const EDITIONS = editions();
const BRANDS = Object.keys(EDITIONS);
const enabled = brand => !!EDITIONS[brand];

const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Which edition a link belongs to, and its article id: { brand, id } or null.
 * The longest site is tried first, so "reyvaonline.com/eng/article/5" is English
 * and not a Dhivehi link with a stray "eng". Anchored at the start of the host,
 * so "en.reyvaonline.com" never reads as the Dhivehi "reyvaonline.com".
 */
function parse(url) {
  const s = normSite(String(url || '').split(/\s/)[0]);
  const list = Object.values(EDITIONS).sort((a, b) => b.site.length - a.site.length);
  for (const e of list) {
    const m = new RegExp('^' + escRe(e.site) + '/(?:article|news)/(\\d+)(?:[/?#]|$)', 'i').exec(s);
    if (m) return { brand: e.brand, id: m[1] };
  }
  return null;
}

/** The edition a link is on (article or not), or null. For the studio's URL gate. */
function brandOfUrl(url) {
  const p = parse(url);
  if (p) return p.brand;
  const s = normSite(url);
  const list = Object.values(EDITIONS).sort((a, b) => b.site.length - a.site.length);
  const e = list.find(x => s === x.site || s.startsWith(x.site + '/'));
  return e ? e.brand : null;
}

/** The link as Reyva prints it on cards: <site>/news/<id>. */
function cardUrl(id, brand = 'reyva') {
  return (EDITIONS[brand] || EDITIONS.reyva).site + '/news/' + id;
}

/** API address for one article. */
function apiUrl(id, brand = 'reyva') {
  const e = EDITIONS[brand] || EDITIONS.reyva;
  return `${e.api}/${id}?lang=${e.lang}`;
}

/** API address for an edition's newest stories. */
function listUrl(brand = 'reyva', pageSize = 20) {
  const e = EDITIONS[brand] || EDITIONS.reyva;
  return `${e.api}?lang=${e.lang}&pageSize=${pageSize}`;
}

/** A pattern that finds any Reyva article link inside a longer text. */
function linkPattern() {
  const alt = Object.values(EDITIONS).map(e => escRe(e.site)).sort((a, b) => b.length - a.length).join('|');
  return new RegExp('https?://(?:www\\.)?(?:' + alt + ')/(?:article|news)/\\d+', 'i');
}

const LABEL = { reyva: 'Dhivehi', reyva_en: 'English' };

module.exports = { EDITIONS, BRANDS, enabled, parse, brandOfUrl, cardUrl, apiUrl, listUrl, linkPattern, normSite, LABEL, DV_SITE };
