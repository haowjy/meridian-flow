import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

// Keep inputs at 16px below md; iOS zooms the viewport on focus when the field font-size is smaller.
const textClass = "text-base md:text-sm";
const labelClass = `${textClass} font-medium`;
const fieldClass = `bg-card ${textClass}`;

export type CreationValues = { name: string; details: string };

export function CreationDialog({
  title,
  nameLabel,
  initialName = "",
  namePlaceholder,
  details,
  children,
  submitLabel,
  onClose,
  onCreate,
}: {
  title: string;
  nameLabel: string;
  initialName?: string;
  namePlaceholder: string;
  details?: { label: string; placeholder: string };
  children?: ReactNode;
  submitLabel: string;
  onClose: () => void;
  onCreate: (values: CreationValues) => unknown;
}) {
  const [name, setName] = useState(initialName);
  const [detailsText, setDetailsText] = useState("");
  const nameId = useId();
  const detailsId = useId();
  const ready = name.trim().length > 0;
  const create = () => {
    if (!ready) return;
    onCreate({ name: name.trim(), details: detailsText.trim() });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl grid-rows-[auto_minmax(0,1fr)] gap-5">
        <DialogHeader className="text-left sm:text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{nameLabel}</DialogDescription>
        </DialogHeader>
        <form
          className="grid grid-rows-[minmax(0,1fr)_auto] gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
          noValidate
        >
          <DialogBody className="flex flex-col gap-4">
            <div className="grid shrink-0 gap-2">
              <label htmlFor={nameId} className={labelClass}>
                {nameLabel}
              </label>
              <Input
                id={nameId}
                autoFocus
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={namePlaceholder}
                className={fieldClass}
              />
            </div>
            {children}
            {details ? (
              <div className="flex min-h-0 flex-1 flex-col gap-2">
                <label htmlFor={detailsId} className={`${labelClass} shrink-0`}>
                  {details.label}
                </label>
                <Textarea
                  id={detailsId}
                  value={detailsText}
                  onChange={(event) => setDetailsText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      create();
                    }
                  }}
                  placeholder={details.placeholder}
                  className={`min-h-24 flex-1 resize-none ${fieldClass}`}
                />
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter className="gap-2 sm:gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                <Trans>Cancel</Trans>
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={!ready}
              aria-label={ready ? undefined : t`${submitLabel} (enter a name first)`}
            >
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
