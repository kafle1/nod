import { mkdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { type Config, HOME, load, save, WORK } from "./config.ts";
import * as later from "./later.ts";
import { Telegram } from "./telegram.ts";

const MAC = platform() === "darwin";
const UNIT = MAC ? join(homedir(), "Library/LaunchAgents/app.nod.plist") : join(homedir(), ".config/systemd/user/nod.service");
const LOG = join(HOME, "nod.log");
const MAIN = join(import.meta.dir, "nod.ts");
/** The oldest Claude Code that Nod was tried with. */
const OLDEST_CLAUDE = "2.1.357";

export async function setup(): Promise<void> {
  mkdirSync(WORK, { recursive: true, mode: 0o700 });
  const old = load<Partial<Config>>("config.json", {});
  console.log("\nThree steps: Claude, a Telegram bot, and you.\n");

  const version = Bun.which("claude") && (await $`claude --version`.nothrow().text()).split(" ")[0]!;
  if (!version) fail("Claude Code is not here yet. Install it from https://claude.com/claude-code, then run: nod setup");
  if (Bun.semver.order(version, OLDEST_CLAUDE) < 0) fail(`Claude Code ${version} is too old for Nod. Run: claude update, then: nod setup`);
  if (!(await signedIn())) {
    console.log("1. Sign in to Claude with your own account:\n");
    await login();
  }
  console.log("1. Claude is signed in ✓\n");

  let token = old.token;
  console.log("2. Make your bot: open https://t.me/BotFather, send /newbot, and answer its two questions.\n   It then gives you a token, a long line like 8123456789:AAH4x...\n");
  while (!token || !(await botName(token))) {
    if (token) console.log("   Telegram does not know that token. Copy the whole line from BotFather.");
    token = prompt("   Paste the token here:")?.trim();
    if (!token) fail("No token, nothing was changed. Start again with: nod setup");
  }
  const bot = await botName(token);
  console.log(`2. Your bot is @${bot} ✓\n`);

  const tg = new Telegram(token);
  let owner = old.token === token ? old.owner : undefined;
  let name = old.name;
  if (!owner) {
    await stop();
    // only someone who sees this screen knows the code, so nobody else can claim the bot
    const code = crypto.randomUUID().slice(0, 8);
    console.log(`3. Open this and press Start:\n\n   https://t.me/${bot}?start=${code}\n\n   Or send @${bot} this code from your phone: ${code}\n\n   Waiting for you...`);
    let offset = 0;
    while (!owner)
      for (const update of await tg.call("getUpdates", { offset, timeout: 50, allowed_updates: ["message"] })) {
        offset = update.update_id + 1;
        const { from, text } = update.message ?? {};
        if (text?.replace("/start", "").trim() === code) [owner, name] = [from.id as number, from.first_name as string];
      }
    save("state.json", { offset });
  }
  let tz = old.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  // a rented server runs on UTC, its owner rarely does
  if (!old.tz && /UTC|GMT/.test(tz)) do tz = prompt("\n   Your time zone, like Europe/Paris:", tz)?.trim() || tz;
  while (!isZone(tz));
  const config: Config = { folders: [], ...old, token, owner, name: name ?? "you", tz };
  save("config.json", config);
  console.log(`3. Hello ${config.name} ✓\n`);

  if (!old.token) {
    process.env.TZ = config.tz;
    later.add({ kind: "do", cron: "30 7 * * *", text: MORNING });
    later.add({ kind: "do", cron: "0 10,13,17 * * *", text: CHECK });
  }
  await install();
  await new Telegram(token, owner).send(HELLO.replace("{name}", config.name));
  console.log(`Nod is running. Say hi to it on Telegram.${MAC ? "\nIt works while this Mac is awake: keep it plugged in with the lid open." : ""}\n`);
}

const HELLO = `**Hi {name}, I am ready.**

Text me what you need, or send a voice note, a photo or a file. Try this now: *remind me in 2 minutes to stretch*

**Your mail and calendar:** connect them once at https://claude.ai/settings/connectors, send /new, then ask me what is on today.

I look things up on my own. Before I send, post or change anything, I show you exactly what and wait for your tap.

At 7:30 you get a morning brief, and three times a day I check quietly if something needs you. /reminders shows these, and you can delete them there.`;
const MORNING = `Morning brief. With the mail and calendar connectors, look at today's meetings and the mail since yesterday evening. Tell them in at most 80 words: today's meetings with times and any clash, then what needs an answer today, most urgent first. Read jobs.md for what is waiting for them. If no connector is there, say once that connecting mail and calendar at claude.ai, Settings, Connectors makes this useful, and note in memory.md that you said it.`;
const CHECK = `Quiet check. With the mail and calendar connectors, look for something new since the last few hours that a good assistant would interrupt them for: a person waiting on them, a meeting that moved, money, a deadline today. Newsletters, receipts and sales pitches never count. Read inbox-seen.md first and do not tell them the same thing twice, then add what you told them there, one line each, and keep it under 100 lines. Nothing worth it, or no connector: only a dash.`;

const isZone = (tz: string) => {
  try {
    return !!new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    return false;
  }
};
const signedIn = async () => (await $`claude auth status`.nothrow().quiet()).stdout.toString().includes('"loggedIn": true');
const botName = (token: string): Promise<string | undefined> => new Telegram(token).call("getMe", {}, 2).then((me) => me.username, () => undefined);

export async function login(): Promise<void> {
  await Bun.spawn(["claude", "auth", "login"], { stdio: ["inherit", "inherit", "inherit"] }).exited;
  if (!(await signedIn())) fail("Claude is still signed out.");
}

/** Keeps Nod running: after a crash, after a restart, with no window open. */
async function install(): Promise<void> {
  // what this window knows and a service would not: where programs are, and which Claude account is meant
  const vars: Record<string, string> = { PATH: [dirname(Bun.which("claude")!), process.env.PATH, dirname(process.execPath)].join(":"), NOD_HOME: HOME };
  if (process.env.CLAUDE_CONFIG_DIR) vars.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
  mkdirSync(dirname(UNIT), { recursive: true });
  if (MAC) {
    const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    await Bun.write(
      UNIT,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>app.nod</string>
  <key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(MAIN)}</string><string>run</string></array>
  <key>EnvironmentVariables</key><dict>${Object.entries(vars).map(([key, value]) => `<key>${key}</key><string>${xml(value)}</string>`).join("")}</dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(LOG)}</string><key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict></plist>
`,
    );
  } else {
    await Bun.write(
      UNIT,
      `[Unit]
Description=Nod, your assistant on Telegram
After=network-online.target

[Service]
ExecStart="${process.execPath}" "${MAIN}" run
Environment=${Object.entries(vars).map(([key, value]) => `"${key}=${value}"`).join(" ")}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`,
    );
    if ((await $`systemctl --user daemon-reload && systemctl --user enable nod`.nothrow().quiet()).exitCode)
      fail("This computer has no systemd for your user, so keep Nod running yourself with: nod run");
    if ((await $`loginctl enable-linger`.nothrow().quiet()).exitCode)
      console.log("To keep Nod running after you log out, run once: sudo loginctl enable-linger $USER\n");
    if (!Bun.which("bwrap") || !Bun.which("socat"))
      console.log("Tip: with bubblewrap and socat installed, Nod can run harmless commands without asking you:\n  sudo apt install bubblewrap socat\n");
  }
  await start();
}

const domain = `gui/${process.getuid?.()}`;

export async function start(): Promise<void> {
  if (!(await Bun.file(UNIT).exists())) fail("Nod is not set up yet. Run: nod setup");
  if (!MAC) return void (await $`systemctl --user restart nod`.quiet());
  await stop();
  await $`launchctl bootstrap ${domain} ${UNIT}`.quiet();
}

export async function stop(): Promise<void> {
  if (!MAC) return void (await $`systemctl --user stop nod`.nothrow().quiet());
  await $`launchctl bootout ${domain}/app.nod`.nothrow().quiet();
  // launchd needs a moment before the same name can start again
  for (let i = 0; i < 50 && (await running()); i++) await Bun.sleep(100);
}

export const running = async () =>
  (MAC ? await $`launchctl print ${domain}/app.nod`.nothrow().quiet() : await $`systemctl --user is-active nod`.nothrow().quiet()).exitCode === 0;

export async function logs(): Promise<void> {
  const command = MAC ? ["tail", "-n", "100", "-f", LOG] : ["journalctl", "--user", "-u", "nod", "-n", "100", "-f", "-o", "cat"];
  await Bun.spawn(command, { stdio: ["inherit", "inherit", "inherit"] }).exited;
}

export async function uninstall(): Promise<void> {
  await stop();
  if (!MAC) await $`systemctl --user disable nod`.nothrow().quiet();
  await $`rm -f ${UNIT}`;
  console.log(`Nod is off. Your notes, reminders and files are still in ${HOME}. To remove everything:\n  rm -r ${HOME} ~/.local/bin/nod`);
}

export function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
