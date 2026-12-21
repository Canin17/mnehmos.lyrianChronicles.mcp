# Audit — Battle Map & Discord Panels (`final-hacks-audit`)

**Date:** 2026-12-20 · **Auditor:** Orca worker `final-hacks-audit` (task_bf47bcd1ff70)
**Headline verdict: PASS** — 4 real defects found and fixed (2 engine, 2 bot), 0 blocking issues, 6 WARN notes below.

## Scope & baseline

| Repo | Range | Notes |
| --- | --- | --- |
| `lyrianChronicles.mcp` (Stream A) | `5ea9fe5..6366bd3` (`Canin17/mcp-quest-journal`) **+ `e294aa3`** BM-A5 amendment from `Canin17/mcp-map-overlays` | The two branches diverge after `2c27e54`; the amendment was cherry-picked onto the audit worktree as `dd4461a` (clean auto-merge — the only overlapping file is `src/server/consolidated/contracts.ts`). Audited state: `161f6d2`. |
| `TomoriBot` (Stream B) | `7937ce85c..782f86857` (`Canin17/tomori-discord-panels`) **+ `3f24c22db`** (uncommitted-at-audit-start WIP, committed mid-audit: drop tracker Next Turn button, portrait turn strip, knip export trims) | Audited state: `e2616aaf6`. |

`run_9a0d1d836ec7` resolves in neither repo as a git ref (it is an Orca run label); the audit baseline is therefore the merge-base with `main` (`5ea9fe5` / `7937ce85c`).

Changed surfaces covered: engine `discord-battlemap.ts`, `discord-combat-tracker.ts`, `discord-secret-prompt.ts`, `discord-quest-journal.ts`, `discord-components.ts`, `combat-map.ts` (BM-A3/A4/A5 actions), `combat-manage.ts` (`discord_tracker`), `quest-manage.ts` (`discord_journal`), `scene-manage.ts` (`prompt_secret`), `scene.repo.ts` (`findSealedEntry`); bot `lyrianBattleMapRenderer.ts`, `lyrianBattleMapAssets.ts`, `lyrianTokenImageStore.ts`, `lyrianTrackerPanel.ts`, `lyrianQuestPanel.ts`, `lyrianSecretPanel.ts`, `lyrianPanelCommon.ts`, the four `lyrian*Routes.ts` + `lyrian*Delivery.ts`, `lyrianTokenImageTool.ts`, `toolLoop.ts` intercepts, `router.ts`, locales, pipeline docs.

## Verdict summary

| # | Item | Verdict |
| --- | --- | --- |
| 1 | Shortcuts / hacks / swallowed errors | **PASS** (1 WARN, 1 FIXED) |
| 2 | `withComponents: true` on every component message | **PASS** |
| 3 | `deferUpdate()` / `deferReply({ ephemeral })` before MCP or image work | **PASS** |
| 4 | Unique custom_ids (zero Discord 50035) | **PASS** |
| 5 | Zero Private Copy buttons | **PASS** |
| 6 | Zero player-clickable `regen` buttons | **PASS** |
| 7 | Zero player-clickable `next_turn` buttons | **PASS** (1 WARN) |
| 8 | Concealed enemies never leak (map / turnOrder / inspect / tracker) | **FIXED** (D1) + PASS |
| 9 | `hideNpcInfo` hides exact NPC/enemy HP | **PASS** |
| 10 | Sealed secret `contents` never leak in teaser/summary | **PASS** |
| 11 | `gm_only` assets never leak (`discord_map` / `show_asset`) | **PASS** |
| 12 | `validateRemoteUrl` on every remote URL | **PASS** |
| 13 | Filenames sanitized against path traversal | **PASS** |
| 14 | Wire contract: `discordBattleMap` v3 (overlays/turnOrder/healthBand/elevationFt) | **PASS** |
| 15 | Wire contract: `discordCombatTracker` / `discordSecretPrompt` / `discordQuestJournal` | **FIXED** (D3) + PASS |
| 16 | JSON block tags + extraction regexes | **PASS** |

---

## 1. Shortcuts / hacks / swallowed errors

**PASS.** The four engine payload builders are pure (no I/O, no try/catch at all — trust-boundary validation is zod-at-the-edge + `assertUniqueDiscordCustomIds`); every catch in the changed engine files is pre-existing (`combat-manage.ts:110` terrain JSON preprocess, `:367`/`:599`/`:1405` wrapper, `quest-manage.ts:429` item-grant fallback, `combat-map.ts:1151` wrapper). No `TODO`/`FIXME`/`HACK` in any new file. Every magic number carries a rationale comment (renderer constants `lyrianBattleMapRenderer.ts:60-119`, engine limits `discord-battlemap.ts:157-166`, `discord-combat-tracker.ts:132-144`).

