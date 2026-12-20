# Audit — Class Tiers, Class Levels & Requirements (Lyrian Chronicles v0.13.3)

**Task:** `task_9d9bf4ba6fb3` · **Branch:** `Canin17/class-rules-audit` · **Base:** `0ca2f4b`
**Auditor:** dispatched Orca worker · **Date:** 2026-12-20
**Scope:** audit + docs only — **no runtime code changed.** The deliverable is this file.
**Files audited:** `src/services/lyrian-progression.service.ts` (1949 ln), `src/content/lyrian-catalog.ts` (385 ln) + `lyrian-catalog.schema.ts`, `src/schema/character.ts` (451 ln), `src/server/consolidated/character-manage.ts` (2264 ln), `src/server/consolidated/interlude-manage.ts` (1007 ln), `src/engine/lyrian/interlude.ts` (893 ln), `config/lyrian-v0.13.3-runtime.json`.
**Canon:** `rulebook-0.13.3.md` (RB L…), `sheet-classes-0.13.3.md`, `raw/Website Data/RPG v0.13.3/{classes,class-details,breakthroughs,true-abilities}.json`.

> **Predecessor audits.** AUDIT-1 (`docs/AUDIT-lyrian-m1-m2.md` §5 items 29–30) and AUDIT-2 (`docs/AUDIT-lore-and-rules.md` §4) already verified **clean**: tier×100 unlock cost, mentored EP, duplicate/unusable/partial refunds, the 7-step ladder, the 9999/1000/10000 spend gates, Skybound Trial, 9 elemental masteries, catalog counts (188 classes 28/113/47, 973 true + 182 key abilities, 90 breakthroughs), and "Tactician → T2 with history-5 requirement." **This audit does not re-report those.** It covers the layer the predecessors did not: the **requirement parser**, the **AND/OR join semantics**, the **missing requirement kinds**, and the **gating/terminology** seams.

---

## 0. Method & verification baseline

- **Canon-first:** every rulebook claim below is a verbatim quote with an absolute `RB L…` anchor (re-grepped this pass; the wiki dir is `Lyrian chronicals wiki`, lowercase, spelled "chronicals").
- **Empirical parser probe:** a throwaway Vitest file ran the real `evaluateClassRequirements` over all 188 requirement strings with an empty context (`.audit-class-req-probe.json`, deleted before commit) and a faithful Python replica of the engine's split + fact-extraction regexes classified every requirement's join semantics. Reading the regexes alone missed the zero-fact and masking failures.
- **Baseline:** `git log --oneline -1` = `0ca2f4b`; `better-sqlite3` native binding was absent in the worktree and was copied from the primary checkout (`/home/canin/Projects/Lyrian chronicals/lyrianChronicles.mcp/node_modules/better-sqlite3/build/Release/better_sqlite3.node`) before the suite run (orca-worker § Worktree setup). Full `npm test` + `npm run build` results are in §6.

---

## 1. Rulebook canon (verbatim + RB line anchors)

### 1.1 Class tiers (1–3), unlock cost & prerequisites

- **RB L140** — *"Classes are separated into tiers, starting with the base classes at tier 1 and each higher tier becoming more powerful but having certain requirements."* Tiers are **1, 2, 3 only** (the catalog schema pins `tier: z.union([z.literal(1), z.literal(2), z.literal(3)])`, `lyrian-catalog.schema.ts:142`; `unlockClass` re-validates `[1,2,3].includes(klass.tier)`, service `:926`).
- **RB L144** — *"To unlock a new class, you must choose the Unlock Class option during an interlude phase and spend both an Interlude Point and EXP to unlock a class of which you meet the requirements (if any). The EXP required is equal to the tier of the class x 100. Meaning a tier 1 class takes 100 EXP in addition to the Interlude Point, but a tier 2 class would take 200 EXP + the Interlude Point."*
- **RB L998** (Interlude action) — *"Learn Class: 1 IP + 100 EXP Per Class Tier: You learn a new class."*
- **RB L146** — *"When you unlock a class, you immediately learn the key abilities."*
- **RB L148** (teacher gate) — *"the GM may rule that certain classes, especially the more advanced ones, require you to learn from a person that has knowledge in the class you are attempting to unlock. If no such person exists or they are unwilling to teach you, the GM can rule that you cannot attempt to unlock that class."* — **GM discretion; no catalog data, no engine field.**
- **RB L1000** (Mentor Class) — *"Mentor Class: 1 IP: Must have class mastery. You teach a person the ins and outs of your mastered class, allowing them to learn a class without spending IP. The student must still spend an EP and the required EXP, and must do so immediately when taking this action."*
- **RB L1018** (Learning from a Mentor errand) — *"If you have a willing teacher that has a class mastered and has an IP to spend on teaching you, you may use your errand action to learn that class. You must still pay EXP as normal."*

Engine agreement: `unlockClass` charges `klass.tier * EXP_PER_CLASS_TIER` (= tier×100, service `:962`), requires 1 IP (or 1 EP when `mentored`, `:977-987`), teaches key abilities immediately (`classifyKeyAbilities`, `:955`), and `interlude-manage.ts:465-471` routes `learn_class`/`mentor_class`/`learning_from_mentor` through the same P4.2 unlock. **Clean.**

### 1.2 Internal class levels (steps 1–7), Mastery, "Ultimate"/Secret Art

