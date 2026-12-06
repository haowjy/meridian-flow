import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import type { SettingsSection } from "./settings-sections";

export function useSettingsNavigation() {
  const navigate = useNavigate();
  const defaultSection: SettingsSection = "preferences";

  const setSection = useCallback(
    (section: SettingsSection | undefined, replace: boolean) => {
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, settings: section }),
        state: (prev) => prev,
        replace,
      });
    },
    [navigate],
  );

  const open = useCallback(
    (section?: SettingsSection) => setSection(section ?? defaultSection, false),
    [setSection],
  );
  const switchSection = useCallback(
    (section: SettingsSection) => setSection(section, true),
    [setSection],
  );
  const close = useCallback(() => setSection(undefined, false), [setSection]);

  return { defaultSection, open, switchSection, close };
}
