const ALLOWED_CONTEXT_KEYS = new Set(["runtime", "os", "browser", "device", "trace"]);
const URL_BREADCRUMB_TYPES = new Set(["http", "navigation"]);
const URL_BREADCRUMB_CATEGORIES = new Set(["fetch", "xhr", "http", "navigation"]);
const URL_BREADCRUMB_DATA_KEYS = ["url", "from", "to"] as const;

/**
 * Shared Sentry v11 `dataCollection` config: opts out of every default PII / body /
 * query / genAI / MCP / DB / local-variable collector on both browser and server.
 */
export const SENTRY_ZERO_PII_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [] as never[],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

type SentryStackFrameLike = {
  vars?: unknown;
};

type SentryExceptionValueLike = {
  type?: string;
  value?: string;
  mechanism?: unknown;
  stacktrace?: {
    frames?: SentryStackFrameLike[];
  };
};

type SentryBreadcrumbLike = {
  type?: string;
  category?: string;
  message?: string;
  data?: Record<string, unknown>;
};

type SentryRequestLike = {
  url?: string;
  method?: string;
  data?: unknown;
  cookies?: unknown;
  query_string?: unknown;
  headers?: unknown;
  env?: unknown;
};

type SentryUserLike = {
  id?: string | number;
};

export type SentryScrubbableEvent = {
  message?: string;
  transaction?: string;
  logentry?: unknown;
  exception?: {
    values?: SentryExceptionValueLike[];
  };
  request?: SentryRequestLike;
  user?: SentryUserLike;
  extra?: unknown;
  contexts?: Record<string, unknown>;
  breadcrumbs?: SentryBreadcrumbLike[];
};

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTE_WORD_SEGMENT = /^[a-z][a-z0-9_-]{0,31}$/;
const ADDRESS_ROOTS = new Set(["spaces", "p"]);

/**
 * Reduces a path to its route shape. Page addresses carry the writer's Space slug and document
 * paths after `/spaces/` or `/p/`, `/api/projects/<slug>` can carry a Space slug, and invite and
 * signed-upload routes carry secret tokens, so only ids and short lowercase route words survive.
 */
function redactPath(pathname: string): string {
  const out: string[] = [];
  const segments = pathname.split("/");
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i] as string;
    if (
      i > 0 &&
      ADDRESS_ROOTS.has(segments[i - 1] as string) &&
      segment !== "" &&
      segment !== "new"
    ) {
      out.push(UUID_SEGMENT.test(segment) ? segment : ":param");
      if (i + 1 < segments.length) out.push(":path");
      break;
    }
    if (
      i > 1 &&
      segments[i - 2] === "api" &&
      segments[i - 1] === "projects" &&
      segment !== "" &&
      !UUID_SEGMENT.test(segment)
    ) {
      out.push(":param");
      continue;
    }
    out.push(
      segment === "" || UUID_SEGMENT.test(segment) || ROUTE_WORD_SEGMENT.test(segment)
        ? segment
        : ":param",
    );
  }
  return out.join("/");
}

function stripUrlToPathname(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  try {
    const parsed = new URL(value, "http://placeholder.invalid");
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return redactPath(parsed.pathname);
  } catch {
    return undefined;
  }
}

function scrubTransaction(transaction: string): string | undefined {
  const space = transaction.indexOf(" ");
  const method = space > 0 ? transaction.slice(0, space) : "";
  const path = stripUrlToPathname(space > 0 ? transaction.slice(space + 1) : transaction);
  if (path === undefined) return undefined;
  return method ? `${method} ${path}` : path;
}

