import { createContext, useContext } from "react";

const PortalContainerContext = createContext<HTMLElement | null>(null);

/** Where overlays (menus, popovers, dialogs) portal to; a note in its own window supplies its body. */
export const PortalContainerProvider = PortalContainerContext.Provider;

export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainerContext) ?? undefined;
}
