import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SpaceMemberSummary } from "@meridian/contracts/projects";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRightLeft, Check, Copy, Link2, LogOut, Trash2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import type { SpaceInviteRole } from "@/client/api/space-sharing-api";
import {
  useCreateSpaceInvite,
  useRemoveSpaceMember,
  useRevokeSpaceInvite,
  useSpaceInvites,
  useSpaceMembers,
  useSpaceRole,
  useTransferSpaceOwnership,
  useUpdateSpaceMemberRole,
} from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem, useMenuActionDispatch } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ListLine } from "@/components/ui/list-row";
import { OverflowMenu } from "@/components/ui/overflow-menu";
import { role } from "@/components/ui/roles";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { spaceRoleLabel } from "@/lib/space-role";
import { cn } from "@/lib/utils";

const INVITE_ROLES: readonly SpaceInviteRole[] = ["edit", "comment", "read"];

export function ShareSpaceDialog({
  projectId,
  project,
  onClose,
}: {
  projectId: string;
  project: string;
  onClose(): void;
}) {
  const accountId = useAccountId();
  const navigate = useNavigate();
  const { isOwner } = useSpaceRole(projectId);
  const {
    members,
    isLoading: membersLoading,
    isError: membersError,
    refetch: refetchMembers,
  } = useSpaceMembers(projectId);
  const { invites } = useSpaceInvites(projectId, { enabled: isOwner });

  const createInvite = useCreateSpaceInvite(projectId);
  const revokeInvite = useRevokeSpaceInvite(projectId);
  const updateRole = useUpdateSpaceMemberRole(projectId);
  const removeMember = useRemoveSpaceMember(projectId);
  const transferOwnership = useTransferSpaceOwnership(projectId);

  const [inviteRole, setInviteRole] = useState<SpaceInviteRole>("edit");
  const [invitedEmail, setInvitedEmail] = useState("");
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [transferTarget, setTransferTarget] = useState<SpaceMemberSummary | null>(null);
  const [confirmingLeave, setConfirmingLeave] = useState(false);

  const emailFieldId = useId();
  const roleFieldId = useId();

  const pendingInvites = invites.filter(
    (invite) =>
      !invite.revokedAt &&
      !invite.acceptedAt &&
      (!invite.expiresAt || Date.parse(invite.expiresAt) > Date.now()),
  );

  const handleCreateInvite = (event: FormEvent) => {
    event.preventDefault();
    const trimmedEmail = invitedEmail.trim();
    void createInvite
      .mutateAsync({
        role: inviteRole,
        invitedEmail: trimmedEmail.length > 0 ? trimmedEmail : null,
      })
      .then(
        ({ token }) => {
          setCreatedLink(`${window.location.origin}/invites/${token}`);
          setCopied(false);
          setInvitedEmail("");
        },
        (error) => {
          notifyFailure({
            key: `space-invite-create:${projectId}`,
            title: t`Couldn't create invite`,
            detail: error,
          });
        },
      );
  };

  const handleCopyLink = () => {
    if (!createdLink) return;
    void navigator.clipboard.writeText(createdLink).then(
      () => {
        setCopied(true);
      },
      (error) => {
        notifyFailure({
          key: `space-invite-copy:${projectId}`,
          title: t`Couldn't copy`,
          detail: error,
        });
      },
    );
  };

  const handleRevokeInvite = (inviteId: string) => {
    void revokeInvite.mutateAsync(inviteId).catch((error) => {
      notifyFailure({
        key: `space-invite-revoke:${inviteId}`,
        title: t`Couldn't revoke invite`,
        detail: error,
      });
    });
  };

  const handleRoleChange = (userId: string, nextRole: SpaceInviteRole) => {
    void updateRole.mutateAsync({ userId, role: nextRole }).catch((error) => {
      notifyFailure({
        key: `space-member-role:${userId}`,
        title: t`Couldn't update role`,
        detail: error,
      });
    });
  };

  const handleRemoveMember = (userId: string) => {
    void removeMember.mutateAsync({ userId }).catch((error) => {
      notifyFailure({
        key: `space-member-remove:${userId}`,
        title: t`Couldn't remove member`,
        detail: error,
      });
    });
  };

  const handleLeaveSpace = () => {
    void removeMember.mutateAsync({ userId: accountId, isSelf: true }).then(
      () => {
        onClose();
        void navigate({ to: "/" });
      },
      (error) => {
        notifyFailure({
          key: `space-member-leave:${projectId}`,
          title: t`Couldn't leave space`,
          detail: error,
        });
      },
    );
  };

  const handleConfirmTransfer = () => {
    if (!transferTarget) return;
    void transferOwnership.mutateAsync(transferTarget.userId).then(
      () => {
        setTransferTarget(null);
      },
      (error) => {
        notifyFailure({
          key: `space-transfer:${projectId}`,
          title: t`Couldn't transfer ownership`,
          detail: error,
        });
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col overflow-hidden sm:max-w-lg">
        {transferTarget ? (
          <>
            <DialogHeader>
              <DialogTitle>
                <Trans>Transfer ownership to {transferTarget.email}?</Trans>
              </DialogTitle>
              <DialogDescription>
                <Trans>
                  You’ll become an Editor. Only the new owner can transfer it back or delete this
                  space.
                </Trans>
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setTransferTarget(null)}
                disabled={transferOwnership.isPending}
              >
                <Trans>Cancel</Trans>
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={handleConfirmTransfer}
                disabled={transferOwnership.isPending}
              >
                <Trans>Transfer ownership</Trans>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="truncate pr-6">
                <Trans>Share “{project}”</Trans>
              </DialogTitle>
              <DialogDescription className="sr-only">
                <Trans>Manage members and invite links for this space.</Trans>
              </DialogDescription>
            </DialogHeader>

            <div className="app-scroll -mx-6 flex-1 space-y-5 overflow-y-auto px-6">
              {isOwner ? (
                <section aria-label={t`Create invite link`} className="space-y-3">
                  <form onSubmit={handleCreateInvite} className="space-y-2.5">
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <div className="sm:w-36">
                        <label htmlFor={roleFieldId} className="sr-only">
                          <Trans>Role</Trans>
                        </label>
                        <Select
                          value={inviteRole}
                          onValueChange={(value) => setInviteRole(value as SpaceInviteRole)}
                        >
                          <SelectTrigger id={roleFieldId} className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {INVITE_ROLES.map((item) => (
                              <SelectItem key={item} value={item}>
                                {spaceRoleLabel(item)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="min-w-0 flex-1">
                        <label htmlFor={emailFieldId} className="sr-only">
                          <Trans>Email</Trans>
                        </label>
                        <Input
                          id={emailFieldId}
                          type="email"
                          value={invitedEmail}
                          onChange={(event) => setInvitedEmail(event.target.value)}
                          placeholder={t`Restrict to email (optional)`}
                          autoComplete="off"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" size="sm" disabled={createInvite.isPending}>
                        <Link2 aria-hidden />
                        <Trans>Create invite link</Trans>
                      </Button>
                    </div>
                  </form>

                  {createdLink ? (
                    <div className="space-y-1.5 rounded-lg border border-border bg-paper p-3">
                      <div className="flex items-center gap-2">
                        <Input
                          readOnly
                          value={createdLink}
                          aria-label={t`Invite link`}
                          onFocus={(event) => event.currentTarget.select()}
                          className="h-8 font-mono text-xs"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleCopyLink}
                          className="shrink-0"
                        >
                          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                          <span className="inline-grid">
                            <span
                              aria-hidden={copied || undefined}
                              className={cn("col-start-1 row-start-1", copied && "invisible")}
                            >
                              <Trans>Copy link</Trans>
                            </span>
                            <span
                              aria-hidden={!copied || undefined}
                              className={cn("col-start-1 row-start-1", !copied && "invisible")}
                            >
                              <Trans>Copied</Trans>
                            </span>
                          </span>
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        <Trans>Copy this link now. It won’t be shown again.</Trans>
                      </p>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {isOwner && pendingInvites.length > 0 ? (
                <section aria-label={t`Pending invites`} className="space-y-2">
                  <h3 className={role.groupLabel}>
                    <Trans>Pending invites</Trans>
                  </h3>
                  <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
                    {pendingInvites.map((invite) => (
                      <li
                        key={invite.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <Chip kind="state" tone="neutral">
                            {spaceRoleLabel(invite.role)}
                          </Chip>
                          <span className="truncate text-foreground">
                            {invite.invitedEmail ?? <Trans>Anyone with link</Trans>}
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="quiet"
                          size="xs"
                          onClick={() => handleRevokeInvite(invite.id)}
                          disabled={revokeInvite.isPending}
                        >
                          <Trans>Revoke</Trans>
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section aria-label={t`Members`} className="space-y-2">
                <h3 className={role.groupLabel}>
                  <Trans>Members</Trans>
                </h3>
                {membersLoading ? (
                  <ListLine status>
                    <Trans>Loading members…</Trans>
                  </ListLine>
                ) : membersError ? (
                  <InlineErrorRow
                    message={<Trans>Couldn’t load members.</Trans>}
                    onRetry={() => void refetchMembers()}
                  />
                ) : (
                  <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
                    {members.map((member) => (
                      <MemberRow
                        key={member.userId}
                        member={member}
                        isSelf={member.userId === accountId}
                        canManage={
                          isOwner && member.userId !== accountId && member.role !== "owner"
                        }
                        confirmingLeave={confirmingLeave && member.userId === accountId}
                        busy={
                          updateRole.isPending ||
                          removeMember.isPending ||
                          transferOwnership.isPending
                        }
                        onRoleChange={(nextRole) => handleRoleChange(member.userId, nextRole)}
                        onRemove={() => handleRemoveMember(member.userId)}
                        onTransfer={() => setTransferTarget(member)}
                        onRequestLeave={() => setConfirmingLeave(true)}
                        onCancelLeave={() => setConfirmingLeave(false)}
                        onConfirmLeave={handleLeaveSpace}
                      />
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function MemberRow({
  member,
  isSelf,
  canManage,
  confirmingLeave,
  busy,
  onRoleChange,
  onRemove,
  onTransfer,
  onRequestLeave,
  onCancelLeave,
  onConfirmLeave,
}: {
  member: SpaceMemberSummary;
  isSelf: boolean;
  canManage: boolean;
  confirmingLeave: boolean;
  busy: boolean;
  onRoleChange: (role: SpaceInviteRole) => void;
  onRemove: () => void;
  onTransfer: () => void;
  onRequestLeave: () => void;
  onCancelLeave: () => void;
  onConfirmLeave: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { dispatch, onCloseAutoFocus } = useMenuActionDispatch();

  return (
    <li className="px-3 py-2">
      <div className="flex items-center justify-between gap-2 text-sm">
        <div className="min-w-0 flex-1 truncate">
          <span className="text-foreground">{member.email}</span>
          {isSelf ? (
            <span className={cn("ml-1.5 text-xs", role.secondary)}>
              (<Trans>you</Trans>)
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {canManage ? (
            <>
              <Select
                value={member.role}
                onValueChange={(value) => onRoleChange(value as SpaceInviteRole)}
                disabled={busy}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t`Role for ${member.email}`}
                  className="h-7 px-2 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {INVITE_ROLES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {spaceRoleLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <OverflowMenu
                dense
                open={menuOpen}
                onOpenChange={setMenuOpen}
                onCloseAutoFocus={onCloseAutoFocus}
                label={t`Actions for ${member.email}`}
              >
                <DropdownMenuItem onSelect={() => dispatch(onTransfer)}>
                  <ArrowRightLeft aria-hidden />
                  <span>
                    <Trans>Transfer ownership…</Trans>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => dispatch(onRemove)}>
                  <Trash2 aria-hidden />
                  <span>
                    <Trans>Remove</Trans>
                  </span>
                </DropdownMenuItem>
              </OverflowMenu>
            </>
          ) : (
            <>
              <Chip kind="state" tone="neutral">
                {spaceRoleLabel(member.role)}
              </Chip>
              {isSelf && member.role !== "owner" && !confirmingLeave ? (
                <Button type="button" variant="quiet" size="xs" onClick={onRequestLeave}>
                  <LogOut aria-hidden />
                  <Trans>Leave</Trans>
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {confirmingLeave ? (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-paper px-2.5 py-1.5 text-xs">
          <span className="text-foreground">
            <Trans>Leave this space?</Trans>
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onCancelLeave}
              disabled={busy}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="xs"
              onClick={onConfirmLeave}
              disabled={busy}
            >
              <Trans>Leave space</Trans>
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