- **WARN (W1):** the four bot extractors silently `catch { return null; }` on malformed JSON (`lyrianTrackerPanel.ts:106-110`, `lyrianQuestPanel.ts:148-152`, `lyrianSecretPanel.ts:96-100`, `lyrianBattleMapRenderer.ts:1166-1170`). Mitigated by house recipe (pure renderers, no logging) + the delivery-side marker WARN (§5, D4 made it uniform across all four deliveries).
- **WARN (W2):** `lyrianBattleMapAssets.ts:62-67` — `readCachedBattleMapBackground` swallows the sharp validation error without logging, while the write path `encodeBattleMapPng` (`:91-99`) logs. Cache-miss path (corrupt cache = expected state), and `lyrianTokenImageStore.ts` `loadLyrianTokenImage` uses the same silent pattern. Accepted; log only if cache corruption becomes a real debugging need.
- **FIXED (D2):** two stale BM-A2-era comments claimed three map buttons after BM-A5 dropped regen — `discord-battlemap.ts:348` ("all three map buttons are secondary") and `:884` ("the three map buttons (BM-A2 shape unchanged)"). Corrected in `d099383`.

## 2. `withComponents: true` on every component message

**PASS.** All five Lyrian persona deliveries pass it: `lyrianBattleMapDelivery.ts:57`, `lyrianTrackerDelivery.ts:39`, `lyrianSecretDelivery.ts:39`, `lyrianQuestDelivery.ts:39`, plus the pre-existing `lyrianSheetDelivery.ts:39`. Interaction-route `editReply` calls (in-place edits) correctly do not need it.

## 3. Deferral before MCP / image work

