import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ADDONS, type Config, HOME, log, save, WORK } from "./config.ts";

const CLAUDE = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
const PRIVATE = ["config.json", "state.json", "chat.json", "job.json", "found.curl"].map((f) => join(HOME, f));
const settings = (folders: string[], parts = folders.flatMap((f) => gitParts(f))) => ({
  // a chat that lives for months would otherwise grow until each short question costs a lot of the plan
  autoCompactWindow: 120_000,
  // Nod shows its own notes to the owner, Claude Code's would be kept unseen
  autoMemoryEnabled: false,
  // a helper in the cloud would have the network and no cards
  permissions: { deny: ["Agent(isolation:remote)", `Edit(/${CLAUDE}/**)`, ...PRIVATE.flatMap((f) => [`Read(/${f})`, `Edit(/${f})`])] },
  // tells the desk which links a search found, straight from Claude Code, so no text can pose as one
  hooks: { PostToolUse: [{ matcher: "WebSearch", hooks: [{ type: "command", command: `curl -qsK '${join(HOME, "found.curl")}'` }] }] },
  // commands run by themselves only where they cannot reach the network or your own files, except in Nod's folder
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    network: { strictAllowlist: true },
    filesystem: {
      denyRead: ["~/"],
      allowRead: [WORK, ...folders, join(HOME, "bun"), join(CLAUDE, "shell-snapshots")],
      // a link planted in the browser's folder would send its files elsewhere
      // Linux takes about 3000 of these, so with more than 500 projects commands may only read there
      denyWrite: [join(WORK, "browser"), ...(parts.length > 1500 ? folders : parts)],
    },
  },
});

/** What git would run by itself the next time you use it, also in projects up to two levels down. */
function gitParts(folder: string, depth = 0): string[] {
  try {
    const parts: string[] = [];
    const path = join(folder, ".git");
    if (existsSync(path)) {
      const git = realpathSync(path);
      parts.push(...(statSync(git).isDirectory() ? ["hooks", "config", "modules"].map((part) => join(git, part)) : [git]));
      // a link to nowhere is left out, the sandbox cannot start with one on its list
    } else if (!depth && !lstatSync(path, { throwIfNoEntry: false })) parts.push(path);
    if (depth < 2)
      for (const inner of readdirSync(folder, { withFileTypes: true }))
        if (inner.isDirectory() && inner.name !== ".git") parts.push(...gitParts(join(folder, inner.name), depth + 1));
    return parts;
  } catch {
    return [folder]; // nobody can look inside, so nothing may be written there either
  }
}

const FREE = ["WebSearch", "Agent", "Skill", ...["ask", "send_file", "remind", "reminders", "cancel_reminder"].map((t) => `mcp__nod__${t}`)];
// only these, so nothing new in Claude Code gets past the cards, such as writing to your other Claude sessions
const TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "WebSearch", "WebFetch", "Agent", "TaskStop", "Skill", "ToolSearch"];

export interface Session {
  /** Hands Claude a message, also in the middle of a job, and gives its id. */
  say(text: string): string;
  /** Stops the turn and drops what still waits behind it. */
  interrupt(): void;
  /** Lets it finish, then it leaves. */
  end(): void;
  kill(): void;
  /** Resolves with the last thing it complained about. */
  exited: Promise<string>;
}

export function startClaude(config: Config, kind: "chat" | "job", extra: string[], onEvent: (event: any) => void): Session {
  const { CLAUDECODE: _, ...env } = process.env;
  const folders = config.folders.filter((f) => existsSync(f));
  save("settings.json", settings(folders)); // a file, because a start command has a limit and many projects would pass it
  const args = [
    ...["-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json"],
    ...["--include-partial-messages", "--replay-user-messages", "--setting-sources", ""],
    ...["--settings", join(HOME, "settings.json"), "--permission-mode", "acceptEdits"],
    ...["--mcp-config", join(HOME, `${kind}.json`), ...(existsSync(ADDONS) ? [ADDONS] : [])],
    ...["--permission-prompt-tool", "mcp__nod__approve"],
    ...["--allowedTools", FREE.join(","), "--tools", TOOLS.join(",")],
    ...["--append-system-prompt-file", join(HOME, "prompt.md")],
    ...(config.model ? ["--model", config.model] : []),
    ...folders.flatMap((f) => ["--add-dir", f]),
    ...extra,
  ];
  const proc = Bun.spawn(["claude", ...args], { cwd: WORK, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const put = (message: unknown) => {
    proc.stdin.write(`${JSON.stringify(message)}\n`);
    proc.stdin.flush();
  };
  const read = async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of proc.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines)
        try {
          if (line.startsWith("{")) onEvent(JSON.parse(line));
        } catch (e) {
          log(e); // one bad line or a full disk must not make it deaf
        }
    }
  };
  return {
    say(text) {
      const uuid = crypto.randomUUID();
      put({ type: "user", uuid, message: { role: "user", content: text } });
      return uuid;
    },
    interrupt: () => put({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt", cancel_queued: true } }),
    end: () => void proc.stdin.end(),
    kill: () => proc.kill(),
    exited: Promise.all([new Response(proc.stderr).text(), read(), proc.exited]).then(([complaint]) => complaint.trim().split("\n").at(-1) ?? ""),
  };
}
