#!/usr/bin/env bun
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { Bot } from "./bot.ts";
import { type Config, HOME, inside, load, log, save, WORK } from "./config.ts";
import { fail, login, logs, running, setup, start, stop, uninstall } from "./setup.ts";

const HELP = `nod setup            first start, or change the bot
nod status           is it running
nod start | stop     turn it on or off
nod login            sign in to Claude again
nod allow <folder>   let it work in one more folder without asking
nod add browser      let it use Chrome
nod add <name> <command>   give it any other tools (an MCP server)
nod remove <name>    take those tools away
nod logs             what went wrong, live
nod update           get the newest version
nod uninstall        remove it, your files stay
nod run              run it here in this window`;

const [command, argument, ...rest] = process.argv.slice(2);
const config = () => (existsSync(join(HOME, "config.json")) ? load<Config>("config.json", {} as Config) : fail("Nod is not set up yet. Run: nod setup"));

switch (command) {
  case "setup":
    await setup();
    break;
  case "run":
    process.on("unhandledRejection", log);
    // on the charger a Mac stays awake for as long as Nod runs
    if (platform() === "darwin") Bun.spawn(["caffeinate", "-s", "-w", String(process.pid)]);
    await new Bot(config()).run();
    break;
  case "start":
    await start();
    console.log("Nod is on.");
    break;
  case "stop":
    await stop();
    console.log("Nod is off.");
    break;
  case "status":
    config();
    console.log((await running()) ? "Nod is running." : "Nod is off. Turn it on with: nod start");
    break;
  case "login":
    await login();
    await start();
    console.log("Signed in. Nod is on.");
    break;
  case "allow": {
    const folder = argument && existsSync(argument) ? realpathSync(argument) : fail("Name a folder that exists: nod allow ~/projects/site");
    if (inside(homedir(), folder) || inside(HOME, folder) || inside(folder, HOME)) fail("That is too much. Name one project folder.");
    const now = config();
    save("config.json", { ...now, folders: [...new Set([...now.folders, folder])] });
    await start();
    console.log(`Nod may now work in ${folder} without asking. Look over what it changed there before you use it.`);
    break;
  }
  case "add":
  case "remove": {
    config();
    const chrome = argument === "browser" && !rest.length;
    const headless = platform() === "linux" && !process.env.DISPLAY ? ["--headless"] : [];
    const program = chrome ? ["bun", "x", "--bun", "@playwright/mcp@latest", "--output-dir", join(WORK, "browser"), ...headless] : rest;
    if (!argument || !/^[a-z0-9-]+$/.test(argument) || (command === "add" && !program.length)) fail("Like this: nod add notes npx -y some-mcp-server");
    const { mcpServers } = load<{ mcpServers: Record<string, unknown> }>("addons.json", { mcpServers: {} });
    if (command === "add") {
      // not in Claude's folder, where a planted file could change what the program does
      mkdirSync(join(HOME, "addons"), { recursive: true });
      mcpServers[argument] = { command: "sh", args: ["-c", 'cd "$0" && exec "$@"', join(HOME, "addons"), ...program] };
    } else if (argument in mcpServers) delete mcpServers[argument];
    else fail(`There is none with that name. You have: ${Object.keys(mcpServers).join(", ") || "none"}`);
    save("addons.json", { mcpServers });
    await start();
    console.log(command === "add" ? `Nod has ${argument} now. It asks you before it changes anything with it.` : `${argument} is gone.`);
    if (command === "add" && chrome) console.log("It needs Google Chrome on this computer. To use a site you sign in to, ask Nod to open it, then sign in yourself in that window.");
    break;
  }
  case "logs":
    await logs();
    break;
  case "update":
    await Bun.spawn(["sh", join(import.meta.dir, "../install.sh")], { stdio: ["inherit", "inherit", "inherit"] }).exited;
    break;
  case "uninstall":
    await uninstall();
    break;
  default:
    console.log(HELP);
}
