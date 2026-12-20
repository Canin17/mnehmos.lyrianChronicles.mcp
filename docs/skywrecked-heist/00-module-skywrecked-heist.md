# Skywrecked Heist

*A Premade Adventure for the Lyrian Chronicles (v0.13.3).*

- **Source:** `Premade Adventure - Skywrecked Heist` (PDF), faithfully converted to Markdown for the Lyrian MCP engine. Written by **EmperorXander** with help from ChatGPT (module credit line, typo normalized — see Conversion Notes).
- **Rules:** Lyrian Chronicles v0.13.3 (Clim, AP/RP/Mana, Evasion/Guard/Dodge/Block, Skill Encounters, Artifice/Roguecraft/Artisan skills).
- **Companions:** `skywrecked-heist-bootstrap.json` (machine-readable bundle) and `SPEC.md` (how `scripts/seed-skywrecked-heist.ts` seeds it).
- **Level range:** module text — *"this adventure it made for mid to high level play (11-16ish)"*. Lyrian has no levels (power level = total EXP); the engine anchor is **party Spirit Core 5000, danger C** (see Conversion Notes).

> The mountains howl with cold wind and distant thunder, but coin calls louder.
>
> You've been summoned by the Adventurer's Guild for a high-risk job: a stolen prototype skyship—The Vengeance Gale—now sits in the hands of a rogue crew calling themselves the Land Pirates. Your client, Lady Fyerra Volund, claims the ship was hers before a mutiny left her burned and betrayed.
>
> The mission? Infiltrate the ship, retrieve the Skyhelm Controller, and get out before it explodes—or before its fiery captain notices.
>
> But if you get the controller… you might just walk away with more than your pay.
> You might steal the sky itself.

---

## Characters

### Player Characters

- Mid to high level party (module text: "11-16ish"; engine anchor: party Spirit Core 5000, danger C)

### Non-Player Characters

- **Lady Fyerra Volund** — The Fallen Noble Engineer. Client and quest giver; the ship was hers before the mutiny.
- **Captain Slarix, the Emberwake** (Salamander) — Leader, commander of the Land Pirates. Boss of the Vengeance Gale.
- **First Mate Glup** (Slimefolk) — First mate; nurturing, gooey, terrifying when the crew is threatened.
- **Flintbun Quickpaw** (Rabbitfolk) — Bomb artist; the "Great Boom Theory."
- **Skree the Cloud-Eye** (Harpy) — Navigator / wind oracle.
- **Nia Gravebell** (Dullahan) — Quartermaster, treasurer, and keeper of pirate codes.
- **Ogaru the Gentle Gloom** (Oni) — Cook and morale officer (surprisingly).

## Places

- **The Vengeance Gale** — Lady Fyerra Volund's prototype skyship, designed by her from the keel up. Stolen in a mutiny; now the circling headquarters of the Land Pirates, floating lazily 10 feet above the rocky ground near a crumbling outpost in a mountain pass. Wired with arcane explosives (the fuse array); without the Skyhelm Controller it can't be piloted or landed.
- **Adventurer's Guild Hall** — beneath it, a secure stone-walled briefing chamber lit by brass lamps and lined with old banners from bygone campaigns.
- **Adventurer's Guild Grounds** — the heist's finale: the ship lands (or crashes) on the outskirts.
- **Mountain Pass & Ruined Outpost** — the ship's circling grounds; the bandit outpost feeds it via the cargo lift.
- **Ship interiors** — Deck 1, the Captain's Quarters, the Engine Compartment (the bomb), the Treasure Room (bonus secret), the Control Bridge, the Crew Quarters, and the Cargo Hold (hidden wall). Full labeled map in § Ship Map Labels.

---

## Story

### Scene 1 — Mission Briefing: "The Mutiny Job"

**Setting:** A secure stone-walled chamber beneath the Adventurer's Guild Hall, past murmuring fires and creaking tavern floors above. The room is lit by brass lamps and lined with old banners from bygone campaigns. A single figure waits, arms crossed, coat smudged with grease and burn marks.

> ⚙️ **Lady Fyerra Volund – The Fallen Noble Engineer**
> Race: Human.
> Appearance: Striking but worn; soot-streaked hair tied back. Her coat was once regal, now patched with scorch marks and reinforced leather.
> Vibe: Sharp, efficient, no time for pleasantries.
> Notable Item: A silver pocket watch she flicks open when tense—inside are names of her old crew. Several are crossed out.
> Quirk: Hands tremble subtly when she speaks of the ship—but she forces her tone to stay cold.

**Her Briefing:**

> "This isn't a salvage job. It's a reclamation."
>
> "That ship—The Vengeance Gale—was mine. I designed her from the keel up. She was my legacy... until my crew turned on me. Took the ship, left me for dead, and now they call themselves Land Pirates. Cute."
>
> "They don't understand the engine. They've overridden safeties. If they trigger the fuse array? The whole damn sky could catch fire."
>
> "Your mission: get in, take back the Skyhelm Core, and if possible—bring my ship home."

She places a rolled blueprint on the table and stabs it with a blade:

> "Here's where the control node is. The bomb is below deck, in the engine compartment. Five rounds. If it's armed, you won't have time to argue about whose name's on the title."

