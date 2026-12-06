import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { BashFileChange } from "@meridian/contracts/threads";
import {
  bashFailed,
  bashResult,
  stringInput,
  type ToolView,
  toolInputObject,
} from "@meridian/thread-client";
import { ExpandableProse } from "./ClippedExpand";
import { CommandTitle } from "./CommandTitle";
import { descriptorFor, toolActivityPhrase } from "./command-descriptor";
import { documentDisplayName } from "./document-display-name";
import { Part } from "./mcp-renderers";
import type { ToolRenderer } from "./tool-renderers";

export const BASH_RENDERER: ToolRenderer = {
  title: (tool) => {
    if (tool.isError) return descriptorFor(tool).failureVerb();
    const { verb, parameter } = toolActivityPhrase(tool);
    return (
      <CommandTitle
        verb={verb}
        parameter={parameter ? <span className="min-w-0 truncate">{parameter}</span> : undefined}
      />
    );
  },
  expand: (tool) => {
    const command = stringInput(toolInputObject(tool), "command");
    if (!command && !bashResult(tool.result)) return null;
    return () => <BashDetail tool={tool} />;
  },
};

function changeLine(file: BashFileChange): string {
  const name = documentDisplayName(file.path);
  switch (file.change) {
    case "edited":
      return file.failed ? t`Couldn't save ${name}` : t`Edited ${name}`;
    case "created":
      return file.failed ? t`Couldn't create ${name}` : t`Created ${name}`;
    case "folder":
      return file.failed ? t`Couldn't create ${name}` : t`Created folder ${name}`;
    case "moved": {
      const from = documentDisplayName(file.from ?? file.path);
      return file.failed ? t`Couldn't move ${from}` : t`Moved ${from} to ${name}`;
    }
    case "deleted":
      return file.failed ? t`Couldn't delete ${name}` : t`Deleted ${name}`;
  }
}

function BashDetail({ tool }: { tool: ToolView }) {
  const command = stringInput(toolInputObject(tool), "command");
  const result = bashResult(tool.result);
  return (
    <div className="space-y-[var(--chat-space-inline)]">
      {command ? (
        <Part label={<Trans>Command</Trans>}>
          <Monospace text={command} />
        </Part>
      ) : null}
      {result?.files.length ? (
        <Part label={<Trans>Files</Trans>}>
          <ul className="space-y-0.5">
            {result.files.map((file, index) => (
              <li
                key={`${index}:${file.change}:${file.from ?? ""}:${file.path}`}
                className={file.failed ? "text-sm text-destructive" : "text-sm text-foreground"}
              >
                {changeLine(file)}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {result?.stdout ? (
        <Part label={<Trans>Output</Trans>}>
          <Monospace text={result.stdout} />
        </Part>
      ) : null}
      {result?.stderr ? (
        <Part label={<Trans>Messages</Trans>}>
          <Monospace text={result.stderr} />
        </Part>
      ) : null}
      {result && result.exitCode !== 0 && bashFailed(tool) ? (
        <p className="text-xs text-muted-foreground">
          <Trans>Exit code {result.exitCode}</Trans>
        </p>
      ) : null}
    </div>
  );
}

function Monospace({ text }: { text: string }) {
  return (
    <ExpandableProse more={<Trans>Show more</Trans>}>
      <pre className="whitespace-pre-wrap break-words font-mono text-xs text-foreground">
        {text}
      </pre>
    </ExpandableProse>
  );
}
