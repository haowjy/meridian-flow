# Diagram rendering contracts

## Start here

- [provider catalog](../diagram-providers.ts)
- [Mermaid boundary](../mermaid-render.ts)
- [SVG admission](../sanitized-svg.ts)
- [render surface](../DiagramBody.tsx)

Theme Mermaid from computed `rgb()` values of the design tokens at render time
so palette changes repaint existing markup. Rejected: `oklch()` strings
(Mermaid's parser rejects them), authored hex tables (a parallel color table),
and CSS custom properties (opaque to Mermaid's JS color derivation).
