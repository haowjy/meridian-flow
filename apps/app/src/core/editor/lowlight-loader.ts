import { createLowlight } from "lowlight";

export const lowlight = createLowlight();

let commonLoaded = false;
let commonPromise: Promise<void> | null = null;

export function registerLowlightCommon(grammars: typeof import("./lowlight-common").common): void {
  if (commonLoaded) return;
  lowlight.register(grammars);
  commonLoaded = true;
}

export function ensureLowlightCommon(): Promise<void> {
  if (commonLoaded) return Promise.resolve();
  commonPromise ??= import("./lowlight-common").then(
    ({ common }) => {
      registerLowlightCommon(common);
    },
    (error) => {
      commonPromise = null;
      throw error;
    },
  );
  return commonPromise;
}
