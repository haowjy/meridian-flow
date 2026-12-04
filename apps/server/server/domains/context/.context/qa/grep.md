# Search at vault scale and after a write

Generate the 450-document fixture with `node tools/mf/fixtures/grep-scale.mjs`, then load it with `./mf seed <file>`. Add long text without spaces and a sentence-heavy file for slow searches. Watch the 20 s search budget; check `/readyz` and an ordinary search in another chat while it runs.

Mock a `write` followed by `grep` in one reply to catch stale projections. Repeat with a draft-only token: it must stay out of live/No Work results. Read a passage first and check that a later grep uses the same paragraph numbers. Restrict the Agent's document access and check that unreadable matches don't change counts, including early-stop lower bounds.
