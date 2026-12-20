# Module Asset Inventory & Audience Policy

Chunk M1 of the module-asset work: a typed **Module Asset Manifest** so the engine
knows which handouts, battle maps, scene images, and tokens are **player-safe** vs
**GM-only** (never posted to the player Discord chat).

- Schema (typed contract): `src/schema/module-asset.ts`
  (`ModuleAssetSchema`, `ModuleAssetAudienceSchema`, `ModuleAssetKindSchema`)
- Tests: `tests/schema/module-asset.test.ts`
- Source docs: `docs/fort-caen/`, `docs/a-grave-mistake/`,
  `docs/skywrecked-heist/`, `docs/the-web-of-lies/`

## The hard safety invariant

1. **Every asset has `audience: 'player' | 'gm_only'.** No unclassified assets —
   the schema rejects a missing/invalid audience.
2. **Labeled GM maps / secret reveals are `gm_only`** — e.g. `dm ship map.png`,
   `Underground Crypt Labeled`, the maze *guide* version. They are never posted to
   the player chat.
3. **Player handouts & unlabeled maps are `player`** — and each carries:
   - `triggerHint` — *when* to show it (required by the schema for `player` assets),
   - `contextForLlm` — a concise description of *what the image depicts*, so the
     LLM understands the image before showing it (required by the schema).

Decision rule for maps: **labeled / dm-prefixed / solution guides → `gm_only`;
unlabeled maps and handouts → `player`.** Placement letters that ride in scene
prose (not printed on the map) do not make a map labeled.

## Where binaries live

Large binaries stay **out of git** (precedent: skywrecked-heist Conversion Note 25
— "`dm ship map.png` (44 MB) + asset PNG/JPGs — asset references only; not
committed"). Two supply paths, recorded in each asset's `source` field:

- **`LYRIAN_ASSETS_DIR`** — env-var override (same pattern as `LYRIAN_SOURCE_DIR`
  for the wiki data), default `<repo>/assets/`, gitignored. Layout:
  `assets/<module-slug>/<filename-as-printed>`. Example:
  `LYRIAN_ASSETS_DIR=assets/skywrecked-heist/dm ship map.png`.
- **Hosted URLs** — assets the modules already source externally: the Lyrian
  website bestiary monster images and the Lyrian Peninsula Map ("provided by The
  Lyrian Chronicles TTRPG Discord Server"). `source` holds the URL.
- **Text-only handouts** (letters, journals, menus, quotes, the Fort Caen
  player brief) have no binary — `source` is omitted and the content lives in the
  module doc / bootstrap JSON.

## Inventory

Asset counts per premade:

| Premade | player | gm_only | total |
|---|---|---|---|
| fort-caen | 1 | 0 | 1 |
| a-grave-mistake | 16 | 1 | 17 |
| skywrecked-heist | 7 | 1 | 8 |
| the-web-of-lies | 6 | 1 | 7 |
| **Total** | **30** | **3** | **33** |

No `scene_art` references exist in the four premades (the modules reference maps,
handouts, crew/monster images — no standalone scene illustrations); the `scene_art`
kind is reserved in the schema for future scene art. Audio (a-grave-mistake
Appendix 6 music tracks) is out of scope for the four asset kinds.

### fort-caen (Trouble At Fort Caen) — 1 asset

The module ships **no image, map, or handout binaries** — the only asset-shaped
reference is the bootstrap `player_brief.handout` text.

| id | name | kind | audience | source | triggerHint / contextForLlm |
|---|---|---|---|---|---|
| `fort-caen-player-brief` | Player brief (trimmed day-one handout) | handout | **player** | bootstrap JSON `player_brief.handout` (text-only) | trigger: session start, before Scene 1. context: adventurers summoned to Fort Caen as the Gao Festival approaches; caravans vanishing; guard captain Mickey Dastardly (heart of gold) awaits at the Bread and Beer. |

### a-grave-mistake — 17 assets

Player handouts are printed in § Player Handouts; maps are Appendix 2/3 battle
maps; the labeled crypt placement is a separate GM artifact; monster tokens come
from the Lyrian website (§ Monster Statistics: "You can use the monsters' images
in the website for your tokens").

| id | name | kind | audience | source | triggerHint / contextForLlm |
|---|---|---|---|---|---|
| `agm-handout-lyrian-peninsula-map` | Player Handout 1: The Lyrian Peninsula Map | handout | **player** | hosted (Lyrian Chronicles TTRPG Discord Server) | trigger: adventure start, orientation before travel to Rinka. context: map of the Lyrian Peninsula showing Rinka, Pinetree, and the road west to the woodcutter's house. |
| `agm-handout-letter-of-investigation` | Player Handout 2: The Letter Of Investigation | handout | **player** | text (module § Player Handouts) | trigger: guild commission scene (adventure start). context: letter from Guild Commissioner Lizbeth W. Blanche commissioning the investigation of the Woodcutter's House. |
| `agm-handout-inscription-journal` | Player Handout 3: The Inscription Journal | handout | **player** | text (module § Player Handouts) | trigger: Scene 5 — skeletal remains + journal found at the crypt door. context: journal of an ancestor-burial-ground searcher; contains a death riddle and its Ancient Demonic Script translation (DE — Death). |
| `agm-handout-locking-seal` | Player Handout 4: The Locking Seal (The Black Diadem) | handout | **player** | text (module § Player Handouts) | trigger: Scene 5 — party examines the sealed crypt door. context: parchment inscribed with the Kiraran 'Lock' character — a Tier 1 Bounding Field that prevents opening. |
| `agm-handout-ancient-demonic-script` | Ancient Demonic Script | handout | **player** | printed module image (binary via LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 5 — GM note: "Show **Ancient Demonic Script** as a handout" when the parchment seal is examined. context: the ominous symbol + eerie message on the crypt-door parchment, in Ancient Demonic Script. |
| `agm-map-forgotten-cemetery` | Appendix 2: The Forgotten Cemetery (battle map) | battle_map | **player** | printed module appendix (binary via LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 4 — "bring the characters to the battlemap". context: 75×75 ft cemetery — crumbling tombstones, mist, skeletal trees, lone crypt entrance at the far end. Unlabeled. |
| `agm-map-underground-crypt` | Appendix 3: The Underground Crypt (battle map) | battle_map | **player** | printed module appendix (binary via LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 6 — "bring the characters to the battlemap". context: 75×100×30 ft crypt — pillars with green-flame sconces, Bones Pile, Study Table, Ritual Sacrifice platform, Shrine of Heira. Unlabeled. |
| `agm-map-underground-crypt-labeled` | Underground Crypt Labeled (GM's Guide placement) | battle_map | **gm_only** | printed module (binary via LYRIAN_ASSETS_DIR when supplied) | GM reference for the climax Grave Guard placement: Liliana (A), Tamasvie (B), gargoyles (C), wight (D), ghouls (E), zombies (F). Labeled artifact — never posted to player chat. |
| `agm-token-brute` | Brute (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: when the Brute appears (combat token). context: Brute token art from the website bestiary. |
| `agm-token-skeleton` | Skeleton (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: when the Skeleton appears. context: Skeleton token art. |
| `agm-token-zombie` | Zombie (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: when the Zombie appears. context: Zombie token art. |
| `agm-token-ghoul` | Ghoul (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: when the Ghoul appears. context: Ghoul token art. |
| `agm-token-wight` | Wight (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: when the Wight appears. context: Wight token art. |
| `agm-token-gargoyle` | Gargoyle (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: Hidden Presence / Gargoyle Chase — "show the monster image for visual context" (bootstrap scene note). context: Gargoyle token art. |
| `agm-token-necromancer` | Necromancer (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: when the Necromancer (Tamasvie Murta) appears. context: Necromancer token art. |
| `agm-token-skeletal-monstrosity` | Skeletal Monstrosity (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: when the Skeletal Monstrosity appears. context: Skeletal Monstrosity token art. |
| `agm-token-wraith` | Wraith (website monster image) | token | **player** | hosted (Lyrian website bestiary) | trigger: when the Wraith appears. context: Wraith token art. |

### skywrecked-heist — 8 assets

All image references are printed in § Ship Map Labels + Conversion Note 25
("asset references only; not committed — huge binaries stay out of git").

| id | name | kind | audience | source | triggerHint / contextForLlm |
|---|---|---|---|---|---|
| `swh-map-dm-ship` | `dm ship map.png` (44 MB) | battle_map | **gm_only** | assets/skywrecked-heist/ (LYRIAN_ASSETS_DIR when supplied) | Labeled deck map of The Vengeance Gale; room labels in § Ship Map Labels (module typos preserved). Never posted to player chat. |
| `swh-map-flying-ship-decks` | `Flying Ship (Decks).jpg` | battle_map | **player** | assets/skywrecked-heist/ (LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 2 — party lands on Deck 1 ("custom map"). context: unlabeled deck plan of the prototype skyship The Vengeance Gale. |
| `swh-token-captain-slarix` | `Captain.png` | token | **player** | assets/skywrecked-heist/ (LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 4 — crew confrontation. context: Captain Slarix, the Emberwake (salamander leader, boss). |
| `swh-token-flintbun` | `bomber rabbit.png` | token | **player** | assets/skywrecked-heist/ (LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 4. context: Flintbun Quickpaw (rabbitfolk bomb artist). |
| `swh-token-skree` | `Harpy.png` | token | **player** | assets/skywrecked-heist/ (LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 4. context: Skree the Cloud-Eye (harpy navigator / wind oracle). |
| `swh-token-glup` | `slime pir.png` | token | **player** | assets/skywrecked-heist/ (LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 4. context: First Mate Glup (slimefolk). Filename typo preserved. |
| `swh-token-tank-pi` | `tank pi.png` | token | **player** | assets/skywrecked-heist/ (LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 4. context: inferred — Ogaru the Gentle Gloom (oni; prints "Tank Abilities"). Verify when binaries are supplied. |
| `swh-token-cook` | `cook.png` | token | **player** | assets/skywrecked-heist/ (LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 4. context: inferred — Ogaru (oni cook / morale officer). Nia Gravebell (Dullahan quartermaster) has no confirmed image; verify when binaries are supplied. |

### the-web-of-lies — 7 assets

| id | name | kind | audience | source | triggerHint / contextForLlm |
|---|---|---|---|---|---|
| `twol-handout-opening-quote` | Handout quote (Charles Adams) | handout | **player** | text (module front matter) | trigger: session zero / module front matter. context: "Normal is an illusion. What is normal for the spider is chaos for the fly." |
| `twol-handout-food-menu` | Food Menu (handout) | handout | **player** | text (module § Food Menu) | trigger: tavern scene before the expedition (The Offer). context: menu — +5 temporary health per dish for 8 h (max 20); Military Rations 50 Clim, 7× stock. |
| `twol-handout-square-maze-puzzle` | Square Maze Map Puzzle 24W×24L | handout | **player** | printed module (binary via LYRIAN_ASSETS_DIR when supplied) | trigger: Exploration task "Map Outlining" — 30-second trace. context: maze puzzle handed to players; trace entrance→exit from the GM's mark. |
| `twol-handout-square-maze-guide` | Square Maze Map Puzzle — guide version | handout | **gm_only** | printed module (binary via LYRIAN_ASSETS_DIR when supplied) | GM solution reference for Map Outlining. Never posted to player chat. |
| `twol-map-spider-cave` | The Spider Cave 18W×18L×6H (battle map) | battle_map | **player** | printed module (binary via LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 3 — "Bring the characters to the battlemap". context: spider cave; party in a 15×15 box, giant spiders at (A)–(F), Haldren + Enri inside the box. Unlabeled — placement letters ride in scene prose. |
| `twol-map-chasm-of-malice` | The Chasm Of Malice 25W×25L×6H (battle map) | battle_map | **player** | printed module (binary via LYRIAN_ASSETS_DIR when supplied) | trigger: Scene 5 — Chasm Of Malice battle map. context: chasm cavern — pillars, web combs, skylight holes; Malias Cain (A) protected by three Giant Spiders (B)–(D). Unlabeled. |
| `twol-handout-fiendish-lodestone` | Player Handout 6: The Fiendish Lodestone | handout | **player** | printed module (binary via LYRIAN_ASSETS_DIR when supplied) | trigger: Secret Ending "An Ancient Malice" — "(Show Player Handout 6: The Fiendish Lodestone.)". context: fiendish lodestone siphoning the Great Forests of Easter's magic via astra corruption. |

> Note: the module references Player Handouts 1–5 by number but reproduces only
> #6 in the converted text; the food menu and the opening quote are plausibly
> among the unreproduced handouts. Reconcile when the printed handout set is
> supplied.

## Follow-ups (not this chunk)

- Machine-readable manifest JSON (and wiring asset refs into the four bootstrap
  JSONs) — the schema is the typed contract; the doc above is the human manifest.
- Supplying the binaries themselves under `LYRIAN_ASSETS_DIR` / hosted URLs.
- Verifying the two inferred skywrecked crew-token mappings (`tank pi.png`,
  `cook.png`) against the supplied images.
