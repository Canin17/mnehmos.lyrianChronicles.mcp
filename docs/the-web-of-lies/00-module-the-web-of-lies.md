# The Lyrian Chronicles: The Web Of Lies

> **Premade Adventure — full module conversion.** Source: *The Lyrian Chronicles_ The Web Of Lies* (writer/artist Mordivandros "Mordiva", written 2025-03-13, finished 2025-04-04). Extracted source text: `scratch/premade-extracted/the-web-of-lies.txt`. Machine-readable contract: `the-web-of-lies-bootstrap.json`. Seeding: `scripts/seed-the-web-of-lies.ts` (see `SPEC.md`).

## Adventure Information

| Fact | Value (as printed) |
|---|---|
| Type | One-shot — "A Three to Four Hour One Shot Adventure for Beginner Level Characters" |
| Level | Beginner Level. Header prints "APL 10"; the primer prints "optimized for four characters with an average party level (APL) of 8th" — **both kept as printed** (see Conversion Notes) |
| Party size | 4–5 players |
| Difficulty | F - D Rank (printed; 5e idiom — see Conversion Notes) |
| Tags | Roleplay, Combat, Skill, Resource Gathering |
| Default character rewards | 1000 EXP, 3 Interlude Points, 3000 Clim, and 300 EXP for Breakthroughs (characters without them) |
| Ability scores | Standard Set Array |
| Runtime anchor | Party Spirit Core **1000** (danger F) — the engine anchor; matches the default character rewards |

**Content warnings (as printed):** Arachnophobia, Lying, Paranoia, Betrayal, Identity Theft, Possible Horrific Transformations.

**GM question (ask before play):** *"Who do you believe in the most?"* — it becomes relevant in Part 2 when the party discovers they were lied to, strengthening their resolve when deciding whom to trust.

**Handout quote:** *"Normal is an illusion. What is normal for the spider is chaos for the fly."* — Charles Adams

## Story Summary

A newly discovered cave system in the Great Forests of Easter catches the attention of a renowned herbalist, who hires a group of adventurers to help them explore its depths in search of resources. But as their expedition unfolds, an unsettling presence emerges — revealing a far darker truth.

**Hooks (as printed):**
- **Faction Agent** — the Fae Alliance has granted academic researchers permission to enter the uncharted areas of the Great Forests of Easter and document or collect samples of the forest's wildlife, provided they can prove their credentials to the guild beforehand.
- **Monster Hunter** — the newly discovered Hollowfang Cavern is home to spiders (giant, armored, astral — and worse); the guild wants to know what lives there.
- **Scholarly Researcher** — a renowned herbalist (Haldren Valeryn, "All-Knowing Professor" of The Riannon Institute of Alchemy) hires the party to explore the cave and document its resources.

**Story objectives:**
- **Story Objective A** — uncover the truth about the expedition (the impostor reveal + the whom-to-believe dilemma).
- **Story Objective B** — defeat or slay the Summoner (Malias Cain) or the Arachnera.

**Party strength reference (as printed):**

| Characters | APL = | APL > |
|---|---|---|
| 3–4 | Very Weak | Weak |
| 5 | Weak | Average |
| 6–7 | Average | Strong |

(Stronger than Average at 6–7 characters with APL >; "Very Strong" tops the table.)

---

## Meeting Scene: The Spelunking Plan (Scene 1)

**Location:** The Fairy Dust Tavern — south-east of Sylvan, near the river in Easter. A two-story wooden structure designed with fae aesthetics: paneled windows and doors frame a cozy space along the bar counter flanked by beer kegs, wooden square tables with four-legged chairs to the side, and other rustic furnishings typical of a tavern. Paper lanterns cast a warm and soft ethereal glow over the furnishings (bright light up to 20 feet, low light an additional 10 feet); the windows are draped in green curtains. A sweet bread-like aroma wafts through the air, mingling with the crackling of the fireplace and various patrons. The building is shaped like the letter "L" and measures over 15 feet wide by 24 feet long and 12 feet high per floor.

**Timing:** 20–30 minutes. Golden morning light pours through the tavern's paneled doors and windows.

### Read-Aloud

> Golden morning light pours through the tavern's paneled doors and windows, casting a warm glow over its fae-inspired décor. The rich aroma of freshly baked bread drifts through the air, mingling with the soft murmurs of patrons enjoying the quiet magic of a new day. A scholarly high fae and a hooded catfolk sit at a corner table; their eyes meet yours. The catfolk stands and approaches: *"Are you adventurers here for Haldren's request?"*

### The Introductions

- **Enri Maruege** (cat folk) approaches first: *"Are you adventurers here for Haldren's request?"* If the party welcomes her, she bows and reintroduces herself: *"These are the adventurers!"* She offers to join the expedition **for free** — she just received her adventurer's certificate yesterday. If the party persuades her to stay behind or points out the fake certificate, she reluctantly agrees — only to **secretly follow** (see Curiosity Killed The Cat, Scene 2).
- **Haldren Valeryn** confirms the request, introduces himself, and asks for their names and affiliations — prompting the players to introduce their characters. (The Haldren the party meets is the impostor Malias Cain — see The Final Confrontation.)

### The Itinerary (as printed)

1. Spend the entire day exploring the cave.
2. Complete the Exploration Tasks: **Plant Gathering**, **Ore Mining**, and **Map Outlining**.
3. Find out what kind of fauna lives in the caves (optional).
4. Take a one hour break.
5. Return to the tavern by night to decide whether they want to continue exploring for the next three days.

### The Offer

> *"Opportunity awaits for no one, it's up to you to take the first step!"*

Haldren offers the party a total payment of **750 Clim each** and all the resources they collect in the cave. In reality, he does not have 750 Clim per person ready — only 300.

### Food Menu (handout)

| Category | Items | Price (Clim) |
|---|---|---|
| Breakfast | Herbalist's Sunrise Omelette, Spiced Honey Toast, Fae Fruit Parfait, Goblin's Heartbreak Stew, Mushroom Medley Skillet | 1–11 each |
| Snacks | Web Weave Pretzels, Spider Silk Candy Floss, Cave Mushroom Caps, Glowing Berry Tarts, Stalactite Crackers | 2–8 each |
| Drinks | Faerie Dust Fizz, Spider Web Wine, Hollowfang Herbal Tea, Tavern Special Mead, Elven Moonlight Ale | 2–5 each |

**Effect (as printed):** the characters gain **+5 temporary health per dish consumed for 8 hours, up to a maximum of 20 temporary health**. The tavern also has stock of **Military Rations — 50 Clim each, 7x stock**.

### Skill Checks

| Check | Skill | DC | Success | Failure |
|---|---|---|---|---|
| Famous Professor | Reason (History) | 15 | The renowned "All-Knowing Professor" of The Riannon Institute of Alchemy — expert in monster lore and plant life; author of *The Wilds of Lyrian: A Guide to Beasts, Flora, and Fabled Lands* (synonymous only to the Leaflit's Adventurer's Guide for Dummies); students of the institute and Mothergreen backgrounds gain +5; rumored to be in Sylvan; frequently alters his appearance. | Not familiar with his works. |
| Negotiation Offers | Presence (Negotiation) | 15 | Haldren offers an upfront payment of **300 Clim each**. | He argues they might find something more valuable in the caves. |
| Somethings Strange | Awareness (Insight) | 25 | They suspect something is off — but can't determine whether it's his usual eccentric disguise or whether he truly isn't Haldren (not enough evidence). If they ask for proof, he produces an Identification Paper — a direct copy of the paper stolen from the real Haldren. | Convinced he is the real Haldren. |
| Fake Certificate | Awareness (Insight) | 15 | The watermark reads **"Produced by the Merchants Guild. Not for resale."** — only Academies issue that certificate type; real certificates are pocketable identification papers (similar to the ones given in the frontier). | They believe the certificate is real. |
| The Assassin | Awareness (Perception) | 20 | A woman on the second-floor balcony of the tavern, watching them closely — her presence barely noticeable, then she vanishes in the blink of an eye. (-5 DC if the party warned Haldren.) | They only sense a faint shift in the wind above them. |
| The Assassin (intent) | Awareness (Insight) | 25 | Discern her intent: **ill intent not directed at the party, but at Haldren**. | No idea. |

