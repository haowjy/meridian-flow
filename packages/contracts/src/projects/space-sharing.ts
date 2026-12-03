import { z } from "zod";

export const spaceInviteRoleSchema = z.enum(["read", "comment", "edit"]);
export const spaceRoleSchema = z.enum([...spaceInviteRoleSchema.options, "owner"]);
export type SpaceRole = z.infer<typeof spaceRoleSchema>;

export const spaceMemberSummarySchema = z.object({
  spaceId: z.uuid(),
  userId: z.uuid(),
  email: z.string(),
  role: spaceRoleSchema,
  invitedBy: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type SpaceMemberSummary = z.infer<typeof spaceMemberSummarySchema>;

export const spaceInviteSummarySchema = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  role: spaceInviteRoleSchema,
  invitedEmail: z.string().nullable(),
  createdBy: z.uuid(),
  expiresAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  acceptedBy: z.uuid().nullable(),
  acceptedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type SpaceInviteSummary = z.infer<typeof spaceInviteSummarySchema>;
