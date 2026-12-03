import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type { DefinitionViewPreference } from "./definition-view";

export function DefinitionViewToggle({
  value,
  fieldsDisabled,
  onChange,
}: {
  value: DefinitionViewPreference;
  fieldsDisabled: boolean;
  onChange: (next: DefinitionViewPreference) => void;
}) {
  useLingui();
  return (
    <SegmentedTabs
      label={t`View`}
      value={value}
      onChange={onChange}
      options={[
        { value: "fields", label: t`Fields`, disabled: fieldsDisabled },
        { value: "source", label: t`Source` },
      ]}
    />
  );
}
