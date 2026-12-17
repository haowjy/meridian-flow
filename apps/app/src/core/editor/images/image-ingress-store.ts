export type ImageIngressNotice = { message: string; token: number };

export type ImageIngressStatus = {
  dropActive: boolean;
  notice: ImageIngressNotice | null;
};

export type ImageIngressStore = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ImageIngressStatus;
  setDropActive: (active: boolean) => void;
  refuse: (message: string) => void;
  dismiss: () => void;
  destroy: () => void;
};

const IDLE: ImageIngressStatus = Object.freeze({ dropActive: false, notice: null });

export function createImageIngressStore(): ImageIngressStore {
  const listeners = new Set<() => void>();
  let status: ImageIngressStatus = IDLE;
  let issued = 0;

  const publish = (next: ImageIngressStatus) => {
    status = next;
    for (const listener of listeners) listener();
  };

  const refuse = (message: string) => {
    issued += 1;
    publish({ ...status, notice: { message, token: issued } });
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => status,
    setDropActive(active) {
      if (status.dropActive === active) return;
      publish({ ...status, dropActive: active });
    },
    refuse,
    dismiss() {
      if (status.notice) publish({ ...status, notice: null });
    },
    destroy() {
      listeners.clear();
      status = IDLE;
    },
  };
}
