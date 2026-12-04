# Round trip through the shape and the binding

```sh
pnpm --filter @meridian/loro-prosemirror exec tsx .context/qa/round-trip.probe.ts
```

The real-schema fixtures exercise comments on images, derived empty cells, overlapping
marks and an unstyled U+FFFC. Watch for lost marks or write-back ops produced by reading
unchanged content. The stand-in view can hold a peer batch during composition; it does not
verify a browser or IME. For press and Undo races use [the seeded probe](block-changes-fuzz.md).
