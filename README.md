# Nod

Your own assistant on Telegram. It runs on your computer with your Claude plan, and nothing leaves until you nod.

```
You   Dana wants to move our call. Find a slot tomorrow and write back.
Nod   Looking at your calendar and her mail.
Nod   Gmail: send email?
      to: dana@acme.com
      body: Hi Dana, tomorrow at 3:30 works for me. Same link. Sam
      [Yes, go ahead]  [No]
You   make it 4
Nod   Gmail: send email?
      body: Hi Dana, tomorrow at 4 works for me. Same link. Sam
      [Yes, go ahead]  [No]
```

## Install

You need a Mac or a Linux computer that stays on, [Claude Code](https://claude.com/claude-code) with a paid Claude plan, and Telegram.

```sh
curl -fsSL https://raw.githubusercontent.com/kafle1/nod/main/install.sh | sh
```

It asks three things: sign in to Claude, paste a bot token from [@BotFather](https://t.me/BotFather), and press Start in Telegram. After that Nod starts with the computer and comes back by itself if it crashes.

To give it your mail and calendar, connect them once at claude.ai under Settings, Connectors.

## What you can ask

- "Remind me Friday at 5 to pay the rent."
- "Every weekday at 8, tell me what is on today and which mails need me."
- "Check this page every morning and tell me when the price drops under $400."
- "Read this contract and tell me what to worry about." Send it the file.
- "Add up these receipts and send me a spreadsheet." Send it the photos.

Voice notes work in most languages. Nod turns them into text on your computer, and the first one downloads about 400 MB for that.

You can write while it works. It answers you first, then goes on. Reminders still come when your Claude plan is used up, and anything you asked in the meantime gets its answer once the plan is back.

Nod sets up a morning brief at 7:30 and four quiet checks of your mail a day. Delete them with `/reminders` if you do not want them.

In Telegram: `/status`, `/reminders`, `/stop`, `/pause` and `/new`.

## What it asks you first

Nod may do these on its own:

- search the web, and open links you sent or a search found
- read and search in the apps you connected
- work in its own folder, `~/.nod/work`
- run commands that cannot reach the network or write anywhere else

For everything else you get a card that shows the whole thing: the full mail, the full command, the full link. That includes links found in your mail. If you do not tap, it does not happen.

Some cards have a third button. You can always allow a website or a folder for reading. For tools you added yourself, such as the browser, you can say yes for 15 minutes.

## What to know before you use it

- Telegram can read what you and your bot write, as with every Telegram bot. Do not send it passwords.
- Your messages and what Nod reads go to Claude under your own Claude account and its privacy settings.
- A mail or a web page can try to give an assistant orders. Nod is told to ignore them, and the cards are there for the day that fails. Read a card before you tap it.
- It uses your Claude plan like you do. Long jobs use more of it.
- When the computer sleeps, Nod sleeps. Reminders that came due arrive when it wakes, with a note that they are late.

## More room and more tools

```sh
nod allow ~/projects/site     # it may work in this folder without asking
nod add browser               # it can use Chrome, for sites with forms and logins
nod add <name> <command>      # any other MCP server
nod logs                      # what is going on
nod login                     # sign in to Claude again, about once a month
nod update
nod uninstall
```

On Linux, `sudo apt install bubblewrap socat` lets Nod run harmless commands without a card. Macs have what it needs.

To use one Claude model instead of your plan's default, add `"model": "opus"` to `~/.nod/config.json` and run `nod start`.

## How it is built

One [Bun](https://bun.sh) program of about 1,300 lines. The only packages are the two that voice notes fetch. It listens to Telegram, keeps the reminders, and runs Claude Code as it is, signed in by you. When Claude wants to do something that needs your yes, Claude Code asks Nod, and Nod asks you.

Everything it keeps is in `~/.nod`: your settings, your reminders, and `work/`, where you can read and edit its notes about you in `memory.md`.

Nod is not made by Anthropic or Telegram.

## License

[FSL-1.1-MIT](LICENSE). Use it, change it and share it, also at work. You may not sell it or offer it as a competing product. Each version becomes plain MIT after two years.
