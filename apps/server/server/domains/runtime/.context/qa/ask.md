# Answer a question after a dropped send

Run `pnpm test:probes ask` on an owned mock stack for the open question and duplicate resolution. In the browser, drop only the `ask.answer` WebSocket frame, then restore sends and Retry: the submission resolves once. If another tab answers first, reloading must return this tab's held words to its composer.
