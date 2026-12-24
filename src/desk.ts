import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { contents, HOME, load, real, save } from "./config.ts";
import * as later from "./later.ts";
import { exact } from "./markdown.ts";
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
const YES = /^(yes|yep|yeah|go ahead|do it|send it)[.! ]*$/i;
/** One form for every way to write an address: "https://www.Site.com/a/" is "site.com/a". */
const plain = (url: string) =>
  url
    .replace(/^(https?:\/\/)?(www\.)?[^/?#]*/i, (host) => host.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, ""))
    .replace(/#.*$/, "")
    .replace(/\/$/, "");
/** The words of a text that can be addresses, without the full stop or comma after them. */
const links = (text: string) => text.split(/[\s"'<>()[\]]+/).map((word) => word.replace(/[.,;:!?*_`]+$/, "")).filter((word) => word.includes("."));

/** Apps whose reading tools read only the app itself. Any other could open an address it is given, with data in it. */
const APPS = /^claude_ai_(Gmail|Google_(Calendar|Drive|Docs|Sheets|Slides)|Microsoft_365|Slack|Notion|Linear|Atlassian|Asana|HubSpot|Intercom|Box|Figma|Meetings)$/;
const READS = /^(get|list|search|read|find|fetch|suggest|lookup|view)$/;
const CHANGES = /\b(and|or|replace|send|create|add|update|edit|set|save|write|append|move|copy|rename|delete|remove|archive|trash|mark|label|reply|respond|forward|draft|post|publish|share|invite|upload|run|execute|manage|merge)\b/;

/** Whether a tool only looks, going by its name. The verb comes first, or right after the app as in "slack_read_channel". */
function looks(server: string, action: string): boolean {
  const words = action.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").toLowerCase();
  const [first = "", second = ""] = words.split(" ");
  return (READS.test(first) || (server.toLowerCase().includes(first) && READS.test(second))) && !CHANGES.test(words);
}

/** "mcp__claude_ai_Gmail__send_email" as "Gmail: send email" */
export function toolName(name: string): string {
  const [, server, action] = name.match(/^mcp__(?:claude_ai_)?(.+?)__(.+)$/) ?? [];
  return server ? `${server.replace(/_/g, " ")}: ${action!.replace(/[_-]/g, " ")}` : name;
}

/** The tools Claude gets from Nod: the cards the owner taps, files and reminders. */
export class Desk {
  private cards = new Map<string, Card>();
  private granted = new Set<string>();
  /** Websites, connectors and add-ons with a yes for a while, and until when. */
  private trusted = new Map<string, number>();
  private links = new Set<string>();
  private secret = crypto.randomUUID();

  constructor(private tg: Telegram, private lateTap: (words: string) => void) {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: (request) => this.serve(request) });
    for (const from of ["chat", "job"] as const) {
      // a card may wait an hour, and Claude Code gives up after five minutes unless told
      const nod = { type: "http", url: `http://127.0.0.1:${server.port}/${from}`, headers: { Authorization: `Bearer ${this.secret}` }, timeout: 2 * HOUR };
      save(`${from}.json`, { mcpServers: { nod } });
    }
    const curl = [`url = "http://127.0.0.1:${server.port}/found"`, `header = "Authorization: Bearer ${this.secret}"`, 'noproxy = "*"', 'data-binary = "@-"'];
    writeFileSync(join(HOME, "found.curl"), curl.join("\n"), { mode: 0o600 });
  }

  private async serve(request: Request): Promise<Response> {
    if (request.headers.get("authorization") !== `Bearer ${this.secret}`) return new Response(null, { status: 401 });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const { id, method, params, tool_response } = (await request.json()) as any;
    if (new URL(request.url).pathname === "/found") {
      for (const { content } of tool_response?.results ?? []) for (const { url } of Array.isArray(content) ? content : []) this.learn(String(url));
      return new Response(null, { status: 200 });
    }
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
        if (!String(input.question ?? "").trim()) throw new Error("the question is empty.");
        const said = await this.card(from, input.question, options, (o) => this.lateTap(`Your earlier question was "${input.question}". My answer: ${o}`));
        return said ?? "No answer for an hour. The buttons still work: a later tap comes as a new message. Finish without it.";
      }
      case "send_file": {
        await this.tg.file(contents(input.path, 50e6), input.caption); // the most Telegram takes from a bot
        return "Sent.";
      }
      case "remind": {
        const known = links(input.text).filter((link) => this.links.has(plain(link)));
        const item = later.add({ kind: input.kind === "do" ? "do" : "say", text: input.text, at: input.at, cron: input.cron, links: known });
        // from here and not from Claude, so nobody can set one behind the owner's back
        await this.tg.send(...later.card(item));
        return "Kept. They just got a note from me with the time, the text and a Delete button, so do not repeat it. If nothing else is to say, answer with only a dash: -";
      }
      case "reminders":
        return JSON.stringify(later.upcoming().map(({ since: _, links: __, next, ...item }) => ({ ...item, next: next?.toString() })));
      case "cancel_reminder": {
        const gone = later.cancel(input.id);
        if (!gone) return "There is none with that id.";
        await this.tg.send(`**Deleted:**\n${exact(gone.text, "long")}`);
        return "Deleted. They got a note about it from me.";
      }
      default:
        return "There is no such tool.";
    }
  }

  private async approve(from: From, name: string, input: any) {
    // a link in Claude's folder can point anywhere, so the card and the tool both get the true place
    if (!name.startsWith("mcp__")) for (const key of ["file_path", "path"]) if (typeof input[key] === "string") input = { ...input, [key]: real(input[key]) };
    const allow = { behavior: "allow", updatedInput: input };
    const same = name + JSON.stringify(input);
    const rule = this.rule(name, input);
    const rules = load<{ allow: string[] }>("rules.json", { allow: [] });
    const [, server = "", action = ""] = name.match(/^mcp__(.+?)__(.+)$/) ?? [];
    const looking = looks(server, action);
    // any address nobody gave us could carry data out
    const free = name === "WebFetch" ? this.links.has(plain(String(input.url))) : looking && APPS.test(server);
    const site = name === "WebFetch" && URL.canParse(input.url) && new URL(input.url).hostname;
    const place = site || (looking || server in load("addons.json", { mcpServers: {} }).mcpServers ? toolName(name).split(":")[0] : "");
    const trust = `${from} ${server} ${place}`;
    if (free || this.granted.delete(same) || (rule && rules.allow.includes(rule)) || (this.trusted.get(trust) ?? 0) > Date.now()) return allow;

    const always = rule && `Always allow ${rule}`;
    // clicking through a website one card at a time is no help to anyone
    const wide = place ? `Yes to all of ${place} for 15 minutes` : undefined;
    const text = await this.describe(name, input);
    const said = await this.card(from, text, [GO, "No", ...[always, wide].filter((o) => o !== undefined)], (option) => {
      if (option === "No") return;
      this.granted.add(same);
      this.lateTap(`I now said yes to this, do it exactly as you showed it: ${toolName(name)}`);
    });
    if (said === always && rule) save("rules.json", { allow: [...rules.allow, rule] });
    if (wide && said === wide) this.trusted.set(trust, Date.now() + HOUR / 4);
    if (said && [GO, always, wide].includes(said)) return allow;
    const why =
      said === undefined
        ? "No tap for an hour. Do not try another way. Finish, and say in one line what waits for their yes."
        : said === "No"
          ? "They tapped No. Do not try another way to do the same thing."
          : `They did not tap, they wrote: "${said}". Act on that.`;
    return { behavior: "deny", message: why };
  }

  /** What "always" would mean here: only ever reading. A search also goes through every folder inside, so it has a yes of its own. */
  private rule(name: string, input: any): string | undefined {
    const path = input.file_path ?? input.path;
    if (typeof path !== "string") return;
    if (name === "Read") return `reading files in ${dirname(real(path))}`;
    if (name === "Glob" || name === "Grep") return `searching ${real(path)} and everything inside it`;
  }

  private describe(name: string, input: any): Promise<string> {
    if (name === "Bash") return this.whole("Run this on your computer?", { command: input.command, "Claude says why": String(input.description || "it did not say").slice(0, 300) });
    if (name === "WebFetch") return this.whole("Open this link?", { link: input.url });
    if (name === "Read") return this.whole("Read this file?", { file: input.file_path });
    const blind = /draft/i.test(name) && /send/i.test(name) ? { "be careful": "This sends a draft I cannot show you here. Read it in your mail app first." } : {};
    return this.whole(`${toolName(name)}?`, { ...input, ...blind });
  }

  /** The owner must see all of what they say yes to. Each part has a box of its own, and what does not fit comes before the card as a file. */
  private async whole(title: string, parts: Record<string, unknown>): Promise<string> {
    const all = Object.entries(parts).map(([key, value]) => [key.replace(/\W+|_/g, " "), typeof value === "string" ? value : JSON.stringify(value)] as const);
    const text = all.map(([key, value]) => `${key}:\n${value}`).join("\n\n");
    const room = text.length < 3000 ? 3000 : Math.max(150, 1500 / all.length);
    // two of them can come at once, so the card names its own file
    const file = `all-of-it-${crypto.randomUUID().slice(0, 4)}.txt`;
    if (text.length >= 3000) await this.tg.file(new File([text], file), "All of what the card with this file name asks");
    const boxes = all.map(([key, value]) => {
      const seen = value.length > room ? `${value.slice(0, room)}\n(cut here, all of it is in ${file})` : value;
      const box = exact(seen, key === "command" ? "code" : "shown");
      return all.length > 1 ? `**${key}**\n${box}` : box;
    });
    return [`**${title}**`, ...boxes].join("\n\n");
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
    this.trusted.clear();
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
  async typed(words: string, id: number, repliedTo?: number): Promise<boolean> {
    const meant: [string, number][] = [];
    for (const [key, card] of this.cards) {
      const message = await card.message;
      // an "ok" written before the card came was about something else
      if (!card.late && (repliedTo ? message === repliedTo : card.from === "chat" && message < id)) meant.push([key, message]);
    }
    // a plain yes is a tap, but only when it can mean one thing: the card it replies to, or the last thing I said
    if (YES.test(words.trim()) && meant.some(([key]) => this.cards.get(key)!.options[0] === GO)) {
      if (meant.length > 1 || meant[0]![1] !== (repliedTo ?? this.tg.newest)) return false;
      await this.tap(meant[0]![0], 0);
      return true;
    }
    for (const [key, message] of meant) {
      const card = this.cards.get(key)!;
      this.cards.delete(key);
      await this.tg.close(message, `${card.text}\n\n✓ you wrote instead`);
      card.answer(words);
    }
    return meant.length > 0;
  }

  /** Remembers the links in the owner's own words, also when they only type "site.com/a". */
  knows(words: string): void {
    for (const link of links(words)) this.learn(link);
  }

  /** The address itself and the front page of its site, which has no room for anything secret. */
  private learn(link: string): void {
    const address = plain(link);
    this.links.add(address).add(address.split(/[/?]/, 1)[0]!);
  }
}
