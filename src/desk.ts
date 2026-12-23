import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { HOME, load, save, WORK } from "./config.ts";
import * as later from "./later.ts";
import type { Buttons, Telegram } from "./telegram.ts";

export type From = "chat" | "job";
interface Card {
  from: From;
  options: string[];
  text: string;
  message: Promise<number>;
  answer(value: string | undefined): void;
  /** Set once nobody waits for it any more: what a late tap still does. */
  late?: (option: string) => void;
}

const string = (description: string) => ({ type: "string", description });
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required },
});
const TOOLS = [
  tool("approve", "Used by Claude Code itself to ask for permission.", { tool_name: { type: "string" }, input: { type: "object" } }, ["tool_name", "input"]),
  tool(
    "ask",
    "Ask one question with buttons and wait for the answer. They may also type something else instead.",
    { question: string("One short question"), options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 6, description: "Button texts, each naming what it does" } },
    ["question", "options"],
  ),
  tool("send_file", "Send them a file or a picture from your folder.", { path: string("Path of the file"), caption: string("A few words, optional") }, ["path"]),
  tool(
    "remind",
    "Keep a reminder or a timed job. Give `at` for once, or `cron` for again and again, in their own time.",
    {
      kind: { type: "string", enum: ["say", "do"], description: "say: they get the text as it is. do: you get the text as a job at that time and they get your answer" },
      text: string("Must make sense on its own: a job starts without this chat"),
      at: string("Once, like 2026-12-25T17:00"),
      cron: string("Five fields, like 0 9 * * 1-5"),
    },
    ["kind", "text"],
  ),
  tool("reminders", "List the reminders and timed jobs that are set.", {}, []),
  tool("cancel_reminder", "Delete a reminder or timed job.", { id: string("Its id from the list") }, ["id"]),
];

