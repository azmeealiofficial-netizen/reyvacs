// ─────────────────────────────────────────────────────────────────────────────
// relay/index.js — Reyva's Telegram share desk, at /relay
// ─────────────────────────────────────────────────────────────────────────────
// REYVA FORK of VxD Super App's relay/index.js, keeping only its share-group
// flow (VxD: "Share-only groups: Dhuvas and Voice"). No Newscast rewrite, no
// newsroom desk — Azmee, 2026-11-16: "writing part no need".
//
//   new story on reyvaonline.com           (watcher.js, every few minutes)
//         ▼
//   Reyva Desk group: share card
//   [ the studio's red news card, drawn on the server — card.js ]
//   🔴 REYVA · 📣 Share · #id
//   AI caption (Creative Studio's generator) + link
//   ☑ 📘 Facebook  ☑ 📢 Telegram  ☑ 🐦 X  ☑ 🟣 Viber
//   🔁 New caption   ✏️ Edit caption   📣 Share (n)
//
// Buttons and caption editing are VxD's share.js. Reyva adds 🎨 on each card
// (blue is the normal card, red one tap away — locked once shared), a fixed
// keyboard (🔗 Share a link · 📰 Latest stories · 📊 Status · ❓ Help) and the
// "/" command menu. Commands: /latest /pull /share /status /menu /help /id.
// Pasting a reyvaonline.com link on its own also makes a card. Posting from
// Creative Studio ticks the matching card (cs/index.js).
//
// REYVA ENGLISH: with REYVA_EN_SITE set, English stories arrive too, as
// 🔵 REYVA · ENGLISH cards drawn left-to-right with an English caption — in the
// same group, or their own if RELAY_SHARE_CHAT_REYVA_EN is set. Pasted links
// and /pull work for either edition; 📰 Latest lists each edition separately.
//
// Off unless RELAY_ENABLED=1. Variables: see README.md (Telegram desk).
// ─────────────────────────────────────────────────────────────────────────────

const express = require('express');
const cron = require('node-cron');
const db = require('./db');
const tg = require('./telegram');
const watcher = require('./watcher');
const share = require('./share');
const sites = require('../lib/reyva-sites');

const env = k => (process.env[k] || '').trim();
const enabled = () => env('RELAY_ENABLED') === '1';
const idList = k => env(k).split(/[\s,]+/).filter(Boolean);
const BRAND = 'reyva';
const groupId = () => tg.shareChatId(BRAND);           // RELAY_SHARE_CHAT_REYVA
// Every edition that is on, and the desk group each one's cards go to.
const BRANDS = sites.BRANDS;                            // ['reyva'] or ['reyva', 'reyva_en']
const groupOf = b => tg.shareChatId(b);                 // reyva_en falls back to reyva's group
/** The editions whose cards go to this chat ([] if it isn't a desk group). */
const brandsIn = chat => BRANDS.filter(b => groupOf(b) && groupOf(b) === String(chat ?? ''));
const deskChats = () => [...new Set(BRANDS.map(groupOf).filter(Boolean))];
const both = () => BRANDS.length > 1;

const router = express.Router();

