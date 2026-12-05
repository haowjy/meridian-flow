import { runStackScript } from "../stack-script.mts";

process.exitCode = await runStackScript(new URL("./check.sh", import.meta.url));