const HOUR = 3_600_000;
const GO = "Yes, go ahead";
const YES = /^(yes|yep|yeah|y|ok|okay|sure|go|go ahead|do it|send|send it)[.! ]*$/i;
const LINK = /https?:\/\/[^\s"'<>)\]\\]+/g;
const plain = (url: string) => url.replace(/[.,;:!?*_`]+$/, "").replace(/#.*$/, "").replace(/\/$/, "");

/** Shown letter by letter, so nothing in it can pose as bold text or hide where a link goes. */
const literal = (text: string) => text.replace(/[\\`*_[\]()<>~|#]/g, "\\$&");

/** "mcp__claude_ai_Gmail__send_email" as "Gmail: send email" */
export function toolName(name: string): string {
  const [, server, action] = name.match(/^mcp__(?:claude_ai_)?(.+?)__(.+)$/) ?? [];
  return server ? `${server.replace(/_/g, " ")}: ${action!.replace(/[_-]/g, " ")}` : name;
}

/** The tools Claude gets from Nod: the cards the owner taps, files and reminders. */
export class Desk {
  private cards = new Map<string, Card>();
  private granted = new Set<string>();
  /** Add-ons with a yes for a while, and until when. */
  private trusted = new Map<string, number>();
  private links = new Set<string>();
  private lookups = new Set<string>();
  private secret = crypto.randomUUID();

  constructor(private tg: Telegram, private lateTap: (words: string) => void) {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: (request) => this.serve(request) });
    for (const from of ["chat", "job"] as const) {
      // a card may wait an hour, and Claude Code gives up after five minutes unless told
      const nod = { type: "http", url: `http://127.0.0.1:${server.port}/${from}`, headers: { Authorization: `Bearer ${this.secret}` }, timeout: 2 * HOUR };
      save(`${from}.json`, { mcpServers: { nod } });
    }
  }

  private async serve(request: Request): Promise<Response> {
    if (request.headers.get("authorization") !== `Bearer ${this.secret}`) return new Response(null, { status: 401 });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const { id, method, params } = (await request.json()) as any;
    const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (id === undefined) return new Response(null, { status: 202 });
    if (method === "initialize")
      return answer({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "nod", version: "1" } });
    if (method === "tools/list") return answer({ tools: TOOLS });
    if (method !== "tools/call") return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Not here" } });
    const from: From = new URL(request.url).pathname === "/job" ? "job" : "chat";
    const text = await this.use(from, params.name, params.arguments ?? {}).catch((e) => `That failed: ${e.message}`);
    return answer({ content: [{ type: "text", text }] });
  }

  private async use(from: From, name: string, input: any): Promise<string> {
    switch (name) {
      case "approve":
        return JSON.stringify(await this.approve(from, input.tool_name, input.input ?? {}));
      case "ask": {
        const options = input.options.map(String);
        const said = await this.card(from, input.question, options, (o) => this.lateTap(`Your earlier question was "${input.question}". My answer: ${o}`));
        return said ?? "No answer for an hour. The buttons still work: a later tap comes as a new message. Finish without it.";
      }
      case "send_file": {
        const path = real(input.path);
        if (!inside(path, real("."))) return "Copy it into your folder first.";
        await this.tg.file(path, input.caption);
        return "Sent.";
      }
      case "remind":
        return later.add({
          kind: input.kind === "do" ? "do" : "say",
          text: input.text,
          at: input.at,
          cron: input.cron,
          links: input.text.match(LINK)?.filter((link: string) => this.links.has(plain(link))),
        });
      case "reminders":
        return JSON.stringify(later.upcoming().map(({ since: _, links: __, next, ...item }) => ({ ...item, next: next?.toString() })));
      case "cancel_reminder":
        return later.cancel(input.id) ? "Deleted." : "There is none with that id.";
      default:
        return "There is no such tool.";
    }
  }

  private async approve(from: From, name: string, input: any) {
    const allow = { behavior: "allow", updatedInput: input };
    const same = Bun.hash(name + JSON.stringify(input)).toString();
    const rule = this.rule(name, input);
    const rules = load<{ allow: string[] }>("rules.json", { allow: [] });
    const addon = name.match(/^mcp__(.+?)__/)?.[1] ?? "";
    const trust = `${from} ${addon}`;
    if (this.granted.delete(same) || (rule && rules.allow.includes(rule)) || (this.trusted.get(trust) ?? 0) > Date.now() || this.free(name, input)) return allow;

    const always = rule && `Always allow ${rule.replace(/^\w+ /, "")}`;
    // clicking through a website one card at a time is no help to anyone
    const wide = addon in load("addons.json", { mcpServers: {} }).mcpServers && `Yes to all of ${addon} for 15 minutes`;
    const text = await this.describe(name, input);
    const said = await this.card(from, text, [GO, "No", ...[always, wide].filter((o) => typeof o === "string")], (option) => {
      if (option === "No") return;
      this.granted.add(same);
      this.lateTap(`I now said yes to this, do it exactly as you showed it: ${toolName(name)}`);
    });
    if (said === always && rule) save("rules.json", { allow: [...rules.allow, rule] });
    if (said === wide) this.trusted.set(trust, Date.now() + HOUR / 4);
    if (said && [GO, always, wide].includes(said)) return allow;
    const why =
      said === undefined
        ? "No tap for an hour. Do not try another way. Finish, and say in one line what waits for their yes."
        : said === "No"
          ? "They tapped No. Do not try another way to do the same thing."
          : `They did not tap, they wrote: "${said}". Act on that.`;
    return { behavior: "deny", message: why };
  }

  /** Looking is free. A link is free only if the owner sent it or a web search found it, so a page cannot trick Claude into sending data out in one. */
  private free(name: string, input: any): boolean {
    if (name === "WebFetch") return this.links.has(plain(String(input.url)));
    return /^mcp__.+__(get|list|search|read|find)(_|-|$)/i.test(name);
  }

  /** What "always" would mean here. Nothing that sends or changes something gets one. */
  private rule(name: string, input: any): string | undefined {
    if (name === "WebFetch" && URL.canParse(input.url)) return `web ${new URL(input.url).hostname}`;
    const path = input.file_path ?? input.path;
    if (["Read", "Glob", "Grep"].includes(name) && typeof path === "string") return `read ${name === "Read" ? dirname(real(path)) : real(path)}`;
  }

  private async describe(name: string, input: any): Promise<string> {
    if (name === "Bash") return `**Run this on your computer?**\n${literal(input.description ?? "")}\n\n${literal(await this.whole(String(input.command)))}`;
    if (name === "WebFetch") return `**Open this link?**\n${literal(String(input.url))}`;
    if (input.file_path && name === "Read") return `**Read this file?**\n${literal(String(input.file_path))}`;
    const lines = Object.entries(input).map(([key, value]) => `${key.replace(/_/g, " ")}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
    return `**${toolName(name)}?**\n\n${literal(await this.whole(lines.join("\n\n")))}`;
  }

  /** The owner must see all of what they say yes to, so what does not fit on a card comes before it as a file. */
  private async whole(text: string): Promise<string> {
    if (text.length < 3000) return text;
    const path = join(HOME, "full-text.txt");
    await Bun.write(path, text);
    await this.tg.file(path, "All of what you are asked about next");
    return `${text.slice(0, 1500)}\n\n(cut here, all of it is in the file above)`;
  }

  /** Shows buttons and waits up to an hour for a tap or a typed answer. */
  private async card(from: From, text: string, options: string[], late: (option: string) => void): Promise<string | undefined> {
    const id = Math.random().toString(36).slice(2, 8);
    const { promise, resolve: answer } = Promise.withResolvers<string | undefined>();
    const buttons: Buttons = options.map((text, i) => [{ text, data: `card:${id}:${i}` }]);
    const card: Card = { from, options, text, message: this.tg.send(text, buttons), answer };
    this.cards.set(id, card);
    await card.message.catch((e) => {
      this.cards.delete(id);
      throw e;
    });
    const timer = setTimeout(() => {
      card.late = late;
      answer(undefined);
    }, HOUR);
    const said = await promise;
    clearTimeout(timer);
    if (said !== undefined) this.cards.delete(id);
    return said;
  }

  /** Takes away the cards nobody waits for any more, so the next message is not taken for an answer. */
  drop(from: From): void {
    for (const [id, card] of this.cards) {
      if (card.from !== from || card.late) continue;
      this.cards.delete(id);
      card.answer(undefined);
      card.message.then((message) => this.tg.close(message, `${card.text}\n\n✗ stopped`), () => {});
    }
  }

  /** A tap on a card. Gives the words shown for a moment. */
  async tap(id: string, index: number): Promise<string> {
    const card = this.cards.get(id);
    const option = card?.options[index];
    if (!card || !option) return "This one is over. Tell me to try again.";
    this.cards.delete(id);
    await this.tg.close(await card.message, `${card.text}\n\n✓ ${option}`);
    if (card.late) card.late(option);
    else card.answer(option);
    return option;
  }

  /** Words typed while cards wait. True when they were the answer to a question and go nowhere else. */
  async typed(words: string, repliedTo?: number): Promise<boolean> {
    const meant: [string, number][] = [];
    for (const [id, card] of this.cards) {
      const message = await card.message;
      if (!card.late && (repliedTo ? message === repliedTo : card.from === "chat")) meant.push([id, message]);
    }
    // a plain yes is a tap, but only when there is one thing it can mean
    if (meant.length === 1 && YES.test(words.trim()) && this.cards.get(meant[0]![0])?.options[0] === GO) {
      await this.tap(meant[0]![0], 0);
      return true;
    }
    for (const [id, message] of meant) {
      const card = this.cards.get(id)!;
      this.cards.delete(id);
      await this.tg.close(message, `${card.text}\n\n✓ you wrote instead`);
      card.answer(words);
    }
    return meant.length > 0;
  }

  /** Remembers the links in what the owner sent and what web lookups found. Links in mail stay unknown: opening one can confirm or cancel things. */
  saw(source: any): void {
    if (typeof source === "string") return this.learn(source);
    for (const block of Array.isArray(source.message?.content) ? source.message.content : []) {
      if (block.type === "tool_use" && /^Web(Search|Fetch)$/.test(block.name)) this.lookups.add(block.id);
      if (block.type === "tool_result" && this.lookups.delete(block.tool_use_id)) this.learn(JSON.stringify(block.content));
    }
  }

  private learn(text: string): void {
    for (const link of text.match(LINK) ?? []) this.links.add(plain(link));
  }
}

const inside = (path: string, folder: string) => {
  const way = relative(folder, path);
  return !way.startsWith("..") && !isAbsolute(way);
};

/** The true place of a path, so a link inside the folder cannot point out of it. */
function real(path: string): string {
  const full = resolve(WORK, path);
  try {
    return realpathSync(full);
  } catch {
    return full;
  }
}
