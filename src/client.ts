/**
 * MindThread REST client: key/config resolution and one request() for every command.
 * Spec: https://mindthread.tw/api/v1/openapi.json
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { writePrivate } from "./files.js";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

export const VERSION = (createRequire(import.meta.url)("../package.json") as { version: string }).version;
export const DEFAULT_API_URL = "https://mindthread.tw/api/v1";
export const KEY_PAGE = "https://mindthread.tw/settings (Settings → API keys)";

export interface Config { apiKey?: string; apiUrl?: string; credentialType?: "device" | "key"; mcpUrl?: string; revokeUrl?: string; clientId?: string }

export const configDir = () => process.env.MINDTHREAD_CONFIG_DIR || join(homedir(), ".mindthread");
export const configFile = () => join(configDir(), "config.json");

export function readConfig(strict = false): Config {
  try {
    if (!existsSync(configFile())) return {};
    const value = JSON.parse(readFileSync(configFile(), "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        ["apiKey", "apiUrl", "mcpUrl", "revokeUrl", "clientId"].some(k => k in value && typeof value[k] !== "string")) throw Error();
    return value;
  } catch {
    if (strict) throw new Error(`Cannot read ${configFile()}. Fix its JSON and permissions, then run mindthread init.`);
    return {};
  }
}

/** The config file holds a secret: owner-only permissions where the OS supports them */
export function writeConfig(patch: Config): void {
  writePrivate(configFile(), JSON.stringify({ ...readConfig(true), ...patch }, null, 2) + "\n");
}

export function deleteConfig(): boolean {
  if (!existsSync(configFile())) return false;
  rmSync(configFile());
  return true;
}

/** MINDTHREAD_API_KEY wins over the saved key, so agents and CI never depend on a file */
export function resolveKey(): { key?: string; source: "env" | "config" | "none" } {
  const env = (process.env.MINDTHREAD_API_KEY || "").trim();
  if (env) return { key: env, source: "env" };
  const saved = (readConfig().apiKey || "").trim();
  return saved ? { key: saved, source: "config" } : { source: "none" };
}

export const apiUrl = () => (process.env.MINDTHREAD_API_URL || readConfig().apiUrl || DEFAULT_API_URL).trim().replace(/\/+$/, "");

/**
 * A URL as it may be printed: parsed, then rebuilt from scheme, host and path only. A user name or
 * password is shown as `***@`, the query and fragment are dropped, and a string that does not
 * parse as a URL is not shown at all.
 */
export function redactUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { return "(invalid URL)"; }
  const userinfo = u.username || u.password ? "***@" : "";
  return `${u.protocol}//${userinfo}${u.host}${u.pathname}`;
}

/** A printable ASCII token, which is what an HTTP header value can carry */
export const isPrintableKey = (key: string): boolean => /^[\x21-\x7e]+$/.test(key);

/** Replace every copy of the key in a text with its mask (a safety net for text that comes from elsewhere) */
export const scrubKey = (text: string, key?: string): string => (key && key.length >= 4 ? text.split(key).join(mask(key)) : text);

/** apiUrl() for messages: never shows a password */
export const shownApiUrl = () => redactUrl(apiUrl());

/** Where apiUrl() came from, for error messages */
export const apiUrlSource = () => (process.env.MINDTHREAD_API_URL ? "MINDTHREAD_API_URL" : readConfig().apiUrl ? `apiUrl in ${configFile()}` : "the default");

/** Hosts where plain http is allowed (local development); URL.hostname keeps the brackets on IPv6 */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const isLoopbackHost = (hostname: string) => LOOPBACK.has(hostname.toLowerCase());

/** mindthread.tw or one of its subdomains */
export const isOfficialHost = (hostname: string) => {
  const h = hostname.toLowerCase();
  return h === "mindthread.tw" || h.endsWith(".mindthread.tw");
};

/**
 * Check a URL before anything (the key included) is sent to it: https anywhere, plain http only
 * to localhost, 127.0.0.1 or ::1. Throws before a connection is opened.
 */
export function checkApiUrl(raw: string, source = apiUrlSource()): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new ApiError(`The API URL from ${source} is not a valid URL. Expected something like ${DEFAULT_API_URL}.`, 0, "invalid_api_url"); }
  if (u.username || u.password) throw new ApiError(`The API URL from ${source} contains a user name or password, which is not supported. Remove it. Expected something like ${DEFAULT_API_URL}. Nothing was sent.`, 0, "invalid_api_url");
  if (u.protocol === "https:") return u;
  if (u.protocol === "http:" && isLoopbackHost(u.hostname)) return u;
  throw new ApiError(
    `Refusing to connect to ${u.protocol}//${u.host} (from ${source}): the API key would be sent without encryption. Use an https:// URL; plain http is only allowed for localhost, 127.0.0.1 and ::1. Nothing was sent.`,
    0,
    "insecure_api_url",
  );
}

let customHostNoted = false;
/** One stderr line per process when the key goes somewhere other than mindthread.tw */
function noteCustomHost(u: URL): void {
  if (customHostNoted || isOfficialHost(u.hostname)) return;
  customHostNoted = true;
  process.stderr.write(`Note: the API key will be sent to ${u.host} (set by ${apiUrlSource()}), not mindthread.tw.\n`);
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/** A redirect keeps the key only within the same origin, or between https mindthread.tw hosts */
export const sameTrust = (from: URL, to: URL) =>
  from.origin === to.origin || (from.protocol === "https:" && to.protocol === "https:" && isOfficialHost(from.hostname) && isOfficialHost(to.hostname));

/** Last 4 characters only (plus the fixed mt_live_/mt_test_ prefix); a key that is not a printable token shows nothing but its length */
export function mask(key: string): string {
  if (!isPrintableKey(key)) return `… (${key.length} characters)`;
  const prefix = /^mt_(live|test|oat)_/.exec(key)?.[0] ?? "";
  return key.length > 12 ? `${prefix}…${key.slice(-4)}` : "…";
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly body: unknown = null) {
    super(message);
  }
  /** The `error` object of the response envelope, or {} */
  get detail(): Record<string, unknown> {
    const e = (this.body as { error?: unknown } | null)?.error;
    return e && typeof e === "object" ? (e as Record<string, unknown>) : {};
  }
}