### Development

Once ready, the characters embark on a one hour journey to the cave (Part 1).

---

## Part 1: The Hollowfang Cavern (Scenes 2–4)

### The Journey (Scene 2)

After an hour's journey through the Enchanted Forests, the party arrives outside the mouth of the cave system.

> **Read-aloud:** After an hour's journey through the Enchanted Forest, all of you arrive outside the mouth of the cave system. Inside, jagged rocks and uneven stones shape the entrances' formations, leading into long, winding deep chasms. Bioluminescent mushrooms cast a blue-green glow along its rugged walls, while the air is thick with the scent of earth and decay, carried by the whispering wind that echoes through its depths.

**Cave dimensions (as printed):** at least 20 feet wide by 30 feet long and 30 feet high, or 30 feet wide by 40 feet long and 45 feet high, with 45-foot drop chasms. Stalactites and stalagmites adorn its depths, gradually giving way to patches of grass and deep chasms further inside. The small formations in the cave are considered **difficult terrain**.

### Hidden Beneath

| DC | Discovery |
|---|---|
| 10 | A **Pickaxe** worth 50 Clim at the corner of the cave. |
| 15+ | **Iron Ore** nodes worth 1000 Clim along the cave walls. |
| 20+ | The **Spider Webs** overhead. |

### Web Identification — Reason (Common Knowledge) DC 15

**Success:** the webs are spun specifically by **Giant Spiders (Gigas Arachnidia)**, known for catching prey off guard by shooting webs from afar.
**Failure:** they think a new species of silkworms lives in the ceiling.

### Curiosity Killed The Cat

If Enri was persuaded to stay behind, she follows the group: **DC 15 Perception (Awareness)** to spot her trailing. On failure she remains hidden until the Giant Spider Ambush — she **screams when the spiders attack, revealing her presence on her initiative** (positioned 15 feet near any of the giant spiders).

### Exploration Tasks

Each character must focus on only one task at a time, but multiple characters can collaborate on the same task. Write down each task as a text list, marking them incomplete, with side tasks listed beneath.

**Plant Gathering** — Perception (Awareness) or Survival; +5 for a plant-gathering background. The DC for each consecutive success increases by +5 up to a maximum of 20 (start DC 10).

| Plant | Count | Yield per success |
|---|---|---|
| Mana Grass | (0/24) | +8 per success |
| Glow Shrooms | (0/14) | +7 per success after the first |
| Stygian Flowers | (0/6) | +6 per success after the second |

Three successes complete the task (the party earns 150u of plants); three failures fail the task (Haldren shakes his head).

**Ore Mining** — find the Iron Ores first (Hidden Beneath 15+). Athletics (Fitness) or Survival (Awareness); +5 for a mining background. DC 15. Three successes complete the task — (0/12) Iron Ore +4 per success (the party earns 150u of iron ore); three failures fail the task (the ore breaks apart unusable).

**Map Outlining** — the **Square Maze Map Puzzle 24Wx24L** (with a guide version): players have **30 seconds** to trace top (entrance) to bottom (exit), starting on the GM's mark. No die roll — a real-world puzzle.
- **On party success:** Haldren looks at the map with surprise, nodding in satisfaction.
- **On failure:** he flips the map around, scratching his head.

**Node Outcrop variant (Artisan/Crafter classes):**
- Herbal Resources: HP 3, Node Points 40, Lucky Points 15; Total Yield 200 Mana Grass / 100 Glow Shrooms / 50 Stygian Flowers; Lucky Yield 50/50/50.
- Iron Ore Outcrop: HP 3, Node Points 40, Lucky Points 15; Total Yield 500 Iron; Lucky Yield 250.

### The Resting Camp (Scene 4)

After completing the tasks, Haldren asks the group to temporarily set up camp and rest for an hour. As they prepare, he feigns examining the nearby cave formations to secretly summon more Giant Spiders — but just as he is about to summon them, he is ambushed by the Assassin **Rudell Farhant**. Desperate, he runs toward the party and calls for their help.

> **Read-aloud:** Just as you are about to set up camp, you hear the panicked shouts of Haldren in the distance, *"Help! I'm under attack!"*. Following his screams, you see him being pursued by a blurry figure. What are all of you doing?

Bring the characters to the battlemap (The Spider Cave 18Wx18Lx6H).

**Playing The Assassin:** Rudell is more focused on taking down Haldren than engaging the party — she will fight, chase, and even deceive to achieve her goal. **Counter Attack:** she begins her turn by throwing a **Flashbang Flask** at the group, followed by a **Smoke Flask** at her feet, vanishing into the cloud — fighting with her **Thermal Vision** and Snake-Poison-coated **Saboteur Thread Daggers**. She scoffs: *"Tsk. Get out of my way!"*

She will **surrender upon being reduced to below 20 HP**.

| Check | Skill | DC | Success | Failure |
|---|---|---|---|---|
| Hide And Seek (Exploration) | Cunning (Stealth) — group | 15 | They hide; she is confused on where they are; opportunity to slip away or launch a counterattack. | She notices them, causing her to reveal her intentions. |
| What Lies Ahead (Social) | Presence (Negotiation) | 15 | She ceases her aggression and reveals: *"That is not the real Haldren . . . but an Imposter posing as him"*. | She does not listen to the party and attacks Haldren. |

**The narrative flow chart** gates this scene on: Exploration Tasks completed + Giant Spider Ambush completed.

**Development:** after the characters defeat or negotiate with the Assassin, proceed to Part 2: The Web Of Lies. If Rudell Farhant was somehow killed — proceed to The Final Confrontation.

---

## Giant Spider Ambush (Scene 3)

**Trigger:** while the characters are engaged in a task, roll **1d100 — on 50 or higher** they are ambushed. Roll again each time they begin a task, but only if the result is lower than 50. This ambush can only happen once for the entire adventure.

**Spot check:** DC 15 Perception (Awareness) — on success they spot eight legs just dangling on the ceiling up ahead; on failure nothing amiss.

> **Read-aloud:** You hear skittering in the distance, sending a chill down your spine. Suddenly, the air grows heavy as large shadows cascade over the party. Looking up, you watch in horror as giant spiders descend from the ceiling.

**Compositions (as printed):** 2d4+4 (minimum of six) Giant Spiders, **OR** two Giant Spiders + two Armored Spiders + one Astral Spider (the seeded fixed composition). **GM tip:** add more Giant Spiders up to a maximum of 9 to make the combat harder.

**Battle map — The Spider Cave 18Wx18Lx6H:** the party is positioned inside a **15Wx15L box** in the middle of the battlemap; the giant spiders appear **within 20 feet** on an ambush (or 30 feet away upon being spotted), positioned in (A), (B), (C), (D), (E), and (F). **Haldren Valeryn and Enri Maruege are inside the box.**

