import { Trans } from "@lingui/react/macro";

export function IncludeNotesToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="inline-flex min-h-8 shrink-0 items-center gap-1.5 text-xs text-muted-foreground coarse:min-h-11">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="focus-ring size-3.5 accent-primary"
      />
      <Trans>Include notes</Trans>
    </label>
  );
}