const nameOf = u => [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || String(u?.id || 'someone');
const errText = e => tg.esc(String(e?.message || e).slice(0, 300));

/** Is this a Reyva desk group, and may this person act there? */
function allowed(from, chat) {
  const here = brandsIn(chat?.id);
  if (!here.length) return false;
  let list = [...new Set(here.flatMap(b => idList('RELAY_SHARE_APPROVERS_' + b.toUpperCase())))];
  if (!list.length) list = idList('RELAY_APPROVER_IDS');
  return list.length === 0 || list.includes(String(from?.id));
}

// ─── button taps ─────────────────────────────────────────────────────────────
async function onCallback(cb) {
  const m = /^rl:(t|sh|nc|ec|mp|xd|pc|pl|pe):(\d+)(?::([a-z]+))?$/.exec(cb.data || '');
  if (!m) return tg.answer(cb.id);
  if (!allowed(cb.from, cb.message?.chat)) return tg.answer(cb.id, 'You are not an approver in this group.', true);
  const [, action, idStr, arg] = m;
  const id = Number(idStr);
  const who = nameOf(cb.from);

  // 📰 Latest → card one: the number is the story id on reyvaonline.com (pl)
  // or on the English site (pe).
  if (action === 'pl' || action === 'pe') {
    const brand = action === 'pe' ? 'reyva_en' : 'reyva';
    if (!sites.enabled(brand)) return tg.answer(cb.id, 'The English edition is switched off.', true);
    await tg.answer(cb.id, 'Making the card…');
    return pullAndCard(`https://${sites.cardUrl(idStr, brand)}`, cb.message.chat.id, null);
  }

  const item = await db.get(id);
  if (!share.isLive(item) || share.chatOf(item) !== String(cb.message.chat.id)) {
    return tg.answer(cb.id, 'This share card is no longer active.', true);
  }
  if (action === 't') { const r = await share.toggle(item, arg); return tg.answer(cb.id, r.answer); }
  if (action === 'nc') { await tg.answer(cb.id, 'Writing a new caption…'); return share.newCaption(item); }
  if (action === 'ec') { await tg.answer(cb.id, 'Reply to the message below'); return share.askCaptionEdit(item, cb.from); }
  if (action === 'mp') { const r = await share.markPosted(item, who, arg); return tg.answer(cb.id, r.answer); }
  if (action === 'xd') { const r = await share.xPosted(item, who); return tg.answer(cb.id, r.answer); }
  if (action === 'pc') {
    try { const r = await share.recolor(item); return tg.answer(cb.id, r.answer); }
    catch (e) { console.error(`[relay] recolor #${id}:`, e.message); return tg.answer(cb.id, 'Could not redraw the card — try again.', true); }
  }
  await tg.answer(cb.id, 'Sharing…');
  const r = await share.share(item, who);
  if (r && r.answer && !r.notified) await tg.say(tg.esc(r.answer), item.share_msg_id, share.chatOf(item));
}

// ─── the fixed keyboard, the menu and their helpers ─────────────────────────
// Buttons send plain text, which the bot sees because it is an admin of the
// group. Each has a /command twin that works regardless.
const KB = { link: '🔗 Share a link', latest: '📰 Latest stories', status: '📊 Status', help: '❓ Help' };
const KEYBOARD = {
  keyboard: [[{ text: KB.link }, { text: KB.latest }], [{ text: KB.status }, { text: KB.help }]],
  resize_keyboard: true, is_persistent: true
};
const LINK_PROMPT = '🔗 Paste a reyvaonline.com link for a share card';
const LINK_PROMPT_BOTH = '🔗 Paste a Reyva link (Dhivehi or English) for a share card';
const linkPrompt = () => (both() ? LINK_PROMPT_BOTH : LINK_PROMPT);
const COMMANDS = [
  { command: 'latest', description: 'Newest Reyva stories — tap one for a card' },
  { command: 'pull', description: 'A share card for a story: /pull <link>' },
  { command: 'share', description: 'A fresh card for a story here: /share <id>' },
  { command: 'status', description: 'Cards today and which channels are ready' },
  { command: 'menu', description: 'Show the buttons again' },
  { command: 'help', description: 'What the desk does' },
  { command: 'id', description: 'This chat id and your user id' },
];
const HELP_EN = () => (both()
  ? `\nEnglish stories (${tg.esc(sites.EDITIONS.reyva_en.site)}) arrive as 🔵 REYVA · ENGLISH cards, with an English caption.\n`
  : '');
const HELP = () => `<b>Reyva Desk</b>
Every new reyvaonline.com story arrives here as a share card, with an AI caption.
${HELP_EN()}
<b>On a card</b>
☑ / ☐ — pick the channels, then 📣 <b>Share</b>
🎨 — switch the card between 🔵 blue (normal) and 🔴 red, before sharing
🔁 — a new AI caption · ✏️ — edit it (whole text, or <code>old → new</code> to fix a word)
↩️ Reply to a card with text to replace its caption

<b>Buttons</b>
${KB.link} — paste any Reyva link for a card${both() ? ', Dhivehi or English' : ''} (or just paste the link here)
${KB.latest} — the newest stories, tap one for a card
${KB.status} — cards today and which channels are set up`;

async function sendMenu(chat, text) {
  return tg.call('sendMessage', { chat_id: chat, text: text || '👇 Desk buttons are below the message box.', reply_markup: KEYBOARD });
}

async function pullAndCard(url, chat, replyTo) {
  try {
    const { item, existing } = await watcher.pullUrl(url);
    if (existing && item.share_msg_id) return tg.say(`Already here as #${item.id}. Send /share ${item.id} for a fresh card.`, item.share_msg_id, chat);
    await share.fromSource(item);
  } catch (e) { await tg.say(`⚠️ ${errText(e)}`, replyTo, chat); }
}

/** 📰 Latest: one list per edition whose cards come to this chat. */
async function sendLatest(chat) {
  for (const brand of brandsIn(chat)) {
    const site = sites.EDITIONS[brand].site;
    let list;
    try { list = (await watcher.latest(brand)).sort((a, b) => b.at - a.at).slice(0, 6); }
    catch (e) { await tg.say(`⚠️ Couldn't read ${tg.esc(site)}: ${errText(e)}`, null, chat); continue; }
    const known = await db.knownIds(brand, list.map(a => a.id), 'share');
    const mvt = ms => new Date(ms + 5 * 3600 * 1000).toISOString().slice(11, 16);
    const act = brand === 'reyva_en' ? 'pe' : 'pl';
    const lines = list.map((a, i) => `${i + 1}. ${known.has(a.id) ? '✅' : '🆕'} ${tg.esc(a.title)} · ${mvt(a.at)}`);
    const rows = list.map((a, i) => [{ text: `${i + 1}. ${known.has(a.id) ? '✅ carded · ' : '🃏 Card · '}#${a.id}`, callback_data: `rl:${act}:${a.id}` }]);
    await tg.call('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: `<b>📰 Latest on ${tg.esc(site)}</b>\n${lines.join('\n')}`, reply_markup: { inline_keyboard: rows } });
  }
}

/** A Reyva article link on its own (either edition). */
const isReyvaLink = text => /^https?:\/\/\S+$/i.test(text) && !!sites.parse(text);

// ─── ✏️ Edit caption: "old → new" lines patch it, anything else replaces it ──
const FIX_LINE = /^(.+?)\s*(?:→|←|=>|->|<-|\|)\s*(.+)$/;
function parseFixes(text) {
  const lines = String(text).split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const pairs = lines.map(l => FIX_LINE.exec(l));
  return pairs.every(Boolean) ? pairs.map(m => [m[1].trim(), m[2].trim()]) : null;
}
function applyFixes(text, fixes) {
  let out = text, count = 0;
  const missed = fixes.filter(([a]) => !out.includes(a)).map(([a]) => a);
  if (missed.length) return { missed };
  for (const [a, b] of fixes) { count += out.split(a).length - 1; out = out.split(a).join(b); }
  return { out, count };
}
async function editCaption(id, text, who, msg) {
  const chat = msg.chat.id;
  const item = await db.get(id);
  if (!share.isLive(item) || share.chatOf(item) !== String(chat)) {
    return tg.say(`#${id}'s share card is no longer active — nothing changed.`, msg.message_id, chat);
  }
  const fixes = parseFixes(text);
  if (!fixes) return share.replaceCaption(item, text, who);
  const r = applyFixes(String(item.share_caption || ''), fixes);
  if (r.missed) return tg.say(`⚠️ Not found in the caption: ${r.missed.map(tg.esc).join(', ')}. Nothing changed — tap ✏️ Edit caption to retry.`, msg.message_id, chat);
  return share.replaceCaption(item, r.out, who, `Caption fixed (${r.count} ${r.count === 1 ? 'place' : 'places'}) by`);
}

// ─── messages ────────────────────────────────────────────────────────────────
async function onMessage(msg) {
  const text = String(msg.text || '').trim();
  const chat = msg.chat.id;

  // /id works anywhere, so the group and user ids can be read off during setup.
  if (/^\/id(@\w+)?$/.test(text)) {
    const here = brandsIn(chat);
    const hint = here.length
      ? (both() ? `\n\nDesk for: ${here.map(b => sites.LABEL[b]).join(' + ')}` : '')
      : '\n\n(not set up yet — put this chat id in RELAY_SHARE_CHAT_REYVA' + (both() ? ', or RELAY_SHARE_CHAT_REYVA_EN for an English-only desk' : '') + ')';
    return tg.call('sendMessage', { chat_id: chat, text: `chat id: ${chat}\nyour user id: ${msg.from?.id}${hint}` });
  }
  const here = brandsIn(chat);
  if (!here.length) return;
  if (!allowed(msg.from, msg.chat)) {
    if ((/^\/\w+/.test(text) || Object.values(KB).includes(text)) && msg.from && !msg.from.is_bot) {
      const v = here.includes('reyva') ? 'RELAY_SHARE_APPROVERS_REYVA' : 'RELAY_SHARE_APPROVERS_REYVA_EN';
      return tg.say(`🔒 ${tg.esc(nameOf(msg.from))}, you're not on the desk list yet. Ask an admin to add your id <code>${msg.from.id}</code> to ${v}.`, msg.message_id, chat);
    }
    return;
  }

  // Fixed keyboard buttons and their /command twins.
  if (text === KB.help || /^\/(help|start)(@\w+)?$/.test(text)) return tg.call('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: HELP(), reply_markup: KEYBOARD });
  if (/^\/menu(@\w+)?$/.test(text)) return sendMenu(chat);
  if (text === KB.latest || /^\/latest(@\w+)?$/.test(text)) return sendLatest(chat);
  if (text === KB.status) return onMessage({ ...msg, text: '/status' });
  if (text === KB.link) {
    return tg.call('sendMessage', { chat_id: chat, text: linkPrompt(),
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: `https://${sites.EDITIONS[here[0]].site}/article/…` },
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  }

  // /pull <link> — a share card for any Reyva story, now. A reply to the
  // 🔗 prompt, or a Reyva link pasted on its own, does the same.
  const pull = /^\/pull(?:@\w+)?\s+(\S+)/.exec(text);
  const promptReply = msg.reply_to_message?.from?.is_bot && [LINK_PROMPT, LINK_PROMPT_BOTH].includes(msg.reply_to_message?.text);
  if (pull || (promptReply && text) || isReyvaLink(text)) {
    return pullAndCard(pull ? pull[1] : text.split(/\s+/)[0], chat, msg.message_id);
  }

  // /share <id> — a fresh card with a new caption; channels already posted stay ✅.
  const sh = /^\/share(?:@\w+)?\s+#?(\d+)/.exec(text);
  if (sh) {
    const item = await db.get(Number(sh[1]));
    if (!item || item.mode !== 'share' || !here.includes(item.brand)) return tg.say(`#${sh[1]} isn't one of this group's stories.`, msg.message_id, chat);
    try { await share.fromSource(item); } catch (e) { await tg.say(`⚠️ ${errText(e)}`, msg.message_id, chat); }
    return;
  }

  if (/^\/status(@\w+)?$/.test(text)) {
    const { CHANNELS } = require('../cs/lib/publishers');
    const parts = [];
    for (const b of here) {
      const s = await db.stats(24, 'share', b);
      const ch = Object.keys(CHANNELS).map(k => `${CHANNELS[k].ready(b) ? '✅' : '✖️'} ${CHANNELS[k].label}`).join('\n');
      const name = both() ? ` · ${sites.LABEL[b]}` : '';
      // When the automatic watch last looked, and what it found.
      const run = watcher.lastRun[b];
      const ago = run ? Math.max(0, Math.round((Date.now() - run.at) / 60000)) : null;
      const watch = !run ? '🔄 Auto-watch: not checked yet since the last restart'
        : run.error ? `⚠️ Auto-watch: last check ${ago} min ago failed — ${tg.esc(run.error)}`
        : `🔄 Auto-watch: checked ${ago} min ago — ${tg.esc(run.summary.replace(/^[a-z_]+: /, ''))}`;
      parts.push(`<b>Share cards${name}, last 24h</b>\ncards: ${s.share || 0}\nnot sent: ${s.new || 0}\n${watch}\n\n<b>Channels${name}</b>\n${ch}`);
    }
    return tg.say(parts.join('\n\n'), null, chat);
  }

  const replyTo = msg.reply_to_message?.message_id;
  // A reply to a ✏️ Edit caption prompt.
  if (replyTo && text && msg.reply_to_message?.from?.is_bot) {
    const cid = share.parseCaptionPrompt(msg.reply_to_message.text);
    if (cid) return editCaption(cid, text, nameOf(msg.from), msg);
  }
  // A reply to a share card replaces its caption.
  if (replyTo && text) {
    const item = await db.findByShareMessage(replyTo, chat);
    if (share.isLive(item)) return share.replaceCaption(item, text, nameOf(msg.from));
  }
}

router.post('/telegram/webhook', express.json({ limit: '1mb' }), (req, res) => {
  const secret = env('RELAY_WEBHOOK_SECRET');
  if (!secret || req.get('x-telegram-bot-api-secret-token') !== secret) return res.sendStatus(401);
  res.sendStatus(200);                              // ack first; Telegram retries slow webhooks
  const u = req.body || {};
  const job = u.callback_query ? onCallback(u.callback_query) : u.message ? onMessage(u.message) : null;
  if (job) job.catch(e => console.error('[relay] update failed:', e.message));
});

// ─── housekeeping: cards that didn't reach the group (three tries each) ──────
async function recover() {
  if (!deskChats().length) return;
  for (const item of await db.unsentShares(3)) {
    if (!BRANDS.includes(item.brand) || !groupOf(item.brand)) continue;
    try { await share.fromSource(item); } catch (e) { console.warn(`[relay] share card #${item.id} retry:`, e.message); }
  }
}

async function onNewShareStory(item) {
  try { await share.fromSource(item); }
  catch (e) { console.warn(`[relay] share card #${item.id}:`, e.message); }   // recover() retries it
}

async function init() { await db.init(); }

function startJobs() {
  if (!enabled()) { console.log('relay: disabled (set RELAY_ENABLED=1)'); return; }
  const missing = ['RELAY_TELEGRAM_BOT_TOKEN', 'RELAY_WEBHOOK_SECRET'].filter(k => !env(k));
  if (missing.length) { console.warn('relay: NOT started — missing', missing.join(', ')); return; }

  const host = env('RELAY_BASE_URL') || env('CS_BASE_URL');
  if (host) {
    tg.setWebhook(`${host.replace(/\/+$/, '')}/relay/telegram/webhook`, env('RELAY_WEBHOOK_SECRET'))
      .then(() => console.log('relay: webhook set'))
      .catch(e => console.error('relay: webhook failed —', e.message));
  } else {
    console.warn('relay: no RELAY_BASE_URL — the bot cannot receive taps or commands');
  }

  // Setup mode: the bot answers /id so the group id can be read off, but
  // nothing is watched or posted until RELAY_SHARE_CHAT_REYVA says where.
  if (!groupId()) {
    console.log('relay: SETUP MODE — bot online; send /id in the desk group, then set RELAY_SHARE_CHAT_REYVA');
    return;
  }
  // REYVA ENGLISH: a separate English group (RELAY_SHARE_CHAT_REYVA_EN) gets
  // the same "/" menu and keyboard; with none, English shares the main group.
  const extraChats = deskChats().filter(c => c !== groupId());
  // The "/" menu in the group, and the fixed keyboard posted once (MENU_VERSION
  // bumps re-post it when the buttons change).
  const MENU_VERSION = 1;
  tg.call('setMyCommands', { commands: COMMANDS, scope: { type: 'chat', chat_id: Number(groupId()) } })
    .catch(e => console.warn('relay: setMyCommands —', e.message));
  db.getBaseline('menu:reyva').then(v => {
    if (v === MENU_VERSION) return;
    return sendMenu(groupId(), '👋 Reyva Desk is on. New reyvaonline.com stories will arrive here as share cards.\n\nTap ❓ Help any time.')
      .then(() => db.setBaseline('menu:reyva', MENU_VERSION));
  }).catch(e => console.warn('relay: menu —', e.message));
  for (const chat of extraChats) {
    tg.call('setMyCommands', { commands: COMMANDS, scope: { type: 'chat', chat_id: Number(chat) } })
      .catch(e => console.warn('relay: setMyCommands (English) —', e.message));
    db.getBaseline('menu:reyva_en').then(v => {
      if (v === MENU_VERSION) return;
      return sendMenu(chat, `👋 Reyva Desk (English) is on. New ${sites.EDITIONS.reyva_en.site} stories will arrive here as share cards.\n\nTap ❓ Help any time.`)
        .then(() => db.setBaseline('menu:reyva_en', MENU_VERSION));
    }).catch(e => console.warn('relay: menu (English) —', e.message));
  }
  // English switched on in the main group: say so once.
  if (sites.enabled('reyva_en') && groupOf('reyva_en') === groupId()) {
    db.getBaseline('menu:reyva_en_here').then(v => {
      if (v === 1) return;
      return tg.say(`🔵 English is on: new ${tg.esc(sites.EDITIONS.reyva_en.site)} stories will arrive here too, as 🔵 REYVA · ENGLISH cards.`, null, groupId())
        .then(() => db.setBaseline('menu:reyva_en_here', 1));
    }).catch(e => console.warn('relay: English notice —', e.message));
  }

  const watchers = [{ mode: 'share', onNew: onNewShareStory }];
  const every = Math.min(Math.max(parseInt(env('RELAY_POLL_MINUTES'), 10) || 3, 1), 30);
  const run = label => watcher.tick(watchers)
    .then(r => { if (!String(r).split(' · ').every(p => /\b0 new\b/.test(p))) console.log('[relay]', r); })
    .then(recover)
    .catch(e => console.error(`[relay] ${label}:`, e.message));
  cron.schedule(`*/${every} * * * *`, () => run('tick'), { timezone: 'Indian/Maldives' });
  setTimeout(() => run('first tick'), 15000);
  console.log(`relay: Reyva desk on — checking ${BRANDS.map(b => sites.EDITIONS[b].site).join(' and ')} every ${every} min`);
}

module.exports = { router, init, startJobs, recover };
