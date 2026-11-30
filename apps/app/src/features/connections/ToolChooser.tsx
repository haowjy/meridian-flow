import { Trans } from "@lingui/react/macro";
import type { McpToolView } from "@meridian/contracts/mcp";
import { useId, useState } from "react";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { Switch } from "@/components/ui/switch";

export function ToolChooser({
  tools,
  initial,
  pending,
  error,
  onSave,
  onCancel,
}: {
  tools: readonly McpToolView[];
  initial: ReadonlySet<string>;
  pending: boolean;
  error: string | null;
  onSave: (names: string[]) => void;
  onCancel?: () => void;
}) {
  const [chosen, setChosen] = useState(() => new Set(initial));
  const toggle = (name: string, on: boolean) =>
    setChosen((current) => {
      const next = new Set(current);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  const names = tools.filter((tool) => chosen.has(tool.name)).map((tool) => tool.name);
  return (
    <div className="space-y-3">
      {tools.length === 0 ? (
        <p className={role.emptyLine}>
          <Trans>This server lists no tools.</Trans>
        </p>
      ) : null}
      {tools.length > 0 ? (
        <ul className="space-y-1">
          {tools.map((tool) => (
            <ToolLine
              key={tool.name}
              tool={tool}
              checked={chosen.has(tool.name)}
              onChange={(on) => toggle(tool.name, on)}
            />
          ))}
        </ul>
      ) : null}
      {error ? <InlineErrorRow message={error} className="px-0" /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={pending || names.length === 0}
          aria-busy={pending || undefined}
          onClick={() => onSave(names)}
        >
          {pending ? <Trans>Saving…</Trans> : <Trans>Use these tools</Trans>}
        </Button>
        {onCancel ? (
          <Button size="sm" variant="ghost" onClick={onCancel} disabled={pending}>
            <Trans>Cancel</Trans>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ToolLine({
  tool,
  checked,
  onChange,
}: {
  tool: McpToolView;
  checked: boolean;
  onChange?: (on: boolean) => void;
}) {
  const label = useId();
  return (
    <li className="flex items-start justify-between gap-4 rounded-md px-2 py-1.5 hover:bg-ink-fill">
      <div className="min-w-0">
        <div id={label} className="break-all font-mono text-xs text-foreground">
          {tool.name}
        </div>
        {tool.description ? (
          <p className="mt-0.5 line-clamp-3 text-xs text-muted-foreground" title={tool.description}>
            {tool.description}
          </p>
        ) : null}
      </div>
      <Switch
        className="mt-0.5 shrink-0"
        checked={checked}
        onCheckedChange={onChange}
        aria-labelledby={label}
      />
    </li>
  );
}