**Skill Challenges & Hooks:**

| Skill | Lyrian (Sub Stat) | DC | Result |
|---|---|---|---|
| Insight | Insight (Awareness) | **13** | She's holding back grief. Her voice falters slightly when speaking of "the crew." |
| Perception | Perception (Awareness) | **12** | You notice the names engraved on the watch, some with angry cross-marks scratched deep. |
| Negotiation | Negotiation (Presence) | **15** | She agrees to pay 5,000 Clim to each party member on success. |
| Artifice | Artifice (Reason) | **14** | Reviewing the blueprints of the airship, you identify venting points, fuse lines, and the location of the bomb housing. |
| History | History (Reason) | **12** | Recognize her family crest—a disgraced noble house of artificers who fell after a scandal. |

### Scene 2 — Infiltration: "Boarding the Vengeance Gale"

**Scene Setup:** The Vengeance Gale floats lazily 10 feet above the rocky ground near a crumbling outpost. Land pirates load crates via a ramp lowered occasionally for supply runs.

**Mission Parameters:**

- The barge is circling over a mountain pass near a ruined outpost.
- It's manned by land pirates, some of whom patrol the deck and man rudimentary defenses.
- The ship hovers too high to reach without a plan or special gear.
- The mission: Infiltrate the skyship and retrieve the Skyhelm Controller.
- Complication: The ship is wired with arcane explosives. If the wrong switch is pulled—or if the captain triggers it—the whole barge could go sky-high.

**Objectives:**

1. Board the ship unseen (or fast).
2. Discover that the ship is rigged with explosives.
3. Locate and retrieve the Skyhelm Controller.
4. Optional: disarm the bomb in the engine room.
5. Escape with the ship.

**Infiltration Options (Player Choice / GM Flexible)** — the party can choose (or combine) one of the following:

**1. Glide Drop from a Cliffside Launch Point**

- Setup: Lady Fyerra provides one-use glider harnesses or arcane wings.
- Skill Challenge (**DC 13–15**): Flight or Acrobatics to control descent; Perception to time the drop when lookouts aren't watching; Stealth to land without being noticed.
- Failure: Player lands loudly or off-target—sparking combat or falling into a lower-deck hazard.

**2. Rope Launch via Mountain Ballista**

- Setup: The party rigs a ballista-like launcher to fire a hooked tether onto the barge.
- Skill Challenge (**DC 14–16**): Artisan to build/repair the launcher; Athletics or Acrobatics to swing/climb across; Roguecraft to disable deck traps or alarms.
- Failure: Rope misses, breaks, or swings a player into enemy line of sight.

**3. Sneak in via Cargo Lift Below**

- Setup: The ship lowers a lift periodically to receive stolen goods from a bandit outpost.
- Skill Challenge (**DC 12–14**): Deception to pose as a supply team; Stealth to sneak in underneath or among crates; Insight to mimic pirate behavior convincingly.
- Failure: Pirates get suspicious—tense social scene or forced combat at entry.

**Optional Complication: Mid-Air Patrol** — a flying creature or glider scout sweeps the area every few minutes:

- Perception **DC 15** to spot them early.
- Failure to account for them results in a mini-encounter or alarm raised on the ship.

**Successful Infiltration:** the party lands on Deck 1 (custom map). They now have the element of surprise… unless they made too much noise. From here, the party can:

- Split up to sabotage parts of the ship.
- Sneak to the control bridge.
- Seek out the bomb in the engine compartment.
- Or confront the Bombardier Captain directly.

**Infiltration Encounter** — method: sneak up the ramp during pirate offloading:

| Skill | Lyrian (Sub Stat) | DC | Outcome |
|---|---|---|---|
| Stealth | Stealth (Cunning) | **14** | Approach undetected. |
| Perception | Perception (Awareness) | **12** | Notice guard blind spots near the rear. |
| Deception | Deception (Cunning) | **13** | Distract pirates with a staged event. |
| Artifice / Elemental | Artifice / Magic (Reason) | **13** | Realize the ship is unstable—spot early signs of explosive rigging. |

**Bomb Threat Revealed** — as players sneak around:

> "Wires... glowing with unstable runes... something's humming under your boots."

Skill clues:

- Artifice / Elemental (**DC 13**): "The entire rear section is lined with explosive glyphs. This is a self-destruct mechanism."
- Insight (**DC 14**): "This isn't for defense—it's for denial. The captain plans to blow the ship if threatened."

**Locating the Skyhelm Controller** — the key to flying or disabling the ship's systems. Without it, the ship can't be piloted or landed.

| Skill | Lyrian (Sub Stat) | DC | Outcome |
|---|---|---|---|
| Artifice | Artifice (Reason) | **13** | "The Skyhelm isn't linked to the helm. It's a handheld override—likely kept by the captain." |
| Perception | Perception (Awareness) | **12** | Find subtle clues—dust-free marks near a secure drawer in the captain's quarters. |
| Insight | Insight (Awareness) | **13** | "If you were a paranoid mutineer, you'd keep it on you—or stashed in your room, trapped." |

Correct locations:

- On the Captain (belt case, magically warded).
- In the Captain's Quarters (locked and/or trapped chest beneath the bunk).

**Stakes:**

