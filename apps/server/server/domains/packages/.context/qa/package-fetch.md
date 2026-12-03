# Package fetch, import and update

Run the offline probe:

```sh
pnpm test:probes -- package-fetch
```

The fake GitHub serves a generated 4 MB repository. Lowering any one fetch limit names
that budget in the error before the whole archive is read. Smaller fixtures check that
Inspect writes nothing, chooses the highest version tag instead of HEAD, uses the same
commit for Import, and doesn't share cached trees across credentials. They also check
that a hand-made folder survives, two Imports end in one package, adding a skill keeps
the original one, and both Agent levels save. Inspecting an existing account import from a
project does not count its own names or already-held dependencies. README-only and broken or newer manifests
land as files with Save findings. Unsafe destination spellings stay out.

The dependency fixtures install A with one skill from a nested Base package, then B with a
second skill from the same Base, without requesting A from GitHub. A conflicting import
lands with one unresolved dependency warning on its import record, and an independent C
still brings its own dependency. A missing repository also leaves the import's files with
a warning. Removing Base's import record makes it a hand-made folder: another Import
neither overwrites it nor writes a second copy.

The update fixture serves two versions of one repository and checks each file rule:
unchanged, replaced, kept edited, stayed deleted, created, kept collision, removed and kept
after upstream removal. It reads the new baseline through the catalog's two read methods,
checks that Update left Save alone, and repeats Update without writing. Undo preserves edits
made after Update, removes untouched creations and recreates deleted files. A missing baseline
keeps writer text and disables Undo. The probe also covers a refreshed marketplace plugin, a
shared dependency that moves with its requester, dependency additions and removals undone as
one group, and an unrelated resolver clash.

On a running stack with a project, run:

```sh
./mf package inspect https://github.com/anthropics/skills
./mf package inspect https://github.com/anthropics/skills --all-projects
./mf package import https://github.com/anthropics/skills
./mf package import https://github.com/mattpocock/skills
./mf package import https://github.com/anthropics/skills --all-projects
./mf package import https://github.com/mattpocock/skills --all-projects
./mf package import https://github.com/haowjy/creative-writing-skills
```

Inspect prints the fetched tree, the commit, the review list and the findings. Imports
print each package's Save outcome. Repeating an Import with no local changes should
show the same folder with no new saved changes. Open a chat in the project and type
`/pdf`: the picker should offer the imported skill without another Save.

The writing pack should save `meridian-base` and `writing-sync` alongside it. Start a
Muse chat using the imported Agent, ask it to send a short draft to Critic, and check
that the child finishes and returns its report.

## Automatic writing pack

On an owned stack, block the server's requests to GitHub and sign in as a new account.
Send `GET /api/auth/me`, `GET /api/projects`, and `GET /api/agents` together before
opening Home. Those requests should finish without waiting for Import. The Agent
picker should then offer General, Muse, and Spark. General is the only built-in;
the other Agents come from the saved account import. Check that there is one copy
each of `creative-writing-skills`, `meridian-base`, and `writing-sync`. Inspect from
the Import dialog should still need GitHub.

Repeat with a new account that already has a hand-made
`~/.mars/packages/creative-writing-skills/` folder. The hand-made files should
survive and one numbered import should appear beside them. Remove that import and
sign in again: it should stay removed.

With a full pack installed, restart the server and time the first
`GET /api/agents/files` for that account. Check the HTTP status, package folders
and saved Agent and skill rows, not just the elapsed time.

For a chat bound to the old built-in Muse, send a turn after booting a server
without the old built-in files. The chat should still reply on its retained Agent.