- If Enri Maruege is present she **freezes during the battle**, and any nearby Giant Spiders will attempt to kill her.
- If she followed instead of joining, she is positioned 15 feet near any of the giant spiders and her scream reveals her presence on her initiative.

**Aftermath:** upon slaying the spiders, when the characters take the **Gather Parts** as their Encounter Conclusion action, they gather enough **Armor (Spidersilk)** modifications for the entire party.

> **GM Notes (printed twice in the module):** Temporary HP does not protect against "On damage" effects — they still happen even if you only lost temporary HP.

---

## Part 2: The Web Of Lies (Scenes 5–7)

### The Interrogation (Scene 5)

The characters confront the would-be assassin, who reveals to them a sinister truth about their short expedition. Then Haldren (Malias) gets accused — and accuses Enri in turn.

**Rudell Farhant's Claims (all FALSE — a deception crafted to manipulate the characters into listening to her and shift their focus on Haldren's own deceit):**
1. The Haldren before them is actually an imposter named **Malias Cain**.
2. She is an investigator sent by the **Adventurer's Guild** to arrest Malias Cain and bring him in for questioning.
3. There was no time to explain because Malias Cain was about to summon Giant Spiders, so she chose to attack.
4. She needed to ensure the party was innocent and not aligned with Haldren.

**The lie check:** DC 25 Insight (Awareness) — on success they see that she is **blinking twice** and her story does not feel whole; on failure they think she's telling the truth.

**The Actual Truth:** the Haldren with the party is indeed an imposter named Malias Cain; Rudell is not an investigator but an **assassin from the Assassins Guild in Telsin**, sent to kill Malias Cain; her need to kill extends beyond duty — she is **knowingly afflicted by the Assassin's Greed**, a curse that affects most assassins in Telsin.

**The Twisted Truth:** when Haldren (Malias) gets accused —

> *"Well, that's preposterous... I am not Malias Cain - but she is."* (pointing at Enri Maruege)

When Enri gets accused —

> *"What?! No, I'm not! I'm not Malias Cain!"* (bewildered, sweat trickling down her brows)

| Check | Skill | DC | Success | Failure |
|---|---|---|---|---|
| Haldren's accusation | Awareness (Insight) | 20 | He is nervous and scratching his neck — a clear sign that he is lying. | He doesn't seem to be lying. |
| Enri's denial | Awareness (Insight) | 15 | They sense Enri's sincerity despite her nervousness. | They only notice her nervousness as sweat trickles down her brow. |

### Whom To Believe In

The party must decide before the final confrontation — each choice has printed follow-up behavior:

- **A True Adventurer (Enri Maruege)** — she moves to the party's side and expresses her disdain to Malias: *"I thought you were a good person - maybe I was wrong."* She takes up her crossbow and aims it at Malias. Will do whatever the characters tell her to do.
- **Dark Shadows (Rudell Farhant)** — she pretends to be on the party's side, drawing her daggers toward Malias: *"Give up, Malias . . . your deception ends here."* Kills Malias at the last second if the party chooses to spare him. Will do whatever the characters tell her to do. Escapes the battle using a smoke flask (if available).
- **Web Weavers (Haldren Valeryn)** — he orders the party to kill or capture Rudell: *"Glad that you're on my side, adventurers!"* He cancels the expedition and claims that he will compensate the party (this is a lie). He pretends to lead them back to the cave exit, only to guide them into a trap (The Chasm Of Malice).

**Development:** no matter who the party chooses to believe in, Malias Cain ultimately reveals his true nature.

### The Final Confrontation: The Chasm Of Malice (Scene 6)

**Battle map — The Chasm Of Malice 25Wx25Lx6H:** numerous chasms gape across the open area, their dark depths carving ominous hollows into the landscape. Towering cave pillars, stalagmites, and stalactites jut from the cavern's ceilings and floors, offering ample cover (difficult terrain). Large combs of spider webs stretch across the chasms, sticking to the cave's walls, pillars, and mounds (difficult terrain). Open holes in the cave's ceiling form a natural skylight, casting beams of residual light, with thick vines and roots draping over the openings. The formation measures at least 30 feet wide by 45 feet long and 30 feet high, with 60-foot drop chasms.

**Setup:** the party is positioned inside a 15Wx15L box in the middle of the battlemap; **Malias Cain (A) is protected by three Giant Spiders (B), (C), and (D)**. If either Rudell Farhant or Enri Maruege is there — position them anywhere behind the party.

> **Read-aloud (the summons):** Suddenly, horrifying screeches echo around you, as these giant spiders just emerge out from the shadows. They stop right next to Haldren as if awaiting for his commands. With a weary sigh, he says, *"I am sorry, but I can't let you leave. Drop everything you have and you can all walk away."* He brandishes his staff as he points it at all of you, *"Do as I say and we all get what we want! Okay?"*

**The Summoner (Malias Cain)** wants to take the party's belongings and sell them on the black market. If he becomes too agitated, he transforms into the Arachnera. **Malias Cain does not attack the characters — until they refuse his demands.**

**Playing The Summoner — Caught In The Web (Combat):** Malias Cain will attempt to summon as many Giant Spiders as he can, all the while trying to avoid a direct confrontation with the party. Increasing their numbers from the initial four to five.

**Curse Of Arachnera (Social)** — negotiate with the summoner Malias Cain: **DC 20 Presence (Negotiation)**. Regardless of success or failure, he becomes overly agitated and demands they surrender their belongings, only to choke on his own blood. If they continue to agitate him he begins to transform into the Arachnera.

> **Transformation read-aloud:** Malias frowns at your pleas and snaps, *"What? No—listen to me! Drop everything you have, and you may— cough—"* ... His eyes widen in shock as he stares at the crimson staining his hand. *"What . . . what did you do to me?"* ... He doubles over, hacking uncontrollably ... Suddenly, he collapses to the ground, screaming in agony as he retches up a mouthful of crimson. His cries grow louder as red lightning crackles from his body, arcing wildly through the air. Then, his form begins to twist and contort - limbs stretching and lengthening, hands sprouting claws, and teeth sharpening into fangs. His body expands and reshapes into a more feminine build. Finally, the transformation is complete, revealing an **eight-legged abomination with the upper body of a humanoid and the lower body of a massive spider**.

**The Arachnera fight:** she will use her **Webbing** to slow down the characters' movements and put herself in a more advantageous position. The Arachnera is a solo monster that will threaten a party of 4-5 adventurers; **Poison Antidotes and Fire Damage are recommended**.

### Skill Encounter: The Great Escape

**Trigger:** if the characters attempt to flee the Summoner/Arachnera, initiate this skill encounter.

> **Description:** The characters are fleeing from the Summoner or Arachnera.

**Event: The Great Escape**

| Parameter | Value (as printed) |
|---|---|
| Hit Points | 7 (2 players, +1 per additional player) — formula `7 + 1 * (players - 2)` |
| Hazard Counter | 3 — *If any of the characters made preparations against them beforehand, increase the Hazard Counter by 1, giving more time.* |
| Turns | 3 |
| On Turn | Reduce the Hazard Counter by 1. |
| On Fail | The Summoner or Arachnera catches up to the party, initiating a Combat Encounter. In addition, all characters suffer a random injury from the Character Injuries table. |
| On Critical Failure | Reduce the Hazard counter by 1. |
| Player turn rules | Each player takes turns describing how they escape from the Summoner or Arachnera as quickly as possible. Each skill or ability can only be used once per skill challenge. |
| DC guidance | Great idea 10 / Average idea 15 / Difficult idea 20 / Very difficult idea 25 |

