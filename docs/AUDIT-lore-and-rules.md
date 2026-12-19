# AUDIT-2 — Deep Lyrian Chronicles v0.13.3 Lore, Rulebook & Module Accuracy Audit

**Repo:** `mnehmos.lyrianChronicles.mcp` · **Worktree branch:** `audit-m1-m2` · **Audited HEAD:** `bd0c4e0` (post-AUDIT-1; includes `0de8546` P6.6 movement, `b16de17` P6.7 actions, `9bff812` P0-1 movement seed, `bd0c4e0` AUDIT-FIX-1 injuries/blacksmith/P2 cleanups)
**Audit date:** 2026-12-19 · **Auditor:** dispatched worker (independent Lore & Rules audit)
**Suite state at audit time:** `npm test` → **4407 passed | 7 skipped (4414; 226 passed | 1 skipped, 227 test files)** · `npm run build` (tsc) → **clean, exit 0** — both match `CLAUDE.md` exactly.
**Predecessor:** `docs/AUDIT-lyrian-m1-m2.md` (AUDIT-1, HEAD `92c34c5`). Findings fixed there and **not** re-reported: P0-1 (movement seed 20), P1-5 (injury inputs), P1-6a (31 blacksmith groups in the validator), P2-1..P2-9 (metadata, bootstrap nits, step comments).

**Canonical references audited against:**

1. Lyrian Chronicles v0.13.3 Rulebook — `…/Lyrian chronicals wiki/raw/extracted/rulebook-0.13.3.md` (1,679 lines; cited **RB L…**)
2. Lyrian v0.13.3 Runtime Catalog — `config/lyrian-v0.13.3-runtime.json` (generated 2026-12-19, `packHash 5d369c7b…`)
3. Wiki sheets — `sheet-races-0.13.3.md`, `sheet-cultures.md`, `sheet-deities.md`, `sheet-regions.md`, `sheet-keywords-0.13.3.md`, `sheet-lifespans.md`, `sheet-sizes.md`, `sheet-history-of-lyr.md`, `settings-guide` entries (all under `…/wiki/raw/extracted/`)
4. Website JSON exports — `…/wiki/raw/Website Data/RPG v0.13.3/*.json` (primary-races, ancestries, classes, items, abilities, keywords, settings-guide)
5. Trouble At Fort Caen — `docs/fort-caen/00-module-trouble-at-fort-caen.md` (cited **Module L…**), `fort-caen-bootstrap.json`, `SPEC.md`
6. Ingest scripts — `scripts/lib/ingest-{lore,races,classes,abilities,items}.mjs`, `scripts/generate-lyrian-runtime-catalog.mjs`

**Scope:** (1) code landed since AUDIT-1 — `lyrian-movement.ts` (P6.6), `combat-lyrian-actions.ts` / `combat-action.ts` / `combat-handlers.ts` (P6.7, 24 Lyrian-only + 5 shared routed actions = 29), AUDIT-FIX-1 injury hooks + 31 blacksmith groups; (2) deep lore/worldbuilding fidelity of the catalog + Fort Caen bundle; (3) deep rules edge-case sweep of the combat pipeline, progression, conditions, weapons/armor, and the downtime subsystems. Read-only audit: this file is the only change.

**Environment note (not a code change):** this worktree's `node_modules/better-sqlite3` shipped without the native `build/Release/better_sqlite3.node` (node 22.23.2 / node-v127); copied from the sibling `p7-4-ability-wiring` worktree before running the suite. All 1911 initial "failures" were this binding, none were code.

---

## Executive Summary