function scrubBreadcrumb(breadcrumb: SentryBreadcrumbLike): SentryBreadcrumbLike {
  const { message: _message, data, ...rest } = breadcrumb;
  const isUrlBreadcrumb =
    (typeof breadcrumb.category === "string" &&
      URL_BREADCRUMB_CATEGORIES.has(breadcrumb.category)) ||
    (typeof breadcrumb.type === "string" && URL_BREADCRUMB_TYPES.has(breadcrumb.type));

  if (!isUrlBreadcrumb || !data || typeof data !== "object") {
    return rest;
  }

  const scrubbedData: Record<string, string> = {};
  for (const key of URL_BREADCRUMB_DATA_KEYS) {
    const pathname = stripUrlToPathname(data[key]);
    if (pathname !== undefined) {
      scrubbedData[key] = pathname;
    }
  }

  return Object.keys(scrubbedData).length > 0 ? { ...rest, data: scrubbedData } : rest;
}

function scrubRequest(request: SentryRequestLike): SentryRequestLike | undefined {
  const scrubbed: SentryRequestLike = {};
  if (typeof request.method === "string") {
    scrubbed.method = request.method;
  }
  const pathname = stripUrlToPathname(request.url);
  if (pathname !== undefined) {
    scrubbed.url = pathname;
  }
  return Object.keys(scrubbed).length > 0 ? scrubbed : undefined;
}

function scrubUser(user: SentryUserLike): SentryUserLike | undefined {
  if (typeof user.id === "string" || typeof user.id === "number") {
    return { id: user.id };
  }
  return undefined;
}

function scrubContexts(contexts: Record<string, unknown>): Record<string, unknown> | undefined {
  const scrubbed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(contexts)) {
    if (ALLOWED_CONTEXT_KEYS.has(key)) {
      scrubbed[key] = value;
    }
  }
  return Object.keys(scrubbed).length > 0 ? scrubbed : undefined;
}

function scrubExceptionValue(value: SentryExceptionValueLike): SentryExceptionValueLike {
  const scrubbedStacktrace = value.stacktrace
    ? {
        ...value.stacktrace,
        ...(Array.isArray(value.stacktrace.frames)
          ? {
              frames: value.stacktrace.frames.map((frame) => {
                if (!frame || typeof frame !== "object" || !("vars" in frame)) return frame;
                const { vars: _vars, ...rest } = frame;
                return rest;
              }),
            }
          : {}),
      }
    : undefined;

  return {
    ...value,
    value: "[redacted]",
    ...(scrubbedStacktrace ? { stacktrace: scrubbedStacktrace } : {}),
  };
}

/**
 * Strips every field that can carry writer manuscript text or PII before an event leaves
 * the browser or server for Sentry. Error messages (such as ProseMirror's `Invalid content
 * for node ...`) are replaced with `"[redacted]"` while preserving error type and stack trace.
 */
export function scrubSentryEvent<T extends SentryScrubbableEvent>(event: T): T {
  const next: SentryScrubbableEvent = { ...event };

  delete next.message;
  delete next.logentry;
  delete next.extra;

  if (typeof next.transaction === "string") {
    const transaction = scrubTransaction(next.transaction);
    if (transaction) next.transaction = transaction;
    else delete next.transaction;
  }

  if (next.exception?.values && Array.isArray(next.exception.values)) {
    next.exception = {
      ...next.exception,
      values: next.exception.values.map(scrubExceptionValue),
    };
  }

  if (next.request && typeof next.request === "object") {
    const scrubbedRequest = scrubRequest(next.request);
    if (scrubbedRequest) {
      next.request = scrubbedRequest;
    } else {
      delete next.request;
    }
  }

  if (next.user && typeof next.user === "object") {
    const scrubbedUser = scrubUser(next.user);
    if (scrubbedUser) {
      next.user = scrubbedUser;
    } else {
      delete next.user;
    }
  }

  if (next.contexts && typeof next.contexts === "object") {
    const scrubbedContexts = scrubContexts(next.contexts);
    if (scrubbedContexts) {
      next.contexts = scrubbedContexts;
    } else {
      delete next.contexts;
    }
  }

  if (Array.isArray(next.breadcrumbs)) {
    next.breadcrumbs = next.breadcrumbs.map(scrubBreadcrumb);
  }

  return next as T;
}
