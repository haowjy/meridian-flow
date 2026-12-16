import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { CreationDialog } from "@/features/creation/CreationDialog";
import { lastInputWasKeyboard, moveFocus } from "@/lib/focus-follow";
import { useWorkScope } from "../use-work-scope";
import { useCreateWork, useWorkCreationRecovery } from "./useWorkCreation";
import { useWorkDeletion } from "./useWorkDeletion";
import { WorkCollection, type WorksListTab } from "./WorkCollection";
import { WorkCreationDestination } from "./WorkCreationDestination";
import { WorkDetail } from "./WorkDetail";

export type CreatedWork = { id: string; name: string };

type CreateRequest = { onCreated?: (work: CreatedWork) => void };

const ManageWorksContext = createContext<{
  open: () => void;
  openCreate: (onCreated?: (work: CreatedWork) => void) => void;
  isOpen: boolean;
  createRequest: CreateRequest | null;
  close: () => void;
  closeCreate: () => void;
} | null>(null);

export function useManageWorks(): {
  open: () => void;
  openCreate: (onCreated?: (work: CreatedWork) => void) => void;
} | null {
  return useContext(ManageWorksContext);
}

export function ManageWorksDialogHost({ projectId }: { projectId: string }) {
  const manage = useContext(ManageWorksContext);
  if (!manage) return null;
  return (
    <>
      {manage.isOpen ? <ManageWorksDialog projectId={projectId} onClose={manage.close} /> : null}
      {manage.createRequest ? (
        <QuickCreateWorkDialog
          projectId={projectId}
          onClose={manage.closeCreate}
          onCreated={manage.createRequest.onCreated}
        />
      ) : null}
    </>
  );
}

function QuickCreateWorkDialog({
  projectId,
  onClose,
  onCreated,
}: {
  projectId: string;
  onClose: () => void;
  onCreated?: (work: CreatedWork) => void;
}) {
  const createWork = useCreateWork(projectId);
  return (
    <CreationDialog
      title={t`Create a Work`}
      nameLabel={t`What are you working on?`}
      namePlaceholder={t`Name this Work`}
      details={{
        label: t`What is your goal?`,
        placeholder: t`Draft chapters 12 to 15, the tournament arc, ending on Lin’s loss.`,
      }}
      submitLabel={t`Create Work`}
      onClose={onClose}
      onCreate={async ({ name, details }) => {
        const trimmed = name.trim();
        const workId = await createWork.create({ name: trimmed, goal: details || undefined });
        if (!workId) return;
        onClose();
        onCreated?.({ id: workId, name: trimmed });
      }}
    />
  );
}