- If the Captain notices intrusion, he can trigger fuse activation as a reaction in combat.
- The ship will begin a countdown to explosion (5 rounds) unless the players reach and disable the engine bomb.
- If the party secures the Skyhelm Controller and survives—they can take the ship.

### Scene 3 — (Bonus Secret) Treasure Room and the Gem of Domination

**Discovery (choose one):** the Treasure Room is beneath the Captain's Quarters (revealed through a trapped floor panel or secret stairs) OR behind a hidden wall in the Cargo Hold (revealed by Artifice, Perception, or Insight checks).

**Contents (on the pedestal):** the Gem of Domination — an artifact-grade magical focus for mind binding, able to dominate a creature and compel action.

**Gem Lore:**

- Recovered by Captain Slarix on a sky ruin raid.
- It requires an attunement matrix (scepter, crown, circlet) to fully function — but the pirates know it's magical, they just never figured out how to activate it.
- Flintbun (the artificer aboard) attempted to wire it into the ship's power systems — making Glup (first mate) talk in tongues for an hour.
- Base function: once/day, Dominate a single creature. Target must make a DC 16 Wisdom Save or be dominated for 1 hour or until damaged. No concentration. Target can act if freed by damage.
- Enhanced Function (in attunement matrix): all creatures who can see the bearer within 60 feet make a DC 16 Wisdom Save or are dominated for 10 minutes or until broken. Visible psychic shimmer.
- Skill Hints (discovery): Artifice **DC 18**, Insight **DC 14**, or Magic **DC 16**; Aura: Magic or Insight **DC 10** reveals it's an artifact-grade focus for mental control.

### Scene 4 — Crew Confrontation: "The Captain and His Misfits"

The Land Pirates crew defends the Vengeance Gale. Full roster (see § The Crew for profiles + printed stat blocks):

| Crew Member | Race | Role | Printed Type |
|---|---|---|---|
| Captain Slarix, the Emberwake | Salamander | Leader / commander | **Boss** |
| First Mate Glup | Slimefolk | First mate | Elite |
| Flintbun Quickpaw | Rabbitfolk | Bomb artist | Elite |
| Skree the Cloud-Eye | Harpy | Navigator / wind oracle | Elite |
| Nia Gravebell | Dullahan | Quartermaster, treasurer, codes | Grunt |
| Ogaru the Gentle Gloom | Oni | Cook / morale officer | Grunt |

**Captain Slarix – Boss Tactics** (module, verbatim):

> - Commands from the center of the deck atop a raised platform ringed in smoldering fuse lines.
> - Uses fire magic strategically to threaten the bombs but not trigger them immediately—unless desperate.
> - Reaction — Spark the Fuse: can ignite all unlite fuses (will normaly wait till 3 or more fuses are put out).
> - Likes setting the battlefield ablaze to isolate enemies; uses the ship's architecture (ropes, sails, catwalks) to swing and reposition with flair; will escape via flare burst if losing—unless his crew is captured, then he'll go down in a blaze.
> - Always makes his dramatic entrances with summoned fire behind him.
> - Often yells: "The skies shall remember my name!"

**Tension Timer (module):**

- Once any bomb is triggered, a 5-round tension timer begins before the top deck goes up in flames.
- If 3 or more bombs detonate, the entire barge begins to collapse—3 rounds to evacuate or crash.

**Crew Tactics** (module, verbatim):

- **Glup (first mate):** Soaks up damage and grapples foes mid-battle. Avoids bombs by oozing around them; can absorb one active bomb to contain its explosion—only once. Can slip through vents or under doors, acting as a surprise flanker. Absorbs grenades or bombs thrown at allies and spits them back out (usually toward Flintbun).
- **Skree the Cloud-Eye:** well attack range and control character first.
- **Flintbun Quickpaw:** Controls the battlefield with homemade handbombs. Uses Artifice, Roguecraft, and Acrobatics for setting/dodging traps. Chain Boom Setup: rigs 2 bombs to detonate together next round.
- **Ogaru the Gentle Gloom:** Avoids hitting bombs. May block AoE attacks aimed near bombs with his body to protect the ship. He likes the ship—will stay near the captain.
- **Nia Gravebell:** Rarely enters direct combat, but if forced, protects the person who took the most damage last round within their range.

**Engine mapping:** the full-crew scene is the `land_pirate_crew` encounter preset (deadly at 4 PCs / party SC 5000); the 5-round fuse countdown is the GM's tension timer (the engine's skill-encounter events are the mechanical clock when the bomb is the focus).

### Scene 5 — The Bomb Puzzle in Combat: "5 Rounds to Boom"

**Setting:** The air gets hotter. Fuses sizzle louder. The ship trembles beneath your boots…

> Wires... glowing with unstable runes... something's humming under your boots.

The Skycore bomb must be disarmed in **5 rounds** — **3 successes before 3 failures** (GM rounds timer). **One character works on the bomb per turn.** Players roll one of the following skills (GM picks based on approach):