- **RB L104** — *"A new class costs 1 interlude point and 100 EXP per tier. Each class contains key abilities and 7 more abilities that can be obtained with 100 EXP, but must be purchased in order. When all of a class' abilities are purchased, the class is considered Mastered."*
- **RB L132** — *"Every class has the key abilities as well as 7 levels of normal abilities that a character can unlock."* (The rulebook calls the steps **"7 levels of normal abilities"**.)
- **RB L134** — *"Once all abilities are learned, a class is considered mastered."*
- **RB L152** — *"You may spend 100 EXP in a class that is not yet maxed to learn the next ability in that class. **The second, fourth and sixth abilities are instead passive increases to your stats or skills.** These still require the same to unlock. Since it's possible to save EXP, you can unlock new abilities outside of an Interlude phase. However this can only be done when taking a rest."*
- **RB L214-216** (Secret Arts) — *"Secret arts are powerful abilities that can change the tide of battle. … A player may only use one Secret Art ability per encounter regardless of how many Secret Arts they know."* The rulebook's term for a class's capstone power is **Secret Art**; it never uses "Ultimate Ability."

Engine agreement: `CLASS_STEPS = 7` (`class-progression.repo.ts:17`); step kinds `1/3/5/7` = abilities, `2` = skills, `4` = Heart (sub-stats), `6` = Soul (main stats) — exactly RB L152's "second, fourth and sixth … passive." `isMastered` at step 7. **The ladder shape is clean and uniform** (see §2.1). The **"Ultimate Ability"** label on step 7 is engine/catalog terminology, not rulebook — see N1.

### 1.3 Class progression vs character power (EXP / Spirit Core / Skybound)

- **RB L124** — *"When you get EXP, it is added to your EXP count. Any EXP you spend is added to your Spirit Core. You may spend your EXP to buy Breakthroughs, Classes or Abilities."*
- **RB L126** — *"While there is no hard cap on EXP, to break past 9999 exp requires completing a 'Skybound Trial'."*
- **RB L98** (creation breakthrough pool) — *"Each character starts with 300 exp that can only be used on breakthroughs. This EXP is not added to your spirit core and any exp not spent during this time is removed after the character creation process."*
- **RB L102** (creation class pool) — *"Players start with 1000 EXP that must be spent on classes as well as 3 Interlude Points. You can choose any combination of classes and abilities within the classes. Any interlude points you do not use on unlocking classes you can instead use on interlude actions."*
- **RB L108 / L120** — 10 skill points at creation (*"Players start with 10 skill points that can be distributed at their choice."*); 3000 Clim for equipment (*"Each character starts with 3000 Clim they can spend on basic equipment and items."*).

**The distinction the task asks about:** a **class tier/step is not character power level.** Lyrian has **no character level system** (`character-manage.ts` `level_up` rejects Lyrian characters; `character.ts:392` — *"Current EXP — the Lyrian 'power level' (no level system)"*). Class tiers ladder via **EXP sinks** (tier×100 to unlock, flat 100 per step); character power is the **Spirit Core** = total EXP *spent* (`character.ts:389`). `unlockClass` spends EXP → Spirit Core and enforces the 9999 cap pre-Skybound (service `:989-997`). A Tier-3 class is gated by **requirements + EXP + IP**, not by character level. **Clean.**

### 1.4 Class-level exceptions (refunds, unusable, variable cost, freebies, special unlocks)

- **Refunds — RB L154** — *"If there is a situation in which you would get a duplicate ability by spending EXP in a class, the EXP spent is refunded. This applies even when learning a new class, though unlocking the class would still require an Interlude Point as normal. If there is a situation where the abilities don't exactly match, but you still have everything else the ability has to give, then you get a half exp refund."*
- **Unusable — RB L156-157** — *"There might be a case where an ability literally cannot be used by a character. In such a case, the ability is also refunded. Because this is extremely rare, these will be listed below: **Ararchne/Centaur getting Living Lightning.**"* ("Ararchne" is a rulebook typo for **Arachne**, the `Arachne (Spiderfolk)` breakthrough — not an ancestry; **Centaur** is an ancestry. `Living Lightning` is step 5 of **Transcendent Lightning Style** (T3).)
- **Variable EXP cost:** class unlock = tier×100 (uniform); ladder steps = flat 100 (uniform, `LYRIAN_CLASS_STEP_EXP_COST = 100`, service `:84`). The **only** escalating cost in the whole corpus is the **Primary Stat Training** breakthrough (*"+100 per acquisition, max 700"*, service `:86-91`). 10 breakthroughs cost 0; 11 are repeatable.
- **Freebies:** Alkahest step 2 grants *"an additional 5 points in your original discipline for free"*; cost-0 breakthroughs; the creation pools above.
- **Special unlocks:** Mentor Class / Learning-from-a-Mentor (student spends **EP**, not IP, RB L1000/L1018); steps purchasable **outside an interlude during a rest** (RB L152); **no class purchases during Intermissions** (RB L1596, see S7).

Engine agreement: refund ladder `full` (all duplicate/unusable) / `half` (any refundable) / `none` (service `:956-964`); EXP sufficiency checked against **gross** cost then refunded (`:969-974`); unusable/partial statuses are **caller-declared** GM options (the rulebook lists exactly one unusable case). **Clean** (AUDIT-1 item 29).

### 1.5 Mastery gates beyond class requirements

Mastery (`isMastered`) is consumed by four non-requirement systems, all wired:

- **Gather — RB L990** — *"If you have the tier 1 gathering class related to the activity mastered, you gain double the amount. If you have the tier 2 gathering class mastered, half of what you gather can be the tier 1.5 material (tamahagane or maple). If you have mastered Trapper, this bonus applies to gathering Food or Junk units."* → `masteredClassFacts` computes `gatheringT1/gatheringT2/trapper` (`interlude-manage.ts:188-211`).
- **Job / Artisan Mastery — RB L997** — *"If you have at least 1 crafting class mastered, you gain an additional 300 Clim (Does not stack)."* → `artisanMastered` (`interlude-manage.ts:198`).
- **Mentor Class — RB L1000** — *"Must have class mastery."* → `hasClassMastery`/`hasAnyMastery` (`interlude-manage.ts:186,316-317`).
- **Class/breakthrough requirements** — the `masteredClassSlugs` set in `LyrianRequirementContext` (service `:119`).

