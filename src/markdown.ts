const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const BOXES: Record<string, string> = { shown: "<blockquote>", long: "<blockquote expandable>" };

/** Shown letter by letter in a box of its own, with the marks that turn text around made visible. */
export function exact(text: string, box: "shown" | "long" | "code"): string {
  const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)));
  const seen = text.replace(/[\u202a-\u202e\u2066-\u2069\u200b\u2060\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  return `${fence}${box}\n${seen}\n${fence}`;
}

/** Claude's Markdown as the small set of HTML tags Telegram shows. */
export const toHtml = (markdown: string): string =>
  Bun.markdown
    .render(markdown, {
      text: esc,
      html: esc,
      strong: (c) => `<b>${c}</b>`,
      emphasis: (c) => `<i>${c}</i>`,
      strikethrough: (c) => `<s>${c}</s>`,
      codespan: (c) => `<code>${c}</code>`,
      code: (c, meta) => {
        const box = BOXES[meta?.language ?? ""] ?? "<pre>";
        return `${box}${c.trimEnd()}</${box.match(/\w+/)![0]}>\n`;
      },
      heading: (c) => `<b>${c}</b>\n\n`,
      paragraph: (c) => `${c}\n\n`,
      blockquote: (c) => `<blockquote>${c.trim()}</blockquote>\n`,
      link: (c, { href }) => (/^(https?|mailto|tg):/.test(href) ? `<a href="${esc(href)}">${c}</a>` : c),
      list: (c, { depth }) => (depth ? `\n${c}` : `${c}\n`),
      listItem: (c, { depth, ordered, start, index, checked }) =>
        `${"   ".repeat(depth)}${ordered ? `${(start ?? 1) + index}.` : checked === undefined ? "•" : checked ? "✓" : "○"} ${c.trim()}\n`,
      th: (c) => `${c} | `,
      td: (c) => `${c} | `,
      tr: (c) => `${c.slice(0, -3)}\n`,
      table: (c) => `${c}\n`,
      hr: () => "\n",
    }, { autolinks: { url: true } })
    .replace(/\n\n(?=<(blockquote|pre)\b)/g, "\n") // a box brings its own space
    .trim();

/** Telegram takes 4096 characters a message. Cuts between lines and keeps a code block a code block. */
export function split(markdown: string, max = 3500): string[] {
  const parts: string[] = [];
  let part = "";
  let fence = "";
  let ticks = "";
  for (const line of markdown.split("\n").flatMap((l) => l.match(new RegExp(`.{1,${max}}`, "gsu")) ?? [""])) {
    if (part.length + line.length > max) {
      parts.push(part + ticks);
      part = fence ? `${fence}\n` : "";
    }
    part += `${line}\n`;
    const run = line.match(/^\s*(`{3,})/)?.[1];
    if (run && !ticks) [fence, ticks] = [line.trim(), run];
    else if (run && line.trim() === run && run.length >= ticks.length) fence = ticks = "";
  }
  return [...parts, part].filter((p) => p.trim());
}
