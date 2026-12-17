import { t } from "@lingui/core/macro";
import { X } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export const ACTION_NOTICE_LIFETIME_MS = 7_000;

export function useNoticeAutoDismiss(
  ref: RefObject<HTMLElement | null>,
  onExpire: (() => void) | undefined,
  resetKey?: string | number | null,
) {
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  const active = Boolean(onExpire);

  useEffect(() => {
    if (!active) return;
    const element = ref.current;
    let remaining = ACTION_NOTICE_LIFETIME_MS;
    let startedAt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let paused = false;

    const clear = () => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    };

    const start = () => {
      if (paused || timer !== null || remaining <= 0) return;
      startedAt = Date.now();
      timer = setTimeout(() => {
        timer = null;
        remaining = 0;
        onExpireRef.current?.();
      }, remaining);
    };

    const isHeld = () =>
      Boolean(
        element &&
          (element.matches(":hover") ||
            (document.activeElement instanceof Node && element.contains(document.activeElement))),
      );

    const pause = () => {
      if (paused) return;
      paused = true;
      if (timer !== null) {
        clear();
        remaining = Math.max(0, remaining - (Date.now() - startedAt));
      }
    };

    const resume = () => {
      if (!paused || isHeld()) return;
      paused = false;
      start();
    };

    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && element?.contains(event.relatedTarget)) return;
      resume();
    };

    if (isHeld()) paused = true;
    else start();

    element?.addEventListener("pointerenter", pause);
    element?.addEventListener("pointerleave", resume);
    element?.addEventListener("focusin", pause);
    element?.addEventListener("focusout", onFocusOut);

    return () => {
      clear();
      element?.removeEventListener("pointerenter", pause);
      element?.removeEventListener("pointerleave", resume);
      element?.removeEventListener("focusin", pause);
      element?.removeEventListener("focusout", onFocusOut);
    };
  }, [active, ref, resetKey]);
}

export const ACTION_NOTICE_PILL_CLASS =
  "surface-float pointer-events-auto w-[min(26rem,calc(100vw-1.5rem))] rounded-full pl-3.5 pr-1.5";

export function ActionNotice({
  sentence,
  name,
  leading,
  action,
  children,
  onDismiss,
  autoDismiss = false,
  autoDismissKey,
  look = "inline",
  failure,
  className,
  ...rest
}: {
  sentence: string | ((name: string) => string);
  name?: string | null;
  leading?: ReactNode;
  action?: {
    label: ReactNode;
    ariaLabel?: string;
    onClick: () => void;
    pending?: boolean;
    ref?: Ref<HTMLButtonElement>;
  };
  children?: ReactNode;
  onDismiss?: () => void;
  autoDismiss?: boolean;
  autoDismissKey?: string | number | null;
  look?: "inline" | "pill";
  failure?: Pick<ComponentProps<typeof InlineErrorRow>, "message" | "onRetry" | "onDismiss"> | null;
  className?: string;
} & { [data: `data-${string}`]: string | boolean | undefined }) {
  const line = useRef<HTMLDivElement>(null);
  const holdsFocus = useRef(false);
  const failed = Boolean(failure);
  useNoticeAutoDismiss(
    line,
    autoDismiss && onDismiss && !failed && !action?.pending ? onDismiss : undefined,
    autoDismissKey,
  );
  useEffect(() => {
    const element = line.current;
    if (!element) return;
    const enter = () => {
      holdsFocus.current = true;
    };
    const leave = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && !element.contains(event.relatedTarget))
        holdsFocus.current = false;
    };
    element.addEventListener("focusin", enter);
    element.addEventListener("focusout", leave);
    return () => {
      element.removeEventListener("focusin", enter);
      element.removeEventListener("focusout", leave);
    };
  }, []);
  useLayoutEffect(() => {
    const element = line.current;
    const active = document.activeElement;
    const dropped = !active || active === document.body || (element && active.contains(element));
    if (!element || !dropped || !(holdsFocus.current || failed)) return;
    element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [failed]);
  return (
    <div
      {...rest}
      ref={line}
      role={failure ? undefined : "status"}
      className={cn(
        "min-w-0",
        look === "pill"
          ? cn(ACTION_NOTICE_PILL_CLASS, "h-9 coarse:h-11")
          : cn("px-2", !failure && "h-8 coarse:h-11"),
        !failure && "flex items-center gap-2 text-xs text-muted-foreground",
        failure && look === "pill" && "flex items-center",
        className,
      )}
    >
      {failure ? (
        <InlineErrorRow {...failure} className="w-full px-0 py-1" />
      ) : (
        <>
          {leading}
          <Sentence sentence={sentence} name={name ?? null} />
          {action || children || onDismiss ? (
            <span className="flex shrink-0 items-center gap-1">
              {action ? (
                <button
                  ref={action.ref}
                  type="button"
                  className="text-button shrink-0 text-xs coarse:min-h-11 coarse:min-w-11"
                  aria-label={action.ariaLabel}
                  disabled={action.pending}
                  onClick={action.onClick}
                >
                  {action.label}
                </button>
              ) : null}
              {children}
              {onDismiss ? (
                <IconButton label={t`Dismiss`} className="shrink-0" onClick={onDismiss}>
                  <X aria-hidden />
                </IconButton>
              ) : null}
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}

const NAME_SLOT = "\u0000";

function Sentence({
  sentence,
  name,
}: {
  sentence: string | ((name: string) => string);
  name: string | null;
}) {
  const text = typeof sentence === "string" ? sentence : sentence(name ?? "");
  const parts = typeof sentence === "string" || !name ? null : sentence(NAME_SLOT).split(NAME_SLOT);
  if (parts?.length !== 2)
    return (
      <span className="min-w-0 flex-1 truncate" title={text}>
        {text}
      </span>
    );
  return (
    <span className="flex min-w-0 flex-1 whitespace-pre" title={text}>
      <span className="shrink-0">{parts[0]}</span>
      <span className="min-w-0 truncate">{name}</span>
      <span className="shrink-0">{parts[1]}</span>
    </span>
  );
}
