const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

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
      code: (c) => `<pre>${c.trimEnd()}</pre>\n\n`,
      heading: (c) => `<b>${c}</b>\n\n`,
      paragraph: (c) => `${c}\n\n`,
      blockquote: (c) => `<blockquote>${c.trim()}</blockquote>\n\n`,
      link: (c, { href }) => (/^(https?|mailto|tg):/.test(href) ? `<a href="${esc(href)}">${c}</a>` : c),
      list: (c, { depth }) => (depth ? `\n${c}` : `${c}\n`),
      listItem: (c, { depth, ordered, start, index }) =>
        `${"   ".repeat(depth)}${ordered ? `${(start ?? 1) + index}.` : "•"} ${c.trim()}\n`,
      th: (c) => `${c} | `,
      td: (c) => `${c} | `,
      tr: (c) => `${c.slice(0, -3)}\n`,
      table: (c) => `${c}\n`,
      hr: () => "\n",
    })
    .trim();

/** Telegram takes 4096 characters a message. Cuts between lines and keeps a code block a code block. */
export function split(markdown: string, max = 3500): string[] {
  const parts: string[] = [];
  let part = "";
  let fence = "";
  for (const line of markdown.split("\n").flatMap((l) => l.match(new RegExp(`.{1,${max}}`, "gsu")) ?? [""])) {
    if (part.length + line.length > max) {
      parts.push(fence ? `${part}\`\`\`` : part);
      part = fence ? `${fence}\n` : "";
    }
    part += `${line}\n`;
    if (/^\s*```/.test(line)) fence = fence ? "" : line.trim();
  }
  return [...parts, part].filter((p) => p.trim());
}
