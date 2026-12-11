# Landing page state machine

## Start here

- [transport](../transport.ts)

Whether the landing page is scrolling its story by itself.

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
- Any interruption also cancels the glide after "Send answer".