/** Daily quota from the last response's X-RateLimit-* headers (null before the first call or when absent, e.g. a 401) */
export interface RateInfo { limit: number | null; remaining: number | null; resetEpoch: number | null }
export let lastRate: RateInfo | null = null;
const num = (v: string | null) => (v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type Query = Record<string, string | number | boolean | undefined | null>;
export interface Envelope { ok?: boolean; data?: any; request_id?: string; [k: string]: any }

export function qs(query?: Query): string {
  if (!query) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** auth: true (default) needs a key; "optional" sends one when configured (public endpoints); false never sends it */
export async function request(method: Method, path: string, opts: { query?: Query; body?: unknown; auth?: boolean | "optional" } = {}): Promise<Envelope> {
  const auth = opts.auth ?? true;
  const { key } = resolveKey();
  if (auth === true && !key) throw new ApiError("No API key", 0, "missing_key");
  // Checked before anything is built or sent, and the message never repeats the key: a key with a line break
  // or other control character would otherwise come back inside the HTTP library's own error text
  if (key && auth !== false && !isPrintableKey(key)) {
    const where = resolveKey().source === "config" ? `apiKey in ${configFile()}` : "MINDTHREAD_API_KEY";
    throw new ApiError(`The API key from ${where} (${key.length} characters) is not a valid key: it must be one line of printable characters with no spaces, like mt_live_… or mt_test_…. Copy it again from ${KEY_PAGE}. Nothing was sent.`, 0, "invalid_key_format");
  }
  let target = checkApiUrl(apiUrl() + path + qs(opts.query));
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": `mindthread-cli/${VERSION} (+https://github.com/ppcvote/mindthread-cli)`,
  };
  if (key && auth !== false) headers.Authorization = `Bearer ${key}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (headers.Authorization) noteCustomHost(target);
  const timeoutMs = Number(process.env.MINDTHREAD_TIMEOUT_MS) || 310_000;
  const signal = AbortSignal.timeout(timeoutMs);
  let verb: string = method;
  let payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  let res: Response;
  // Redirects are followed by hand so the key never follows one to another host, whatever the Node version's fetch does
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(target, { method: verb, headers, body: payload, redirect: "manual", signal });
    } catch (e) {
      const reason = e instanceof Error ? (e.name === "TimeoutError" ? `no answer within ${Math.round(timeoutMs / 1000)} s` : (e as Error & { cause?: Error }).cause?.message || e.message) : String(e);
      throw new ApiError(`Cannot reach ${shownApiUrl()}: ${scrubKey(reason, key)}`, 0, "network_error");
    }
    const location = REDIRECTS.has(res.status) ? res.headers.get("location") : null;
    if (!location) break;
    await res.body?.cancel().catch(() => {});
    if (hop >= MAX_REDIRECTS) throw new ApiError(`Too many redirects (more than ${MAX_REDIRECTS}) from ${shownApiUrl()}`, res.status, "too_many_redirects");
    let next: URL;
    try { next = new URL(location, target); } catch { throw new ApiError(`${target.host} sent an invalid redirect`, res.status, "invalid_redirect"); }
    if (!sameTrust(target, next)) {
      throw new ApiError(
        `${target.host} redirected to ${next.protocol}//${next.host}. The CLI does not follow redirects to another host, so the API key was not sent there. If that address is right, set MINDTHREAD_API_URL to it.`,
        res.status,
        "cross_host_redirect",
      );
    }
    // Same rules as fetch: 303, and 301/302 after a POST, become a GET without a body
    if (res.status === 303 ? verb !== "GET" && verb !== "HEAD" : (res.status === 301 || res.status === 302) && verb === "POST") {
      verb = "GET";
      payload = undefined;
      delete headers["Content-Type"];
    }
    target = next;
  }
  const limit = num(res.headers.get("x-ratelimit-limit"));
  if (limit !== null) lastRate = { limit, remaining: num(res.headers.get("x-ratelimit-remaining")), resetEpoch: num(res.headers.get("x-ratelimit-reset")) };
  // An error body is printed as is (--json), so it is checked for a copy of the key first
  const text = res.ok ? await res.text() : scrubKey(await res.text(), key);
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 500) }; }
  if (!res.ok) {
    const err = body && typeof body.error === "object" ? body.error : {};
    const code = typeof err.code === "string" ? err.code : typeof body?.error === "string" ? body.error : `http_${res.status}`;
    const message = typeof err.message === "string" ? scrubKey(err.message, key) : `HTTP ${res.status}`;
    throw new ApiError(message, res.status, code, body && typeof body.error === "object" ? body : { error: { code, message, http_status: res.status } });
  }
  return (body ?? { ok: true }) as Envelope;
}

export const api = {
  get: (path: string, query?: Query) => request("GET", path, { query }),
  post: (path: string, body?: unknown) => request("POST", path, { body: body ?? {} }),
  put: (path: string, body?: unknown) => request("PUT", path, { body: body ?? {} }),
  patch: (path: string, body?: unknown) => request("PATCH", path, { body: body ?? {} }),
  del: (path: string) => request("DELETE", path),
};

/** Path segments from user input (ids) are encoded so they cannot change the route */
export const seg = (s: string) => encodeURIComponent(String(s).trim());
