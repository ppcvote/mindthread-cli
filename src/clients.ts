import { existsSync, readFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { writePrivate } from "./files.js";
import { UsageError } from "./output.js";

export function clients(home = homedir(), platform = process.platform, env = process.env, probe = existsSync) {
  const windows = platform === "win32";
  const { join } = windows ? win32 : posix;
  const app = windows ? env.APPDATA || join(home, "AppData", "Roaming")
    : platform === "darwin" ? join(home, "Library", "Application Support")
    : env.XDG_CONFIG_HOME || join(home, ".config");
  const code = join(app, "Code", "User");
  const extension = join(code, "globalStorage", "saoudrizwan.claude-dev");
  const cline = join(home, ".cline", "data", "settings");
  const codex = env.CODEX_HOME || join(home, ".codex");
  return [
    ["claude-code", "Claude Code", join(home, ".claude.json"), join(home, ".claude")],
    ["claude-desktop", "Claude Desktop", join(app, "Claude", "claude_desktop_config.json"), join(app, "Claude")],
    ["cursor", "Cursor", join(home, ".cursor", "mcp.json"), join(home, ".cursor"), join(app, "Cursor")],
    ["vscode", "VS Code", join(code, "mcp.json"), code],
    ["codex", "Codex", join(codex, "config.toml"), codex],
    ["gemini", "Gemini CLI", join(home, ".gemini", "settings.json"), join(home, ".gemini")],
    ["cline", "Cline", join(probe(cline) ? cline : join(extension, "settings"), "cline_mcp_settings.json"), extension, cline],
    ["windsurf", "Windsurf", join(home, ".codeium", "windsurf", "mcp_config.json"), join(home, ".codeium", "windsurf"), join(app, "Windsurf")],
  ].map(([id, name, path, ...markers]) => ({ id, name, path, detected: [path, ...markers].some(p => probe(p)) }));
}
export type Client = ReturnType<typeof clients>[number];

export function selectClients(all: Client[], input: string) {
  const ids = input.split(",").map(s => s.trim().toLowerCase());
  if (input === "none") return [];
  if (ids.some(id => !all.some(c => c.id === id))) throw new UsageError(`Choose from ${all.map(c => c.id).join(", ")} or none.`);
  return all.filter(c => ids.includes(c.id));
}

export function launcher(platform = process.platform) {
  const args = ["-y", "mindthread-cli", "mcp"];
  return platform === "win32" ? { command: "cmd.exe", args: ["/d", "/c", "npx", ...args] } : { command: "npx", args };
}

// Locate a property by token offsets. Only replace MindThread's value, so
// comments, formatting, large numbers and all unrelated properties survive.
function jsonConfig(original: string, group: string, entry: object) {
  const source = original.trim() ? original : "{}\n";
  const tokens = [...source.matchAll(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}[\],:]|[^\s{}[\],:"/]+|\S/g)]
    .filter(t => !t[0].startsWith("/") || t[0] === "/");
  const cleaned = tokens.map((t, i) => t[0] === "," && ["}", "]"].includes(tokens[i + 1]?.[0]) ? "" : t[0]).join(" ");
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error();
  function property(start: number, key: string, value: object, nested = false): string {
    if (tokens[start][0] !== "{") throw Error();
    let depth = 0, found = -1;
    for (let i = start + 1; i < tokens.length; i++) {
      const token = tokens[i][0];
      if (depth === 0 && token === "}") {
        if (found >= 0) {
          if (!nested) return property(found, "mindthread", entry, true);
          const from = tokens[found].index!;
          let j = found + 1, level = ["{", "["].includes(tokens[found][0]) ? 1 : 0;
          while (level > 0) {
            const t = tokens[j++][0];
            if (t === "{" || t === "[") level++;
            if (t === "}" || t === "]") level--;
          }
          if (JSON.stringify(parsed[group].mindthread) === JSON.stringify(entry)) return original;
          const last = tokens[j - 1];
          return source.slice(0, from) + JSON.stringify(entry) + source.slice(last.index! + last[0].length);
        }
        const at = tokens[start].index! + 1;
        const indent = nested ? "    " : "  ";
        return source.slice(0, at) + "\n" + indent + JSON.stringify(key) + ": " + JSON.stringify(value) +
          (i === start + 1 ? "\n" + indent.slice(2) : ",") + source.slice(at);
      }
      if (depth === 0 && token.startsWith('"') && tokens[i+1][0] === ":" && JSON.parse(token) === key) {
        if (found !== -1) throw Error();
        found = i + 2;
      }
      if (token === "{" || token === "[") depth++;
      if (token === "}" || token === "]") depth--;
    }
    throw Error();
  }
  return property(0, group, { mindthread: entry });
}

function codexConfig(source: string, spec: ReturnType<typeof launcher>, directory?: string) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const block = ["[mcp_servers.mindthread]", "command = " + JSON.stringify(spec.command),
    "args = " + JSON.stringify(spec.args),
    ...(directory ? [`env = { MINDTHREAD_CONFIG_DIR = ${JSON.stringify(directory)} }`] : []),
  ].join(newline);
  if (source.split(/\r?\n/).some((_, i, lines) => lines.slice(i, i + (directory ? 4 : 3)).join(newline) === block)) return source;
  // Avoid guessing the bounds of custom TOML tables, inline maps or dotted keys.
  if (/^\s*(?:\[\s*)?["']?mcp_servers["']?\s*(?:=|\.\s*["']?mindthread\b)/mi.test(source)) throw Error();
  return source + (source ? newline + newline : "") + block + newline;
}

export function planClient(client: Client) {
  const { path, id } = client;
  try {
    const exists = existsSync(path);
    if (exists && !lstatSync(path).isFile()) throw Error();
    const before = exists ? readFileSync(path, "utf8") : "";
    const spec = launcher();
    const dir = process.env.MINDTHREAD_CONFIG_DIR && resolve(process.env.MINDTHREAD_CONFIG_DIR);
    const after = id === "codex" ? codexConfig(before, spec, dir) :
      jsonConfig(before, id === "vscode" ? "servers" : "mcpServers",
        { ...(id === "vscode" ? { type: "stdio" } : {}), ...spec, ...(dir ? { env: { MINDTHREAD_CONFIG_DIR: dir } } : {}) });
    const action = after === before ? "unchanged" : exists ? "update" : "create";
    const backup = action === "update" ? path + "." + randomUUID() + ".bak" : undefined;
    return {
      info: { id, path, action, backup },
      apply() {
        if (action === "unchanged") return;
        if (exists !== existsSync(path) || (exists && readFileSync(path, "utf8") !== before)) {
          throw new Error(`${path} changed during setup. Run mindthread init again.`);
        }
        if (backup) writePrivate(backup, before);
        writePrivate(path, after);
      },
    };
  } catch {
    throw new Error(`Check ${path} for invalid settings or a conflicting MindThread entry, then retry mindthread init.`);
  }
}
