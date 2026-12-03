# Package fetch and import

Run the offline probe:

```sh
pnpm test:probes -- package-fetch
```

The fake GitHub serves a generated 4 MB repository. Lowering any one fetch limit names
that budget in the error before the whole archive is read. Smaller fixtures check that
Inspect writes nothing, chooses the highest version tag instead of HEAD, uses the same
commit for Import, and doesn't share cached trees across credentials. They also check
that a hand-made folder survives, two Imports end in one package, adding a skill keeps
the original one, and both Agent levels save. README-only and broken or newer manifests
land as files with Save findings. Unsafe destination spellings stay out.

On a running stack with a project, run:

```sh
./mf package inspect https://github.com/anthropics/skills
./mf package import https://github.com/anthropics/skills
./mf package import https://github.com/mattpocock/skills
./mf package import https://github.com/anthropics/skills --all-projects
./mf package import https://github.com/mattpocock/skills --all-projects
```

Inspect prints the fetched tree, the commit, the review list and the findings. Imports
print each package's Save outcome. Repeating an Import with no local changes should
show the same folder with no new saved changes. Open a chat in the project and type
`/pdf`: the picker should offer the imported skill without another Save.
