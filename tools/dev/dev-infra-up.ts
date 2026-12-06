#!/usr/bin/env -S node --import tsx
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { ensureDevInfraUp } from "./lib/dev-infra";

ensureDevInfraUp(resolveCurrentRepoRoot());
