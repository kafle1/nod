import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const HOME = process.env.NOD_HOME ?? join(homedir(), ".nod");
/** The only folder Claude may change without asking. */
export const WORK = join(HOME, "work");
/** More tools the owner gave Claude with `nod add`, in the form Claude Code reads. */
export const ADDONS = join(HOME, "addons.json");

export interface Config {
  token: string;
  owner: number;
  name: string;
  tz: string;
  /** Claude model name. Left out, the plan's own default is used. */
  model?: string;
  /** More folders Claude may work in without asking, set with `nod allow <folder>`. */
  folders: string[];
}

export function load<T>(file: string, fallback: T): T {
  const path = join(HOME, file);
  return existsSync(path) ? { ...fallback, ...JSON.parse(readFileSync(path, "utf8")) } : fallback;
}

/** Written beside and moved over, so a crash never leaves half a file. Only the owner can read it. */
export function save(file: string, value: unknown): void {
  const path = join(HOME, file);
  writeFileSync(`${path}.new`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${path}.new`, path);
}

export const clock = (at: Date | number) =>
  new Date(at).toLocaleString("en-US", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
