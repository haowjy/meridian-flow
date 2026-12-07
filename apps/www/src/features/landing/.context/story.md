# The landing page story

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [film](../film.ts)
- [story copy](../story.ts)
- [scene timing](../timeline.ts)
- [card progression](../card-store.ts)

The scroll film shows a writer and a team of agents writing the Prologue of a
fictional serial, *The Long Reckoning*, in a drawing of the app. This page is the
story's canon and the choices its effect depends on. Read it before changing any of the
page's story copy.

[`story.ts`](../story.ts) holds the story and most of the page's copy: the four character
pages with their Writer's notes, the world and place pages, the Prologue lines,
the card's question, the System boxes, the end screen and the section
headings. [`LandingPage.tsx`](../LandingPage.tsx) and
[`ProductPlaceholder.tsx`](../ProductPlaceholder.tsx) hold the rest. Facts in
[`story.ts`](../story.ts) are canon. [`prologue.md`](prologue.md) is the Prologue the page excerpts. Where
the two differ, [`story.ts`](../story.ts) is what ships; bring the prose in line.

## Premise

The serial is LitRPG with a time loop, written for Royal Road and web serial
readers, who know the genre's tropes and reward a familiar setup with a real
turn.

The Cold Fire came over the north on a clear night in spring. It is the breath
of a beast in the ice, and it spreads a little further south each night while
the sun comes up colder. The four peoples sent armies north first; none came
back. Then each people sent its strongest, and those four are the party.

On the ninth night they find the beast, and it is a dragon. They hurt it, and
it kills three of them. Over the last one standing, a blue System box opens,
the death box. Its text, "You died.", is `SYSTEM.death` in [`story.ts`](../story.ts). The
dragon eats light, so it turns to the box, the brightest thing on the ice, and
breathes on it, burning the box and the survivor. The survivor wakes
where they stood on the first night of the Cold Fire, with the unique skill
Rekindle.

The page aims for impact, not a twist. To this audience a dragon at the end of
the road and a death loop are both familiar, so neither surprises, and no beat
should be written to. What lands is the cost: the visitor meets the four at the
campfire, watches three of them die, picks the survivor, and reads that
survivor's last words. The Rekindle button lets the visitor loop it themselves,
and every pick leaves three others dead.

## The loop

- The survivor wakes on the first night of the Cold Fire, about forty days
  before the ninth night. The Prologue's dates set the span: barley stops by
  the tenth day, the armies go and vanish, then the four walk nine days north
  from the last Kessa camp.
- Memory and what the survivor has learned to do carry over. Levels reset.
- Everyone else is alive again and has never met the survivor. Only the
  survivor remembers. The beast doesn't remember either, which makes it
  learnable.
- The loop ends when the beast dies. The loop count is unlimited and never
  shown.
- Rekindle is unique: nobody else has it. A loop power every System user had would take
  away what makes the survivor special.

## The four

Any of the four can be the survivor. Each has a reason to live and a different
book after the Prologue, so the card has no right answer and marks none as
recommended. The shared text is told as "we" and names no narrator, because the visitor
hasn't picked yet; each ending switches to the survivor's "I".

| | People | Skill | Physical detail |
|---|---|---|---|
| Tam | Human, Harl, 17 | `[Spark]` | Burn scars from his right hand to the elbow |
| Sigrun | Dwarf, Ansgard, 140 | `[Ward Rune]` | Ward runes cut down both forearms |
| Maren | Elf, Vell, 1,040 | `[Mending Hymn]` | Blind since she was six |
| Oskar | Beastkin (bear-blooded), the Kessa steppe, 38 | `[Sense Fear]` | Half his left ear gone |

The pages carry the film's continuity catch: Tam's page says his spark won't catch
in deep cold, the Continuity-checker finds the draft putting one in the dragon's
eye anyway, and Muse fixes it with Sigrun's ward, which warms the air it shields. Each of the four keeps a secret in their Writer's notes in
[`story.ts`](../story.ts); the survivor learns them by reliving the nine days.

Each survivor's last line on the page is their reaction to dying, typed before
anyone knows about the loop. It never introduces the speaker: nobody dying
says who they are. It answers the survivor's card pitch, the only thing the
visitor has read about them, because on the page it follows straight after
"You died.": a line that leans on the full Prologue (the song, the field)
means nothing there.

## World the page establishes

- **The System** has always existed. Everyone has a level, skills and a tag;
  blue boxes announce them, read aloud to anyone who can't see. It has never
  told anyone what to do or talked like a game, so the death box is the first
  of its kind. Something has taken hold of the System: it wrote that box, and it
  wants the beast dead.
- **The beast** has no tag and no level: the System doesn't see it. Its breath
  is the Cold Fire. Only the Kessa song says dragons exist, and everyone else
  calls it a myth.
- **The road north** runs Harl, Ansgard, Vell, the Kessa steppe, then the ice
  the Kessa call the Greenlands. Tam comes from the furthest south, which is
  why the others join one at a time.
- **The first armies** sit frozen in the snow five days north of the last Kessa
  camp, still listed by the System as *Missing*.

## Writing for the film

Read [the timeline](../timeline.ts) for beats and keep the fork unresolved until
the visitor's pick. All four must char to the same silhouette in the fight,
or the visitor will see a survivor before choosing. Skipping may assign any of
the four; never mark a recommended choice. Don't count loops or preview deaths
with Alive labels: the setup should make readers care about the people, not
announce the mechanism. The death box is part of the story, not a tutorial completion cue or a headline.

The Knowledge Base follows the real folder tree, with World containing Places.
The Writer's notes hold each character's secrets; no separate Spoilers or
Series Bible page. Follow the Vocab page's spellings.
