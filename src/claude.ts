import { existsSync } from "node:fs";
import { join } from "node:path";
import { ADDONS, type Config, HOME, WORK } from "./config.ts";

const PRIVATE = ["config.json", "state.json", "chat.json", "job.json"].map((f) => join(HOME, f));
const SETTINGS = {
  // a chat that lives for months would otherwise grow until each short question costs a lot of the plan
  autoCompactWindow: 120_000,
  permissions: { deny: PRIVATE.flatMap((f) => [`Read(/${f})`, `Edit(/${f})`]) },
  // commands run by themselves only where they cannot write outside the folder or reach the network
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    network: { strictAllowlist: true },
    credentials: { files: [...PRIVATE, "~/.claude.json", "~/.claude/.credentials.json", "~/Library/Keychains", "~/.ssh", "~/.aws", "~/.gnupg"].map((path) => ({ path, mode: "deny" })) },
  },
};
const FREE = ["WebSearch", "Agent", "Skill", ...["ask", "send_file", "remind", "reminders", "cancel_reminder"].map((t) => `mcp__nod__${t}`)];
// these need a person at a terminal, or would keep a second list of reminders
const OFF = ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "RemoteTrigger"];

export interface Session {
  /** Hands Claude a message, also in the middle of a job, and gives its id. */
  say(text: string): string;
  interrupt(): void;
  /** Lets it finish, then it leaves. */
  end(): void;
  kill(): void;
  /** Resolves with the last thing it complained about. */
  exited: Promise<string>;
}

export function startClaude(config: Config, kind: "chat" | "job", extra: string[], onEvent: (event: any) => void): Session {
  const { CLAUDECODE: _, ...env } = process.env;
  const args = [
    ...["-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json"],
    ...["--include-partial-messages", "--replay-user-messages", "--setting-sources", ""],
    ...["--settings", JSON.stringify(SETTINGS), "--permission-mode", "acceptEdits"],
    ...["--mcp-config", join(HOME, `${kind}.json`), ...(existsSync(ADDONS) ? [ADDONS] : [])],
    ...["--permission-prompt-tool", "mcp__nod__approve"],
    ...["--allowedTools", FREE.join(","), "--disallowedTools", OFF.join(",")],
    ...["--append-system-prompt-file", join(HOME, "prompt.md")],
    ...(config.model ? ["--model", config.model] : []),
    ...config.folders.flatMap((f) => ["--add-dir", f]),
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
      for (const line of lines) if (line.startsWith("{")) onEvent(JSON.parse(line));
    }
  };
  return {
    say(text) {
      const uuid = crypto.randomUUID();
      put({ type: "user", uuid, message: { role: "user", content: text } });
      return uuid;
    },
    interrupt: () => put({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } }),
    end: () => void proc.stdin.end(),
    kill: () => proc.kill(),
    exited: Promise.all([new Response(proc.stderr).text(), read(), proc.exited]).then(([complaint]) => complaint.trim().split("\n").at(-1) ?? ""),
  };
}