**Clean.**

---

## 2. Programmatic inventory — all 188 classes

### 2.1 Tier & ladder counts (uniform 7-step)

| Dimension | Count | Notes |
|---|---|---|
| Classes | **188** | catalog `classes[]` |
| Tier 1 / 2 / 3 | **28 / 113 / 47** | matches AUDIT-1 item 30 & `sheet-classes` |
| T1 with no requirement | **26** | all 26 are the literal `"None"`/`"None."` (Adventurer, Alchemist, Armorsmith, Artificer, Blacksmith, Carpenter, Cavalier, Culinarian, Cultivator, Farmer, Fighter, Forager, Idol, Mage, Maid, Manifestor, Martial Artist, Medic, Merchant, Mime, Miner, Pierrot, Ranger, Rogue, Sorcerer, Transmuter) |
| T1 with a requirement | **2** | Acolyte (`Divine's Chosen breakthrough or be human.`), Vampire (`Must have the Curse of Vampirism breakthrough.`) |
| Ladder shape | **188/188 uniform** | every class has all 7 `step1…step7` fields populated, exactly **1** `keyAbilityIds` entry, **0** `unresolvedRefs` |
| Step kinds | 1/3/5/7 ability · 2 skills · 4 Heart (sub) · 6 Soul (main) | step 4 names **only** sub stats, step 6 **only** main stats across all 188 (0 cross-contamination) — matches RB L152 |
| Non-empty step 2/4/6 text | **188/188/188** | |
| Key abilities | 188 references → **181 unique** | 5 shared across classes (N2); `keyAbilities[]` has 182 entries, **1 unreferenced** (`Zhen Jiao`) |
| Difficulty stars | informational only | T1 {★1:6, ★2:18, ★3:4}, T2 {★1:2, ★2:71, ★3:36, ★4:4}, T3 {★1:1, ★2:26, ★3:17, ★4:3} — **not monotonic with tier**; no `src/` consumer |

**No class has a different step count, a variable EXP cost, or a non-uniform ladder.** The only per-class step-text variance is phrasing (step 2/4/6 wording, §2.2/S6), not structure.

### 2.2 Requirement pattern categories (complete census)

162 of 188 classes carry a non-empty requirement (26 are `"None"`). Tag census (a class may carry several tags):

