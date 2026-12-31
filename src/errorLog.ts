// Failure logging helpers for the LINE service: describe an error well enough to find its origin
// without ever printing credentials, message text or other personal data. Pure functions only.

export const MAX_RECORD_CHARS = 2000;
export const TRUNCATED = "…(truncated)";
const REDACTED = "<redacted>";
const MAX_FRAMES = 8;
const MAX_FRAME_CHARS = 160;
const MAX_MESSAGE_CHARS = 400;
const MAX_FIELD_CHARS = 80;

const SENSITIVE_NAME = /authorization|cookie|x-line-access|x-line-next-access|x-lal|token|auth|session|secret|key/i;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT = /\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const HEADER_PAIR = /\[\s*"([^"\\]{1,64})"\s*,\s*"(?:[^"\\]|\\.)*"\s*\]/g;
const HEADER_PROP = /"([^"\\]{1,64})"\s*:\s*"(?:[^"\\]|\\.)*"/g;
const PLAIN_HEADER = /(^|[\s"'{,])((?:proxy-)?authorization|set-cookie|cookie|x-line-access|x-line-next-access|x-lal)(\s*[:=]\s*)[^\r\n]*/gi;
const SECRET_PARAM = /\b([\w-]*(?:token|auth|cookie|session|secret|key)[\w-]*)=[^\s&"')\]]+/gi;
const MID = /(?<![0-9A-Za-z])[ucrmsp][0-9a-f]{32}(?![0-9A-Za-z])/g;
const LONG_RUN = /[A-Za-z0-9+/_=-]{40,}/g;

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}${TRUNCATED}` : text);

/** LINE mid / chat id (one of u c r m s p + 32 hex): keep the first 5 characters only. */
export function shortId(text: string): string {
  return text.replace(MID, (id) => `${id.slice(0, 5)}…`);
}

/** Removes credentials from free text. Run it before cutting text, so a secret cannot be cut in half and survive. */
export function redactText(text: string): string {
  let out = text.replace(BEARER, REDACTED).replace(JWT, REDACTED);
  out = out.replace(HEADER_PAIR, (whole: string, name: string) => (SENSITIVE_NAME.test(name) ? `["${name}","${REDACTED}"]` : whole));
  out = out.replace(HEADER_PROP, (whole: string, name: string) => (SENSITIVE_NAME.test(name) ? `"${name}":"${REDACTED}"` : whole));
  out = out.replace(PLAIN_HEADER, (_whole: string, lead: string, name: string, sep: string) => `${lead}${name}${sep}${REDACTED}`);
  out = out.replace(SECRET_PARAM, (_whole: string, name: string) => `${name}=${REDACTED}`);
  out = shortId(out);
  return out.replace(LONG_RUN, (run) => (/[A-Za-z0-9]/.test(run) ? REDACTED : run));
}

const get = (value: unknown, key: string): unknown => {
  try {
    return value !== null && (typeof value === "object" || typeof value === "function") ? (value as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A short, redacted rendering of a string / number / boolean; anything else yields undefined. */
function field(value: unknown, max = MAX_FIELD_CHARS): string | undefined {
  if (typeof value === "string") return cut(redactText(value.slice(0, 400)), max);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

/** Body bytes can be message content: keep the first 32 bytes and say how long it was. */
function sanitizeMessage(raw: string): string {
  const trimmed = raw.replace(/body=<([^>]*)>/g, (_whole: string, hex: string) => {
    const bytes = hex.trim() ? hex.trim().split(/\s+/) : [];
    return `body=<${bytes.slice(0, 32).join(" ")}${bytes.length > 32 ? " …" : ""}> (total ${bytes.length} bytes)`;
  });
  return redactText(trimmed);
}

// Absolute paths shrink to the part after node_modules/ or dist/, otherwise to the file name.
const PACKAGE_PATH = /(?<=[\s(])(?:file:\/\/)?[^\s()]*?[\\/](node_modules[\\/]|dist[\\/])/g;
const OTHER_PATH = /(?<=[\s(])(?:file:\/\/)?(?:[A-Za-z]:)?[\\/](?:[^\s()\\/]+[\\/])+(?=[^\s()\\/]+:\d+)/g;

function frameLines(stack: unknown): string[] {
  if (typeof stack !== "string") return [];
  return stack
    .slice(0, 20_000)
    .split("\n")
    .filter((line) => /^\s*at\s/.test(line))
    .slice(0, MAX_FRAMES)
    .map((line) => `  ${cut(redactText(line.trim().slice(0, 400).replace(PACKAGE_PATH, "$1").replace(OTHER_PATH, "")), MAX_FRAME_CHARS)}`);
}

function describeNonError(value: unknown): string {
  const kind = typeof value;
  if (value === null) return "non-Error reason: null";
  if (typeof value === "string") return `non-Error reason: string(length=${value.length}) ${JSON.stringify(cut(redactText(value.slice(0, 400)), MAX_FIELD_CHARS))}`;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return `non-Error reason: ${kind} ${String(value)}`;
  if (kind === "object") {
    const name = field(get(get(value, "constructor"), "name")) ?? "Object";
    let keys = "";
    try {
      const all = Object.keys(value as object);
      keys = ` keys=[${all.slice(0, 5).map((key) => cut(redactText(key), 20)).join(",")}${all.length > 5 ? ",…" : ""}]`;
    } catch {
      keys = "";
    }
    return `non-Error reason: object constructor=${name}${keys}`;
  }
  return `non-Error reason: ${kind}`;
}

const INTERNAL = /^Request internal failed, ([A-Za-z0-9_.$-]{1,64})\(([^)\s]{0,100})\) -> /;
const HTTP_STATUS = /Request internal failed: status=(\d{3})/;

function describeError(error: Error, depth: number): string[] {
  const lines: string[] = [`name=${field(get(error, "name")) ?? "Error"}`];
  const rawMessage = get(error, "message");
  const raw = typeof rawMessage === "string" ? rawMessage.slice(0, 4000) : "";
  const internal = INTERNAL.exec(raw);
  // The text after " -> " is the JSON of LINE's reply, which can hold message text: never print it.
  const shown = internal ? `${sanitizeMessage(internal[0].slice(0, -4))} -> <data omitted>` : sanitizeMessage(raw);
  lines.push(`message=${cut(shown.replace(/\s*\n\s*/g, " "), MAX_MESSAGE_CHARS)}`);
  const status = HTTP_STATUS.exec(raw);
  if (status) lines.push(`http_status=${status[1]}`);
  if (internal) lines.push(`linejs_request methodName=${field(internal[1]) ?? "?"} path=${field((internal[2] ?? "").split("?")[0]) ?? "?"}`);
  const type = get(error, "type");
  const data = get(error, "data");
  if (typeof type === "string" && data !== undefined) {
    const parts = [`type=${field(type) ?? "?"}`];
    if (isRecord(data)) {
      for (const key of ["code", "reason", "status"]) {
        const value = field(get(data, key));
        if (value !== undefined) parts.push(`data.${key}=${value}`);
      }
    }
    lines.push(`linejs_internal_error ${parts.join(" ")}`);
  }
  const frames = frameLines(get(error, "stack"));
  if (frames.length) lines.push("stack:", ...frames);
  const cause = get(error, "cause");
  if (depth < 1 && cause !== undefined && cause !== null) {
    lines.push("cause:");
    const nested = cause instanceof Error ? describeError(cause, depth + 1) : [describeNonError(cause)];
    lines.push(...nested.map((line) => `  ${line}`));
  }
  return lines;
}

export interface TrailEntry {
  at: number;
  kind: "request" | "response";
  methodName?: string;
  path?: string;
  method?: string;
  status?: number;
}

const pickName = (value: unknown): string | undefined => (typeof value === "string" && /^[A-Za-z0-9_.$-]{1,64}$/.test(value) ? value : undefined);
const pickMethod = (value: unknown): string | undefined => (typeof value === "string" && /^[A-Za-z]{3,10}$/.test(value) ? value.toUpperCase() : undefined);

/** Only the pathname survives (no host, no query): "https://legy.example/S4?x=1" -> "/S4". */
function pickPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let pathname: string | undefined;
  try {
    pathname = new URL(value).pathname;
  } catch {
    if (value.startsWith("/")) pathname = value.split(/[?#]/)[0];
  }
  return pathname !== undefined && /^\/[A-Za-z0-9_\-./~%]{0,80}$/.test(pathname) ? pathname : undefined;
}

/** Ring buffer of the latest linejs requests: method name, path, verb and time only (never headers, bodies or tokens). */
export class RequestTrail {
  private readonly entries: TrailEntry[] = [];
  private readonly capacity: number;

  constructor(capacity = 8, private readonly clock: () => number = Date.now) {
    this.capacity = Math.max(1, Math.floor(capacity));
  }

  /** Never throws: it runs inside linejs' log emitter. */
  record(type: unknown, data: unknown): void {
    try {
      const kind = type === "request" ? "request" : type === "response" ? "response" : undefined;
      if (kind === undefined) return;
      const methodName = pickName(get(data, "methodName"));
      const entry: TrailEntry = { at: this.clock(), kind };
      if (kind === "request") {
        const path = pickPath(get(data, "path"));
        const method = pickMethod(get(data, "method"));
        if (methodName === undefined && path === undefined) return;
        if (methodName !== undefined) entry.methodName = methodName;
        if (path !== undefined) entry.path = path;
        if (method !== undefined) entry.method = method;
      } else {
        const status = get(data, "status");
        if (methodName === undefined || typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) return;
        entry.methodName = methodName;
        entry.status = status;
      }
      this.entries.push(entry);
      while (this.entries.length > this.capacity) this.entries.shift();
    } catch {
      // logging must never disturb the connection
    }
  }

  /** Newest last: entries not older than `windowMs`, at most `max` of them. */
  recent(windowMs = 60_000, max = 5, now: number = this.clock()): TrailEntry[] {
    const fresh = this.entries.filter((entry) => now - entry.at <= windowMs);
    return (max > 0 ? fresh.slice(-max) : []).map((entry) => ({ ...entry }));
  }
}

export const requestTrail = new RequestTrail();

export interface FailureOptions {
  recent?: RequestTrail;
  now?: number;
}

/** One multi-line, redacted, length-capped description of a failure. Never throws. */
export function describeFailure(error: unknown, options: FailureOptions = {}): string {
  let lines: string[];
  try {
    lines = error instanceof Error ? describeError(error, 0) : [describeNonError(error)];
  } catch {
    lines = ["(failure could not be described)"];
  }
  try {
    const now = options.now ?? Date.now();
    const recent = options.recent?.recent(60_000, 5, now) ?? [];
    if (recent.length) {
      lines.push("最近的 linejs 請求（不一定是觸發者）：");
      for (const entry of recent) {
        const age = Math.max(0, Math.round((now - entry.at) / 1000));
        const arrow = entry.kind === "request" ? "→" : "←";
        const status = entry.status !== undefined ? `status=${entry.status}` : "";
        lines.push(`  ${[`-${age}s`, arrow, entry.method, entry.methodName ?? "?", entry.path, status].filter(Boolean).join(" ")}`);
      }
    }
  } catch {
    // the trail is optional context
  }
  const text = lines.join("\n");
  return text.length > MAX_RECORD_CHARS ? `${text.slice(0, MAX_RECORD_CHARS - TRUNCATED.length)}${TRUNCATED}` : text;
}

const NOOP_FRAME = /\bTalkService\.noop\b/;
let noop404Count = 0;

/** True only for linejs' push keepalive (TalkService.noop) answered with HTTP 404. Never throws. */
export function isNoopKeepalive404(reason: unknown): boolean {
  try {
    if (!(reason instanceof Error)) return false;
    const message = get(reason, "message");
    const stack = get(reason, "stack");
    if (typeof message !== "string" || typeof stack !== "string") return false;
    const status = HTTP_STATUS.exec(message.slice(0, 4000));
    return status !== null && status[1] === "404" && NOOP_FRAME.test(stack.slice(0, 20_000));
  } catch {
    return false;
  }
}

/** How many noop keepalive 404 rejections this process has seen. */
export function noopKeepalive404Count(): number {
  return noop404Count;
}

export interface FailureLoggingOptions {
  /** Starts the clean shutdown (main.ts `stop`). */
  stop: () => unknown;
  log?: (...args: unknown[]) => void;
  trail?: RequestTrail;
}

/** Rejections are only logged (process.on, never exit, never stop); the first uncaught exception
 *  logs, sets exitCode 1 and starts the shutdown (process.once). The linejs push keepalive
 *  TalkService.noop answered with HTTP 404 is counted and logged as one short LINE_NOOP_404 line;
 *  only its first occurrence also emits the full UNHANDLED_REJECTION record. Everything else logs in full. */
export function installFailureLogging(options: FailureLoggingOptions): void {
  const log = options.log ?? ((...args: unknown[]) => console.error(...args));
  const trail = options.trail ?? requestTrail;
  const emit = (label: string, error: unknown): void => {
    try {
      log(label, describeFailure(error, { recent: trail }));
    } catch {
      // an unprintable failure must not stop the handler's real work
    }
  };
  process.on("unhandledRejection", (reason) => {
    let full = true;
    try {
      if (isNoopKeepalive404(reason)) {
        noop404Count += 1;
        full = noop404Count === 1;
        log(`LINE_NOOP_404 count=${noop404Count} (push keepalive TalkService.noop got HTTP 404; logged only)`);
      }
    } catch {
      // the counter line must never break the handler
    }
    if (full) emit("UNHANDLED_REJECTION", reason);
  });
  process.once("uncaughtException", (error) => {
    emit("UNCAUGHT_EXCEPTION", error);
    process.exitCode = 1;
    void options.stop();
  });
}