| Skill | Lyrian (Sub Stat) | DC | Purpose | Effect on Success |
|---|---|---|---|---|
| Artifice | Artifice (Reason) | **14** | Adjust pressure valves and stabilizer rings. | +1 Success |
| Elemental (Fire/Air) | Magic (Reason) | **13** | Calm or absorb volatile mana. | +1 Success |
| Perception | Perception (Awareness) | **12** | Spot hidden rune failure points. | +1 Success |
| Insight | Insight (Awareness) | **14** | "Anticipate" rune behavior. | +1 Success |
| Roguecraft | Roguecraft (Cunning) | **15** | Fine manipulation of tiny switches. | +1 Success |
| Artisan | Artisan (Artisan) | **13** | Jury-rig temporary fixes. | +1 Success (GM discretion) |

**Failure Effects (cumulative):**

- 1 Failure: Random arcane sparks — 1d4 damage to the roller.
- 2 Failures: Fuse sparks accelerate — next round has disadvantage.
- 3 Failures: **Detonation** — 500 untyped damage (fire/force hybrid) in a 40 ft radius, ignoring resistances.
- Player crit fail: GM may add an extra failure or damage burst (the seeded skill encounter models this as `onCritFail`).

**Tactical Interruptions:** the scene can be run as a fight while disarming:

- Glup oozes in and tries to "hug" the bomb (grapple check vs. PCs to keep it from detonating early).
- Flintbun might try to re-arm the bomb for fun while the party disarms it (the engine's `bomb_deck_defense` encounter preset).
- Ogaru may try to body-block AoE attacks near the bomb.

**Outcomes:**

- **Success:** Bomb disarmed — the fuse array remains intact but inert. The Skyhelm Controller is now the only thing keeping the ship airborne. GM may grant a minor Artifice-based bonus (temporary +1 Engineering tool or rune stabilization if players improvise).
- **Failure (Detonation):** 500 untyped damage in a 40 ft radius (ignoring resistances). The top deck burns; the ship begins to fall. Skyhelm Controller may survive (especially if in a warded case or carried).

> **Engine:** this scene is the `bomb-puzzle` Skill Encounter (seeded via `skill_manage encounter_create`): Event HP 3 = successes required (cleared at 0), Hazard Counter 3 = failures allowed (failed state at 0), Event DC 14 (the primary disarm skill, Artifice), `onTurn` = the round timer, `onFail` = the cumulative failure ladder, `onCritFail` = the GM's extra-failure hook.

### Scene 6 — Escape Sequence: "Flight or Fall"

**Setting:** The top deck is burning. Flames race along the hull's underside. The skyship groans like a wounded beast.

**Escape Mechanics:**

- If the party has the **Skyhelm Controller**, they can pilot the wounded Vengeance Gale toward safety (or toward the Guild grounds).
- If they don't have it, they must **survive the fall** or escape via gliding, magic, or sheer luck.
- If the ship crashes, the party takes **fall damage** (GM ruling) and must claw their way out of the burning wreckage.
- Slarix escapes via **flare burst**, unless the crew is captured — then he'll go down in a blaze.

**Branching Outcomes:**

- **If the bomb exploded:** the ship is partially destroyed — 500 untyped damage in a 40 ft radius already resolved; the top deck burns; the ship begins to fall; the Skyhelm Controller may survive (especially if in a warded case or carried).
- **If the controller was secured (and/or the bomb disarmed):** the party can pilot or land the ship. This is the fork for the final hand-over scene.

### Scene 7 — Final Scene: "The Ember and the Crown"

**Setting:** The Vengeance Gale lands (or crashes) on the outskirts of the Adventurer's Guild grounds. Smoke rises. Onlookers gawk.

**Lady Fyerra waits.**

> "You got it back."
> (She looks at the ship with a mix of pain and pride.)
> "I didn't think I'd ever see her flying again."

**Her Offer:**

- Hand over the **Skyhelm Controller** and the ship → reward: 5,000 Clim each + a custom crafted magic item or upgrade.
- The Crown may take interest — the ship is a **legendary skyship**.

**Player Choices:**

- **Hand it over:** paid 5,000 Clim each + the custom item + Crown favor; Fyerra becomes a patron/ally in future missions.
- **Refuse:** she respects the choice. Fyerra becomes a rival NPC — a fallen noble engineer with enemies inside the guild hall — sending bounty hunters, spies, or emissaries.
- **Bargain:** Negotiation or Deception **DC 18** — *"You said return the controller, not the ship."* She lets them keep it with strings attached (partial reward, keep the ship as contractors).

> No wrong answers — only different futures. The sky is smaller than it seems.

**Engine mapping:** the keep-or-return fork is the scene-6 `branching_outcomes` + scene-7 reward table; the module prints no EXP/Interlude reward tables (mid-to-high module) — progression comes from play.

---

## The Crew

### Captain Slarix, the Emberwake

> A salamander with molten eyes and flame-trailing hair. Wears a tattered admiral's coat, reinforced with fire-resistant plating and burn scars. Charismatic, theatrical, egotistical. Obsessed with becoming a "legend in the clouds." Fun fact: he and Fyerra used to date and he still has a thing for her.

**Profile (module):**

- Role: Leader, commander of the Land Pirates
- Personality: Bold, loud, dramatic. Loves theatrics and long monologues mid-battle.
- Skills & Abilities: Arcane Swordsmanship, Emergency Detonator, Fireball, Enduring Warmth, Consume Elements: Fire
- Goals: Become a legendary sky pirate. Claim glory for every heist, no matter how small.
- Weaknesses: Overconfident. Can't resist a dramatic entrance or fiery duel.
- Voice Cues: Speaks with grandiose phrasing, often quotes old sky-pirate legends. Laughs like crackling fire. Refers to bombs as "artillery" and enemies as "kindling."
- Equipment: Longsword (curved saber etched with runes; hilt wrapped in scorched leather)
- Quirk: Always makes a dramatic entrance with summoned fire behind him. Often yells: "The skies shall remember my name!"
- Background: Once Fyerra's first mate. Turned on her during the mutiny, believing she "held the crew back." Took the Vengeance Gale, renamed it his own, and has spent since then trying to make a name for himself as a sky-pirate captain.

**Printed Stat Block (verbatim):**

| | |
|---|---|
| **Type** | Boss |
| **HP** | 50 |
| **AP** | 5 |
| **RP** | 10 |
| **Mana** | 11 |
| **Initiative** | +8 |
| **Evasion** | 15 |
| **Guard** | 3 |
| **Dodge** | 31 |
| **Block** | 6 |
| **Speed** | 20ft |
| **Focus** | 8 |
| **Power** | 5 |
| **Agility** | 8 |
| **Toughness** | 6 |
| **Light Attack** | +8 Accuracy, 1d4+4 |
| **Heavy Attack** | +8 Accuracy, 2d6+8 |
| **Equipment** | Longsword |
| **Sub-Stats** | *(none printed — all 0)* |

**Abilities (module, verbatim):**

- **Fireblade** — Cost: 1 MP. Type: Spell. Keywords: Fire, Spell.
  When you hit with an attack, a Fire burst erupts in a 10x10ft area in front on you, making a Light Attack that deals Fire Damage against all units in the area. Range 10ft.
- **Fireball** — Cost: 2 AP. Type: Spell. Keywords: Fire, Spell.
  You hurl a Fireball at a 15x15ft area, making a Light Attack that deals Fire Damage against all units in the area. Range 60ft.
- **Consume Elements: Fire** — Cost: 1 RP. Type: Skill. Keywords: Fire, Instant.
  You gain Damage Reduction 100 Fire. If the attacker is not yourself, you can then spend 2 Mana to heal for the original damage amount, up to 100 HP. Requirement: You take Fire Damage. Range: Self.
- **Flame Weapon** — Cost: 2 AP. Type: Spell. Keywords: Enchantment.
  You touch one willing ally's or your own weapon and enchant it with Fire. Until the end of the encounter, the weapon deals Fire Damage and grants a +1 Power Enchantment. Range: Touch.

### First Mate Glup

> Steady, loyal, and gooey. Speech is drawn-out, bubbly, and slightly gurgling. Surprisingly nurturing to the crew—like a squishy big sister—but terrifyingly ruthless when defending them. Doesn't fully understand sarcasm but loves being included in jokes.

**Profile (module):** Role: First Mate. Personality: Gentle, bubbly, oddly protective. Avoids bombs by oozing around them; can absorb one active bomb to contain its explosion—only once. Skills & Abilities: Absorb Impact, Strechy arms, Squish-Fu. Goals: Keep Slarix safe and keep the crew fed. Weaknesses: Easily confused by sarcasm. Voice Cues: Verble slush, wet sounding voice, elongated vowels, slow tempo. Equipment: Longsword, Pistol (Light). Quirk: Squishes when startled. Background: Slarix pulled Glup from a swamp sludge pit during a raid—now serves out of loyalty.

**Printed Stat Block (verbatim):** Type Elite | HP 50 | AP 4 | RP 10 | Mana 10 | Init +4 | Evasion 11 | Guard 3 | Dodge 23 | Block 6 | Speed 20ft | Focus 4 | Power 4 | Agility 4 | Toughness 6 | Light +4 Accuracy, 1d4+4 | Heavy +4 Accuracy, 2d6+8 | Sub-Stats: *(none printed — all 0)*

**Abilities (module, verbatim):**

- **Strechy arms** — Cost: 0 AP. You make a Melee attack fomr ten feet away. Range: Self.
- **Absorb Impact** — Can engulf projectiles or even small explosives temporarily.
- **Squish-Fu** — Uses semi-liquid body for grappling and immobilizing enemies (Disarming Slam, Sticky Pull).

### Flintbun Quickpaw

> Rabbitfolk bomb artist — bouncy and enthusiastic, speaks rapidly, always seems to be juggling six ideas. Sweet and polite, but when it comes to bombs her voice drops, her ears stiffen, and she gets deadly serious. Thinks explosions are an art form and considers herself an artist ("the Great Boom Theory"). Names all her bombs like pets (Spicepop, Thudbunny, Napnap) and gets upset if they're defused without going off. Secret crush on Skree the harpy navigator — denied with maximum fluster.

**Profile (module):** Role: Bomb artist, explosives expert, trap-master. Personality: Excitable, cheerful, dangerously obsessed with "fun" explosions. Uses Artifice, Roguecraft, and Acrobatics for setting/dodging traps; Chain Boom Setup: rigs 2 bombs to detonate together next round. Goals: Make every bomb count. Perfect the "Great Boom Theory." Be noticed by Skree. Weaknesses: Overthinks. Can't resist a big boom. Voice Cues: Fast, high-pitched, rapid-fire delivery. Rapid clicking when excited. Equipment: Longsword, Shotgun (Light). Quirk: Juggles bomb components while talking. Always has smudges of soot on her cheeks—usually from something that "shouldn't have gone off." Her pouches are bursting with gadgets, fuses, and hand-etched bombs (most named things like "Spicepop," "Thudbunny," or "Napnap"). Background: Joined the crew after blowing up a mountain pass she was hired to clear. Slarix kept her on—partly for talent, partly for chaos.

**Printed Stat Block (verbatim):** Type Elite | HP 35 | AP 4 | RP 10 | Mana 11 | Init +8 | Evasion 15 | Guard 1 | Dodge 31 | Block 3 | Speed 25ft | Focus 4 | Power 4 | Agility 8 | Toughness 3 | Light +4 Accuracy, 1d4+4 | Heavy +4 Accuracy, 2d6+8 | Sub-Stats: *(none printed — all 0)*

**Abilities (module, verbatim):**

- **handbomb** — Cost: 2 AP. You hurl a bomb at a 10x10ft area, making a Heavy Attack that deals Fire Damage against all units in the area. Range 40ft.
- **Bunny-Boom Launcher** — Self-built gauntlet that lets her launch timed bombs.
- **Chain Boom Setup** — Can rig 2 bombs to detonate together next round. May scream: "Watch this one go, BOOM — ahh-haha!"

### Skree the Cloud-Eye

> Harpy navigator / wind oracle. Calm and cryptic — speaks in poetic riddles and sky-bound metaphors. Deeply attuned to wind currents and cosmic shifts; almost a spiritual guide to the crew. Holds deep respect for the sky and often whispers to it as if it whispers back. Always knows which way is north, even underground—but refuses to explain how. Refers to herself in third person during moments of intense focus ("Cloud-Eye sees the path...").

**Profile (module):** Role: Navigator, wind oracle, lookout. Personality: Calm, cryptic, reverent toward the sky. Skills & Abilities: Flight, Swallow Acrobatics, Downburst, Wind Sense, Mystic Featherburst. Goals: Follow the winds of fate. Understand what the sky "wants." Weaknesses: Can be distracted by celestial signs. Voice Cues: Speaks in riddles, metaphors, and wind omens. Third-person in focus. Equipment: Pistol (Light). Quirk: Whispers to the wind before battles. Sky Map Memory: recites entire star charts and cloud formations by heart. Background: Once a sky-shrine oracle. Joined the crew after the winds "led" her to Slarix's raid.

**Printed Stat Block (verbatim):** Type Elite | HP 40 | AP 4 | RP 9 | Mana 10 | Init +7 | Evasion 14 | Guard 2 | Dodge 29 | Block 4 | Speed 20ft | Focus 4 | Power 4 | Agility 7 | Toughness 4 | Light +4 Accuracy, 1d4+4 | Heavy +4 Accuracy, 2d6+8 | Sub-Stats: *(none printed — all 0)*

**Abilities (module, verbatim):**

- **Flight** — Cost: 0 AP. You gain controlled Flight up to your speed. If you take damage while flying higher than 5ft above the ground, your altitude drops by 20ft. If this would reduce your altitude to the point where you touch the ground, you become rooted and cannot fly again until the end of your next turn. If the attack that reduced your HP came from an airborne creature other than yourself, you do not lose altitude. When you end your turn within 5ft of the ground, Flight ends. Range: Self.
- **Swallow Acrobatics** — Cost: 0 AP. Your next movement before the end of your turn does not provoke attacks of opportunity. Requirement: Can be used after you make a melee attack while flying. Range: Self.
- **Downburst** — Cost: 4 AP. Type: Spell. Keywords: Lock On, Spell, Wind. You may make a Heavy Attack that deals Wind damage against the target. On damage, the target immediately begins to plummet to the ground, taking Falling Damage as normal. Requirement: Target must be Flying. Range 720ft.

### Nia Gravebell

> Dullahan quartermaster, treasurer, and keeper of pirate codes. Reserved—until triggered: if fatally wounded, disrespected, or if her head is taken forcibly, she enters a wrathful transformation. A spectral flame ignites where her head should be, and her demeanor shifts from reserved to vengeful. Keeps a ledger where she records the souls owed to the ship, as well as coin. No one knows if it's metaphorical… or magical.

**Profile (module):** Role: Quartermaster, treasurer, and keeper of pirate codes. Personality: Reserved—until triggered: if fatally wounded, disrespected, or if her head is taken forcibly, she enters a wrathful transformation. Skills & Abilities: Charge, Slam, Wrathful transformation, Intimidation. Goals: Keep the crew honest and the ledger balanced. Weaknesses: Triggered by disrespect or head loss. Voice Cues: Monotone until triggered, then spectral and booming. Equipment: Longsword. Quirk: Writes in a ledger that records "souls owed." Background: A former bounty hunter who became debt-bound to the ship; now she collects what is owed.

**Printed Stat Block (verbatim):** Type Grunt | HP 24 | AP 2 | RP 1 | Mana: *(blank — 0)* | Init +1 | Evasion: 8/17 | Guard: 2/7 | Speed 20ft | Focus 3 | Power 4 | Agility: 2 (1) | Toughness 3 | Light +3 Accuracy, 1d4+4 | Heavy +3 Accuracy, 2d6+8 | Sub-Stats: Fitness 4 | Cunning 1 | Reason 1 | Awareness 2 | Presence 1 | Skills: Athletics +9

**Abilities (module, verbatim):**

- **Charge** — Cost: 2 AP. You may spend 2 or 4 AP on this ability and move as though you had spent that AP on movement. After you finish moving, you may spend half of the AP you used on this ability on light or heavy melee attacks. Range: Self.
- **Slam** — Cost: 1 AP. You make a Light attack against the target. On damage, the target is moved 5ft away from you if the target is no more than twice your size. Range: Melee Weapon Range.

### Ogaru the Gentle Gloom

> Oni cook and morale officer (surprisingly). Towering, blue-skinned, with tusks, sharp horns, and an apron that reads "Kiss the Oni." Speaks softly, even when furious. Fights with a ladle. Intimidating but sweet-natured. Quirk: makes comfort food for enemies after knocking them out—he's that kind of guy. He likes the ship.

**Profile (module):** Role: Cook and morale officer. Personality: Intimidating but sweet-natured; speaks softly even when furious. Avoids hitting bombs; may block AoE attacks aimed near bombs with his body to protect the ship. Goals: Keep the crew fed and the ship's belly warm. Weaknesses: Protects the ship like family. Voice Cues: Deep, calm voice. Contrasts with huge frame. Equipment: Longsword, Shotgun (heavy). Quirk: Makes comfort food for enemies after knocking them out. Background: Once a war-band enforcer; found peace cooking. Now serves the ship because it reminds him of home.

**Printed Stat Block (verbatim):** Type Grunt | HP 38 | AP 2 | RP 1 | Mana: *(blank — 0)* | Init +0 | Evasion: 7/15 | Guard: 4/15 | Speed 20ft | Focus 2 | Power 2 | Agility: 2 (0) | Toughness 5 | Light +2 Accuracy, 1d4+2 | Heavy +2 Accuracy, 2d6+4 | Sub-Stats: Fitness 4 | Cunning 1 | Reason 1 | Awareness 3 | Presence 2 | Tank Abilities *(module prints no detail — tactics ride as the ability description)*

---

## Ship Map Labels

The module ships a labeled deck map (`dm ship map.png` — asset reference only; not committed). Room labels, verbatim (typos preserved where noted):

1. Captains room
2. First mate room
3. Cargo room
4. Common room
5. Kitchen
6. Flintbun room
7. kree room *(Skree's room — typo in module)*
8. Ogaru room
9. unuse bed room *(unused bedroom — typo in module)*
10. Nia room
11. tresure room *(treasure room — typo in module)*

Other map assets: `Flying Ship (Decks).jpg`, `Captain.png`, `bomber rabbit.png`, `Harpy.png`, `slime pir.png`, `tank pi.png`, `cook.png`.

---

## Conversion Notes

Every normalization made in converting the printed module to the Lyrian bundle:

| # | Module text | Conversion | Rationale |
|---|---|---|---|
| 1 | "mid to high level play (11-16ish)" | Engine anchor: party Spirit Core 5000, danger C | Lyrian has no levels (power level = total EXP). Slarix's printed boss stat total 27 = boss floor 22 + 5 SC-scaling steps (+1 per ~800 SC above the 1000 baseline, RB §Making Enemies) corroborates the anchor. |
| 2 | "with help form ChatGPT" | "with help from ChatGPT" | Module typo; credit preserved. |
| 3 | "(Bouns secret)" | "(Bonus secret)" | Module typo; header preserved verbatim in the scene title. |
| 4 | "unlite fuses", "will normaly wait" | "unlit", "normally" | Typos in Slarix's reaction text; tactics text kept verbatim in the preset. |
| 5 | "Melee attack fomr ten feet away" | "from" | Glup's Strechy arms typo; printed text kept in the preset. |
| 6 | "10x10ft area in front on you" | "in front of you" | Fireblade typo; printed text kept in the preset. |
| 7 | "KeywordsFire Instant", "KeywordsLock OnSpellWind" | "Keywords: Fire, Instant" / "Lock On, Spell, Wind" | PDF extraction collapsed the Keywords label; keywords recovered from the run-on text. |
| 8 | "well attack range and control character first" (Skree) | Kept as printed | Module tactics note (ungrammatical but clear); verbatim in the preset. |
| 9 | "within their range" → module prints "with in there range" | Kept as printed | Nia's tactics; verbatim in the preset. |
| 10 | "Verble slush, wet sounding voice" | Kept as printed | Glup's voice cue ("verbal slush"); verbatim. |
| 11 | "Skyhelm Core" (Fyerra's briefing) vs "Skyhelm Controller" | Both kept as printed | Same item — the handheld override that flies/disables the ship. |
| 12 | "DC 16 Wisdom Save" (Gem) | Kept as printed | 5e-ism; Lyrian analog (Reason-side save) is a GM ruling. |
| 13 | "Dominate Person" | Kept as printed | 5e spell name; the effect is mechanical (control 1 creature, 1 hour or until damaged). |
| 14 | "Evasion: 8/17", "Guard: 2/7" (Nia); "Evasion: 7/15", "Guard: 4/15" (Ogaru) | Kept as printed; pairs ride in the bootstrap `dodge`/`guard` fields | Module-internal two-value notation — no separate Dodge/Block lines for these two; kept verbatim, not "fixed". |
| 15 | "Agility: 2 (1)" / "Agility: 2 (0)" (Nia/Ogaru) | Kept as printed | Parenthetical = effective Agility (Evasion 7 + 1 = 8; 7 + 0 = 7 — consistent with the printed pairs). |
| 16 | "Mana:" blank (Nia/Ogaru) | 0 | Blank printed mana normalized to 0. |
| 17 | Slarix profile "Abilities" (Arcane Swordsmanship, Emergency Detonator, Fireball, Enduring Warmth, Consume Elements: Fire) vs stat-block abilities (Fireblade, Fireball, Consume Elements: Fire, Flame Weapon) | Both kept as printed | Profile = narrative abilities; stat block = mechanical abilities. |
| 18 | "Equipment: Longsword" vs "curved saber etched with runes" (profile) | Both kept as printed | Mechanical item family vs narrative description. |
| 19 | "handbomb" (lowercase, Flintbun) | Kept as printed | Module prints it lowercase. |
| 20 | Only Slarix prints a unit type ("(Boss)") | Glup/Flintbun/Skree → Elite (heroic); Nia/Ogaru → Grunt | Printed main-stat totals: 18/19/19 (heroic band) and 12/11 (minion tier — below the 13 grunt floor, kept as printed). |
| 21 | "Tank Abilities" (Ogaru) printed with no detail | Tactics text rides as the ability description | The engine requires an ability description; the printed tactics text is the module's own content. |
| 22 | "500 untyped damage (fire/force hybrid)" | Kept as printed | Untyped; the engine's damage-type mapping is a GM ruling. |
| 23 | "captains room", "kree room", "unuse bed room", "tresure room", "ship map lable" | "Captain's Room", "Skree's Room", "unused bedroom", "Treasure Room", "label" | Module typos; room list preserved in Ship Map Labels. |
| 24 | No gold printed anywhere in the module | Clim rewards only | Unlike Fort Caen (300 gold → Clim conversion), this module pays 5,000 Clim per PC outright. |
| 25 | `dm ship map.png` (44 MB) + asset PNG/JPGs | Asset references only; not committed | Huge binaries stay out of git. |
| 26 | The module's part numbering skips PART 3 (PART 2 → PART 4) | The crew-tactics + Tension Timer block between them is the confrontation scene (scene 4) | Faithful to the printed structure. |
| 27 | No EXP / Interlude Point reward tables printed | 0 EXP / 0 IP | Mid-to-high module; progression comes from play (Lyrian economy). |
| 28 | "5 rounds. If it's armed, you won't have time to argue" (Fyerra) vs "5-round countdown" (tension timer) | Both kept as printed | The fuse array's 5-round timer and the bomb puzzle's 5-round window are the same GM clock; the seeded skill encounter models it. |

### Lyrian skill-check mapping (module skill → Lyrian main skill)

| Module skill | Lyrian skill | Sub-stat | Notes |
|---|---|---|---|
| Insight | Insight | Awareness | Scene 1, 2, 5 |
| Perception | Perception | Awareness | Scene 1, 2, 5 |
| Negotiation | Negotiation | Presence | Scene 1 (DC 15) |
| Artifice | Artifice | Reason | Scene 1, 2, 3, 5 |
| History | History | Reason | Scene 1 (DC 12) |
| Flight | Flight | Reason | Scene 2 option 1 |
| Acrobatics | Athletics (Jumping/Climbing expertise) | Fitness | Scene 2 options 1–2 |
| Stealth | Stealth | Cunning | Scene 2 (DC 14) |
| Artisan | Artisan | Artisan (no sub-stat affiliation) | Scene 2 option 2, scene 5 |
| Athletics | Athletics | Fitness | Scene 2 option 2 |
| Roguecraft | Roguecraft | Cunning | Scene 2, scene 5 (DC 15) |
| Deception | Deception | Cunning | Scene 2, scene 7 (DC 18) |
| Elemental (Fire/Air) | Magic | Reason | Scene 2, scene 5 (DC 13) |
| Magic | Magic | Reason | Scene 3 (Gem) |
| Intimidation | Intimidation | Presence | Nia's profile abilities |
| Survival | Survival | Awareness | Skree's Wind Sense (profile ability) |
| "Combat or Intimidation" | Intimidation (or combat) | Presence | Scene 2 ramp guards |
| "DC 16 Wisdom Save" (Gem) | Kept as printed (Reason-side save analog) | — | Conversion note 12 |

> **Engine:** every scene skill check carries `lyrian_skill` + `sub_stat` + `dc` in the bootstrap (`skill_checks[]`); the seeded scenes expose them via `engine_state.skillChecks` (verbatim module data, per the Fort Caen pattern). The Bomb Puzzle is the one real Skill Encounter (`bomb-puzzle`, seeded via `skill_manage encounter_create`); the crew confrontation and bomb-defense fights are `LYRIAN_ENCOUNTER_PRESETS` rosters (spawned + paused by the seeder, GM-started at the table).