**Overall health: A (≈95%).** The P6.6/P6.7/AUDIT-FIX-1 landings are canon-faithful at the pure-rules layer: every action cost, damage expression, AP/RP gate, escape-power threshold, injury input, and expertise domain re-checked against the rulebook **matches**. The catalog reconciles **exactly** against the wiki: 5 primary races (stat bonuses verified against raw `attributes` text, including Human's choose-2 special case), 44 ancestries (names byte-identical to `sheet-races-0.13.3.md`; all 44 Trait-1 UUIDs resolve; sizes incl. the `Size: M` → Medium abbreviation map; lifespans byte-identical to `sheet-lifespans.md`), 188 classes (28/113/47 by tier), 973 true + 182 key abilities, 90 breakthroughs, 92 keywords, 208 items, 246 lore entries (deities 9 / cultures 6 / regions 12 / settings-guide 15 / rulebook 204), 0 garbled-HTML residues, 0 proper-noun misspellings found in a full-body scan. Fort Caen's stat blocks verify against the rulebook formulas, the Goblin Chase and reward tables match the module, and all four P2 doc fixes from AUDIT-1 landed.

The damage is concentrated in **combat-pipeline edge cases the P6.7 executor does not yet enforce** — the same "engine landed, seam pending" pattern AUDIT-1 flagged, now visible in the newly routed actions:

- **4× Must-fix** — grunts don't instantly die at 0 HP; attacks on an already-downed target get no Sure Hit/Full Pierce; the wired Laceration Injury tick can never fire in live combat (no participant carries injuries); Aurasense reads the Stealth `Hiding` flag instead of the `Presence Concealment` keyword.
- **16× Should-fix** — Hiding survives Move; Hide lacks its cover precondition; Grapple encodes 1 of its 4 effects; Overwatch never spots movement; Search ignores the 20×20 ft area; Escape Map skips the Rooted check and its escaped-flag is write-only; Prepare never ends the turn or resolves its trigger; the downed-state action restriction is unenforced and 3 of 4 downed actions are unrouted; Crawl has no Prone gate; Trick Attack lacks its AP ≤ 2 gate; weapon-group passives are resolved but never applied; destroyed-cover/peeking inputs are missing from the attack action; ranged attacks draw no AoO; the catalog still collapses weapon groups to 5 categories; the area-attack half-square rule and the kit-burden rule exist nowhere in the engine.
- **12× Nice-to-have** — upstream data quirks (Horse-Folk placeholder, three size-less primary races), derivation/provenance notes, and small unimplemented rulebook flourishes.

**Severity totals:** Must-fix = **4** · Should-fix = **16** · Nice-to-have = **12** · Verified-clean areas = **§5**.

---

## 1. Must Fix (Rule/Lore Bugs)

### 1 · Grunts are not instantly slain at 0 HP

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:600-603` (apply block: `if (resolution.downed) { target.isDowned = true; … }` — no `unitTier` branch); `src/schema/encounter.ts:191-192` (participant has `isDowned`/`isMortallyWounded`, no slain/dead flag).
- **Canon:** RB L712: *"Enemy heroic creatures may also end up in the downed state when they are reduced to 0 HP, but **grunts always instantly die if they are reduced to 0** (unless they have an ability that states otherwise)."*
- **Problem:** any target reduced to 0 HP becomes `isDowned` regardless of tier. Fort Caen's two Hobgoblin Fighters are grunts (Module L128-155, `Type: Grunt`) and survive 0 HP in the downed state, contradicting the grunt rule and softening the module's Scene 3/5 fights. The Fighter's Regeneration ability ("heal yourself for 15+Toughness HP") is exactly the "ability that states otherwise" escape hatch, but the engine models neither the death nor the hatch.
- **Smallest Fix:** in the apply block, branch on `target.unitTier === 'grunt'`: leave `hp` at 0, skip `isDowned = true`, and report "slain" (add an optional `isSlain` flag to the participant shape; `encounter-conclusion.ts:216-247` already computes final status from HP, so it can read the flag or the 0-HP state). Cite RB L712 + the ability-override hatch in a comment.

### 2 · Attacks on an already-Downed character get no Sure Hit / Full Pierce

- **File:Lines:** `src/engine/combat/lyrian-attack-resolver.ts` — `LyrianAttackDefenderInput` (~L100-130) has no `isDowned` field; `src/server/handlers/combat-lyrian-actions.ts:560-592` — the resolver call builds keywords from the attacker only (crushing/pinpoint), never from the target's downed state.
- **Canon:** RB L706: *"**Any attack against a downed character automatically hits (Sure Hit) and guard value is reduced to 0 (Full Pierce).**"* Keyword sheet: Sure Hit = "always hit and do not require an accuracy roll"; Full Pierce = "cannot be reduced by guard."
- **Problem:** attacking an already-downed target rolls accuracy against Evasion and subtracts full Guard. Only the attacker's own keywords are honored, so a downed goblin with Guard 4 soaks damage it should not.
- **Smallest Fix:** in `executeLyrianAttack`, before resolution: `if (target.isDowned) { keywords.sureHit = true; keywords.fullPierce = true; }`. The resolver already honors both keywords (and Sure Hit's full-cover auto-miss stays canon-consistent). No resolver change needed.

### 3 · Laceration Injury tick is dead in live combat

- **File:Lines:** `src/engine/combat/engine.ts:1846-1848` (`lyrianConditionTickActor` returns `{ toughness }` only); `src/schema/encounter.ts:191-256` (participant carries no injury state); `src/engine/combat/lyrian-conditions.ts:690,1167-1171` (the hook: `hasLacerationInjury` → 1d6 true-damage event, wired by `bd0c4e0` but never set by the engine); contrast `src/server/consolidated/character-manage.ts:1619-1639` (sheet path **does** feed injury flags into derived stats).
- **Canon:** RB L941 (injury table): *"**Laceration Injury: If you use all of your available AP in a turn you immediately receive 1d6 true damage.**"*
- **Problem:** AUDIT-FIX-1 wired the pure-module hook and the sheet-derived inputs, but the combat seam is open: the tick actor never sets `hasLacerationInjury`, and participants carry no injuries — so the 1d6 true damage **never fires** from the combat loop. Secondary deviation: canon says "immediately" (the moment AP hits 0); the engine design defers the report to the next turn-start tick (the pure-module doc at `lyrian-conditions.ts:78` acknowledges the caller-owns-the-flag design).
- **Smallest Fix:** add `injuries?: string[]` (or `hasLacerationInjury?: boolean`) to `LyrianParticipantStateShape`; have `engine.lyrianConditionTickActor` read it; track "all available AP used this turn" (e.g. set a flag in `spendAp` when `ap` reaches 0) so the tick can apply both halves of the rule.

### 4 · Aurasense reads the Stealth `Hiding` flag instead of `Presence Concealment`

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:1107-1135` — line 1123: `const concealed = target.isHiding === true;`, line 1124: `auraTier = concealed ? 'Non-heroic (concealed)' : auraTierName(...)`.
- **Canon:** RB L818: *"Aurasense: 0 AP … **An enemy in presence concealment always shows as non-heroic.**"* Keyword sheet: *"Presence Concealment || You hide your mana output and aura, making it harder to detect you by magical means—**Causing your spirit core to be considered 0 for the purposes of detection and aura abilities**. In addition you gain a +5 bonus to stealth."*
- **Problem:** the engine conflates two distinct states. A Presence-Concealed enemy (aura hidden, not Stealth-Hiding) reads as Heroic — wrong per RB L818; a Stealth-Hiding enemy without aura concealment reads as non-heroic — also wrong. The participant has no presence-concealment state at all.
- **Smallest Fix:** add `presenceConcealed?: boolean` to the participant shape (set from the hydrated character's keywords when available) and use it at line 1123, keeping `isHiding` only as a fallback if desired.

---

## 2. Should Fix (Missing Rule Edge Cases / Lore Truncation)

### 5 · Hiding is not broken by the Move action

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:762-801` (move case — no `isHiding` clear) vs `:604-605` (the attack path **does** clear it: `actor.isHiding = false`).
- **Canon:** RB L568: *"**You lose Hiding if you move**, attack or use any other ability that does not have the Stealth keyword unless that movement or attack says otherwise."*
- **Problem:** a Hiding character who takes Move (or any non-Stealth, non-attack action) stays Hiding. Only attacks and the Sneak cover-failure path clear the flag.
- **Smallest Fix:** add `actor.isHiding = false;` to the move case with the RB L568 citation (the Sneak case keeps its own cover-based logic — "unless that movement … says otherwise").

### 6 · Hide has no cover precondition

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:1236-1265` (hide case — sets `isHiding` unconditionally; the AP-cost and attacked-since-last-turn gates are correct).
- **Canon:** RB L838: *"Hide: 3 AP: You go into Hiding (as per the keyword) **against anyone you have cover from**."* + RB L566: *"**You must be behind some sort of cover or otherwise concealed to be able to hide.**"*
- **Problem:** any character can Hide in the open. The Sneak case (`:1267-1313`) already scans adjacent props for cover; Hide does not.
- **Smallest Fix:** reuse the Sneak adjacent-cover scan (or accept a `coverTier` input) and throw when no cover is present, citing RB L566/L838.

### 7 · Grapple encodes 1 of its 4 effects

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:918-1008` (grapple case); `src/engine/combat/conditions.ts:137-140` (`GRAPPLED` = `speed: 0` only).
- **Canon:** RB L864: *"Grapple: 4 AP. You grapple a target that is not larger than you, **rooting both of you** and **rendering the target incapable of any attacks**. **Any attacks directed at the target instead deals damage to you, and you cannot defend against these attacks.** The target may spend 1 AP or 1 RP to attempt to escape, granting them escape power equal to their power… equal to 8, the target successfully escapes. This effect ends at the start of your next turn unless you pay Upkeep 4 AP. You may end this effect at any time for 0 RP. Does not work against Boss enemies."*
- **Encoded correctly:** 4 AP cost, size gate ("not larger than you"), escape attempts (1 AP or 1 RP, escape power = Power, ≥ 8 escapes), 4 AP upkeep, Boss exclusion, 0-AP release, target speed 0 via `GRAPPLED`.
- **Missing:** (a) the **grappler is also rooted**; (b) the target is "incapable of any attacks"; (c) attacks directed at the target **redirect damage to the grappler**; (d) the grappler **cannot defend** against those redirected attacks.
- **Smallest Fix:** apply a rooted/speed-0 effect to the grappler as well; add an attack-incapable check for the grappled target in the attack case; redirect damage to `grapplingTargetId`'s owner in the apply path (or document all four as caller-side with a `shortcut:` comment naming the upgrade path).

### 8 · Overwatch never spots movement and never reveals to allies

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:1333-1360` (cone stored on the actor); sole consumer `:482-485` (Trick-Attack negation at attack time); reset at `src/engine/combat/engine.ts:1803`.
- **Canon:** RB L848: *"Overwatch: 2 AP … **You automatically spot any creature moving through your entire sight line and reveal these to your allies.** An enemy attacking from stealth in the area you are watching does not gain the Trick Attack bonus against you or your allies."*
- **Problem:** the cone only negates Trick Attack when the attacker attacks. Movement through the cone is never detected or reported; the "reveal to your allies" half is unimplemented. (The Trick-Attack negation itself is correct, and the cone's 90°/90 ft geometry + turn-start reset are right.)
- **Smallest Fix:** in the move case, test the mover against each active `overwatchCone` with the existing `isInsideOverwatchCone` helper and append revealed hiders to the move report.

### 9 · Search ignores the 20×20 ft search area

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:1362-1394` (search case — reveals all `isHiding` participants within `rangeFt` Chebyshev distance of the actor; range formula `30 + 10·⌊Perception/5⌋` is correct).
- **Canon:** RB L856: *"Search: 2 AP - You search an area for hidden foes, revealing all hidden enemies in a **20x20ft area** within 30ft range. For every +5 bonus you have in Perception, the range increases by 10ft."*
- **Problem:** the engine searches a radius around the actor (30 ft Chebyshev = a 13×13-square disc) instead of a 20×20 ft (4×4-square) area that must lie within 30 ft. It over-reveals and cannot target a specific area.
- **Smallest Fix:** add an optional `searchAreaCenter` (grid position) input, defaulting to the actor's position; reveal hidden enemies within the 4×4-square area centered there, gated on the area being within `rangeFt` of the actor.

### 10 · Escape Map: no Rooted check; the escaped flag is write-only

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:1396-1458` — line 1418 checks `isDowned`/`PRONE` only ("standing and not rooted" is half-implemented); line 1431 sets `actor.hasEscapedMap = true`; `src/engine/combat/encounter-conclusion.ts` never reads `hasEscapedMap` (grep: no consumer).
- **Canon:** RB L576: *"To escape the map, you must start your turn on an edge of the map. Then you must spend all your AP to escape as your first action of the turn. If you take any other actions (except from actions in which you defend yourself from things damaging you), you can no longer escape that turn. Dropping upkeep is not considered an action, but paying upkeep is. **You must also be standing and not rooted or otherwise prevented from moving.**"* + *"After escaping a battle, you cannot take encounter conclusion actions."*
- **Problem:** (a) a Rooted character can Escape Map; (b) the "no encounter-conclusion actions after escaping" rule is recorded but never enforced. The edge-of-map check, all-AP spend, first-action ledger (defensive-family exemption), and the out-speeds-enemies AoO filter are all correct.
- **Smallest Fix:** add a rooted check at line 1418 (Lyrian `root` condition — `derived-stats.ts` already models `isRooted`; the 5e `ConditionType` enum has no ROOTED, so read the Lyrian condition or a participant flag); consume `hasEscapedMap` when gating encounter-conclusion actions (or document the gating as caller-side).

### 11 · Prepare: turn never ends, prepared action never resolves, trigger constraints unvalidated

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:1010-1042` (prepare case); `preparedAction` is set (line ~1027) and persisted (`encounter.ts:209`) but has **no consumer** anywhere in `src/` (grep: set-only).
- **Canon:** RB L852: *"Prepare: X AP: You state a trigger and an action along with any targets involved. **The AP is immediately consumed and your turn is ended.** If the trigger occurs before the start of your next turn, **you may immediately use the action at the point the conditions are met.** You cannot prepare actions with a base AP cost of 0 or with a base cost of higher than 2 AP. **Your trigger cannot be one of your own 0 RP actions or an action that depends on a dice roll** (such as an attack missing or hitting)."*
- **Encoded correctly:** AP 1-2 cost gate, trigger required, AP consumed immediately.
- **Missing:** the turn-end (the report claims it; the engine never advances the turn), trigger resolution when conditions are met, and the "trigger cannot depend on a dice roll" validation.
- **Smallest Fix:** minimum — validate the trigger text is not a 0-RP own action / dice-roll-dependent action (best-effort), and add a `shortcut:` comment that trigger consumption is caller-driven until wired; ideally — when a matching action fires in the same encounter, auto-execute `preparedAction` (the schema already persists it).

### 12 · Downed-state action restriction unenforced; Grit / Play Dead / Throw Rock unrouted

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts` — the executor has **no `isDowned` gate** (only `escape_map:1418` reads it); `src/engine/combat/encounter-conclusion.ts:262-303` encodes the four downed actions (`LyrianDownedAction = 'crawl' | 'grit' | 'play_dead' | 'throw_rock'`, `LYRIAN_DOWNED_ACTIONS`) but **no `src/server/` file references them** (grep: engine-only).
- **Canon:** RB L706: *"**Downed players may still use actions with the "downed" keyword.**"* + RB L868: *"Downed actions are special actions you can take while in a downed state. **While in the downed state, you cannot use any other abilities unless they specifically say you can.**"* + RB L870-876 (Crawl 2 AP/5 ft; Grit 2 AP heal 4; Play Dead 4 AP + Deception/Cunning check; Throw Rock 2 AP/40 ft/2 dmg Sure Hit+Full Pierce).
- **Problem:** a downed character can Stand, attack, Dodge, Hide, etc. through the tool surface — the restriction is nowhere. And 3 of the 4 downed actions are unreachable from `combat_action` (only `crawl` is routed), so the module's Scene 4 "playing dead" hobgoblin and the Grit heal have no tool path.
- **Smallest Fix:** (a) gate non-downed-keyword actions when `actor.isDowned === true` (throw with the RB L868 citation; whitelist the four downed actions); (b) route `grit`/`play_dead`/`throw_rock` through the executor mirroring the `LYRIAN_DOWNED_ACTIONS` table (costs + effects already encoded there).

### 13 · Crawl does not require Prone

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:840-867` (crawl case — the comment quotes the rule; no `isProne`/`isDowned` check; the report even says "remains Prone" unconditionally).
- **Canon:** RB L824 / L870: *"Crawl: 2 AP: You move up to 5ft **while Prone**. Can be used while Downed."* Keyword sheet: *"Prone || An ability with this keyword can be used while Prone with no penalty. All attacks without the Prone keyword cost +1 AP and RP while prone."*
- **Problem:** a standing, non-prone character can "crawl" 5 ft. Canon frames Crawl as the prone/downed movement mode (a standing character simply Moves).
- **Smallest Fix:** require `actor.isProne === true || actor.isDowned === true` at the top of the case (2-line check + citation).

### 14 · Trick Attack lacks its "AP cost of 2 or less" gate

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts:478-486` — `let trickAttack = actor.isHiding === true;` (no AP-cost condition; the Overwatch negation below it is correct).
- **Canon:** RB L698: *"When this is the case, the first attack the hidden attacker makes gains the Trick Attack keyword. **This only applies to attacks with an AP cost of 2 or less.**"*
- **Problem:** latent today (every routed basic attack costs ≤ 2 AP: light 1, heavy 2, precise 2, thrown 1-2, OA 0-1), but the gate is missing for when ability-driven attacks flow through the same pipeline (P7.4 wiring) — a 3+ AP ability attack from Hiding would wrongly gain Trick Attack.
- **Smallest Fix:** `if (trickAttack && apCost > 2) trickAttack = false;` with the RB L698 citation.

### 15 · Weapon-group passives are resolved but never applied

- **File:Lines:** `src/engine/lyrian/weapons.ts:572,646-686` — `resolveWeaponAttackProfile` computes `groupPassive` for all 31 groups (Hidden Weapon, Polearm reach, Nimble, Wild Swing, Hollow Blow, Versatile, Dueling, Twin Strike, etc.); **no consumer** in `lyrian-attack-resolver.ts` or `combat-lyrian-actions.ts` (grep: `groupPassive` appears only in `weapons.ts`).
- **Canon:** RB L862 (Thrown): *"**Any weapon group abilities do not trigger** when making a Thrown attack with the weapon."* — implies they trigger otherwise. RB L1224+ (Weapon Groups) defines each passive.
- **Problem:** the passives are dead data in the resolution pipeline. The `thrown_attack` report even announces "weapon group abilities do not trigger" while the light/heavy/precise paths don't apply any passive either (e.g. Wild Swing's miss damage, Hollow Blow's bonus vs a blocking target, Nimble's post-attack move).
- **Smallest Fix:** consume `profile.groupPassive` in the attack path — at minimum the four combat-relevant families (miss-damage, block-bonus, post-attack-move, reach) — or add an explicit `shortcut: weapon-group passives resolved-not-applied, upgrade when P8.4→P6.5 wiring lands` comment so the gap is honest.

### 16 · Destroyed cover and Peeking are not exposed on the attack action

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts` attack case — passes only `coverTier` into `getLyrianCoverDefense`; the P6.6 pure module (`src/engine/combat/lyrian-movement.ts`, `resolveLyrianCoverDefense`) supports `coverDestroyed` and `peeking`.
- **Canon:** RB L690-694 (Peeking): *"…a ranged attack against a target in cover may ignore that cover… **if you peek from full cover or high cover using this rule, it is regarded as low cover instead**."* + the destroyed-cover rule: *"If an attack destroys the cover a character is hiding behind as part of the attack, then the cover bonus is nullified."*
- **Problem:** P6.6's cover features are unreachable through the P6.7 tool — a caller cannot declare destroyed cover or a peeking ranged attack, so the pure-module work is half-exposed.
- **Smallest Fix:** add optional `coverDestroyed?: boolean` and `peeking?: boolean` inputs to the attack schema and pass them through to `getLyrianCoverDefense` (both params already exist downstream).

### 17 · Ranged attacks draw no attack of opportunity

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts` attack case — no opportunity-attacker computation (the move case has it via `engine.ts:2222 getOpportunityAttackers`).
- **Canon:** RB L676: *"**Using a ranged attack provokes an attack of opportunity from enemies in melee weapon range.** This can happen multiple times per turn if using multiple ranged attacks in a turn."*
- **Problem:** `thrown_attack` (and any future ranged ability attack) never reports or resolves the melee-range enemies that should get an AoO.
- **Smallest Fix:** in the thrown/ranged attack case, compute melee-range enemies (same helper the move path uses) and include them in the report as potential AoO attackers; resolution can stay caller-side.

### 18 · Catalog `weaponGroups` still collapses to 5 categories (AUDIT-1 P1-6, part b)

- **File:Lines:** `config/lyrian-v0.13.3-runtime.json` → `weaponGroups` = 5 records (melee / ranged / specialized / channeling / artisan); `src/schema/skills.ts:123-128` — part (a) **done** in `bd0c4e0` (blacksmith domain spreads all 31 `LYRIAN_WEAPON_GROUP_IDS` + umbrellas + tools, matching RB L328-336 exactly, verified domain-by-domain).
- **Canon:** RB L328: *"**Each weapon group can be an expertise.** If you choose a weapon group to expertise, it applies to both One-handed and Two-handed variants."* RB L1224+ lists the 31 groups with passives.
- **Problem:** `compendium_lookup` cannot resolve per-group expertise (e.g. "longsword", "katana", "saboteur thread daggers") — the 31 groups + passives live engine-side only (`weapons.ts`), invisible to the compendium. AUDIT-1 P1-6 recommended both parts; only (a) landed.
- **Smallest Fix:** in `scripts/generate-lyrian-runtime-catalog.mjs`, emit one `weaponGroups` record per group (id, name, category, apCost, passive text) from the rulebook Weapon Groups section; keep the 5 category records for the artisan umbrellas.

### 19 · Area-attack inclusion rule ("half of at least one square") exists nowhere

- **File:Lines:** no engine consumer — `src/engine/lyrian/ability-resolver.ts` has no area logic; the only area-aware code is `src/engine/combat/mounted-combat.ts:826,842` (`areaHitsUnitSpace`, a boolean).
- **Canon:** RB L598: *"A character is considered to be inside of the attack if **the line or radius covers at least half of at least one square** that the character is standing in."*
- **Problem:** multi-target ability resolution (radius/line) has no canonical inclusion test; when P7.4 wires ability attacks, area selection will be improvised.
- **Smallest Fix:** add a `coversHalfSquare(target, lineOrRadius)` helper to `src/engine/spatial/` (square-overlap fraction ≥ 0.5) and cite RB L598; or document the deferral to the P7.4 ability-wiring worktree (`p7-4-ability-wiring`).

### 20 · Kit-burden special rule exists nowhere

- **File:Lines:** no kit/burden item logic — `src/engine/lyrian/armor.ts` burden handling is armor-only; `src/engine/lyrian/interlude.ts:119,239` mentions medical/surgery kits as flavor text only.
- **Canon:** RB L1386-1388: *"Despite being a non-combat item, **kits follow a special rule. If you carry a kit on you, it is always considered to be a Burden item.** Any kits picked up during an adventure can be **stored for 0 Burden**. However, they **can not be used during that adventure** in stored in this way."*
- **Problem:** the carry-vs-stored kit rule (a v0.13.x inventory seam that interacts with Housing/Burden) is unencoded in engine and catalog.
- **Smallest Fix:** flag kit items in the item catalog/schema and encode carry→Burden / stored→0-Burden+unusable in the item or inventory path; or document as deferred to the P10.x item tools.

---

## 3. Nice to Have (Minor Lore/Text Polish)

### 21 · Horse-Folk is an upstream placeholder

- **File:Lines:** `sheet-races-0.13.3.md` Horse-Folk row: *"Horse-folk are Kanolith versions of Centaurs. **(Placeholder)**"* — no Size marker; `scripts/lib/ingest-races.mjs:119-131` (`extractSize`) leaves size empty and warns; catalog Horse-Folk `size: ""`.
- **Canon:** the wiki itself flags it; no rulebook contradiction.
- **Problem:** only cosmetically odd in `compendium_lookup` output.
- **Smallest Fix:** none required (warning already emitted). Optionally default to Centaur's Large with an author-confirmed note when the wiki fills the placeholder.

### 22 · Chimera / Fae / Youkai have empty sizes (faithful to source)

- **File:Lines:** v0.13.3 `primary-races.json` — only Demon and Human carry *"Size: Medium"*; Chimera/Fae/Youkai descriptions have no Size marker; catalog leaves them empty with ingest warnings (`provenance.warnings`).
- **Canon:** faithful — the source genuinely lacks the marker.
- **Problem:** none; listed so the fix worker does not "repair" it.
- **Smallest Fix:** none. If the author confirms sizes later (e.g. Youkai Medium), add them as a catalog patch with a provenance note.

### 23 · Demon-clan derivation should be documented in provenance

- **File:Lines:** catalog `primaryRaces[demon].clans = ["Saboteurs", "Aerial Mages", "Magical Artillery"]`; source: `sheet-cultures.md` Sorthen — *"Specialized clans form the backbone of their armed forces… Among the notable military units are the Saboteurs, skilled in disruption and espionage; the Aerial Mages, who harness the power of leylines for aerial combat; and the Magical Artillery…"*; corroborated by classes **Saboteur (T2)** and **Aerial Mage (T2)** in the catalog.
- **Canon:** RB L32: *"If you are playing a Demon, then you can choose one of the **clans listed at the bottom of the page**."* — but the v0.13.3 race JSON/page carries **no clan list** (the word "clan" never appears in the Demon description; it speaks of "houses" and societal roles).
- **Problem:** the derivation (cultures-sheet military units → clans) is sound but undocumented; a future reader may think it is canon-verbatim.
- **Smallest Fix:** add a comment/provenance note in `ingest-races.mjs` (or the catalog entry) stating the clan list is derived from the Sorthen cultures entry because the race page omits it.

### 24 · Package name vs repository/ADR split should be documented

- **File:Lines:** `package.json` → `name: "mnehmos.rpg.mcp"`, `repository`/`homepage` → `mnehmos.lyrianChronicles.mcp`; `docs/ADR-006-lyrian-chronicles-ruleset.md:10` still self-identifies as *"`mnehmos.rpg.mcp` v1.0.3 … the reference backend for D&D 5e."*
- **Canon:** AUDIT-1 P2-2: *"decide on name; the ADR also self-identifies as mnehmos.rpg.mcp — update both together or document the split."* URLs were fixed in `bd0c4e0`; the name split is undecided.
- **Problem:** two identities coexist without a note.
- **Smallest Fix:** one-line note in ADR-006 (or `package.json` description): package name stays `mnehmos.rpg.mcp` for continuity; repo/homepage are the Lyrian fork.

### 25 · `skill_manage` descriptor category `'combat'` needs its why

- **File:Lines:** `src/server/consolidated/contracts.ts:49` — `skill_manage: { category: 'combat', … }` while its capabilities are skill checks, Pressured Task Challenges, and Skill Encounters (not combat).
- **Canon:** AUDIT-1 P2-10: *"keep or recategorize deliberately; if kept, note why."* No note exists.
- **Problem:** taxonomy drift; `search_tools` category filters will misfile it.
- **Smallest Fix:** add a one-line comment at the descriptor (or recategorize to `skills`/`challenges` if the category list allows).

### 26 · Melee-attack-after-move stealth bonus not implemented

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts` attack case — no stealth-bonus path.
- **Canon:** RB L570: *"After you move, if you moved next to a target in melee range, you may make a single melee attack against them and **still be considered in stealth for that attack** (gaining Trick Attack)… but being revealed through the Overwatch action removes this."*
- **Problem:** a Hiding character who Moves into melee loses the Trick Attack on the follow-up attack (Move doesn't clear Hiding per finding 5, but the "revealed by Overwatch" exception and the single-attack window are unmodeled).
- **Smallest Fix:** wire after finding 5/8 land: track "moved this turn into melee" and grant the sneak-attack window once.

### 27 · Hiding "enemies cannot see or target you" targeting gate not enforced

- **File:Lines:** `src/server/handlers/combat-lyrian-actions.ts` attack case — a Hiding target can still be declared and attacked.
- **Canon:** RB L568: *"While in Hiding, **enemies cannot see or target you** and even if they are aware of your presence, they cannot pinpoint your exact location."*
- **Problem:** the state's defensive half is descriptive-only. Related to finding 6.
- **Smallest Fix:** gate target declaration on `!target.isHiding` (or document GM discretion per RB L712's "up to the GM" philosophy).

### 28 · Mortally-Wounded gating not enforced

- **File:Lines:** flag set at `combat-lyrian-actions.ts:602` and computed at `encounter-conclusion.ts:216`; no action gating or effect-clearing anywhere.
- **Canon:** RB L710: *"If a character is reduced to negative their max hit points they are **mortally wounded and can no longer take any actions**. If they are still mortally wounded at the start of their turn, **any effects they have active or applied automatically vanish**. Mortally wounded characters die at the end of the encounter resolution phase unless the mortal wound is removed."*
- **Problem:** the flag is recorded (and the death-at-conclusion half works) but "no actions" and "effects vanish" are not enforced.
- **Smallest Fix:** throw on any action when `isMortallyWounded`; clear `lyrianConditions`/upkeeps at turn start for mortally-wounded actors.

### 29 · Temp HP "does not protect against On-damage effects"

- **File:Lines:** `lyrian-attack-resolver.ts` pools (shield → temp → HP) handle absorption correctly; no On-damage interaction note.
- **Canon:** RB L652-654: *"Temporary HP does not stack… only the higher number will take effect."* + *"**Temporary HP also does not protect against 'On damage' effects. They will still happen, even if you only lost temporary HP.**"*
- **Problem:** caller-side rule; an ability pipeline that gates On-damage effects on "damage lost" could wrongly skip them when only temp HP was lost.
- **Smallest Fix:** document in the resolver's temp-HP comment (the "higher wins" gain rule is already noted there); enforce in P7.4 ability wiring.

### 30 · Encounter-conclusion actions are engine-only

- **File:Lines:** `src/engine/combat/encounter-conclusion.ts` (Draw Mana, Gather Parts, Scavenge, Second Wind, Treat Conditions — P6.8, AUDIT-1-verified clean); no `src/server/` routing (grep: none).
- **Canon:** RB L890-898 (and the duplicate L916-924 block): *"Draw Mana: You regain 1 mana."* / *"Gather Parts: …survival check (Average DC is 15 for grunts, 20 for heroics and 25 for bosses)…"* / *"Scavenge: …automatically finding any hidden loot…"* / *"Second Wind: You Heal yourself for 4d4."* / *"Treat Conditions: …Medical Kit or Surgery Kit to remove a single harmful effect…"*
- **Problem:** same "engine landed, tool pending" pattern as AUDIT-1 P1-2/P1-3/P1-4; reachable only engine-side.
- **Smallest Fix:** route through `combat_action` (or a future `encounter-manage` tool) when the P10.x tool wave lands; the pure module is ready.

### 31 · `sheet-history-of-lyr.md` duplicate source should be noted

- **File:Lines:** `scripts/lib/ingest-lore.mjs:36-39` — `WIKI_SHEETS` = deities/cultures/regions only; the 1,008-line `sheet-history-of-lyr.md` (older v0.13.1+Shinzora export) is not ingested.
- **Canon check (no truncation):** the same lore is covered by the settings-guide entries — `settings-guide-the-first-era-dawn-of-divinity` (4,177 chars, contains the sheet's distinctive "Divine Arms, each a symbol of their shared unity" phrasing), `…the-second-era…`, `the-euphoric-front`, `the-cult-of-heira`, `settings-guide-red-halo` (2,513 chars), `settings-guide-fiends` (2,297 chars, carries the Astra Line). History-of-Lyr topics are all present.
- **Problem:** a future ingester might double-add history entries or think the sheet was dropped.
- **Smallest Fix:** one-line comment in `ingest-lore.mjs` noting the history sheet is superseded by the settings-guide entries.

### 32 · Astra Line has no dedicated lore entry

- **File:Lines:** catalog `lore` — no `astra-line` id; the term appears inside `settings-guide-fiends` ("…an area steeped in chaotic magic known as the 'Astra Line'") and `rulebook-skybound-trial`. The wiki has no dedicated Astra Line section (settings-guide grep → 0 hits).
- **Canon:** faithful — Astra Line is a place/concept described within Fiends and the Skybound Trial, not a standalone wiki page.
- **Problem:** `compendium_lookup("astra line")` resolves only via body-text search, not a titled entry.
- **Smallest Fix:** optional cross-reference lore entry (`astra-line` → "see settings-guide-fiends") if the compendium wants titled hits for every proper noun.

---

## 4. Verified Clean (no action needed)

Deep-verified against canon this pass, beyond AUDIT-1's 34 clean subsystems:

| Area | Evidence |
|---|---|
| Catalog reconciliation | 5 races / 44 ancestries (names byte-identical to sheet; 44/44 Trait-1 UUIDs resolve into breakthroughs/abilities; sizes incl. `Size: M`→Medium map; lifespans byte-identical to `sheet-lifespans.md`: Human=Human, Chimera=Human x 2, Demon=Human x 3, Youkai=Human x 4, Fae=Eternal) / 188 classes (28 T1 / 113 T2 / 47 T3) / 973 true + 182 key abilities / 90 breakthroughs / 92 keywords / 208 items / 12 regions (cultural-reference rows faithful to `sheet-regions.md`) / 6 cultures / 9 deities / 15 settings-guide / 204 rulebook lore / 246 lore total |
| Race stat bonuses | Raw `attributes` text vs catalog `statBonuses`/`attributesText`: Chimera +1 Toughness/+1 Awareness ✓, Demon +1 Power/+1 Reason ✓, Fae +1 Agility/+1 Cunning ✓, Youkai +1 Focus/+1 Presence ✓, Human choose-2 special case encoded as `{count:2, options:[9 stats]}` ✓ |
| Demon clans | `clans: [Saboteurs, Aerial Mages, Magical Artillery]` — derived from Sorthen cultures sheet; classes Saboteur (T2) + Aerial Mage (T2) corroborate (see #23) |
| Lore text integrity | 0 HTML/base64 residues across all 246 bodies + 44 ancestry descriptions; misspelling scan clean (Susururu, Houkaina, Yggdrasil, Dacquoise, Mothergreen, Eisenstadt, Kirara, Avalon, leyline, Kanolith, Renia, Pwyl, Rurubelle, Telania all correct); 13 empty-body lore entries are heading containers by design (children populated) |
| P0-1 movement seed | `engine.ts` `resetTurnResources` seeds `movementRemaining` via `lyrianAwareMovementSeed` (speed 20, not legacy 30) ✓ |
| P6.6 movement module | `lyrian-movement.ts` (843 ln): Move 1 AP/speed, difficult terrain ×2, Prone→Crawl, cover tiers + Peeking, jump (Athletics + run-up +10 capped at speed), fall 1d6 true/10 ft + prone at 30 ft, wall-slam shortfall, Grab Ally 1 AP + halved speed — all match RB L526-552, L824, L834, L860 ✓ |
| P6.7 action executor | 24 Lyrian-only + 5 shared routed actions (29 total; the dispatch's "26" undercounts — `interact_object`/`drop_object`/`grab_ally`/`move`/`disengage` also route); every AP/RP cost re-checked against RB L818-884: Light 1 AP 2d4+Power, Heavy 2 AP 4d6+(2×Power)/5d6 2H, Precise 2 AP + doubled Focus + Pinpoint, Thrown 1-2 AP/15 ft, OA 0/1 RP + Crushing, Dodge 1 RP (20/13+Agility), Block 1 RP (2×Tou+ABV), Defend 3 AP, Disengage 2 AP, Stand 1 AP, Push 2 AP/1 RP resist, Grapple 4 AP+4 upkeep/escape 8/no-Boss, Grab Ally 1 AP, Aurasense 0 AP/120 ft, Mount/Dismount 1 AP + Riding DC20, Hide 3 AP (2 at Stealth ≥ +10), Sneak 2 AP, Hunker Down 2 AP, Overwatch 2 AP 90°/90 ft, Search 2 AP 30 ft +10/+5 Perception, Escape Map all-AP first-action, Retreat/Stride 1 AP grunt-only ✓ |
| Attack pipeline | Accuracy d20+Focus (Precise ×2) vs Evasion; crit 20 (Keen 19-20, Expose stacks, no-crit-on-Block, max damage + half-pierce gain); guard floors (blocked 0 / unblocked 1); Pinpoint = Focus points, floor 0; resistance order (after guard; immune 0 / resistant halve / vulnerable ×2 / flat); Crushing = Power min on unblocked hit; shield→temp→HP pools; sure-hit full-cover auto-miss ✓ (RB L600-676) |
| Injuries | 10 canonical injuries, 1d10 order, verbatim effects (RB L941); head −1 AP / muscle −2 RP / leg −10 / foot −5 speed / wound −2 Eva +1 incoming / eye −3 hit −10 sight / broken hands / spirit circuit / laceration 1d6 true — all wired into `derived-stats.ts:65-75,131-139,187-238` and fed from `character-manage.ts:1619-1639` ✓ (combat-seam laceration = finding 3) |
| Blacksmith expertise | `skills.ts:123-128` — all 31 `LYRIAN_WEAPON_GROUP_IDS` + 5 umbrellas + `tools`; RB L328-336 domain-by-domain match (Alchemist/Farmer/Carpenter/Armorsmithing/Artificer lists verbatim) ✓ |
| Fort Caen | Scenes 1-6 present; stat blocks verify against formulas (Fighter Dodge 7+1=8 / 20+1=21, Guard 2/4; Tactician 7+3=10 / 20+3=23, Guard 7/14 documented as P2-7 module-internal; Hooge 7+6=13 / 20+6=26, Guard 5/12 = 2×4+4 block); Goblin Chase HP 5 +2/player, Hazard 3→4 on spotted play-dead (RB skill-encounter rules ✓); rewards (1000 Clim + half recovered goods value; 1000→1400 Negotiation DC 20; 100 EXP kill / 125 captured; Scene 3 100/50 EXP at SC 1000); Gao Festival backdrop (Module L49-61); P2-4..P2-7 fixes landed (Fort Caen guard captain; `stratagem-lightning` ref; Tactician Guard 7/14 note at Module L523); bootstrap ↔ md ↔ SPEC consistent |
| Progression / Skybound | 9,999 unspent-EXP cap, 1,000 stored overflow, 10,000 SC helper limit, Skybound-tier cap removal (`lyrian-progression.service.ts`, `skill-caps.ts`) ✓ (RB L1670-1679) |
| Secret Arts / keywords / conditions | Secret Art 1-use-per-encounter (`skill-encounter.ts:52-53,292`); 31 Lyrian conditions + 92 keywords (AUDIT-1 clean, re-spot-checked); Reaction stack FILO + Trick-Attack doubled RP (`reaction-stack.ts`, P6.4) ✓ |
| Suite + build | 4407 passed / 7 skipped / 227 files; tsc exit 0 — matches `CLAUDE.md` line 7 exactly |

---

## 5. Summary & Fix Queue

Executable findings, priority order. A follow-up fix worker can execute these directly; each has a File:Lines + canon citation + smallest fix above.

**Must fix (4):**
1. Grunt instant-slain at 0 HP — `combat-lyrian-actions.ts:600-603` (RB L712)
2. Downed-target attacks: Sure Hit + Full Pierce — resolver defender input + attack keywords (RB L706)
3. Laceration tick live wiring — participant injury state + `engine.ts:1846-1848` tick actor (RB L941)
4. Aurasense Presence Concealment — `combat-lyrian-actions.ts:1123-1124` (RB L818 + keyword sheet)

**Should fix (16):**
5. Move breaks Hiding — move case `:762-801` (RB L568)
6. Hide cover precondition — hide case `:1236-1265` (RB L566/L838)
7. Grapple full effects (root both, no target attacks, damage redirect) — `:918-1008` (RB L864)
8. Overwatch movement spotting + ally reveal — `:1333-1360` + move case (RB L848)
9. Search 20×20 ft area — `:1362-1394` (RB L856)
10. Escape Map rooted check + consume `hasEscapedMap` — `:1396-1458` (RB L576)
11. Prepare turn-end + trigger resolution + validation — `:1010-1042` (RB L852)
12. Downed action restriction + route Grit/Play Dead/Throw Rock — executor + `encounter-conclusion.ts:262-303` (RB L706/L868-876)
13. Crawl requires Prone — `:840-867` (RB L824/L870)
14. Trick Attack AP ≤ 2 gate — `:478-486` (RB L698)
15. Weapon-group passives applied in attack path — `weapons.ts:646-686` consumers (RB L862, L1224+)
16. Attack action: destroyed-cover + peeking inputs — attack case (RB L690-694)
17. Ranged attack draws AoO — attack case (RB L676)
18. Catalog: 31 per-group weaponGroups records — `generate-lyrian-runtime-catalog.mjs` (RB L328, L1224+)
19. Area-attack half-square inclusion helper — `src/engine/spatial/` (RB L598)
20. Kit-burden special rule — item/inventory path (RB L1386-1388)

**Nice to have (12):**
21. Horse-Folk placeholder — upstream, warned (no action required)
22. Chimera/Fae/Youkai sizes — faithful-empty, warned (no action required)
23. Demon-clan derivation provenance note — `ingest-races.mjs`
24. Package-name/ADR split note — ADR-006 or package.json
25. `skill_manage` category note — `contracts.ts:49`
26. Melee-attack-after-move stealth bonus — attack case (RB L570)
27. Hiding targeting gate — attack case (RB L568)
28. Mortally-Wounded action gating + effect vanish — executor + turn start (RB L710)
29. Temp HP / On-damage note — resolver comment (RB L654)
30. Conclusion-actions tool routing — when P10.x wave lands (RB L890-898)
31. History-sheet superseded-by-settings-guide comment — `ingest-lore.mjs`
32. Astra Line cross-reference entry — optional compendium polish

**Sequencing note:** findings 5, 6, 8, 26, 27 all touch the Hiding/Stealth state machine — fix them in one pass. Findings 1, 2, 12, 28 all touch the Downed/death state machine — one pass. Finding 3 unblocks the AUDIT-FIX-1 laceration hook end-to-end. Finding 18 is catalog-only (regenerate + verify counts). Everything else is independent.

---

*Audit performed read-only against HEAD `bd0c4e0`; this document is the only file added. Suite re-run after the better-sqlite3 binding copy: 4407 passed / 7 skipped / 227 files; `npm run build` exit 0.*