**Turn 1 — Speleothems.** The rapid resound of footsteps echoes throughout the cave, as your group flees from the relentless pursuit of the Summoner/Arachnera. While sprinting, you spot a rock formation ahead - three sets of waist-high speleothems are blocking your path. The terrain is rough and difficult to traverse, but the obstacles can be clearly vaulted over or easily maneuvered around.
- Fitness (Acrobatics) check to vault over the terrain
- Awareness (Survival) check to maneuver around it

**Turn 2 — Giant Mushrooms.** As you continue your retreat, you come across a bed of giant mushrooms. Upon rushing by them, the bisporus begins to rapidly swell, before releasing massive clouds of spores that obscure your vision. Leaving only a few areas around you clear from its proliferation.
- Reason (Common Knowledge) check to know which giant mushrooms to avoid
- Awareness (Insight) check to discern which mushrooms are about to burst

**Turn 3 — The Chasm.** Racing through the cave system, the path begins to narrow and sharply curve. As the Summoner/Arachnera begins to gain on you, a deep chasm comes into view - with no way around it - and a 20 ft. gap that separates you from the other side. The leap is long and daunting, with tensile roots and vines hanging ahead of you.
- Fitness (Athletics) check to leap over to the other side
- Awareness (Perception) check to find the right roots or vines to hang on and use as leverage

**Outcomes:**
- **On party success:** Just as the Summoner/Arachnera is about to strike, the party leaps across. Caught off guard by the chasm ahead, they cry out in surprise as they attempt to jump after you - only to misjudge the leap and tumble over the edge. As they fall, they let out a desperate scream, *"NOOOOO!"* followed by the sickening sounds of impacts against the walls and, moments later, a final dreadful crunch.
- **On party failure:** The Summoner/Arachnera closes the distance and leaps forward, slamming into the group and sending them tumbling down a 20 - meter drop into the depths of the cave. Leaving them with deep cuts, bruises, and wounds.

**Character Injuries Table (1d10)** — on the fail, all characters suffer a random injury. A single injury is removed by taking a **Recover** Action during the Interlude Phase.

| 1d10 | Injury |
|---|---|
| 1 | **Main Hand Injury:** Your main hand becomes broken. You immediately drop whatever you are holding in your main hand after taking an action with the object you are wielding. |
| 2 | **Muscle Injury:** You have 2 less RP. |
| 3 | **Spirit Circuit Injury:** You do not regenerate mana from food. |
| 4 | **Off Hand Injury:** Your off hand becomes broken. You immediately drop whatever you are holding in your off hand after taking an action with the object you are wielding. |
| 5 | **Leg Injury:** Your movement speed is reduced by 10. |
| 6 | **Head Injury:** You receive 1 less AP on your turn. |
| 7 | **Wound Injury:** Everytime you take damage, you take an additional 1 damage and your Evasion rating is reduced by 2. |
| 8 | **Eye Injury:** Reduces any sight-related checks by 10 and reduces your hit rate by 3. |
| 9 | **Laceration Injury:** If you use all of your available AP in a turn you immediately receive 1d6 true damage. |
| 10 | **Foot Injury:** Your movement speed is reduced by 5. |

### Episode End (Scene 7)

**Ending (A): The Web Of Lies** — if Malias Cain is killed by the end of the episode:

> The Summoner falls dead, his remaining summons dissipating into thin air. The party returns to the Fairy Dust Tavern, where they report their situation to the local authorities and sell their findings to nearby villages. The day ends with Enri confessing her forgery to the guild, while Rudell is taken as a prisoner for questioning before being transferred to Telsin.

If captured instead:

> The Summoner surrenders, his remaining summons dissipating into thin air. The party returns to the Fairy Dust Tavern, where they report their situation to the local authorities and sell their findings to nearby villages. The day ends with Enri confessing her forgery to the guild, while Rudell is taken as a prisoner for questioning before being transferred to Telsin.

**Ending (B): A Fool's Dream** — if Enri Maruege dies by the end of the episode:

> *"Was I? Was I any good"* ... *"Thank You . . ."* her eyes begin to slowly dilate, as she whispers her last words before taking her final breath. The characters return to the tavern; an investigation is launched; the guild recommends them to sell their findings.

**Ending (C): Assassin's Greed** — if Rudell Farhant is nearby by the end of the episode:

> In a flash Malais Cain's head flies through the air... *"Mission Complete."* Then throws a Smoke Flask at her feet before vanishing in the haze.

That night, an anonymous letter arrives: *"We will meet again . . . adventurers."* - R.F.

**Secret Ending: An Ancient Malice** — if the Arachnera is slain or defeated, or the characters mention that they have entered the Great Forests of Easter:

> Meanwhile, the guild begins to investigate the area around the cave and uncovers a fiendish lodestone that has been siphoning the forest's magic, somehow temporarily dispelling the enchantments in its vicinity.

(Show Player Handout 6: The Fiendish Lodestone.)

**GM note (as printed):** You can combine the endings to make sense of the unfolding storyline in the episode.

---

## NPCs

### Haldren Valeryn (the Summoner) — The Herbalist's Expedition quest giver

Haldren Valeryn, whose true identity is **Malias Cain**, is a summoner posing as the renowned herbalist researcher of the same name. He appears to be a lanky high fae in his early twenties but is really **over seventy-two years old**, with green eyes, long white hair, and a light skin tone. He is often seen wearing an intricately woven black tunic, black trousers, and black leather shoes. His equipment consists of a staff and a book.

- **Role:** The Summoner; renowned herbalist researcher (imposter); quest giver.
- **Personality (printed):** Murderous Imposter. Malias Cain degraded t0 a wretched and despicable person who doesn't care about anyone but himself, valuing only what they can offer him and how useful they are. He will feign friendship, only to backstab them when it suits him. Due to this he tries to butter up and flatter people who he thinks are successful. The moment he loses the upper hand, he will either flee or surrender. Despite his flaws, deep down he only wanted a friend, somebody who he could believe in, especially since he does not trust himself anymore.
- **Goals:** To lure adventurers inside the cave under the pretense of finding resources, then kill them using his summoned spiders and sell their belongings on the black market.
- **Weaknesses:** The Curse of Arachnera (unknowingly afflicted) — fueled by intense emotions directed towards others; he chokes on his own blood when agitated and transforms when further agitated. Flees or surrenders when he loses the upper hand. Deep down he only wanted a friend he could believe in.
- **Skills & abilities:** Faerie Flash II — You teleport up to twice your speed to an unoccupied space that you can see. (Cost: 1 AP, 1 MP.) Summon Beast (Spider Only) — the Animal Summoner discipline. Renowned professor of The Riannon Institute of Alchemy — monster lore and plant life expertise.
- **Voice cues:** *"Opportunity awaits for no one, it's up to you to take the first step!"* / *"I am sorry, but I can't let you leave. Drop everything you have and you can all walk away."* / *"Do as I say and we all get what we want! Okay?"* / *"What? No—listen to me! Drop everything you have, and you may— cough—"*
- **Background:** Malias was once a well reputed public speaker, engaging in daily debates and discussions across Sorthen. But after being framed and betrayed by his so-called friends, he vowed never to trust anyone again. Turning to deception, he used his oratory skills to become a charlatan, scamming whoever he could and discarding allies for short-term gain. However, after swindling from the wrong person, he was forced to flee to Sylvan, where he began plotting his next move. There, a stranger offered him an opportunity—one he would fully embrace.
- **Notable item:** The Herbalist Catalogue (30 Clim) and Staff (Light) (200 Clim); the Identification Paper — a direct copy of the paper that was stolen from the real Haldren.
- **Spirit Core:** glows in gray energy with an unstable flow of red energy deep inside — measures for a total of **1600 EXP**.
- **Stat block:** none printed — combat form is the bestiary **Animal Summoner (Spider Only)** block (see Bestiary), transforming into **Arachnera** when agitated.

