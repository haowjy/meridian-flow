# Project shell under held requests

Run `./mf seed tools/mf/fixtures/chat-timing.json` for two chats on the owned mock stack.

- Hold a project create response and watch navigation: the destination paints pending, without briefly loading a missing project.
- Hold Work goal update, archive the Work from a second client, then release. A late answer must not resurrect the old Work screen.
- Hold the account-settings request: panes that need account data must not paint an editable default.
- During a frame handoff, trigger a second move before the destination binds. The first paint-held frame stays until replacement content can take it over; it isn't a second interactive editor.
- Open the chat list beside chats with different timestamps. Complete a reply in the older one, then produce a hidden Work update and a background child completion. The reply moves the row, the latter two do not. Trash the direct child; a fork must still show inherited history after its source is trashed.
