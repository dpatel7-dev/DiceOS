# Dice Workstation

**Your Dice, on any computer.** Sit down at a Mac or a Windows PC that isn't yours (a school's, a library's, a friend's), type
`dice`, bring your Dice with your Dice Cloud code, and everything of yours is one screen away. When you go,
it leaves nothing behind.

It's the DiceOS desktop as an app, so the computer keeps its own system, with its settings and its rules, and
Dice works inside them. (It runs on Linux too.)

## What it's for

- **Gateway.** Dice Workstation opens with it: everything of yours, one screen. Your other Dice computers
  and whether they're on, what's due in Axiom and the notes you last wrote, Dice Drop, your Cloud PC, your
  web apps (your school's) and cloud games.
- **Bring your Dice.** Type your Dice Cloud code (or a short code your Dice PC shows), and your notes, Axiom,
  apps and look arrive, locked before they leave your computers.
- **Your Dice PC, from anywhere.** With [DiceLink](https://github.com/dpatel7-dev/dicelink) on the Mac, the
  Gateway turns your Dice PC on at home (`dicelink wake`) and opens its screen (`dicelink connect`).
- **Continue.** What's due this week, and what you were writing last night on the TV.
- **Dice Drop.** A link or some text from the Mac to your TV or Dice PC, and back.
- **Leave nothing here.** On a Mac other people use: Dice saves everything to Dice Cloud, takes your things
  and its own settings off the Mac, and quits. Next time, anywhere, your code brings it all back.

## Get it

In Terminal:

```sh
curl -fsSL https://djp7.pythonanywhere.com/workstation/install.sh | sh
```

Or, with [pca](https://github.com/dpatel7-dev/Project-CLI-Access), pick **dice workstation**. Then type `dice`,
or open **Dice** from Launchpad or Spotlight.

No sudo and no administrator password: everything goes in `~/.dice-workstation`, the `dice` command in
`~/.local/bin` (or a folder Terminal already looks in), and Dice in your own `~/Applications`. If the Mac has
no Python 3.9+ that works (a Mac without Apple's Command Line Tools), Dice gets a private copy
(python-build-standalone) in `~/.dice-workstation/python`. If the Mac doesn't allow that to run, the
installer says so and stops: it never gets around what whoever looks after the computer has set.

### On Windows

Press the Windows key, type *PowerShell*, press Enter, then paste this and press Enter:

```powershell
irm https://djp7.pythonanywhere.com/workstation/install.ps1 | iex
```

(Or with pca, pick **dice workstation**.) Then type `dice`, or open **Dice** from the Start menu.

No administrator: everything goes in `%USERPROFILE%\.dice-workstation`, with the `dice` command in its `bin`
folder (added to your PATH). If the PC has no Python 3.9+ that works, Dice gets a private copy there too. If
the PC doesn't allow that to run, the installer says so and stops. Dice opens in Chrome, Edge or Brave as an
app window (every Windows 10 and 11 has Edge). Files are your user folder and USB drives; the Terminal is
PowerShell, in Windows' own console (Windows 10 version 1809 or newer).

## What it does, and doesn't

- `dice` starts Prism, DiceOS's helper, with `--workstation`, as you, on `127.0.0.1`, and opens the desktop in
  Chrome (or Edge, or Brave) as an app window, with the browser's own settings and rules, or else in the usual
  browser.
- Files are your home folder (and USB sticks, in `/Volumes`); Terminal is your own shell.
- Prism leaves the computer alone: Wi-Fi, Bluetooth, the screen, Shield, drivers, installing apps, the
  computer's name, time zone, keyboard and password are refused, and restarting or shutting down only
  restarts or quits Dice. Links and Lens open in the computer's own browser, so its filters apply to them.
- Leave nothing here clears what the browser kept for Dice, then `quit-clean` removes `settings.json`, the
  logs and the update log from `~/.dice-workstation` (the app, its Python and its key stay).
- Only its owner can open it: the desktop page needs a cookie that a one-time ticket gives, and `dice` gets
  the ticket with the key in `~/.dice-workstation/key`, which only you can read.

## Commands

| | |
|---|---|
| `dice` | open it |
| `dice stop` | stop its helper (your windows come back next time) |
| `dice restart` | stop, then open again |
| `dice update` | get the newest (pca keeps it up to date too) |
| `dice status` | is it running, and where |
| `dice uninstall` | remove it (keeps its settings; your own files are never in it) |
