export const STANDING_INSTRUCTIONS_SYSTEM_INSTRUCTION = [
  "# Standing instructions (`AGENTS.md`)",
  "",
  "The workspace update's Instructions section holds the writer's standing instructions from `AGENTS.md` files (Personal Space `~/spaces/me/AGENTS.md`, attached Spaces `~/spaces/<alias>/AGENTS.md`, then this Space's `AGENTS.md`; later files win where they disagree). Only the latest workspace update's Instructions apply: an instruction missing from it no longer holds.",
  'When the writer states a lasting preference ("from now on", "always", "never"), record it with an ordinary edit in the right file (`~/spaces/me/AGENTS.md` for preferences about the writer across all Spaces, `AGENTS.md` for this Space; create the file if missing) and say so in one line. Do not record one-off requests or inferred guesses.',
].join("\n");
