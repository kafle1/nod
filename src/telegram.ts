import { join } from "node:path";
import { mine } from "./config.ts";
import { split, toHtml } from "./markdown.ts";

const API = process.env.NOD_TELEGRAM_API ?? "https://api.telegram.org";
export type Buttons = { text: string; data: string }[][];

class Refused extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

export class Telegram {
  private last: Promise<unknown> = Promise.resolve();
  /** Files go in a row of their own: one can take minutes, and words must not wait behind it. */
  private lastFile: Promise<unknown> = Promise.resolve();
  private uploads = new AbortController();
  /** The id of the last message that went out. */
  newest = 0;

  constructor(private token: string, private chat = 0) {}

  /** Waits for as long as Telegram cannot be reached, unless told how often to try. */
  async call(method: string, params: Record<string, unknown> = {}, tries = Infinity, limit = 75_000, stop?: AbortSignal): Promise<any> {
    const form = new FormData();
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) form.append(key, value instanceof Blob ? value : typeof value === "string" ? value : JSON.stringify(value));
    for (let n = 1; ; n++) {
      let wait = Math.min(2 ** n, 60);
      try {
        const body = Object.keys(params).length ? form : undefined;
        const signal = AbortSignal.any([AbortSignal.timeout(limit), ...(stop ? [stop] : [])]);
        const answer: any = await (await fetch(`${API}/bot${this.token}/${method}`, { method: "POST", body, signal })).json();
        if (answer.ok) return answer.result;
        if (answer.error_code < 500 && answer.error_code !== 429) throw new Refused(answer.error_code, answer.description);
        wait = answer.parameters?.retry_after ?? wait;
      } catch (e) {
        // the address in a network error holds the bot's token, so only its message goes on
        if (e instanceof Refused || n >= tries) throw e instanceof Refused ? e : new Error(`Telegram did not answer: ${(e as Error).message}`);
      }
      if (n >= tries) throw new Error("Telegram kept saying wait");
      await Bun.sleep(wait * 1000);
    }
  }

  /** One after the other, so messages arrive in the order they were said. */
  send(markdown: string, buttons?: Buttons): Promise<number> {
    const sent = this.last.then(async () => {
      const parts = split(markdown);
      let id = 0;
      for (const [i, part] of parts.entries()) {
        const keys = buttons && i === parts.length - 1 ? { reply_markup: keyboard(buttons) } : {};
        const message = { chat_id: this.chat, link_preview_options: { is_disabled: true }, ...keys };
        const result = await this.call("sendMessage", { ...message, text: toHtml(part), parse_mode: "HTML" }).catch((e) => {
          if (e instanceof Refused && e.code === 400) return this.call("sendMessage", { ...message, text: part });
          throw e;
        });
        id = result.message_id;
        this.newest = Math.max(this.newest, id); // a file can arrive in between
      }
      return id;
    });
    this.last = sent.catch(() => {});
    return sent;
  }

  /** Puts the answer on a card and takes its buttons away. */
  async close(id: number, markdown: string): Promise<void> {
    await this.call("editMessageText", { chat_id: this.chat, message_id: id, text: toHtml(markdown), parse_mode: "HTML" }, 3).catch(() => {});
  }

  file(file: Blob & { name?: string }, caption = ""): Promise<unknown> {
    const kind = /\.(jpe?g|png|webp)$/i.test(file.name!) ? "photo" : /\.(mp4|mov)$/i.test(file.name!) ? "video" : "document";
    const words = { chat_id: this.chat, caption: toHtml(caption.slice(0, 1000)), parse_mode: "HTML" };
    const { signal } = this.uploads;
    const sent = Promise.all([this.last, this.lastFile]).then(async () => {
      signal.throwIfAborted();
      const send = (as: string) => this.call(`send${as[0]!.toUpperCase()}${as.slice(1)}`, { ...words, [as]: file }, 2, 600_000, signal);
      // a picture too big or too long for Telegram still goes as a file
      const { message_id } = await send(kind).catch((e) => (kind !== "document" && e instanceof Refused ? send("document") : Promise.reject(e)));
      this.newest = Math.max(this.newest, message_id);
    });
    this.lastFile = sent.catch(() => {});
    return sent;
  }

  /** Ends the files that are still on their way. */
  dropFiles(): void {
    this.uploads.abort();
    this.uploads = new AbortController();
  }

  /** The reply as it is being written. Telegram drops it after 30 seconds or when a message arrives. */
  async draft(id: number, markdown: string): Promise<void> {
    const text = toHtml(markdown.slice(0, 3500));
    await this.call("sendMessageDraft", { chat_id: this.chat, draft_id: id, text, parse_mode: "HTML", can_stop: true }, 1).catch(() => {});
  }

  /** Saves a file the owner sent into the inbox and gives its path. */
  async download(fileId: string, name: string): Promise<string> {
    const { file_path } = await this.call("getFile", { file_id: fileId });
    const safe = name.replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/^\.+/, "").slice(-80);
    const path = join("inbox", `${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}-${crypto.randomUUID().slice(0, 4)}-${safe || "file"}`);
    await Bun.write(mine(path), await fetch(`${API}/file/bot${this.token}/${file_path}`, { signal: AbortSignal.timeout(120_000) }));
    return path;
  }
}

const keyboard = (rows: Buttons) => ({ inline_keyboard: rows.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) });
