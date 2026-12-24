import { clock, load, log, save } from "./config.ts";
import { exact } from "./markdown.ts";
import type { Buttons } from "./telegram.ts";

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

export function add(item: Omit<Item, "id" | "since">): Item {
  if (!item.text?.trim()) throw new Error("Not kept: there is no text.");
  if (!item.at === !item.cron) throw new Error("Not kept: give either at or cron.");
  if (item.at && !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(item.at)) throw new Error("Not kept: at must look like 2026-12-25T17:00.");
  const fresh = { ...item, id: Math.random().toString(36).slice(2, 7), since: Date.now() };
  const first = next(fresh);
  if (!first || Number.isNaN(+first)) throw new Error("Not kept: that time never comes.");
  if (+first <= Date.now()) throw new Error(`Not kept: that time is past, it is ${clock(Date.now())} now.`);
  keep([...list(), fresh]);
  return fresh;
}

/** One reminder as the owner sees it. A job shows all of its text, because Claude wrote it and will follow it alone. */
export function card(item: Item): [string, Buttons] {
  const at = next(item);
  const text = item.kind === "do" ? `, a job for me\n${exact(item.text, "long")}` : `\n${item.text}`;
  return [`**${at ? clock(at) : "Never"}**${item.cron ? ", again and again" : ""}${text}`, [[{ text: "Delete", data: `later:${item.id}` }]]];
}

export function cancel(id: string): Item | undefined {
  const items = list();
  keep(items.filter((i) => i.id !== id));
  return items.find((i) => i.id === id);
}

export const upcoming = () =>
  list()
    .map((item) => ({ ...item, next: next(item) }))
    .sort((a, b) => +(a.next ?? 0) - +(b.next ?? 0));

/** Hands over what is due. One that fails is put back for the next look. */
export async function run(deliver: (item: Item, late: string) => Promise<void>, noJobs: () => boolean): Promise<void> {
  const now = Date.now();
  for (const { next: at, ...item } of upcoming()) {
    if (!at || +at > now || (item.kind === "do" && noJobs())) continue;
    // off the list before it goes out, or a full disk would send it again every few seconds
    keep(list().flatMap((i) => (i.id !== item.id ? [i] : i.cron ? [{ ...i, since: now }] : [])));
    await deliver(item, now - +at > 600_000 ? ` (this was for ${clock(at)})` : "").catch((e) => {
      log(e);
      keep([...list().filter((i) => i.id !== item.id), item]);
    });
  }
}
