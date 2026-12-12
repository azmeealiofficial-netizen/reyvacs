# Reyva Creative Studio

Branded social content for **Reyva Online** (reyvaonline.com): paste an
article link and get Reyva's news card (red or blue) ready to post, plus the
reel and video studios.

A standalone copy of VxD Super App's Creative Studio (`cs/`). The `cs/` and
`lib/` layout matches VxD on purpose, so a fix there can be carried here by
diff. Everything Reyva-specific is marked `REYVA` in the code; the main pieces:

| File | What |
|---|---|
| `cs/public/reyva-card.js` | Reyva's card layouts (news; quote is built but not offered yet) |
| `lib/reyva-article.js` | Reads articles from reyvaonline.com's JSON API |
| `lib/reyva-sites.js` | The two editions — Dhivehi (`reyva`) and English (`reyva_en`) |
| `cs/lib/share-targets.js` | `reyva` is the only masthead |
| `auth-core.js` | Stand-in for VxD login — **open access for now** |
| `relay/` | Telegram share desk — VxD's share-group flow, Reyva only |

## Run on the home server

```bash
cp .env.example .env      # set POSTGRES_PASSWORD, CS_ANTHROPIC_API_KEY, COOKIE_SECRET, CS_LOCK_CODE
docker compose up -d --build
```

Point `reyva.azmee.dev` at port 3000 on the reverse proxy. Health check: `/health`.

## Run locally

```bash
npm install
DATABASE_URL=postgres://user:pass@localhost:5432/reyva npm start
```

## Telegram share desk

Every new reyvaonline.com story arrives in the desk group as a share card:
the studio's red card (drawn on the server by the studio's own
`reyva-card.js`), an AI caption, a tick per configured channel and
📣 Share. VxD Super App's share-group flow (`relay/share.js` unchanged);
no rewrite or newsroom desk.

Cards arrive **blue** (the normal card); 🎨 on a card switches it to red and
back, until anything has been shared. A fixed keyboard sits under the message
box (🔗 Share a link · 📰 Latest stories · 📊 Status · ❓ Help), and "/" lists
the commands: `/latest`, `/pull <link>`, `/share <id>`, `/status`, `/menu`,
`/help`, `/id`. Pasting a Reyva link on its own also makes a card. Reply to a card to replace its caption, or ✏️ Edit caption
with `old → new` lines to fix a word. Posting from the studio ticks the
story's card.

## English edition

Reyva's English site, reyvaonline.com/eng, is a second masthead, `reyva_en`.
It is on by default (`REYVA_EN_SITE` changes the address, or `off` turns it
off):

- **Studio:** English links load into a **REYVA EN** edition: the same card,
  set left-to-right in Poppins, with English AI fields and captions. The
  Edition switch appears on the Photo Post panel. Reels and video stay Dhivehi.
- **Desk:** English stories arrive as 🔵 REYVA · ENGLISH cards with English
  captions, in the same group (or `RELAY_SHARE_CHAT_REYVA_EN`). 📰 Latest
  lists each site; pasted links and `/pull` work for either.
- **Channels:** English posts to the same Facebook Page, Telegram channel, X
  and Viber as Dhivehi. Setting a `…_REYVA_EN` channel gives English its own
  account for that one. English tweets on Reyva's IFTTT key count against
  Reyva's monthly X allowance.

Articles come from reyvaonline.com's API with `lang=en` (`REYVA_EN_API`
overrides it). See the "English edition" block in `.env.example`.

Setup: see the "Telegram share desk" block in `.env.example`. The first check
after switching on only notes the stories already up; cards start with the
next story.

**How new stories are found:** every few minutes the desk reads each site's
newest-stories list and cards every story it has not seen before, whatever
its publish date says (stories it has looked at are kept in `relay_seen`).
Old stories that reappear in the list (over 36 h old) are ignored; a story
that won't load yet is retried on the next checks without holding up the
rest. `/status` shows when each site was last checked and what was found.
