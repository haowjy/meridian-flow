import { createContext, type ReactNode, useContext, useMemo } from "react";
import { noOwnerNames, type OwnerNames } from "./document-display-name";

const OwnerNamesContext = createContext<{ names: OwnerNames; workHandle?: string }>({
  names: noOwnerNames,
});

export function OwnerNamesProvider({
  names,
  workHandle,
  children,
}: {
  names: OwnerNames;
  workHandle?: string;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ names, workHandle }), [names, workHandle]);
  return <OwnerNamesContext.Provider value={value}>{children}</OwnerNamesContext.Provider>;
}

export function useChatWorkHandle() {
  return useContext(OwnerNamesContext).workHandle;
}

export function useOwnerNames(): OwnerNames {
  return useContext(OwnerNamesContext).names;
}