### Enri Maruege (The Rogue)

Enri Maruege is a rookie adventurer who has **forged her adventurer certificate**. She is an optimistic and kind sixteen years old cat folk, with yellow cat-like eyes, short mixed orange and blue hair, and pale skin marked with black combat paint. Often wearing this dark blue cloak, over a beige tunic, brown trousers, and tall brown boots. Armed with a sword and a crossbow.

- **Role:** The Rogue; rookie adventurer (forged certificate); tavern server.
- **Personality (printed):** Anxious Rookie. Behind her confident and determined demeanor, she struggles with self-doubt, fearing that she isn't enough and can't truly help anyone. Constantly seeking validation from others instead of believing in herself, leading to mistakes she struggles to bear.
- **Goals:** To prove she's ready to be an adventurer and earn the group's praise.
- **Weaknesses:** Self-doubt; seeks validation instead of believing in herself. Freezes during the Giant Spider battle — any nearby Giant Spiders will attempt to kill her. Forged certificate — watermark: "Produced by the Merchants Guild. Not for resale."
- **Skills & abilities:** Night Vision — as long as there is a source of weak light (even a weak moon) you do not suffer penalties to your vision due to darkness up to 120 ft. Light sword and crossbow training.
- **Voice cues:** *"Adventure Is Out There! Nya!"* / *"Are you adventurers here for Haldren's request?"* / *"These are the adventurers!"* / *"What?! No, I'm not! I'm not Malias Cain!"*
- **Background:** Enri Maruege is an orphaned cat folk who spent her days in the local adventurer's post in Sylvan, watching trainees strive to become adventurers. She longed to follow the same path and turn her dream into a reality. Determined to prove herself, she trained tirelessly with a light sword and crossbow, preparing for the moment she could show her worth. Now, she works at the Fairy Dust Tavern, patiently waiting for the right opportunity.
- **Notable items:** Backpack (30 Clim), Sword (Light) (150 Clim), Crossbow (Light) (150 Clim), 3x Military Rations (40 Clim each), Antidote Shot Potion (1,000 Clim), and the forged Adventurer's Certificate (received yesterday).
- **Spirit Core:** glows in orange energy — measures for a total of **800 EXP**.
- **Stat block:** none printed — combat form is the bestiary **Rogue** generic block.

### Rudell Farhant (The Assassin)

Rudell Farhant is an assassin from the Assassin's Guild in Telsin. She appears to be a woman in her late twenties but is **over seven hundred years old**, with golden eyes, short green hair streaked with white, and a gray complexion. A dark aura flows from her body, swirling with golden light that seems to be drawn toward her eyes. She wears black and green light armor in the form of a combat uniform, complete with a dark hood, fitted dark jeans, and black boots. She is armed with her **saboteur thread daggers**.

- **Role:** The Assassin; assassin from the Assassin's Guild in Telsin (She/Him/It).
- **Personality (printed):** Focused and terse. More focused on taking down Haldren than engaging the party — she will fight, chase, and even deceive to achieve her goal. Scoffs *"Tsk. Get out of my way!"* while battling the group. Claims (falsely) to be an Adventurer's Guild investigator; the actual truth: a Telsin assassin sent to kill Malias Cain, knowingly afflicted by the Assassin's Greed.
- **Goals:** To find a way to break free from the Curse of the Assassins Greed; sent to kill Malias Cain and bring him in for questioning (her claim) / to kill him (the actual truth).
- **Weaknesses:** Assassin's Greed — the ancient Telsin guild curse: all assassins must gather at least five hundred Clim a day to survive for the next twenty-four hours or their bodies will rapidly dehydrate and weaken — for Rudell's case her body will rapidly rust and deteriorate (minus 2 to all stats).
- **Skills & abilities:** Thermal Vision — You can perfectly see and detect heat sources. This cannot detect things hidden by magical means. You can no longer discern a difference in heat once something reaches freezing temperatures. Saboteur Thread Daggers (Light) + Grappling Hook Artifice + (3/3) Flashbang Flasks + (3/3) Smoke Flasks + (1/1) Snake Poison Vial.
- **Voice cues:** *"Thy will be a blade, sharpening or dulling with time, unless tempered unto mine."* / *"Tsk. Get out of my way!"* / *"Give up, Malias . . . your deception ends here."* / *"Mission Complete."*
- **Background:** Thousands of years after awakening on the shores of Kirara, Rudell Farhant wandered the world in search of purpose until she found her true calling in assassination. She joined the Assassins Guild in Telsin and later offered her services to the Demons during the War of the Four Swords, proving to be a valuable asset. Fifteen years later, the guild was struck by a powerful curse known as the Assassin's Greed. Now, Rudell is tasked with finding a way to break the curse, traveling the world once again in search of a cure.
- **Notable items:** Grappling Hook Artifice (500 Clim), Saboteur Thread Daggers (Light) (200 Clim), (3/3) Flashbang Flask (250 Clim each), (3/3) Smoke Flask (150 Clim each), (1/1) Snake Poison Vial (500 Clim).
- **Spirit Core:** glows in golden energy, alongside an unstable flow of dark energy within her spirit circuits — measures for a total of **1600 EXP**.
- **Stat block:** none printed — combat form is the bestiary **Assassin** generic block.

---

## Bestiary (printed stat blocks — verbatim)

> The module prints no numeric stat blocks for the three NPCs (profile-only; the engine HP floor 20 applies). The eight monster blocks below ride verbatim in the bootstrap `bestiary` and are mirrored by `LYRIAN_ENEMY_PRESETS` (ids: `gigas_arachnidia`, `armored_spider`, `astral_spider`, `hunter_spider`, `rogue`, `assassin`, `animal_summoner`, `arachnera`). The printed two-value Evasion/Guard pairs are module-internal and kept as printed.

### Giant Spider — Grunt, DL F

A large spider that preys on regular people. Webs prey from afar, then closes in for the venomous bite. Found underground or in caves where a broodmother has set up her lair. **Strong against:** heavily armored enemies.

| | |
|---|---|
| HP | 30 |
| AP | 2 |
| RP | 1 |
| Mana | 1 |
| Initiative | +3 |
| Evasion | 10/21 |
| Guard | 2/4 |
| Light attack | +4, 1d4+3 |
| Heavy attack | +4, 2d6+6 |
| Focus / Power / Agility / Toughness | 4 / 3 / 3 / 4 |
| Fitness / Cunning / Reason / Awareness / Presence | 3 / 2 / 1 / 2 / 1 |

- **Spider Climb** — You can walk on walls as if it were solid ground. You ignore webbing and other difficult terrain created by spiders.
- **Poison Bite** (1 AP, Full Pierce) — You make a Light attack against the target. On damage, the target becomes Dazed. If the target is already dazed, it takes 5 full pierce poison damage instead.
- **Web Spray** (1 MP, 1 AP, keyword "R00t" as printed) — You make a Light attack against the target that deals no damage, but covers the target in webs. On hit, the target becomes rooted. This effect lasts until the target or an ally spends 4 AP to remove the webbing. If a creature rooted by this ability takes fire damage, the effect also disappears as the webs burn away.

