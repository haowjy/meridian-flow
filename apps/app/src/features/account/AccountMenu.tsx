import { t } from "@lingui/core/macro";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { useState } from "react";
import { useOptionalSignOutCleanup } from "@/client/account/account-context";
import { SIGN_OUT_FAILURE, SignOutIncomplete } from "@/client/account/account-lifetime";
import { notifyFailure } from "@/components/app/failure-toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useMenuActionDispatch,
} from "@/components/ui/dropdown-menu";
import { initialsFromName } from "@/features/account/initials";
import { useSettingsNavigation } from "@/features/account/settings-navigation";
import { cn } from "@/lib/utils";

export function AccountMenu({ variant = "avatar" }: { variant?: "avatar" | "row" }) {
  const { user, loading } = useAuth();
  const { open } = useSettingsNavigation();
  const { dispatch, onCloseAutoFocus } = useMenuActionDispatch();
  const clearBeforeSignOut = useOptionalSignOutCleanup();
  const [leaving, setLeaving] = useState(false);

  const leave = () => {
    if (!clearBeforeSignOut) return window.location.assign("/logout");
    setLeaving(true);
    clearBeforeSignOut().then(
      (href) => window.location.assign(href),
      (error: unknown) => {
        setLeaving(false);
        if (!(error instanceof SignOutIncomplete)) reportError(error);
        notifyFailure({
          key: SIGN_OUT_FAILURE,
          title: t`Couldn't log out`,
          detail: error,
          action: { label: t`Retry`, run: leave },
        });
      },
    );
  };

  const email = user?.email ?? null;
  const fullName = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim();
  const displayName = fullName || email || t`Signed in`;
  const label = email ?? t`Signed in`;
  const initials = initialsFromName(user?.firstName, user?.lastName, email);

  const avatar = (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-full border border-border-subtle bg-paper font-medium text-foreground",
        variant === "row" ? "size-5 text-[11px]" : "size-6 text-xs",
      )}
      aria-hidden
    >
      {initials}
    </span>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        type="button"
        className={cn(
          "focus-ring shrink-0 rounded-md hover:bg-ink-fill popup-open:bg-ink-fill-strong",
          variant === "row"
            ? "flex h-8 w-full min-w-0 items-center gap-2 px-1.5 text-left text-sm text-foreground coarse:h-11"
            : "grid size-8 place-items-center coarse:size-11",
        )}
        aria-label={t`Account: ${label}`}
        title={label}
        disabled={loading}
      >
        {avatar}
        {variant === "row" ? <span className="min-w-0 flex-1 truncate">{displayName}</span> : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={variant === "row" ? "start" : "end"}
        side={variant === "row" ? "top" : "bottom"}
        className="w-56"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DropdownMenuLabel className="truncate">{email ?? t`Signed in`}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => dispatch(() => open("profile"))}
        >{t`Profile`}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => dispatch(() => open())}>{t`Settings`}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={leaving} onSelect={() => dispatch(leave)}>
          {leaving ? t`Logging out…` : t`Log out`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