**PASS.** Every route defers before the trust boundary, and malformed custom ids fail BEFORE the defer (pinned by the route suites' `deferred === false`):

- `lyrianBattleMapRoutes.ts:188` `deferUpdate()` before MCP + background/portrait fetch + PNG render; the token-inspector select defers EPHEMERALLY at `:160` (`deferReply({ flags: MessageFlags.Ephemeral })`) so a player inspecting a token never hijacks the channel.
- `lyrianTrackerRoutes.ts:67` `deferUpdate()` (comment `:66` states the 3s-token rationale).
- `lyrianQuestRoutes.ts:68` `deferUpdate()`.
- `lyrianSecretRoutes.ts:59` `deferUpdate()` before the reveal + re-post pair.

## 4. Unique custom_ids (zero Discord 50035)

**PASS.** Engine side: `assertUniqueDiscordCustomIds` (`discord-components.ts:79`) runs in all four builders before returning — `discord-battlemap.ts:994` (both the inspector select row and the button row), `discord-combat-tracker.ts:421`, `discord-secret-prompt.ts:246`, `discord-quest-journal.ts:374` (select + the DISTINCT `:refresh`-suffixed button). Bot side: `refineUniqueCustomIds` schema superRefine (`lyrianBattleMapRenderer.ts:288`, impl `:171-189`) + `collectLyrianPanelComponents` duplicate/oversize rejection (`lyrianPanelCommon.ts:129-140`). A collision throws at build time naming the offender, never as an opaque Discord 400.

## 5. Zero Private Copy buttons

**PASS.** No engine payload in this range emits one; the bot drops any that arrive via `PRIVATE_COPY_PATTERN` (`lyrianPanelCommon.ts:55-63`, applied in every panel's schema transform, e.g. `lyrianTrackerPanel.ts:42`, sheet panel `transform(dropPrivateCopyButtons)`). Pinned by `lyrianQuestPanel.test.ts` ("drops Private Copy buttons") and the sheet suite.

## 6. Zero player-clickable `regen` buttons

**PASS.** BM-A5 (`e294aa3`/`dd4461a`) dropped the New Map button from the rendered row: engine `DISCORD_BATTLEMAP_ACTIONS = ['refresh', 'legend']` (`discord-battlemap.ts:75`), `regen` left the customId vocabulary (encode throws, parse returns null), and the `regen_background` TOOL action stays LLM-controlled. The bot's vocabulary matches — `LYRIAN_MAP_ACTIONS = ["refresh", "legend", "inspect"]` (`lyrianBattleMapRenderer.ts:29`), so a stale regen click fails with the map error receipt. Description surfaces were renumbered by the amendment (`combat-map.ts:874`, `:966`, `contracts.ts` capability).

## 7. Zero player-clickable `next_turn` buttons

**PASS.** `3f24c22db` drops the engine's Next Turn button at the bot schema — `dropNextTurnButtons` (`lyrianTrackerPanel.ts:35-39`) via `.transform()` (`:42`), rationale comment: "The LLM advances turns itself". The route's `next_turn` handling (`executeNextTurn`) was removed in the same commit; a stale next_turn click falls through to the refresh path. The engine still emits the button and keeps the `next_turn` alias on `advance` (`combat-manage.ts:378`) — schema keeps the engine's shape, mapping carries the bot's display policy (house recipe).

- **WARN (W3):** engine LLM guidance still advertises the button — `combat-manage.ts:1163` ("🔄 Refresh / ⏭ Next Turn / 🗺️ Map buttons"), `:1168` description, `:1213` tool text. Accurate for the ENGINE payload (which still carries it) but the posted panel shows Refresh/Map only; the LLM could reference a button players don't see. Nice-to-have: renumber to "🔄 Refresh / 🗺️ Map (turns advance via combat_manage advance)".

## 8. Concealed enemies never leak

**PASS after FIX (D1).** `isEnemy && presenceConcealed` (Presence Concealment, RB L818) is filtered before anything renders:

- `discord_map`: tokens array, embed legend, turn indicator, and the inspector select options all build from the visible set (`discord-battlemap.ts:923-929`; pinned by `discord-battlemap.test.ts:278-317`).
- `turnOrder`: visible-set membership filter (`discord-battlemap.ts:971`, emitted `:1011` only when non-empty; test `:870`).
- `discord_tracker`: combatants + embed + active marker (`discord-combat-tracker.ts:447-452`; `resolveTrackerActiveId` `:299-306` takes the visible set; tests `:204-235`).
- `inspect_token`: concealed tokens are reachable only by explicit GM id (the select never lists them); a concealed enemy inspects to the hidden card (name/label/position/faction/band/conditions — no exact stats, `combat-map.ts:563+`).
- **FIXED (D1):** `resolveActiveTokenId` checked the ALL-participants set, so a concealed enemy holding the turn leaked its id through `payload.activeTokenId` — contradicting the field's own doc ("Present only when a VISIBLE participant holds the turn", `discord-battlemap.ts:392-393`) and the tracker's symmetric rule. The builder now computes `visibleIds` once and passes it in (`:712-721`, call `:925`). Commit `d099383`; RED = the extended pin at `discord-battlemap.test.ts:315-317` failed (`activeTokenId` was `'e-hidden'`).

## 9. `hideNpcInfo` hides exact NPC/enemy stats

**PASS.** With `hideNpcInfo` (player-facing views default it ON: `combat-map.ts` `buildMapPayload`, `combat-manage.ts:1151`) and `faction !== 'pc'` and `!revealStats`: map tokens carry `healthBand` INSTEAD of hp/maxHp/hpRatio (`discord-battlemap.ts:946-950`), the embed description and inspector option labels render the band (`healthText` `:810-812`), tracker rows do the same (`discord-combat-tracker.ts:383-390`), and the hidden `inspect_token` card omits AC/Evasion/Guard/notes entirely (`combat-map.ts:583`). `computeHealthBand` thresholds documented as an engine choice (`discord-battlemap.ts:276-289`).

## 10. Sealed secret `contents` never leak

**PASS.** `buildDiscordSecretPrompt` sealed card carries label + teaser ONLY (`discord-secret-prompt.ts:226-243`); the handler's LLM-safe summary prints the teaser in the sealed state (`scene-manage.ts:457-469`). `findSealedEntry` (`scene.repo.ts:233-258`) supplies the display label + spoiler-free teaser with the same fallback strings `maskEngineState` renders. Revealed state shows exact contents + no Open button (`:205-224`). Pinned by `discord-secret-prompt.test.ts` (14 tests) + `scene-manage-secret-prompt.test.ts` (9 tests).

## 11. `gm_only` assets never leak

**PASS.** `findPlayerBattleMapAsset` hard-guards `asset.audience !== 'player'` + hosted-URL shape (`combat-map.ts:345-357`, HARD GUARD comment `:340-344`); `show_asset` refuses `gm_only` first (`scene-manage.ts:135-138` + the audience guard in the handler); `list_assets` masks raw media references. Pinned by the BM-A3 discord_map suite.

## 12. `validateRemoteUrl` on every remote URL

**PASS.** Bot side: module battle-map background (`lyrianBattleMapAssets.ts:116`), token portraits (`:331`), owner Discord avatars (via `fetchBattleMapPortrait`), token-image tool source (`lyrianTokenImageStore.ts:52` SSRF gate). Engine side: module asset URLs get the `^https?://` shape check at selection time (`combat-map.ts:353`); the SSRF gate belongs to the fetcher (bot), matching the established member-media policy.

## 13. Filename sanitization (path traversal)

**PASS.** `sanitizeCacheSegment` (`lyrianBattleMapAssets.ts:46-52` — encounterId → `[A-Za-z0-9_-]`, version appended as the cache-buster) and `lyrianTokenImagePath` (`lyrianTokenImageStore.ts:21-26` — same character class, empty-id rejected, rationale comment). Both cache dirs are constants.

## 14. Wire contract — `discordBattleMap` v3

**PASS.**

| Field | Engine | Bot |
| --- | --- | --- |
| `version: 3` | `discord-battlemap.ts:388`, emitted `:997` | `z.union([1,2,3]).default(3)` (`lyrianBattleMapRenderer.ts:194`) — default tracks the latest contract version |
| `overlays` | `:405-406`, viewport-filtered + `"x,y"`-string normalization (`buildOverlays` `:601-626`) | schema `:237-248` (`.default([])` for pre-BM-A5 payloads), render layer `:626-663` |
| `turnOrder` | `:400`, visible-only emission `:971`/`:1011` | schema `:200`; turn-strip consumer `:1011-1016` (unresolvable ids drop out), strip render `:930-1000` |
| `healthBand` | `:273-289` | vocabulary must-match comment `:41-46`, token schema `:262`, band-midpoint bar ratio `:671-678` |
| `elevationFt` | `:313-314`, from `position.z` `:955` | schema `:266`, flyer badge `:800-802` |
| custom_id vocabulary | `refresh`/`legend`/`inspect` (`:75`, `:82`) | `lyrianBattleMapRenderer.ts:29` — identical |
| buttons | Refresh + Legend, style 2 (`:885-892`) | rendered from payload (`:1135-1149`), no style re-assignment |

## 15. Wire contract — tracker / secret / journal

**PASS after FIX (D3).**

- `discordCombatTracker` v1: engine `:239`/`:500`, bot `z.literal(1).default(1)` (`lyrianTrackerPanel.ts:29`). Actions `refresh|next_turn|map` (`discord-combat-tracker.ts:69`) = bot enum (`lyrianTrackerPanel.ts:19`); next_turn is display-dropped (§7). AP/RP gated on `ruleset === 'lyrian'` both sides.
- `discordSecretPrompt` v1: engine `:158`, bot `:27`. Custom id `lyrian_secret:<sceneId>:<secretId>:open` tail-parse identical both sides (engine `:79-89`, bot `:42-51`). Reveal-then-repost route (`lyrianSecretRoutes.ts:66-82`) matches the engine's revealed-card contract (contents + no button).
- `discordQuestJournal` v1: engine `:269`, bot `:41`. Tabs `active|available|completed` + the DISTINCT `:refresh` suffix (engine `:59`, `:110-113`; bot `:76`).
- **FIXED (D3):** the journal handler's all-worlds default (`worldId: ''`, `quest-manage.ts:501`) renders `lyrian_quest::<tab>` custom_ids, but BOTH parsers rejected any empty worldId — the default journal's Refresh button and tab select clicked to an error receipt instead of re-rendering. Engine `parseQuestCustomId` now enforces the canonical shape (world segment must EXIST, `cursor < 3` rejected) while allowing it to be EMPTY (`discord-quest-journal.ts:114-118`); bot `parseLyrianQuestCustomId` drops the empty-world rejection the same way (`lyrianQuestPanel.ts:74-86`, the `segments.length < 3` check already enforces the shape). Commits: engine `161f6d2`, bot `e2616aaf6`. RED = the new round-trip pins failed on both sides; the engine's old `// empty worldId → null` pin (`discord-quest-journal.test.ts:130`) inverted, the bot's (`lyrianQuestPanel.test.ts:111`) inverted.

## 16. JSON block tags + extraction regexes

**PASS.** Engine `RichFormatter.embedJson` emits `<!-- TAG_JSON\n<json>\nTAG_JSON -->` (`formatter.ts:355-357`); the four handlers tag correctly — `COMBAT_MAP` for every combat_map action incl. `inspect_token` (`combat-map.ts:1143`), `COMBAT_TRACKER` for discord_tracker only (`combat-manage.ts:1396`), `QUEST_JOURNAL` for discord_journal only (`quest-manage.ts:802`), `SCENE_SECRET` for prompt_secret (`scene-manage.ts:469`). Bot regexes match all four (`lyrianBattleMapRenderer.ts:1160`, `lyrianTrackerPanel.ts:94`, `lyrianQuestPanel.ts:136`, `lyrianSecretPanel.ts:84`); `JSON.stringify` never emits raw newlines, so the lazy capture is safe. The inspect card rides the same `COMBAT_MAP_JSON` block and parses via `LyrianTokenInspectCardSchema` (`lyrianBattleMapRenderer.ts:1193-1226`) — field-for-field identical to the engine's hidden/revealed inspect responses.

---

## Fixes (commits)

| Commit | Repo | Content |
| --- | --- | --- |
| `dd4461a` | MCP | cherry-pick of `e294aa3` (BM-A5 amendment) into the audit worktree — integration, not a fix |
| `d099383` | MCP | **D1** `activeTokenId` visible-set leak + **D2** stale three-button comments |
| `161f6d2` | MCP | **D3 (engine)** journal `parseQuestCustomId` empty-worldId round-trip |
| `e2616aaf6` | TomoriBot | **D3 (bot)** `parseLyrianQuestCustomId` empty-worldId round-trip + **D4** battle-map delivery marker WARN (the only Lyrian delivery missing it — `lyrianBattleMapDelivery.ts:31-38`) |

TDD discipline: every fix landed RED-first (verified failing pins before the src edit) and GREEN after. Gates: MCP `npm test` 5754 passed / 6 skipped (281 files) + `npm run build` exit 0; TomoriBot 202/202 Lyrian+contract suites, `bun run check`, biome, `audit-comments` (0 errors/0 warnings), `knip`, `check-locales`, `panelButtonColour` all green. Locked `tests/contracts/` untouched (MCP 4-file suite; bot `lyrian-discord.contract.test.ts` 22/22).

**Full-suite baseline comparison (TomoriBot):** `bun run test` unit (673 files) + unit-isolated (38 files) lanes green. The **db regression lane is red on baseline too**: 65 failing tests, and a full-wrapper run on `main` (7937ce85c, tokenizers provisioned) fails the IDENTICAL 65-test set (0 delta either way) — pre-existing shared-temp-DB leakage across the 93-file lane (vector/decay/re-embed tests sensitive to row state from preceding files), NOT a Stream B or fix defect. The 23-file subset run on `main` reproduces 58/65; the remaining 7 appear only when the full lane shares one temp database.

## Remaining nice-to-haves (no fix committed)

1. **W3** — engine LLM guidance still lists the dropped Next Turn button (`combat-manage.ts:1163`, `:1168`, `:1213`); renumber when convenient (§7).
2. **W2** — `readCachedBattleMapBackground` sharp error unlogged (`lyrianBattleMapAssets.ts:62-67`); consistent with the token-store read path, log only if cache corruption bites.
3. `mapRestSelectOptionSchema.value` caps at 100 chars (`lyrianBattleMapRenderer.ts:134`) — a token id longer than that fails the whole map panel (the engine deliberately does NOT clamp option values, they round-trip); DB ids are far shorter today.
4. `lyrianTokenImageTool` clear path deletes the local file before the engine sync — a sync failure leaves `tokenImageUrl` set with no file; both states are reported in `data`, acceptable.
5. `run_9a0d1d836ec7` resolves in neither repo — future audit tasks should cite branch ranges (as here), not run labels.
6. The MCP audit worktree needed the primary tree's `better-sqlite3` build copied in (`node_modules/better-sqlite3/build`) — Orca worktree installs skip the native binding.
7. **TomoriBot db regression lane red on baseline** — 65 tests fail identically on `main` and on the audited state (full-wrapper comparison, 0 delta); the primary checkout also needed `tokenizers/` provisioned (copied from the worktree, 32M) before the wrapper would run at all. Pre-existing; worth a follow-up isolation pass in the db lane, not a Stream B blocker.