# Dice Workstation

The DiceOS desktop as an app, for a computer that can't run DiceOS: a school Mac, say (or Linux). The same
desktop, apps and look, in a window of its own. It isn't an operating system: the computer keeps its own,
with its settings and its rules, and Dice works inside them.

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

## What it does, and doesn't

- `dice` starts Prism, DiceOS's helper, with `--workstation`, as you, on `127.0.0.1`, and opens the desktop in
  Chrome (or Edge, or Brave) as an app window, with the browser's own settings and rules, or else in the usual
  browser.
- Files are your home folder (and USB sticks, in `/Volumes`); Terminal is your own shell.
- Prism leaves the computer alone: Wi-Fi, Bluetooth, the screen, Shield, drivers, installing apps, the
  computer's name, time zone, keyboard and password are refused, and restarting or shutting down only
  restarts or quits Dice. Links and Lens open in the computer's own browser, so its filters apply to them.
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