**Tactics:** The Giant Spider will attempt to Web Spray the closest target if it is not in melee range. Afterwards, it will move up and attack using poison bite whenever it can.

### Armored Spider — Grunt, DL F

A type of large spider that has evolved into having a thick armored carapace, giving it more bulk than other spider species. Found underground or in caves where a broodmother has set up her lair. **Weak against:** Guard Crush attacks.

| | |
|---|---|
| HP | 35 |
| AP | 2 |
| RP | 1 |
| Mana | 0 |
| Initiative | +2 |
| Evasion | 7/15 |
| Guard | 4/13 |
| Light attack | +3, 1d4+4 |
| Heavy attack | +3, 2d6+8 |
| Focus / Power / Agility / Toughness | 3 / 4 / 2 / 4 |
| Fitness / Cunning / Reason / Awareness / Presence | 3 / 3 / 1 / 2 / 1 |

- **Armored Chitin** — When using the Block reaction, gain +5 guard (Added into the stats already).
- **Spider Climb** — as above.
- **Threatening** — When making an opportunity attack, you are treated as having 4 higher Focus and Power.
- **Defensive Curl** (1 RP, Stance) — You folds yourself, entering a defensive stance. While in this stance, you can use the Block reaction for 0 RP. You cannot willingly end the stance and cannot make reaction attacks while on it. The stance lasts until the end of the current creature's turn.
- **Poison Bite** (1 AP, Full Pierce) — as above.

**Tactics:** The armored spider will move up and attacks the nearest enemy target, using Poison Bite whenever it can. If it gets targeted by an attack it will use Defensive Curl, then use Block every time it can while the stance lasts.

### Astral Spider — Grunt, DL F

A type of large spiders that has suffered from astral corruption, giving it teleportation abilities. Found underground or in caves where a broodmother has set up her lair. **Weak against:** Detection Abilities. Stealth +13.

| | |
|---|---|
| HP | 25 |
| AP | 2 |
| RP | 1 |
| Mana | 0 |
| Initiative | +4 |
| Evasion | 11/23 |
| Guard | 1/2 |
| Light attack | +4, 1d4+4 |
| Heavy attack | +4, 2d6+8 |
| Focus / Power / Agility / Toughness | 4 / 4 / 4 / 2 |
| Fitness / Cunning / Reason / Awareness / Presence | 2 / 4 / 1 / 2 / 1 |

- **Shimmer S** (name as printed) — You are permanently hidden until you attack or you are spotted with a perception check like normal (DC23).
- **Spider Climb** — as above.
- **Blink** (2 AP, Spell/Teleport) — You teleport to an empty space within range. The next basic Heavy attack you make has it AP cost reduced to 0.
- **Poison Bite** (1 AP, Full Pierce) — as above.

**Tactics:** The Astral Spider will start hidden and remain hidden until an enemy has moved the range of its blink. When that happens, it will Blink onto that target, choosing the least armored one if multiple targets are available, and attack it. After that, it will use Poison Bite each time it can.

### Hunter Spider — Elite (printed "Heroic Insects"), DL E

Human-sized arachnids that stalk their prey, ensnaring them in a binding web spray before lunging in for a venomous bite. Their potent toxin gradually weakens the victim, slowing their movements and wearing them down over time. 5x5 token size (medium monster). Perception +4, Stealth +8. **Strong against:** heavily armored enemies. Runs in trios or with 4–8 grunts.

| | |
|---|---|
| HP | 50 |
| AP | 4 |
| RP | 5 |
| Mana | 3 |
| Initiative | +5 |
| Evasion | 12/25 |
| Guard | 2/4 |
| Light attack | +5, 1d4+4 |
| Heavy attack | +5, 2d6+8 |
| Focus / Power / Agility / Toughness | 5 / 4 / 5 / 4 |
| Fitness / Cunning / Reason / Awareness / Presence | 5 / 4 / 2 / 4 / 2 |

- **Spider Climb** — as above.
- **Web Hunter** — When attacking a target that is Slowed or Rooted by webs, you gain Lock-On on your basic Light and Heavy Attack.
- **Venom Bite** (1 AP, Full Pierce) — You make a Light attack against the target. On damage, the target becomes Dazed. If the target is already dazed, it takes 5 full pierce poison damage instead.
- **Web Spray** (1 MP, 1 AP, Root) — as above.

**Tactics:** The Hunter Spider will first attempt to Web Spray the closest target if it's not in melee range. Afterwards, it will move up and attack them using its Venom Bite whenever it can.

### Rogue — Grunt, DL F

Shifty individuals that use trickery and dirty tactics to win battles; they exist in every race and society. The grunt version of the Assassin generic enemy. Stealth +9, Perception +7, Roguecraft +9. **Strong against:** parties with low RP; **weak against:** tanky parties.

| | |
|---|---|
| HP | 17 |
| AP | 2 |
| RP | 1 |
| Mana | – (blank) |
| Initiative | +4 |
| Evasion | 11/23 |
| Guard | 0/1 |
| Light attack | +3, 1d4+3 |
| Heavy attack | +3, 2d6+6 |
| Focus / Power / Agility / Toughness | 3 / 3 / 4 / 1 |
| Fitness / Cunning / Reason / Awareness / Presence | 3 / 4 / 1 / 2 / 2 |

- **Evasive Rogue** — You may use Evasive Maneuver for 0 RP instead of its normal cost.
- **Evasive Maneuver** (1 RP) — You move 5ft in any direction and do not trigger any Attacks of Opportunity from this movement.
- **Devastating Strike** (1 AP, Sure Hit/Full Pierce) — You make a Light attack against the target. Requirement: Target must have 0 RP remaining.
- **Improved Feint** ("o AP" as printed) — You do not provoke attacks of opportunity from the target.

**Tactics:** Rogues aim for the backline, targeting enemy mages or archers. They can slip past the frontlines using Feint and can avoid enemy attacks by using their 0 RP evasive maneuver. If an enemy is at 0 RP, they can move to that enemy and use their Devastating Strike on them.

### Assassin — Elite (printed "Heroic Humanoid"), DL E

While the original assassins come from the desert city of Telsin, the term has evolved since then: any stealthy individual who seeks to eliminate priority targets quickly and efficiently. They exist in the employ of all major nations, and people with a similar skill set are not hard to find in adventurer's guilds. The heroic version of the Rogue generic enemy. Stealth +13, Perception +15, Acrobatics +8. **Strong against:** parties with low perception and low defense; **weak against:** tanky parties.

| | |
|---|---|
| HP | 43 |
| AP | 4 |
| RP | 8 |
| Mana | 0 |
| Initiative | +6 |
| Evasion | 13/27 |
| Guard | 1/3 |
| Light attack | +5, 1d4+5 |
| Heavy attack | +5, 2d6+10 |
| Focus / Power / Agility / Toughness | 5 / 5 / 6 / 3 |
| Fitness / Cunning / Reason / Awareness / Presence | 3 / 8 / 2 / 4 / 3 |

- **Stealthy** — You start the battle in stealth (10+Your stealth skill bonus) unless spotted or visible before the battle starts.
- **Slippery** — You may use the Disengage action for 0 AP.
- **Backstab** (3 AP, Sure Hit/Full Pierce) — You make a Heavy attack against the target. Requirement: Target must be unaware of you.
- **Devastating Strike** (1 AP, Sure Hit/Full Pierce) — as above.
- **Evasive Maneuver** (1 RP) — as above.

