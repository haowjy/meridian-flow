# server/lib

Composition root and transport infrastructure. Domains do not import from here.
Read the [composition and transport contracts](.context/CONTEXT.md) before changing them.

- Accept a rejected WebSocket upgrade, then close; Nitro dev cannot safely return a non-101.
  Send an error frame first only if the protocol defines one. Register classifier close pairs in
  `WS_CLOSE`; transport-local closes stay local.
