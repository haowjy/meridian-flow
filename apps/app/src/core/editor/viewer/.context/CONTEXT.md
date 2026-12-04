# Viewer contracts

## Start here

- [pointer and zoom lifetime](../pan-zoom-viewer.ts)
- [bounds](../viewer-math.ts)
- [measuring content](../content-size.ts)

Size the wrapper before fitting. On resize preserve writer pan/zoom rather
than refitting a view they changed. Wheel handling is non-passive so it can
stop page scroll. Pinch uses the centroid and mean distance to avoid choosing
a new gesture pair when a third finger lands.

## Rejected: `svg-pan-zoom`

Its pinch is broken (it predates Pointer Events) and it strips `viewBox`. Its
`beforePan`/`beforeZoom` veto hooks have no use here that `minScale` and `maxScale`
don't cover.
