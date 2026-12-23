import { clock, load, save } from "./config.ts";

/** A reminder ("say") goes out as it is, a job ("do") is done by Claude at that time. */
export interface Item {
  id: string;
  kind: "say" | "do";
  text: string;
  at?: string;
  cron?: string;
  /** Links in the text that the owner sent or a search found, so the job may open them. */
  links?: string[];
  /** When it was set or last came, so nothing is lost while the computer sleeps. */
  since: number;
}

const list = () => load<{ items: Item[] }>("later.json", { items: [] }).items;
const keep = (items: Item[]) => save("later.json", { items });
const next = (item: Item): Date | null => (item.at ? new Date(item.at) : Bun.cron.parse(item.cron!, new Date(item.since)));

export function add(item: Omit<Item, "id" | "since">): string {
  if (!item.at === !item.cron) return "Not kept: give either at or cron.";
  if (item.at && !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(item.at)) return "Not kept: at must look like 2026-12-25T17:00.";
  const fresh = { ...item, id: Math.random().toString(36).slice(2, 7), since: Date.now() };
  let first: Date | null;
  try {
    first = next(fresh);
  } catch (e) {
    return `Not kept: ${(e as Error).message}`;
  }
  if (!first || Number.isNaN(+first)) return "Not kept: that time never comes.";
  if (+first <= Date.now()) return `Not kept: that time is past, it is ${clock(Date.now())} now.`;
  keep([...list(), fresh]);
  return `Kept as ${fresh.id}. ${item.cron ? "First" : "Comes"} ${clock(first)}.`;
}

export function cancel(id: string): boolean {
  const items = list();
  keep(items.filter((i) => i.id !== id));
  return items.some((i) => i.id === id);
}

export const upcoming = () =>
  list()
    .map((item) => ({ ...item, next: next(item) }))
    .sort((a, b) => +(a.next ?? 0) - +(b.next ?? 0));

/** Hands over what is due. One that fails stays and is tried again at the next look. */
export async function run(deliver: (item: Item, late: string) => Promise<void>, paused: boolean): Promise<void> {
  const now = Date.now();
  for (const item of upcoming()) {
    if (!item.next || +item.next > now || (paused && item.kind === "do")) continue;
    await deliver(item, now - +item.next > 600_000 ? ` (this was for ${clock(item.next)})` : "");
    // read again: one may have been added or cancelled while this went out
    keep(list().flatMap((i) => (i.id !== item.id ? [i] : i.cron ? [{ ...i, since: now }] : [])));
  }
}
