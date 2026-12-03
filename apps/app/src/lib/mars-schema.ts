type Mars = typeof import("@meridian-flow/mars-schema");
let loading: Promise<Mars> | undefined;
let schema: Mars | undefined;

export const loadedMars = () => schema;

export const loadMars = () =>
  (loading ??= import("@meridian-flow/mars-schema").then(async (mars) => {
    const init = (mars as { default?: unknown }).default;
    if (typeof init === "function") await init();
    schema = mars;
    return mars;
  }));
