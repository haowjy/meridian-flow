import { Trans } from "@lingui/react/macro";

export function ExperimentalTag() {
  return (
    <span className="rounded-full bg-ink-fill px-1.5 py-px text-[10.5px] font-medium leading-normal text-muted-foreground">
      <Trans>Experimental</Trans>
    </span>
  );
}