| Pattern category | Classes | Representative examples |
|---|---|---|
| **None / empty** | 26 | all T1 base classes (`"None"`) |
| **Named class(es) mastered** (single or or-list) | 154 | `Ranger mastered.`, `Mage, Artificer or Aeromancer mastered.`, `Alchemist, Culinarian, … or Mycomancer mastered.` (11 names) |
| **Any-class / any-tier-N mastered** | 40 | `Any class mastered.`, `Any tier 2 class mastered.`, `Any mastered class` |
| **Weapon / armor proficiency** | 12 | Chronofighter, Battle Mage, Spellblade, Lancer, Earthcleaving Style, Seven Sorrows Sword Style, Aurora Blade Style, Flash Star Blade Style, Peltast, Iai Style, Shield Paladin, Swashbuckler |
| **Mystic-eye slot** | 7 | Shinigami Eyes, Evil Eye, Wave Palm Style, Faerie Light Eyes, Mystic Eyes of Domination/Petrification/Destruction |
| **Counted classes / "of which"** | 7 | Trickster (`Two classes mastered, of which 1 must be a tier 2 class.`), Bloodbinder (`At least 1 class mastered.`), Gravitect/Graviturge (`one tier 2 class mastered`) |
| **Primary race** | 7 | Sword/Gun/Shield Paladin (`Human`), Fae Knight (`Fae only`), Acolyte (`be human`), Mystic Eyes of Domination (`Demon`) |
| **Skill / expertise points** | 5 | Tactician (`5 skill points in the history skill`), Dragoon, Bard, Mist Veil Elegy, Executor |
| **Elemental mastery** | 14 | Aeromancer, Cryomancer, Electromancer, Eremancer, Flame Sentinel, Geomancer, Granite Warden, Hydromancer, Mycomancer, Phosphomancer, Pyromancer, Shadow Thief, Windbringer, Zephyr Warder (`Any class mastered or Wind mastered.`, `Mage mastered or Earth Mastery`). 13/14 parse; **Electromancer loses the elemental fact (M5)** |
| **Breakthrough** | 5 | Acolyte, Angelblooded, Faerie Light Eyes, Shinigami Eyes, Vampire |
| **Spell count** | 3 | Abjurer, Battle Mage, Spellblade |
| **Learned ability** | 2 | Abjurer (`Arcane Barrier learned`), Thief (`possess the Decipher Magic ability`) |
| **Ancestry** | 4 | Dragoon (`be a Jiangshi`), Thief (`Be a rabbitfolk`), Mystic Eyes of Petrification (`Lamiafolk`), Destruction (`Oni`) |
| **Narrative / GM-only** | — | teacher gate (RB L148); mystic-eye slots (site-data term, never in RB); `Any points in Acolyte` (Executor) |
| **Colon in class name** | 1 | `Fae Knight: Willow Style` (the task's "Willow Style: Fae Knight" is reversed); its requirement references the **base** `Fae Knight mastered.` — latent parse risk, N3 |

### 2.3 Requirements that fail to parse accurately / are silently ignored

**Zero engine facts → wholly GM-jurisdiction (9 classes):**

| Class | Requirement text | Why nothing parses |
|---|---|---|
| Abjurer | `Arcane Barrier learned, must possess at least 1 spell that deals damage.` | learned-ability + spell-count: no parsers (S2/S3) |
| Angelblooded | `Must have the Angelblooded breakthrough.` | **M2** "the" leak + **M4** catalog suffix `(Human) (Restricted)` |
| Battle Mage | `Have at least 1 spell, Be proficient in at least 1 melee weapon.` | spell count + proficiency: no parsers (S1/S2) |
| Bloodbinder | `At least 1 class mastered.` | **M1** `classe?s` requires "classe" — singular "class" never matches |
| Faerie Light Eyes | `Must have the "Mystic Eyes of Faerie Light" breakthrough. Must have at least 1 mystic eye slot open.` | **M2+M3+M4** (the-leak, ASCII-only quotes, `(Fae)` suffix) + S4 |
| Spellblade | `Have at least 1 spell, Have one element mastered, Be proficient in 1 weapon.` | spell count + "one element mastered" (no element name) + proficiency |
| Sword Saint | `Iaido style mastered.` | **S8** requirement says "Iaido style"; the class is `Iai Style` → `findLyrianClass` miss |
| Thief | `Be a rabbitfolk or have Rogue mastered and possess the Decipher Magic ability.` | **M5** named-list mask swallows "Be a rabbitfolk or have Rogue" → ancestry + named facts both masked out |
| Vampire | `Must have the Curse of Vampirism breakthrough.` | **M2** capture becomes "the Curse of Vampirism" → lookup miss |

**Partial loss or GM-only conjunct — some facts parsed, others dropped or surfaced GM-only (28 classes, grouped):**

| Class | Requirement text | Lost / degraded |
|---|---|---|
| Electromancer | `Any class mastered or have Lightning element mastered.` | **M5** — "have Lightning element" swallowed as a class name → elemental fact lost; only `any_class` decides |
| Shinigami Eyes | `Any class mastered, must have the Touched by Death breakthrough. Must have at least 1 mystic eye slot open.` | **M2** bt fact lost; **M6** AND→OR; S4 mystic eye |
| Mystic Eyes of Petrification | `Evil Eye mastered or Lamiafolk plus any tier 2 mastered.` | **M7** — bare "Lamiafolk" (no "be a") dropped |
| Mystic Eyes of Destruction | `Evil Eye mastered or Oni plus any tier 2 mastered.` | **M7** — bare "Oni" dropped |
| Gravitect | `Mage mastered and one tier 2 class mastered.` | **M1** ("one tier 2 class" — number + tier-insertion + singular) + **M6** |
| Graviturge | `Mage or Sorcerer mastered and one tier 2 class mastered.` | **M1** + **M6** |
| Tactician | `Any class mastered, 5 skill points in the history skill.` | **M6** — comma-joined facts OR'd; canon AND |
| Phantom Thief | `Thief mastered and mage mastered.` | **M6** — "and" clauses OR'd; canon AND |
| Death Knight | `Armorsmith or Fighter mastered and any tier 2 class mastered.` | **M6** |
| Transcendent Lightning Style | `Cultivator or Martial Artist mastered, any tier 2 mastered.` | **M6** |
| Assassin | `Rogue or Culinarian mastered, any tier 2 class mastered.` | **M6** |
| Mist Veil Elegy | `Idol or Bard mastered or 10 points in Art (Flute) expertise and any class mastered.` | **M6** + **M8** (Art-(Flute) expertise topic dropped; raw `art` skill checked) |
| Dragoon | `Lancer mastered. 10 Points in the Athletics (Jumping) expertise skill or be a Jiangshi.` | **M8** — Athletics-(Jumping) **expertise** topic dropped; raw `athletics` skill checked |
| Bard | `Idol mastered. Alternatively, have at least 5 skill points in the Art (Singing) expertise, Art (Idol) expertise or … instrument.` | **M8** — expertise topics collapse to raw `art` skill |
| Lancer | `Cavalier, Adventurer or Fighter mastered, Proficient in polearms or lances.` | **S1** — proficiency conjunct dropped (named-list OR is correct) |
| Shield Paladin | `Human, proficient with shields and medium or heavy armor.` | **S1** — proficiency conjuncts dropped; only `Human` race fact decides |
| Chronofighter | `Any class mastered, proficient in any melee weapon.` | **S1** — proficiency dropped |
| Earthcleaving / Seven Sorrows / Aurora Blade / Flash Star Blade / Peltast / Iai Style / Swashbuckler | `Any class mastered. Proficiency in …` (Iai Style: `Proficient with Katana`; Swashbuckler: `Fighter, Rogue, … or Forager mastered. Proficient in Light Swords`) | **S1** — proficiency surfaced GM-only (sentence-split structure correct) |
| Executor | `Any mastered class + Any points in Acolyte.` | **S5** — group 2 "Any points in Acolyte" (Acolyte is a class, "Any" has no digit) unparsed |
| Evil Eye / Wave Palm Style | `Any class mastered. Must have at least 1 mystic eye slot open.` (Wave Palm first sentence: `Cultivator or Martial Artist mastered.`) | **S4** — mystic eye surfaced GM-only |
| Mystic Eyes of Domination | `Evil Eye mastered or Demon plus any tier 2 mastered.` | Demon ✓ (race); `plus`-split reads (EvilEye OR Demon) AND anyT2 — defensible |

---

## 3. Findings

Format: **File:Lines** · **Canon** (verbatim + RB L…) · **Problem** (reachable case) · **Smallest Fix**.

### Must fix — wrong verdict or silently dropped requirement

**M1. `countRe` misses the singular "N class mastered" (and tier-inserted counts).**
- **File:Lines:** `src/services/lyrian-progression.service.ts:228` — `/\b(?:at\s+least\s+)?(\d+|one|two|three|four|five|six)\s+(?:other\s+)?classe?s\s+mastered\b/gi`. The token `classe?s` is `classe` + optional `s`, so it matches "classes" but **never** singular "class"; and `(?:other\s+)?` cannot span a tier qualifier.
- **Canon:** RB L104 — *"7 more abilities … When all of a class' abilities are purchased, the class is considered Mastered."* (counted-mastery requirements: `At least 1 class mastered`, `one tier 2 class mastered`).
- **Problem:** Bloodbinder's `At least 1 class mastered.` extracts **zero facts** → clause `satisfied=null` → the class is always GM-verdict (probe-confirmed). Gravitect/Graviturge's `one tier 2 class mastered.` likewise never match (number + "tier 2" insertion + singular).
- **Smallest Fix:** `classe?s` → `classes?`, and allow a tier qualifier between the count and the noun: `(\d+|one|…)\s+(?:other\s+)?(?:tier\s+\d+\s+)?classes?\s+mastered\b`.

**M2. `btRe` leaks the leading article into the breakthrough name.**
- **File:Lines:** `src/services/lyrian-progression.service.ts:302-304` — prefix `(?:must\s+have\s+|have\s+|the\s+)?` then capture `([A-Za-z][A-Za-z0-9''\s()-]*?)`. For `Must have the X breakthrough`, the prefix consumes "Must have " but **not** the following "the ", so the capture becomes `"the X"`.
- **Canon:** RB L222 — breakthroughs are named requirements; catalog names are `Curse of Vampirism`, `Touched by Death`, `Angelblooded (Human) (Restricted)`.
- **Problem:** `findLyrianBreakthrough("the Curse of Vampirism")` → normalized `thecurseofvampirism` ≠ `curseofvampirism` → **no fact**. Kills Vampire, Shinigami Eyes, Angelblooded, Faerie Light Eyes. Only Acolyte (`Divine's Chosen breakthrough`, no "the") resolves.
- **Smallest Fix:** strip a leading article from the capture before lookup (`match[1].trim().replace(/^(the|a|an)\s+/i, '')`), or make the prefix repeatable `(?:must\s+have\s+|have\s+|the\s+)+`.

**M3. `btRe` quote class is ASCII-only — curly quotes defeat it.**
- **File:Lines:** `src/services/lyrian-progression.service.ts:302` — the optional quote wrappers `[""']?` and the capture class contain only ASCII `"`/`'` (codepoint scan: **no** char > 127 on that line).
- **Canon:** Faerie Light Eyes requirement uses U+201C/U+201D: `Must have the "Mystic Eyes of Faerie Light" breakthrough.`
- **Problem:** the curly doubles are in neither the quote class nor the capture class, so U+201D between the name and "breakthrough" blocks the match entirely → zero facts.
- **Smallest Fix:** add `“”` to both the optional quote wrapper and the capture character class.

**M4. `findLyrianRecord` is exact-match only — race-suffixed breakthrough names never resolve.**
- **File:Lines:** `src/content/lyrian-catalog.ts:130-145` (`findLyrianRecord`: `byId ?? byIndexId ?? bySlug ?? byName`, all exact `normalizedLookup` keys); `findLyrianBreakthrough` `:162`.
- **Canon:** catalog breakthrough names carry parenthetical suffixes — `Angelblooded (Human) (Restricted)`, `Mystic Eyes of Faerie Light (Fae)` — while requirement text uses the base name. (Playtest note: "race-suffixed catalog names required" for purchases.)
- **Problem:** even with M2+M3 fixed, `findLyrianBreakthrough("Angelblooded")` → `angelblooded` ≠ `angelbloodedhumanrestricted` → miss. Angelblooded + Faerie Light Eyes stay GM-only.
- **Smallest Fix:** add a prefix/contains fallback in `findLyrianBreakthrough` (first breakthrough whose normalized name *starts with* the query), or index a de-suffixed name key.

**M5. The named-class mask swallows non-class words, killing real facts underneath.**
- **File:Lines:** `src/services/lyrian-progression.service.ts:259-293` — `nameWord`/`namedRe` capture a word list, then `masked.replace(match[0], '·'.repeat(...))` masks the **whole** span even when no name resolved; `elemRe` (`:296`), `raceRe` (`:316`), `ancRe` (`:329`) then run on the masked text.
- **Canon:** RB L184 — *"Mastery of an element allows a character to use it with channeling weapons."* Element/ancestry requirements are first-class.
- **Problem:** (a) Electromancer `…or have Lightning element mastered.` — the list capture "have Lightning element" resolves to no class, is masked, and `elemRe` can no longer see "Lightning element mastered" → the elemental alternative is **silently dropped**; only `any_class` decides (a Lightning-mastered character with no mastered class is wrongly blocked). (b) Thief `Be a rabbitfolk or have Rogue mastered …` — "Be a rabbitfolk or have Rogue" is captured as one name list, fails, and masks both the ancestry and the Rogue fact → **zero facts**.
- **Smallest Fix:** strip leading verbs (`be/have/possess/must`) from each list item before lookup, and/or mask only spans that actually resolved to a fact; alternatively run `elemRe`/`ancRe`/`raceRe` before the named-class masking pass.

**M6. Within-sentence conjunctions are evaluated as disjunction (AND → OR).**
- **File:Lines:** `src/services/lyrian-progression.service.ts:164-179` (`splitVerbAnchored` splits on `,`/`and`/`plus`/`+` when both sides carry `FACT_VERB`), `:361-365` (`evaluateClause` → `facts.some`), `:398-407` (group passes if `evaluated.some(clause => clause.satisfied === true)`). Only **sentence** boundaries (`.`, `;`, `+`, `plus`, newline — `splitSentences` `:157-162`) and `Alternatively` (`groupSentences` `:368-378`) produce true AND.
- **Canon:** RB L144 — requirements are conjunctive when joined by "and"/comma. E.g. `Thief mastered and mage mastered.` (Phantom Thief) means **both**; `Any class mastered, 5 skill points in the history skill.` (Tactician) means **both**.
- **Problem:** the engine ORs the clauses/facts. **Variant A (multi-clause group, 8):** Assassin, Death Knight, Phantom Thief, Transcendent Lightning Style, Mist Veil Elegy (fully wrong) + Gravitect, Graviturge, Shinigami Eyes (also carry M1/M2). **Variant B (single clause, comma-joined distinct facts):** Tactician. A character meeting only one conjunct is told the requirement is met.
- **Smallest Fix:** record the joiner kind in `splitVerbAnchored` (and per fact in `extractFacts`); AND conjunctive clauses/facts, keep `or`-joined ones as disjunction. This is the largest semantic change in the audit — see Task 3.

**M7. Bare ancestry names are not parsed (only "be a X").**
- **File:Lines:** `src/services/lyrian-progression.service.ts:329` — `ancRe = /\bbe\s+a\s+([a-z]+)\b/gi` requires the "be a" prefix; `raceRe` (`:316`) covers only the 5 primary races.
- **Canon:** RB L140 + ancestry catalog (Lamiafolk, Oni, rabbitfolk, Jiangshi, Centaur…). Mystic Eyes of Petrification: `Evil Eye mastered or Lamiafolk plus any tier 2 mastered.`; Destruction: `…or Oni plus…`.
- **Problem:** "Lamiafolk"/"Oni" have no "be a" and are not primary races → the ancestry alternative is dropped; only the `Evil Eye` fact decides. (Domination's "Demon" survives because it is a primary race.)
- **Smallest Fix:** extend ancestry detection to bare catalog ancestry names (match `masked` against the ancestry name index), not just the "be a" phrasing.

**M8. Expertise-topic skill requirements check the wrong pool (raw skill, not expertise).**
- **File:Lines:** `src/services/lyrian-progression.service.ts:343-356` (`skillRe` captures the main skill and reads `ctx.skills[skill]`); `LyrianRequirementContext.skills` (`:117`) carries **raw skill points only** — `character.expertises` (`src/schema/character.ts:417-419`, skill + topic + invested points, ×2) is never wired in.
- **Canon:** RB L110 (creation) — *"Any skill point added as expertise grants 2 points instead of 1."* Requirements: Dragoon `10 Points in the Athletics (Jumping) expertise skill`, Bard `5 skill points in the Art (Singing) expertise …`, Mist Veil Elegy `10 points in Art (Flute) expertise`.
- **Problem:** the engine checks `skills.athletics >= 10` / `skills.art >= 5` — the **main-skill** pool — and drops the `(Jumping)`/`(Singing)`/`(Flute)` **topic**. A character with 10 raw Athletics but no Athletics-(Jumping) expertise passes; one with the expertise but <10 raw Athletics fails.
- **Smallest Fix:** wire `expertises` into `LyrianRequirementContext`; when the requirement names a topic, check expertise points for that skill+topic instead of the raw skill total.

### Should fix — requirement kinds with no parser (currently GM-only)

**S1. Weapon/armor proficiency requirements — 12 classes.** Chronofighter, Battle Mage, Spellblade, Lancer, Earthcleaving Style, Seven Sorrows Sword Style, Aurora Blade Style, Flash Star Blade Style, Peltast, Iai Style, Shield Paladin, Swashbuckler. The Lyrian character has **no proficiency field** (the 5e `skillProficiencies` is deprecated, `character.ts:341`). These clauses extract zero facts → surfaced as `unverifiable` (GM review), not silently dropped — but the engine can never verify them. *Fix:* add a proficiency set (weapon groups + armor/shield) to the character + a `proficiency` fact, or document GM-only.

**S2. Spell-count requirements — 3 classes.** Abjurer (`at least 1 spell that deals damage`), Battle Mage / Spellblade (`Have at least 1 spell`). No spell counter exists. *Fix:* derive a spell count from learned abilities (spells = true abilities with a mana cost) or add a counter fact.

**S3. Learned-ability requirements — 2 classes.** Abjurer (`Arcane Barrier learned`), Thief (`possess the Decipher Magic ability`). The service **already computes** `knownAbilityIds` (for duplicate detection) but never wires it into `requirementContext`. *Fix (cheap):* expose `knownAbilityIds` → a `learned_ability` fact.

**S4. Mystic-eye-slot requirements — 7 classes.** Shinigami Eyes, Evil Eye, Wave Palm Style, Faerie Light Eyes, Mystic Eyes of Domination/Petrification/Destruction (`at least 1 mystic eye slot open`). No character field; the rulebook **never defines** "mystic eye slot" (site-data term; the `Third Eye` breakthrough exists, cost 200). *Fix:* document GM-only, or add a slot counter keyed off the Third Eye / Mystic Eyes breakthroughs.

**S5. "Any points in Acolyte" (Executor).** `Any mastered class + Any points in Acolyte.` — group 1 (`any_class`) parses; group 2 ("Any points in Acolyte" — Acolyte is a class, "Any" has no digit) is unparsed. *Fix:* parse "Any points in \<class\>" as any skill points granted by that class, or leave GM-only.

**S6. Step-2 non-standard grants — 4 classes.** The step-2 points regex `/\+?(\d+)\s+skill\s+points?\b/i` (`service:1155-1157`, feeding `unallocatedSkillPoints`) misses: **Alkahest** (`10 Transmuter points` — a crafting resource), **Transmuter** (`5 Transmuter points`), **Grandmaster** (`+5 to Deception, Linguistics, …` — direct skill-rank grants, no "points"), **Saboteur** (`+5 skill in Stealth` — no "points"). The GM still records the choice (`step_choices_json`) but gets no "N points to allocate" hint. *Fix:* broaden the regex / add per-kind handling. (171 classes use `+5 skill points`, 13 use other `N skill points`, 4 unmatched.)

**S7. Intermission / rest class-purchase gating is unenforced.** `unlockClass` gates **only** on active combat (`service:933` — *"Cannot unlock … while in active combat"*). **RB L1596** (Rest phase) — *"Players may also use EXP to purchase new skills and abilities. **(You cannot purchase new classes during Intermissions)**."* **RB L152** — out-of-interlude unlocks *"can only be done when taking a rest."* The engine permits a class purchase at any non-combat time, including a Rest/Intermission. The arc phase **is** tracked (`party.ts:176` `arcPhase`, phases incl. `intermission` `:97,114`) and the intermission guidance even cites the rule (*"cannot purchase new classes during Intermissions (L1596) — distinct from the Interlude phase"*, `party.ts:147-149`) — but `unlockClass` never consults it. (The rulebook's "Intermission" vs "Interlude" terminology is itself inconsistent — RB L1574/L1596/L1608 vs L1602/L1604.) *Fix:* gate on `arcPhase` (interlude vs intermission/rest) in `unlockClass`.

**S8. "Iaido style" vs "Iai Style" name mismatch.** Sword Saint's requirement is `Iaido style mastered.` but the catalog class is **`Iai Style`** (T2) — `findLyrianClass("Iaido style")` → `iaidostyle` ≠ `iaistyle` → zero facts → GM-only. Upstream data quirk (the requirement references the real-world art name "Iaido"; the sheet class is "Iai Style"). *Fix:* alias `Iaido style` → `Iai Style`, or fuzzy-match in `findLyrianClass`.

### Nice to have — terminology, data hygiene

**N1. "Ultimate Ability" (step 7) vs rulebook "Secret Art"; the `isSecretArt` flag is dead.** The engine/schema/catalog label step 7 `ultimate` / "Ultimate Ability"; the rulebook's term is **Secret Art** (RB L214-216). **76/188** step-7 abilities are literally named `Secret Art: …`; the per-encounter Secret-Art limit **is** implemented (`skill-encounter.ts:52-53,298`, `ability-validator.ts:39-40,133`). But the catalog's `isSecretArt` boolean (`lyrian-catalog.schema.ts:99`) is **false for all 973 abilities** — Secret-Art-ness is carried by the **keyword**, not the flag. *Fix:* terminology note in `docs/CLASS-PROGRESSION.md`; optionally populate `isSecretArt` from the keyword.

**N2. Shared + unreferenced key abilities.** 5 key abilities are shared across classes — `Wind Master` ×3 (Aeromancer, Windbringer, Zephyr Warder), `Divine Weapon` ×3 (Gun/Shield/Sword Paladin), `Status Assessment II` ×2 (Archer, Marksman), `Controlled Blaze` ×2 (Flame Sentinel, Pyromancer), `Tremorsense` ×2 (Geomancer, Granite Warden) → 188 references resolve to 181 unique. `keyAbilities[]` holds 182 entries; **`Zhen Jiao` is referenced by no class.** *Fix:* data note; confirm whether Zhen Jiao belongs to a class (e.g. a Martial Artist ladder).

**N3. Class-name hygiene.** Trailing-space names: `Flash Star Blade Style `, `Magitechnician `, `Onmyoji ` (harmless — `normalizedLookup` trims). The only colon name is **`Fae Knight: Willow Style`** (the task's "Willow Style: Fae Knight" is reversed); `nameWord` excludes `:`, so a requirement referencing the full colon name would mis-parse — **latent** (its own requirement references the base `Fae Knight`, which resolves correctly). *Fix:* trim names at ingest; allow `:` in `nameWord` if colon-named classes ever gate on their full name.

**N4. Requirement punctuation variance.** `"None"`/`"None."` (26 T1) handled by the empty-check regex (`service:391`) ✓; missing trailing periods on some requirements (`Ranger mastered`, `Mage mastered or Earth Mastery`) ✓ (regexes don't require them); `Alternatively,` grouping ✓ (`groupSentences`). Mostly handled — no action beyond awareness.

---

## 4. Recommended minimal fixes — Tasks 2–5

Each task is self-contained (files + a fixture-based test). The throwaway probe (real `evaluateClassRequirements` over all 188 requirements) should be promoted into a committed fixture test in Task 2 and extended per task.

- **Task 2 — Requirement-parser regex correctness.** `lyrian-progression.service.ts` `extractFacts` + `lyrian-catalog.ts` `findLyrianBreakthrough`. Fixes **M1** (countRe singular + tier-insertion), **M2** (btRe article leak), **M3** (btRe curly quotes), **M4** (breakthrough suffix fallback), **M5** (named-mask swallowing), **M7** (bare ancestries), **S8** ("Iaido" alias). Smallest-diff, no schema change; the largest cluster of wrong verdicts. **Test:** 188-requirement fixture asserting fact kinds + `met` for the 9 zero-fact and 21 partial-loss classes.
- **Task 3 — Join semantics (AND/OR).** `splitVerbAnchored` + `evaluateClause` + the group loop. Fix **M6**: track joiner kind (`, / and / plus / +` = conjunction; `or` = disjunction) and AND conjunctive clauses/facts. Affects ~9–12 classes (Assassin, Death Knight, Phantom Thief, Transcendent Lightning Style, Mist Veil Elegy, Gravitect, Graviturge, Shinigami Eyes, Tactician). **Test:** per-class `met` for one-conjunct-met characters (must be false).
- **Task 4 — Missing requirement kinds.** `LyrianRequirementContext` + `character.ts` schema. Wire **S3** (`knownAbilityIds` → learned-ability fact) and **M8** (`expertises` → topic-aware skill check); add **S1/S2/S4/S5** facts (proficiency, spell count, mystic-eye slot, "any points in class") or document them GM-only. Touches the character schema (new optional fields) — coordinate with the P5 persistence columns. **Test:** context-wiring unit tests + the Dragoon/Bard/Abjurer/Thief cases.
- **Task 5 — Gating, step-2 grants, terminology & data hygiene.** **S6** (step-2 regex breadth), **S7** (intermission/rest arc-phase gate via `party.ts`), **N1** (Secret-Art terminology + `isSecretArt`), **N2/N3** (key-ability + class-name data notes in `docs/CLASS-PROGRESSION.md`). **Test:** interlude-manage arc-phase gating test; step-2 hint test for Alkahest/Grandmaster/Saboteur.

---

## 5. Verified clean (no action needed)

| Area | Canon anchor | Verdict |
|---|---|---|
| Tier definition (1–3) + schema pin | RB L140; `lyrian-catalog.schema.ts:142`; service `:926` | Clean |
| Unlock cost = tier×100 + 1 IP; mentored = 1 EP | RB L144, L998, L1000; service `:962,977-987` | Clean (AUDIT-1 #29) |
| Key abilities learned immediately on unlock | RB L146; `classifyKeyAbilities` | Clean |
| 7-step ladder, uniform 188/188; steps 2/4/6 passive (skills/sub/main), 1/3/5/7 abilities | RB L104, L132, L152; `CLASS_STEPS=7` | Clean; step-4 sub-only / step-6 main-only across all 188 |
| Mastery at step 7 | RB L104, L134; `isMastered` | Clean |
| Duplicate→full / partial→half / unusable→full refunds; gross-cost sufficiency | RB L154-157; service `:956-974` | Clean (AUDIT-1 #29) |
| EXP → Spirit Core; 9999 cap; Skybound; creation pools (1000 class EXP + 3 IP, 300 BT EXP, 10 skill, 3000 Clim) | RB L98-126; service `:989-997` | Clean (AUDIT-1 #29, AUDIT-2 §4) |
| Mentor Class / Learning-from-a-Mentor (mastery gate, student EP) | RB L1000, L1018; `interlude-manage.ts:186,316,465-471` | Clean |
| Gather T1/T2/Trapper mastery bonuses; Artisan Job +300 Clim | RB L990, L997; `masteredClassFacts` | Clean |
| Breakthroughs: EXP-only, no IP, once-unless-repeatable; Primary Stat Training escalation | RB L222; service `:86-91` | Clean |
| Secret Art 1-use-per-encounter limit | RB L216; `skill-encounter.ts`, `ability-validator.ts` | Clean |
| Catalog counts (188 classes 28/113/47, 973 true + 182 key, 90 breakthroughs) | AUDIT-1 #30, AUDIT-2 §4 | Clean |
| "Any class"/"any tier N"/named or-lists/"of which"/elemental/race/`Alternatively`/GM-override/close-match suggestions | service `:181-204,249,260-293,316,368-378`; `unlockClass` | Clean (or-joined disjunctions verified correct — 19 classes) |

---

## 6. Severity counts, baseline & worker_done payload

**Severity counts: 8 Must fix (M1–M8) · 8 Should fix (S1–S8) · 4 Nice to have (N1–N4) = 20 findings.**

**Top findings (ordered by wrong-verdict impact):**
1. **M6** — within-sentence "and"/comma conjunctions are OR'd (9+ classes get a wrong `met`); the single largest semantic gap.
2. **M1/M2/M3/M4** — breakthrough + counted-mastery resolution: 4 of 5 breakthrough requirements and 3 of 7 counted-class requirements extract zero facts.
3. **M5** — the named-class mask silently drops elemental/ancestry facts (Electromancer wrong verdict; Thief wholly unparsed).
4. **M7/M8** — bare ancestries (Lamiafolk/Oni) dropped; expertise-topic requirements checked against the wrong pool.

**Baseline:** `git log --oneline -1` = `0ca2f4b` (tree clean apart from this doc). `better-sqlite3` native binding was **absent in the worktree** and was copied from the primary checkout (`/home/canin/Projects/Lyrian chronicals/lyrianChronicles.mcp/node_modules/better-sqlite3/build/Release/better_sqlite3.node`) before the run (orca-worker § Worktree setup) — without it every DB-backed test file fails on the binding. This is a docs-only change; no `.ts` file was touched.

### 6a. Baseline run results

- **`npm test`** (Vitest): **Test Files 253 passed | 1 skipped (254) · Tests 5180 passed | 6 skipped (5186) · 0 failed · exit 0 · 129.57s.**
  - The 1 skipped file + 6 skipped tests are **pre-existing conditional skips** — wiki-source ingest/script tests that self-skip when the extracted corpus can't be resolved from the worktree (`SOURCE_DIR`/`LYRIAN_SOURCE_DIR` paths differ between the primary checkout and this linked worktree) plus scattered `it.skip`s (e.g. `tests/mcp/streaming.test.ts`). Not failures.
  - Count drift vs `CLAUDE.md` (which snapshots **5107 passed / 6 skipped / 253 files**): the skip count matches (6); the passed count grew **5107 → 5180** via recent commits (seeded-RNG fixes, playtest-v2 fixes, RL-01..RL-10 audit resolutions). `CLAUDE.md` is a snapshot, not a ceiling.
- **`npm run build`** (tsc): **exit 0** (clean; no `.ts` changed).
- **Verdict:** repo is green at `0ca2f4b` + restored binding; this audit adds only `docs/audit-class-tiers-levels-requirements.md`.