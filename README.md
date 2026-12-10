# The Good Ventures Online

Play [The Good Ventures](https://gamificationglobal.com/goodventures/) in the browser. Someone creates a room, the others join with a five-letter code, and everyone talks over their own video call. Facilitators can join as spectators who watch the table without a hand.

- **Light:** plain JavaScript, no framework and no game engine. The page downloads about 110 KB (compressed, fonts included), plus about 40 KB of card data when you join a room. Card images are optional.
- **Server-run rooms:** each room is a Cloudflare Durable Object. It holds the real game state, so hands and Secret Missions stay private, and players who drop out can rejoin their seat. Rooms delete themselves after 12 idle hours.
- **Content from your sheet:** the game reads the card spreadsheet as it is.
- **Free to run:** Cloudflare's free Workers plan includes Durable Objects (100,000 requests a day). A turn-based card game uses very few.

## What's in the folder

```
public/                 the web app (served as static files)
  index.html
  css/style.css         all styling: colours, sizes, layout
  js/app.js             the interface
  js/cardview.js        how a card is drawn (sheet data, or your images)
  js/net.js             connection to a room, and the pass-and-play mode
  js/shared/            used by both the server and the browser:
    rules.js            ← every number: actions, hand limit, scoring, votes needed
    engine.js           the rules of the game
    analysis.js         helpers that read a company row
    missions.js         ← the Secret Mission checks
    cards.js            reads the card sheet
  icons/                Field, Risk, Magic and Mission icons (replace with your own SVGs, same names)
  fonts/                Bricolage Grotesque and Barlow Condensed (SIL Open Font License)
src/worker.js           the server: API, rooms, card loading
data/cards.csv          copy of the card sheet, used when no published sheet is set
test/                   rule tests and a server check
tools/simulate.js       bots play hundreds of games (balance numbers, bug hunting)
tools/build-demo.mjs    builds dist/demo.html, a single-file pass-and-play version
wrangler.jsonc          Cloudflare settings ← your sheet URL, image URL, etc.
```

## Put it online (once, about 15 minutes)

1. Install [Node.js](https://nodejs.org) (version 20 or newer) and create a free [Cloudflare account](https://dash.cloudflare.com/sign-up).
2. In this folder, run:
   ```
   npm install
   npx wrangler login        # opens the browser to connect your Cloudflare account
   npm run deploy
   ```
3. Wrangler prints the address, for example `https://good-ventures.<your-subdomain>.workers.dev`. The game is live there.
4. Optional: to use an address like `play.gamificationglobal.com`, open the Worker in the Cloudflare dashboard and add a Custom Domain in its settings. This needs the domain's DNS on Cloudflare. Otherwise, keep the workers.dev address: the embed works the same way.

To publish any later change, run `npm run deploy` again.

## Embed it on your website

Paste this into a Custom HTML block (WordPress) or the equivalent in your site builder:

```html
<iframe src="https://good-ventures.<your-subdomain>.workers.dev/"
        title="The Good Ventures"
        style="width:100%; height:90vh; min-height:640px; border:0; border-radius:12px"
        allow="clipboard-write"></iframe>
```

The "Copy invite link" button gives a link to the game address itself, not to your website page. A room code typed on your page works just as well.

## Edit the cards

### From your Google Sheet (recommended)

The game reads your sheet without needing a login: you publish just the card tab as CSV.

1. In the sheet: **File → Share → Publish to the web**.
2. Choose the card tab (not "Entire document"), and **Comma-separated values (.csv)**. Click **Publish** and copy the link.
3. In `wrangler.jsonc`, set `"CARDS_CSV_URL": "<that link>"` and run `npm run deploy`.

Anyone with that link can read that one tab, which is fine for CC-licensed card text. Your other tabs stay private.

From then on, edits to the sheet reach **new rooms** within a few minutes: Google republishes the CSV, and the game re-reads it at most every 5 minutes. A room that is already open keeps the cards it started with, so a game is never changed halfway. The host's "Play again in this room" also loads fresh cards. If the sheet can't be read, the game falls back to `data/cards.csv`.

To check what the game reads, open `https://<your-game-address>/api/cards`. It lists the cards, deck counts and any warnings (for example a Craft without a Field).

### What the game reads from each column

| Column | Used for |
|---|---|
| `ID` | Permanent card identity, and the image file name. Never reuse or change an ID. |
| `Copies` | Number of copies in the deck. |
| `Title`, `Flavour` | Text shown on the card. `<br>` in a title becomes a line break. |
| `Deck` | AUDIENCE, VENTURE, CRAFT, PRINCIPLE, SUPPORT, GLOBAL PROBLEM or MISSION. REFERENCE cards are skipped. |
| `Alt` | MAGIC or RISK marks the special cards; empty means a regular card. |
| `Alt2` | For Magic: which card it combos with (`PLAY WITH VENTURE`, `CRAFT TO PRINCIPLE`…). |
| `Effect` | For Magic: `ROW IMMUNE TO RISK`, `BROWSE DECK FOR …`, `USE … AS …`. For Risks: `DISABLE TOP …`. The game follows this text, so a new Magic or Risk written the same way works with no code change. |
| `Field` | ♟ ♻ ⚡ 💡 💼 ♣ for Crafts and Supports, and the four Fields of a Global Problem. |
| `ImageVersion` | *(optional, add it if you use images)* Change it whenever you upload new art for that card. This makes browsers fetch the new image instead of showing a cached one. |
| `Details` | *(optional, online version only)* A longer explanation shown when a player opens a card to read it, in place of the short card text. It also appears under a Secret Mission when a player picks one during setup, and as "Read more" when a card is selected. Leave it empty to show the card's own text. |

Other columns (Version, Special, DeckOriginal, TitleOriginal…) are ignored. Add new columns at the end of the sheet, so that anything else reading it by column position (such as a print template) is unaffected.

**Formatting the Details text:** a line break inside the cell stays a line break. An empty line starts a new paragraph. Lines starting with `- ` become a bulleted list, and `**text**` is shown in bold. Everything else appears as plain text.

**Secret Missions:** the text comes from the sheet, and the check lives in `public/js/shared/missions.js`, keyed by card ID. A mission ID that has no check there (TREEHUGGER, or any new mission) becomes a manual mission: at the end of the game, its holder says whether they accomplished it, and the table sees the answer.

## Card images

Without images, the game draws each card from the sheet data in the deck colours. To use your own designs:

1. Upload them to a folder on your server, named by card ID: `045.jpg`, `046.jpg`… The IDs are the ones in the sheet, keeping the leading zeros.
2. Add **one back per deck**: `back-audience.jpg`, `back-venture.jpg`, `back-craft.jpg`, `back-principle.jpg`, `back-support.jpg`. Draw piles must not reveal which card is on top, so backs can't be per card.
3. Set `"IMAGE_BASE_URL": "https://yoursite.com/path/to/cards/"` in `wrangler.jsonc` and deploy. The `IMAGE_FRONT` and `IMAGE_BACK` patterns let you use other names, such as `{id}-front.webp`.

Suggested export: about 600 px wide, JPG quality ~80 or WebP, so roughly 40–80 KB each. Images load only when a card is on screen, and browsers keep them cached afterwards. If an image fails to load, the drawn version shows instead. Players can turn card art off in the game's top bar.

## Change the rules

- Numbers (actions per turn, hand limit, market size, scoring, approvals needed per player count, when the third-Risk choice starts) are in `public/js/shared/rules.js`.
- Rule logic is in `public/js/shared/engine.js`, which is commented section by section.
- After a change, run `npm test` (rule tests, including 75 bot games checked for lost or duplicated cards) and deploy.
- `npm run simulate -- 300 4` plays 300 four-player bot games and prints game length and where the points come from. The bots are naive, so treat the numbers as rough, but they are useful for spotting outliers after a rule change.

## Try it locally

```
npm run dev                 # http://127.0.0.1:8787
```

The home page has buttons for 3, 4 or 5 seats on one screen (pass-and-play), which runs the same rules without a room. To check the server, keep `npm run dev` running and, in a second terminal, run `node test/server.e2e.mjs`. It creates a room, joins three players and a spectator, plays some turns and tests reconnecting.

`npm run build:demo` writes `dist/demo.html`: the whole game in one 220 KB file, pass-and-play only.

## Rulings built into this version

These follow the manual (version 3.3.1, as updated with these rulings) and your answers. Where both are silent, the choice is listed here. Each is a small change in `engine.js`, and the two marked *setting* are switches in `rules.js`.

- A Risk drawn from a pile doesn't use up the Draw action (*setting* `drawnRiskKeepsAction`). Risks revealed when the Open Market refills don't affect actions: the action was used to take the card or change the row.
- A Magic combo is its own action (it does not join an open Play action). A card can hold only one Magic. A combo can be taken back into the hand for one action (manual FAQ).
- Swap moves Magic with its card: to another company, or back to the hand if the card goes to the hand or the Open Market. A card changed by Magic (Storytelling, Ethics First) can't go to the Open Market. Swap can also move a card into an empty slot of another unfinished company. A slot holding a Risk is not empty: a Risk is overcome only with a new card from the hand. A card that overcame a Risk stays with it.
- After a rejected pitch, the Audience and any Risk stay, with the card it disabled, the card that overcame it, and any Magic on those. The cards played back can be any from the hand. Then the turn ends (*setting* `rejectedPitchEndsTurn`, following the manual's "End your turn with 3 cards max at hand").
- Ethics First counts as a wild Craft (any Support). Like Jokers and Storytelling, it doesn't count for the +1 Craft Field bonus.
- "Contributing" (+6) means any complete company whose Field appears on the Global Problem.
- Players choose their Secret Missions from all the missions still available, in setup order.
- The host can skip the turn of a player who dropped out, decide a vote that is stuck, and pass the host role on when they disconnect.

## Licences

- Code: GNU AGPL-3.0 (see `LICENSE`). If people play your deployed version, the AGPL asks you to offer them the source code. Put the repository's address in `SOURCE_URL` in `wrangler.jsonc`, and a "source code" link appears in the game.
- Game content (card texts, rules): The Good Ventures © 2025 Antonios Triantafyllakis, Vivien Farkas, Ireneusz Głuski, CC BY-NC-SA 4.0.
- Fonts: SIL Open Font License 1.1 (`public/fonts/LICENSE-fonts.txt`).
