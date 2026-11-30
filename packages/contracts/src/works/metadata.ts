export const INVALID_WORK_NAME = Symbol("invalid_work_name");

export const WORK_NAME_REQUIRED_MESSAGE = "Work name must be a non-empty string";

export function normalizeWorkName(raw: string): string | typeof INVALID_WORK_NAME {
  const name = raw.trim();
  return name || INVALID_WORK_NAME;
}

export function normalizeWorkGoal(raw: string | null): string | null {
  if (raw === null) return null;
  return raw.trim() || null;
}

export function normalizeWorkStatus(raw: string | null): string | null {
  if (raw === null) return null;
  return raw.replace(/\s+/g, " ").trim() || null;
}

type WorkMetadataInput = {
  name?: string;
  goal?: string | null;
  status?: string | null;
};

type WorkMetadataNormalization =
  | { ok: true; value: WorkMetadataInput }
  | { ok: false; field: "name"; message: string };

export function normalizeWorkMetadata(input: WorkMetadataInput): WorkMetadataNormalization {
  const name = input.name === undefined ? undefined : normalizeWorkName(input.name);
  if (name === INVALID_WORK_NAME) {
    return { ok: false, field: "name", message: WORK_NAME_REQUIRED_MESSAGE };
  }
  const status = input.status === undefined ? undefined : normalizeWorkStatus(input.status);
  return {
    ok: true,
    value: {
      ...(name !== undefined ? { name } : {}),
      ...(input.goal !== undefined ? { goal: normalizeWorkGoal(input.goal) } : {}),
      ...(status !== undefined ? { status } : {}),
    },
  };
}