**Tactics:** Assassins aim for the backline, targeting enemy mages or archers. They aim to creep up while stealthed, then go in for a backstab. Once they're on a target, they will keep attacking that target, using Evasive Maneuver aggressively if needed. If they get swarmed, they will use the disengage action and retreat to wait for a better opportunity to strike again.

### Animal Summoner (Spider Only) — Elite (printed "Heroic Humanoid"), DL E

The process of animal summoning is usually done by Fae, but any mage can learn it if they are in tune with nature. The summoner shields itself behind summoned beasts and commands them from range. Negotiation +11. **Weak against:** AoE attacks. Malias Cain (posing as Haldren Valeryn) is the module's Animal Summoner.

| | |
|---|---|
| HP | 52 |
| AP | 4 |
| RP | 7 |
| Mana | 4 |
| Initiative | +5 |
| Evasion | 12/25 |
| Guard | 2/4 |
| Light attack | +4, 1d4+4 |
| Heavy attack | +4, 2d6+8 |
| Focus / Power / Agility / Toughness | 4 / 4 / 5 / 4 |
| Fitness / Cunning / Reason / Awareness / Presence | 2 / 3 / 3 / 3 / 6 |

- **Animal Shield** — When a creature you summoned is within 5ft of you, you may change the target of any attack targeting you to that creature instead. Only works if the creature isn't already targeted as part of the attack.
- **Summon Beast** (1 AP, Summon) — You summon a Wolf, Boar, Giant Spider or Cheetah (Chosen randomly). This creature is friendly to you and you may direct its actions in combat. It acts at initiative 0. It lasts until the end of the encounter, or until either your or its HP reaches 0 or lower, after which it immediately disappears.
- **Empowered Beast** (1 MP, 1 AP) — You empower a chosen animal, granting them +2 maximum AP and AP recovery until the end of the encounter. Requirement: Target must be summoned by you.
- **Bestial Command** (3 AP) — The target may immediately spend their AP as if they had taken their turn. Requirement: Target must be summoned by you.

**Tactics:** The summoner spends the first action of its turn casting Summon Beast. After that, it will use Empower Beast if none of the animals are currently empowered. If there is an empowered one, it will use Bestial Command on that creature, assuming the creature is able to attack. If the summoner is attacked, it will most likely use the animal shield ability to redirect the attack unless the summoner is high on HP/RP and the attack would kill the animal.

### Arachnera — Boss (printed "Boss Humanoid"), DL C

Fearsome monsters with the upper body of a human and the lower half of a massive spider. The original Arachnera was a gifted weaver who challenged the gods with her artistry and was transformed into a monstrous being. Those afflicted by the Curse of Arachnera are doomed to transform into a spider abomination, fueled by intense emotions directed towards others — the only way to resist is to acknowledge your flaws and embrace humility. Perception +12, Stealth +8; speed 25 ft; 2x2 (10x10 ft.) token size. **Strong against:** heavily armored and dodgy enemies; **weak against:** Fire and far-moving enemies.

| | |
|---|---|
| HP | 135 |
| AP | 4 |
| RP | 7 |
| Mana | 10 |
| Initiative | +5 |
| Evasion | 12/25 |
| Guard | 7/15 |
| Light attack | +6, 1d4+5 |
| Heavy attack | +6, 2d6+10 |
| Focus / Power / Agility / Toughness | 6 / 5 / 5 / 4 |
| Fitness / Cunning / Reason / Awareness / Presence | 5 / 4 / 4 / 6 / 3 |

- **Armored Chitin** — as above.
- **Spider Climb** — as above.
- **Web Hunter** — as above.
- **Summoner Variant** — Replaces the Webbing Action with the Summon Beast Action (Giant Spider Only)
- **Venom Bite** (1 AP, Full Pierce) — as above.
- **Pincer Attack** (0 RP, Combo) — When you hit a target with your Venom Bite, you can follow it up with two Light Attacks.
- **Web Spray** (1 MP, **2 AP** as printed) — as above.
- **Spider Web** (1 AP) — You cover a 30x30ft square surface in webs. All creatures in the webbed area become slowed. The webs last until this ability is used again, or until the webs take fire damage on which they are immediately destroyed. Any creature touching the webbing when it is lit on fire becomes Burning 10. Any creature that ends their turn in the webbed area becomes rooted. This lasts until they or an ally spends 4 AP to free themselves. After a unit is freed from the webs, they cannot become rooted by the same web until the end of their next turn. If the webbing is destroyed, a rooted creature is also immediately freed.
- **Mana Razor** (1 MP, 0 AP) — Until the end of your turn you gain Mana Razor granting your basic attacks an additional 60 ft range. Augmenting melee attacks with this ability makes them into ranged attacks.
- **Summon Beast (Giant Spider Only)** (1 AP, Summon) — as above.

**Tactics:** The Arachnera begins their turn by using Webbing. Afterwards, it will move and attack with a Poison Bite whenever it can. If there are more than one enemy it will use its Web Spray and either: move away or attack with its Poison Bite. It will also try to climb up walls or crawl on ceilings when it can. For its Summoner Varian it will begin by Summoning a Giant Spider and then it will move and attack with a Poison Bite.

---

## Items & Rewards

### Equipment table (as printed)

| Item | Clim | Condition |
|---|---|---|
| The Herbalist Catalogue | 30 | Summoner Captured / Arachnera Slain |
| Staff (Light) | 200 | Summoner Captured / Arachnera Slain |
| Backpack | 30 | Rookie Alive |
| Sword (Light) | 150 | Rookie Alive |
| Crossbow (Light) | 150 | Rookie Alive |
| 3x Military Rations | 40 each | Rookie Alive |
| Pickaxe | 50 | If Found |
| Herbal Plants Material Components | 500 | Plant Gathering Completed |
| Iron Ore Material Components | 1000 | Ore Mining Completed |
| Grappling Hook Artifice | 500 | Assassin Captured |
| Saboteur Thread Daggers (Light) | 200 | Assassin Captured |
| (3/3) Flashbang Flask | 250 | If not used (Assassin Captured) |
| (3/3) Smoke Flask | 150 | If not used (Assassin Captured) |

**Clim notes (as printed):** found items convert to Clim and are split among the party members; mundane (non-Artifice) items are not duplicated nor included; NHC items included. **Maximum Clim 1,000 Clim Total Each.**

### Character Rewards (as printed)

- **Advancement:** Character's that participate and finish this adventure episode earn **200 Experience Points**.
- **Findings table:** Plant Gathering Completed 150 Clim; Ore Mining Completed 150 Clim; Map Outlining Completed 150 Clim; Rookie Alive 150 Clim; Assassin Captured 200 Clim; Summoner Captured / Arachnera Slain 300 Clim.
- **Story Awards:** The Web Of Lies / A Fool's Dream / Assassin's Greed / An Ancient Malice (conditions in `the-web-of-lies-bootstrap.json`).
- **Game Master Rewards:** for running this adventure, you earn a GM Reward. See The Lyrian Chronicles: Unofficial West Marches Guide for more information.

### Artifice Items (Appendix 8 — one PC keeps if found)

- **Web Flask** (500 Clim) — A flask that when thrown coats a 20x20 feet area in sticky webs. Anyone walking through it becomes Slowed and any creature ending its turn inside of it becomes Rooted for 1 turn.
- **Armor (Spidersilk)** (1000 Clim) — An armor modification in which the armor is made from fine spider silk. Very light and flexible, but burns quickly. Can only be used on Light armors. Reduces the Agility penalty by 1; the wearer takes double damage from Fire. (Gathered via Gather Parts after the Giant Spider Ambush — modifications for the entire party.)

