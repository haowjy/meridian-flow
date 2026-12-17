import { create } from "zustand";

type PassageNotice = { documentId: string; token: number };

const usePassageNoticeStore = create<{ notice: PassageNotice | null }>(() => ({ notice: null }));

let issued = 0;

export function reportPassageChanged(documentId: string): void {
  issued += 1;
  usePassageNoticeStore.setState({ notice: { documentId, token: issued } });
}

export function dismissPassageNotice(token?: number): void {
  const { notice } = usePassageNoticeStore.getState();
  if (!notice || (token !== undefined && notice.token !== token)) return;
  usePassageNoticeStore.setState({ notice: null });
}

export function usePassageNotice(documentId: string | null): number | null {
  return usePassageNoticeStore((state) =>
    documentId !== null && state.notice?.documentId === documentId ? state.notice.token : null,
  );
}