export function ManageWorksProvider({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const [createRequest, setCreateRequest] = useState<CreateRequest | null>(null);
  const value = useMemo(
    () => ({
      open: () => setOpen(true),
      openCreate: (onCreated?: (work: CreatedWork) => void) => setCreateRequest({ onCreated }),
      isOpen,
      createRequest,
      close: () => setOpen(false),
      closeCreate: () => setCreateRequest(null),
    }),
    [isOpen, createRequest],
  );
  return <ManageWorksContext.Provider value={value}>{children}</ManageWorksContext.Provider>;
}

type View = { kind: "list" } | { kind: "work"; workId: string };

function ManageWorksDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [view, setView] = useState<View>({ kind: "list" });
  const [listTab, setListTab] = useState<WorksListTab>("active");
  const [creating, setCreating] = useState(false);
  const { canEditSpace } = useSpaceRole(projectId);
  const deletion = useWorkDeletion(projectId);
  const createWork = useCreateWork(projectId);
  const scope = useWorkScope(projectId);
  const close = () => {
    deletion.dismissAll();
    onClose();
  };
  const router = useRouter();
  const closing = useRef(close);
  closing.current = close;
  useEffect(
    () =>
      router.history.subscribe(({ action }) => {
        if (action.type !== "REPLACE") closing.current();
      }),
    [router],
  );
  const openWork = (workId: string) => {
    deletion.dismissAll();
    setView({ kind: "work", workId });
  };
  const toList = () => setView({ kind: "list" });

  const body = useRef<HTMLDivElement>(null);
  const { works } = useWorks(projectId);
  const shown =
    view.kind === "list"
      ? "list"
      : works?.some((work) => work.id === view.workId)
        ? view.workId
        : null;
  const lastShown = useRef(shown);
  useEffect(() => {
    if (shown === null || shown === lastShown.current) return;
    lastShown.current = shown;
    const active = document.activeElement;
    if (active && active !== document.body && !active.matches("[role=dialog]")) return;
    const first = body.current?.querySelector<HTMLElement>("button, [href], input, [tabindex]");
    if (first) moveFocus(first, { ring: lastInputWasKeyboard() });
  }, [shown]);

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent size="manager" className="flex min-h-[30rem] max-h-[82svh] flex-col gap-4">
        <DialogHeader>
          <div className="flex items-center gap-2">
            {view.kind === "work" ? (
              <IconButton
                size="sm"
                variant="ghost"
                label={t`Back to all Works`}
                className="-ml-1.5"
                onClick={toList}
              >
                <ArrowLeft aria-hidden />
              </IconButton>
            ) : null}
            <DialogTitle>
              <Trans>Manage Works</Trans>
            </DialogTitle>
          </div>
          <DialogDescription className="sr-only">
            <Trans>Manage Works and review their changes</Trans>
          </DialogDescription>
        </DialogHeader>
        <DialogBody ref={body} className="flex flex-1 flex-col">
          {view.kind === "list" ? (
            <WorkCollection
              projectId={projectId}
              view={listTab}
              onViewChange={setListTab}
              onOpen={openWork}
              onNew={
                canEditSpace
                  ? () => {
                      deletion.dismissAll();
                      setCreating(true);
                    }
                  : undefined
              }
              canEdit={canEditSpace}
              deletion={deletion}
            />
          ) : (
            <OpenedWork
              projectId={projectId}
              workId={view.workId}
              canEdit={canEditSpace}
              deletion={deletion}
              onBack={toList}
              onShowWork={(workId) => {
                scope.setWorkId(workId);
                close();
              }}
            />
          )}
        </DialogBody>
        {creating ? (
          <CreationDialog
            title={t`Create a Work`}
            nameLabel={t`What are you working on?`}
            namePlaceholder={t`Name this Work`}
            details={{
              label: t`What is your goal?`,
              placeholder: t`Draft chapters 12 to 15, the tournament arc, ending on Lin’s loss.`,
            }}
            submitLabel={t`Create Work`}
            onClose={() => setCreating(false)}
            onCreate={async ({ name, details }) => {
              const workId = await createWork.create({ name, goal: details || undefined });
              if (!workId) return;
              setView({ kind: "work", workId });
              setCreating(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OpenedWork({
  projectId,
  workId,
  canEdit,
  deletion,
  onBack,
  onShowWork,
}: {
  projectId: string;
  workId: string;
  canEdit: boolean;
  deletion: ReturnType<typeof useWorkDeletion>;
  onBack: () => void;
  onShowWork: (workId: string) => void;
}) {
  const { works, creations, noWork } = useWorks(projectId);
  const recovery = useWorkCreationRecovery(projectId, workId, onBack);
  const work = works?.find((entry) => entry.id === workId);
  const creation = creations.get(workId);
  if (work && work.id !== noWork?.id)
    return (
      <WorkDetail
        key={work.id}
        projectId={projectId}
        work={work}
        canEdit={canEdit}
        deletion={deletion}
        onDeleted={onBack}
        onShowWork={onShowWork}
      />
    );
  if (creation)
    return (
      <WorkCreationDestination
        name={creation.work.name}
        goal={creation.work.goal}
        failed={creation.phase === "failed"}
        onRetry={recovery.retryable ? recovery.retry : undefined}
        onDiscard={recovery.discard}
      />
    );
  return (
    <p className="text-sm text-muted-foreground">
      <Trans>This Work is unavailable.</Trans>
    </p>
  );
}
