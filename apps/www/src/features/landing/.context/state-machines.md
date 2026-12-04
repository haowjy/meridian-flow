# Landing page state machine

## Start here

- [film](../film.ts)
- [story copy](../story.ts)
- [scene timing](../timeline.ts)
- [card progression](../card-store.ts)

The public landing page tells a short story as the visitor scrolls. This machine is whether
the page is scrolling that story by itself (`AutoplayState` in `../transport.ts`). The state
is mirrored to `html[data-auto]` for styling and to the play button's label.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> playing: play
  playing --> paused: pause, any pointer, key, wheel or touch, or the page scrolled by itself
  paused --> playing: play, resuming from the scroll position
  playing --> done: the story's time runs out
  done --> playing: play, from the top
```

- **The visitor always wins.** Any input pauses playback, and so does a scroll position that
  moved more than a few pixels between frames without the transport moving it.
- **Resume starts where the page is**, not where playback stopped: the time is recomputed from
  the scroll position. At the end of the page, or after `done`, play starts again from the top.
- The movement after the story's "Send answer" button is a separate flag (`glide.active`),
  cleared by any interruption.
