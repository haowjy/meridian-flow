import type { CommandFailure } from "@meridian/thread-client";

export type SubmissionDelivery = "stalled" | "unavailable";

export type UserTurnRecovery = {
  failure?: CommandFailure;
  waiting?: boolean;
  copyText?: string;
  onRetry?: () => void;
  onEdit?: () => void;
  busy?: boolean;
  moving?: boolean;
};
