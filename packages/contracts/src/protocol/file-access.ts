export type FileAccessLevel = "read" | "edit";

export type FileAccessDenial =
  | "not_found"
  | "agent_read_only"
  | "uploads_read_only"
  | "mount_read_only"
  | "ai_access_denied";

export type PermissionDeniedReason = Exclude<FileAccessDenial, "not_found"> | "action_denied";
