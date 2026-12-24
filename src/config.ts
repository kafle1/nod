import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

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
  if (!existsSync(path)) return fallback;
  try {
    return { ...fallback, ...JSON.parse(readFileSync(path, "utf8")) };
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${(e as Error).message}`);
  }
}

/** Written beside and moved over, so a crash never leaves half a file. Only the owner can read it. */
export function save(file: string, value: unknown): void {
  const path = join(HOME, file);
  writeFileSync(`${path}.new`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${path}.new`, path);
}

export const inside = (path: string, folder: string) => {
  const way = relative(folder, path);
  return !way.startsWith("..") && !isAbsolute(way);
};

/** The true place of a path in Claude's folder, also of a file that is not there yet, so a planted link cannot point out of it. */
export function real(path: string): string {
  const full = resolve(WORK, path);
  try {
    return realpathSync(full);
  } catch {
    return full === "/" ? full : join(real(dirname(full)), basename(full));
  }
}

/** The same path when it truly is in Claude's folder. */
export function mine(path: string): string {
  const place = real(path);
  if (!inside(place, real("."))) throw new Error(`${path} is not in your folder.`);
  return place;
}

/** A file from Claude's folder. Claude can also make a pipe there, and reading one waits forever and stops all of Nod. */
export function contents(path: string, most: number): File {
  const place = mine(path);
  const file = openSync(place, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const about = fstatSync(file);
    if (!about.isFile()) throw new Error(`${path} is not a normal file.`);
    if (about.size > most) throw new Error(`${path} is over ${most / 1e6} MB.`);
    const bytes = new Uint8Array(about.size);
    return new File([bytes.subarray(0, readSync(file, bytes))], basename(place), { type: Bun.file(place).type });
  } finally {
    closeSync(file);
  }
}

export function log(what: unknown): void {
  console.error(new Date().toISOString().slice(0, 19), what instanceof Error ? what.message : what);
}

export const clock = (at: Date | number) =>
  new Date(at).toLocaleString("en-US", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
