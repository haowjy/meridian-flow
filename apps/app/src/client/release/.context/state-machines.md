# Release machine

## Start here

- [release comparison](../release.ts)
- [`AppStatus`](../../../components/app/AppStatus.tsx)
- [`installReleaseWatch` caller](../../../routes/__root.tsx)
- [pending command delivery](../../commands/driver-context.tsx)

Show release status beside "Not sent"; a deployment doesn’t settle pending sends.

```mermaid
stateDiagram-v2
  [*] --> current
  current --> update_available: an answer's release id differs from this bundle's
  update_available --> must_reload: own protocol is below the server's minimum
  current --> must_reload: own protocol is below the server's minimum
  current --> must_reload: a lazy chunk fails to load (vite:preloadError)
  update_available --> must_reload: a lazy chunk fails to load
  current --> must_reload: a room refuses this client's schema (client-schema-superseded)
  update_available --> must_reload: a room refuses this client's schema (client-schema-superseded)
  current --> must_reload: the server answers a command's resolve with 400
  update_available --> must_reload: the server answers a command's resolve with 400
  must_reload --> [*]: reload, once the writer has paused (at once after a chunk failure)
```

The server advertises compatibility; it doesn't reject an old tab. Unknown and
dev release IDs aren't evidence of an update. An incompatible tab holds
journaled commands until it can reload without interrupting typing, IME
composition or a send. A missing chunk skips the idle delay, not the other
fences, and still throws; swallowing the import error would break render.

Persist one automatic reload per client/server release pair so a stale bundle
can't loop. If the guard is present, lift the send hold and leave manual Reload
available.
