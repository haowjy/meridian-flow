import type { CommandGroup } from "../../core/command";
import { onboardingResetCommand } from "./reset";

export const onboardingGroup: CommandGroup = {
  name: "onboarding",
  summary: "Reset onboarding state in dev",
  commands: [onboardingResetCommand],
};