### Custom Items (Appendix 8)

- **Pickaxe** (50 Clim) — A T-shaped hand tool (pointed end + broad flat axe blade). When "activated": +5 to all Fitness (Athletics) and Awareness (Survival) checks, and any other related skill checks.
- **Snake Poison Vial** (500 Clim) — Coats one slashing/piercing weapon or up to five pieces of ammunition (1 AP): a target hit must make a DC 15 Toughness save or take 1 Full Pierce Earth (Poison) damage and become dazed at the start of each of their turns for 1 hour. Removed by a DC 15 Awareness (Medicine) check using a Medical Kit or an Antidote Shot Potion. Does not stack per target.

### Skill Encounter appendix items (Rudell's kit)

- **Grappling Hook** (Artifice, 500 Clim) — pins + 40ft rope, supports 4-person weight.
- **Flashbang Flask** (250 Clim) — 25x25ft Dazed, 40ft throw.
- **Smoke Flask** (150 Clim) — 15x15ft LOS block, ends start of next turn, 20ft throw.

---

## Conversion Notes

### Engine anchor & difficulty

- **Party Spirit Core 1000 (danger F)** — the module is a "Beginner Level" one-shot whose Adventure Information grants "1000 EXP, 3 Interlude Points, 3000 Clim, and 300 EXP for Breakthroughs" to characters without one. The engine anchor is party SC 1000 (danger F) — the same anchor as Fort Caen.
- The printed "Difficulty: F - D Rank" and the header "APL 10" vs the primer "APL of 8th" are 5e idioms kept as printed; the Lyrian tier bands carry the difficulty instead (encounter presets are all `easy` at SC 1000 — the rosters' party-balance cost: 5 grunts / 1 heroic / 1 heroic + 3 grunts per 4-PC party).

### Skill-check mapping (module skill → Lyrian main skill)

| Module check | Lyrian skill | Sub stat | DC |
|---|---|---|---|
| Famous Professor | History | Reason | 15 |
| Negotiation Offers | Negotiation | Presence | 15 |
| Somethings Strange | Insight | Awareness | 25 |
| Fake Certificate | Insight | Awareness | 15 |
| The Assassin | Perception | Awareness | 20 |
| The Assassin (intent) | Insight | Awareness | 25 |
| Hidden Beneath | Perception | Awareness | 10 |
| Web identification | Common Knowledge | Reason | 15 |
| Curiosity Killed The Cat | Perception | Awareness | 15 |
| Plant Gathering | Perception / Survival | Awareness | 10 (escalating +5, max 20) |
| Ore Mining | Athletics / Survival | Fitness / Awareness | 15 |
| Map Outlining | Common Knowledge / Perception | Reason / Awareness | — (real-world puzzle) |
| Spot the spiders | Perception | Awareness | 15 |
| Hide And Seek | Stealth | Cunning | 15 (group) |
| What Lies Ahead | Negotiation | Presence | 15 |
| Rudell's claims | Insight | Awareness | 25 |
| Haldren's accusation | Insight | Awareness | 20 |
| Enri's denial | Insight | Awareness | 15 |
| Curse Of Arachnera | Negotiation | Presence | 20 |
| Great Escape turns | Acrobatics / Survival / Common Knowledge / Insight / Athletics / Perception | mixed | per idea (10/15/20/25 guidance) |

### Name spellings

| Source spelling | Canonical spelling | Notes |
|---|---|---|
| Malus Cain (3 occurrences in the source DOCX: L496, L515, L1570) | Malais Cain | Primary spelling from the bio (L201) and the Final Confrontation (L693) |

### Printed-vs-derived (what rides verbatim)

- **Printed stat blocks are canon.** The module prints no numeric blocks for the three NPCs (profile-only; the engine HP floor 20 applies until a GM fills a real block in) — their combat forms are the bestiary generic blocks (`stat_block_ref`: animal-summoner / rogue / assassin).
- **Printed totals outside the tier bands are kept as printed:** Rogue 11 (< 13 grunt floor), Animal Summoner 17 (< 18 heroic floor), Arachnera 20 (< 22 boss floor). `generateLyrianEnemy` redistributes to the tier bands when spawning; the printed block rides in the preset `printed` field and the behavior text.
- **Printed two-value Evasion/Guard pairs** (e.g. Hunter Spider "Evasion: 12/25", Arachnera "Guard: 7/15") are module-internal (base / reaction) and kept as printed in the `dodge`/`guard` fields. The Armored Spider's printed base Evasion 7 diverges from 7+Agility (2 = 9) — kept as printed.
- **Printed typos ride verbatim:** the Giant Spider's Web Spray keyword "R00t", the Rogue's Improved Feint cost "o AP", the Astral Spider's "Shimmer S", the Arachnera's tactics "Summoner Varian", the Giant Spider's "preys on regular people" summary.
- **"Mana Cost: N MP" strings** are kept verbatim; `parsePresetEnemyCost` only parses "mana" (the Skywrecked Fireblade '1 MP' precedent — `manaCost` stays null, the string rides in `otherCosts`).
- **Race mapping:** the module prints no races for the bestiary monsters — the category map applies (beast → Beast, bandit → Human). The Arachnera prints "Boss Humanoid" but is grouped with the spiders under Running the Monster (category beast → race Beast). NPC races are printed: High Fae (fae), Catfolk (chimera), Ancient Marionette (youkai) — v0.13.3 ancestries.
- **Classes:** the printed roles map to catalog classes Summoner / Rogue / Assassin (v0.13.3).
- **Keyword refs** resolve against the v0.13.3 catalog (`full-pierce`, `root`, `stance`, `spell`, `teleport`, `sure-hit`, `combo`, `summon`); module-only strings are kept verbatim with the mapping logged at seed time.
- **The Giant Spider takes the printed species name** (Gigas Arachnidia) as its preset id (`gigas_arachnidia`) because the 5e-anchored `giant_spider` staple already owns that key.
- **Encounter rosters:** the seeded `giant_spider_ambush` carries the fixed printed composition (2 Giant + 2 Armored + 1 Astral); the GM may add Giant Spiders up to a maximum of 9 (the module's dice alternative 2d4+4, minimum six, rides in the scene notes). `chasm_of_malice` seeds the printed opening formation (Animal Summoner + 3 Giant Spiders); the GM swaps in the `arachnera` template on the transformation.
- **Great Escape mechanics:** Event HP = `7 + 1 * (players - 2)` (the module's "7 (2 players, +1 per additional player)"); the Hazard Counter 3 is the fail state at 0; "On Turn: Reduce the Hazard Counter by 1" → `onTurnHazardReduction: 1`; "On Critical Failure: Reduce the Hazard counter by 1" → `onCritFailHazardReduction: 1`; the seeded Event DC is the average_idea tier (15) of the printed 10/15/20/25 guidance (the Fort Caen goblin-chase convention).
- **Rewards mapping:** the module's reward table is conditional; the seeded quest carries `rewards.experience = 200` (the printed advancement), `clim = 1000` (the printed Maximum Clim total each), `interludePoints = 0` (the module prints none). The full fee / findings table / equipment lists ride in the quest description and the bootstrap `rewards` block.
- **Coordinates:** the module prints none; the seeder uses deterministic rough geography (north = up; party starts at the Fairy Dust Tavern, south-east of Sylvan).