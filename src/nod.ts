#!/usr/bin/env bun
import { existsSync, realpathSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { Bot, log } from "./bot.ts";
import { type Config, HOME, load, save } from "./config.ts";
import { fail, login, logs, running, setup, start, stop, uninstall } from "./setup.ts";

const HELP = `nod setup            first start, or change the bot
nod status           is it running
nod start | stop     turn it on or off
nod login            sign in to Claude again
nod allow <folder>   let it work in one more folder without asking
nod add browser      let it use Chrome
nod add <name> <command>   give it any other tools (an MCP server)
nod remove <name>    take those tools away
nod logs             what it is doing, live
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
    if (folder === "/" || homedir().startsWith(folder)) fail("That is too much. Name one project folder.");
    const now = config();
    save("config.json", { ...now, folders: [...new Set([...now.folders, folder])] });
    await start();
    console.log(`Nod may now work in ${folder} without asking.`);
    break;
  }
  case "add":
  case "remove": {
    config();
    const headless = platform() === "linux" && !process.env.DISPLAY ? ["--headless"] : [];
    const [program, ...args] = rest.length || argument !== "browser" ? rest : ["bun", "x", "--bun", "@playwright/mcp@latest", ...headless];
    if (!argument || !/^[a-z0-9-]+$/.test(argument) || (command === "add" && !program)) fail("Like this: nod add notes npx -y some-mcp-server");
    const { mcpServers } = load<{ mcpServers: Record<string, unknown> }>("addons.json", { mcpServers: {} });
    if (command === "add") mcpServers[argument] = { command: program, args };
    else if (argument in mcpServers) delete mcpServers[argument];
    else fail(`There is none with that name. You have: ${Object.keys(mcpServers).join(", ") || "none"}`);
    save("addons.json", { mcpServers });
    await start();
    console.log(command === "add" ? `Nod has ${argument} now. It still asks you before it uses it.` : `${argument} is gone.`);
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
