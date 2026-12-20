# Changelog

## 2.15.0

- **Dice Workstation on Windows.** In PowerShell: `irm https://djp7.pythonanywhere.com/workstation/install.ps1 | iex` (or pick **dice workstation** in pca), then type `dice` or open **Dice** from the Start menu. The same as on a Mac: no administrator, everything in `%USERPROFILE%\.dice-workstation` (with a private Python from python-build-standalone if the PC has none that works), and Chrome, Edge or Brave as its window.
- **Prism runs on Windows** (Workstation mode only), with `daemon/dicewin.py` standing in for what Windows does its own way: you as the one person it runs as, Files with your home folder and USB drives (paths with `/`, hidden and system files left out), memory, battery and uptime from Windows itself, links in the PC's own browser, and **the Terminal in Windows' own pseudo console** (ConPTY): PowerShell (7 if it's there), with its colours, resizing as the window does.
- `workstation/dice.py`: the `dice` command on Windows (open, stop, restart, status, update, uninstall). Its helper runs in a console nobody sees, so nothing it starts opens a window.
- Dice Workstation's tests (`npm test` in `workstation/`) start Prism for real and use it as the desktop does: only its owner gets in, then status, Files and a real shell in the Terminal. They run on Windows too.
- Cubby as a Windows icon: `make_icon.py Dice.ico`.

## 2.14.0

- **Dice Workstation: your Dice, on any Mac.** It opens with the Gateway (DiceWeb 2.14.0): your Dice PC at home, Dice Cloud, your Cloud PC, Dice Drop, what's due and your web apps, in one place.
- **`/api/gateway`**: the Dice PCs DiceLink knows on this computer (their names, never their codes), and `dicelink wake` or `dicelink connect` for one of them, started in the background (its window opens by itself). Only for a name DiceLink has, only wake and connect, and only as you.
- **Leave nothing here** (`quit-clean`): Dice Workstation's settings, logs and update log go from `~/.dice-workstation` as it quits; the app, its Python, its key and your own files stay.
- A Workstation only opens web addresses (http and https) in the computer's own browser.

## 2.13.0

- **Dice Workstation: the DiceOS desktop as an app,** for a computer that can't run DiceOS (a school Mac, or Linux). `curl -fsSL https://djp7.pythonanywhere.com/workstation/install.sh | sh`, or pick **dice workstation** in pca, then type `dice` (or open Dice from Launchpad). It runs Prism with `--workstation`, as you: no sudo and no administrator password, everything in `~/.dice-workstation` (with a private Python from python-build-standalone if the Mac has no working one of its own), the `dice` command, and Dice in `~/Applications` with Cubby as its icon. It opens in Chrome (or Edge, or Brave) as an app window, with the browser's own settings and rules, or the usual browser.
- **It never touches the computer itself, or gets around its rules.** In Workstation mode Prism refuses to change Wi-Fi, Bluetooth, brightness, Shield, drivers, apps, the computer's name, time zone or keyboard, the password and the rest (`WS_HANDS_OFF`); restarting and shutting down only restart or quit Dice; links and Lens open in the computer's own browser, so its filters apply. Files are your home folder and `/Volumes`; Terminal is your own shell.
- **Only its owner can open it.** Each Workstation has its own key in `~/.dice-workstation/key` (only you can read it). The desktop page, with its token, only opens with a cookie that a one-time ticket gives (`dice` asks for one with the key, so the key never goes in an address, where other people on the same Mac could see it). Another person's Dice on the same Mac gets its own port.
- On a Mac, Prism reads the volume, battery and memory the Mac's way (osascript, pmset, sysctl and vm_stat).
- Any one part of Prism that fails now answers with what went wrong instead of dropping the request.
- DiceWeb 2.13.0: the planner page, and Dice Workstation's own Settings, power menu and Store.

## 2.12.3

- **A problem report** (`/api/report`; Settings, Power and updates, "Make a report"): DiceOS's version, the computer and its system, memory, temperature, whether apps are in windows and why not, the graphics chip, the network's state, and the last errors from the desktop session, Prism and the last update. Passwords, keys, network names and addresses are left out.
- **With apps in windows, the Dice top bar and dock stay in sight:** maximized and new windows keep clear of them (labwc's `<margin>`).
- DiceWeb 2.12.3: the report, the Store's work and Minecraft kits, the world keeping still behind Lens and games, and fixes for the on-screen keyboard and Dice Cloud.

## 2.12.2

- **Fixed: joining Wi-Fi said "802-11-wireless-security.key-mgmt: property is missing".** NetworkManager 1.48 and newer sometimes can't tell what kind of password a network takes. When that happens, Prism makes the network's settings itself, saying which kind from what the network announces (WPA2, or WPA3's SAE), and joins it. A school or work network that signs in with a name says so plainly.
- **Lens opens as a window.** Lens's windows have their own class (`--class=dice-lens`), and labwc's rule opens each one 1280 x 760, placed over the desktop, even when Lens last had it filling the screen (as every window did before windows).
- The desktop's Chromium never offers to save passwords or fill forms (it's Dice, not a browser); Lens keeps its password manager.
- The start report (DICE-LAST-START.txt) says which screen ran (labwc or cage), which labwc is installed, and whether it stopped as it started.
- DiceWeb 2.12.2: the Cloud PC tutorial, and the reason apps aren't in windows shown as DiceOS starts.

## 2.12.1

- **Dice Cloud PC games draw on the graphics card.** Before, `--gaming` only installed Sunshine, and the desktop it streamed was a screen in memory drawn by the processor, far too slow for games. Now `--gaming` gets NVIDIA's driver if it's missing (then asks for a restart and the same line again), runs Xorg on the card with a 1920 x 1080 screen in memory (`dice-gpu-x.service`, `/etc/X11/dice-gpu.conf`), puts the desktop on that screen (the browser still sees it, through x11vnc), and adds Steam (with the card's 32-bit drawing) and Sunshine as a service, with sound, and the keyboard, mouse and controllers through uinput.
- Sunshine's page answers that computer only (`origin_web_ui_allowed = pc`). The Dice Cloud server (1.1.0) hands it the PIN DiceGaming shows (`POST /api/pin`, with the key), so pairing needs nothing typed and nothing extra open to the internet. `/api/status` says which graphics card it has.
- DiceWeb 2.12.1: Dice Cloud PC says where to rent one for games, and DiceGaming pairs with it by itself.

## 2.12.0

- **Why apps aren't in windows, in plain words.** Prism checks what's running the screen (labwc or cage), which labwc is installed and which apt could get, and whether labwc stopped as it started (with the last thing it said). Settings, Screen shows it, with a button for what's next: Get it (or the newer one), Restart desktop, or Try again. `/api/windows`.
- Getting labwc asks to restart only the desktop, not the whole computer.
- The first time Lens opens with apps in windows, it forgets the full-screen size it had before, so it opens as a window. After that it keeps whatever size you give it.
- **Minecraft on a Raspberry Pi:** Prism Launcher from the Store starts with `MESA_GL_VERSION_OVERRIDE=3.3` on a Pi. By itself the Pi's graphics chip offers OpenGL 3.1, and Minecraft since 1.17 asks for 3.2, so it stopped as it started.
- `dice-compositor` reads labwc's version whichever way labwc prints it.
- DiceWeb 2.12.0: Smooth moves the world at a Pi's speed, Full glass can't freeze the screen, DiceGaming adds Shadow PC and Boosteroid.

## 2.11.1

- **Fixed: "Failed to load extension from /opt/dice/shield… Internal Error while parsing rules".** Shield had never really loaded on a Pi. Chromium rebuilds an extension's rules index inside the extension's own folder, and an index made for another Chromium had been left in the repo since 2.3, in a folder (`/opt/dice`) the person can't write. Now the desktop, Lens and every app window each load their own copy of the extensions (`~/.config/dice/ext/`), made again when DiceOS changes them, and the old index is gone. Shield has a fixed ID now, wherever it's loaded from (Shield 2.5).
- **DiceLink at home:** the desktop gives a laptop on the same Wi-Fi its real address on the home network (`WebRtcLocalIpsAllowedUrls`), instead of a hidden ".local" name some Wi-Fi never lets the laptop find. That's why "Opening a direct line for the picture" could fail with both at home.
- **Who's drawing:** Prism looks at what the screen (labwc or cage) and the desktop's Chromium really have loaded, and Settings, Performance says whether each is drawn by the graphics chip or the processor, and why.
- Getting the graphics drivers first finishes an install a power cut left half done ("dpkg was interrupted"), which otherwise blocks every install. If it still can't get them, it says what apt said.
- DiceWeb 2.11.1.

## 2.11.0

- **Apps in real windows.** Lens, Store apps, games and TV apps now open in windows with a title bar and a close button, over the Dice desktop: move them, resize them, maximise them (double-click the title, or Super + Up), snap them to a side (Super + Left/Right), and go between them with Alt + Tab. The Dice desktop is always underneath, never in the way. This is labwc (`labwc/`), started by `bin/dice-compositor` in place of cage. If the desktop ever stops, it starts again by itself and your windows stay open. Settings, Screen, "Apps open: Full screen" goes back to one thing at a time (cage), and so does DiceOS itself if labwc isn't installed yet, is older than 0.7.2, or doesn't start twice in a row. Prism installs labwc by itself, with the graphics drivers.
- DiceLink: a laptop controlling this screen from beside it (DiceLink 1.2's Control, like Deskflow), or seeing it through a USB HDMI capture adapter, gets no picture over the line until it asks again.
- DiceWeb 2.11.0.

## 2.10.1

- **The graphics chip draws now, on a Raspberry Pi too.** DiceOS only ever installed the graphics drivers (Mesa) on PCs, so on a Pi the processor drew everything: the desktop at about 7 frames a second, games at 3, and typing that stuck now and then. Prism now checks whether the chip is drawing (`/api/gpu`, and Settings, Performance). If the drivers, or the right to use the chip, are missing, it gets them by itself once the computer is online (`/var/log/dice-packages.log`), then asks you to restart. Setting up a new computer and updates now bring them to a Pi as well.
- labwc comes along too, ready for apps in real windows.
- A test makes sure Shield never blocks signing in with Google, Microsoft or Apple.
- DiceWeb 2.10.1.

## 2.10.0

- **Lens, the new web browser (it was SereneTab).** Every website opens in Lens: Chromium, in a window of its own on top of Dice, with Dice's colours (`lens-theme/`), Dice's start page in every new tab, Shield, and a Back to Dice button pinned to its bar (`lens/`). Before, the desktop showed sites inside itself, and sent signing in, films and music to a full-screen window from its own Chromium that only Super + Esc could close. Lens keeps the profile SereneTab's windows had, so you stay signed in.
- **Always a way back to Dice.** Close Lens's last tab or its window (windows on top of Dice draw their own close button now: cage runs without `-d`), press Back to Dice, hold Esc for a moment (new: it closes Lens, a web app's window or a TV app, and only those), Super + Esc, or Home on a remote. Lens keeps your tabs for next time (`--restore-last-session`). Prism finds and closes Lens even if Prism started again while Lens was open.
- A link opened while Lens is open becomes a new tab in it, straight away.
- Lens's windows draw with the graphics chip, like the desktop (unless Settings, Screen has it off).
- `tools/make-lens.js` makes Lens's colours and its mark (a glass lens with the spectrum around its rim). Lens is the default browser (`lens.desktop`, `dice-lens.json`); SereneTab's files go away by themselves.
- DiceWeb 2.10.0.

## 2.9.4

- **Check now no longer sits on "Checking…".** Before it even looked for a newer DiceOS, the updater updated every app from the Dice Store, saying nothing, with no time limit, so on a Pi with apps it could look stuck for a long time. Now it says "Looking for a newer DiceOS…" straight away and checks for DiceOS first. The Store's apps are left to the weekly check, which does them last and gives them half an hour at most (the Store has its own Update all).
- **Updates from Settings finish properly.** An update ends by restarting Prism, and the updater used to go with it, so it never got to say "Done". It runs on its own now, so it carries on, and it says "Done" before Prism restarts.
- One update at a time: Check now while the weekly check is going shows that one instead of starting a second. The weekly check writes to the same log, so Settings shows it too.
- Fixed: on the first start after updating from 2.8 or older, systemd stopped Prism once, 3 minutes in (it was waiting for "I'm fine" messages that Prism didn't know to send yet).
- **The Terminal says why, when its shell won't stay open.** A shell that couldn't start, or ended as soon as it started, used to show only "The shell has closed". Now the Terminal shows the reason (and how the shell ended), and Prism's log has it too (`journalctl -u dice`).
- DiceWeb 2.9.4.

## 2.9.3

- **No more black screen with just the pointer.** Starting up, the screen could stay black with only the pointer on it: the desktop's screen was open, but the desktop never drew (most likely Chromium drawing with the graphics chip, new in 2.9.0, failing as it started), and nothing noticed, so it stayed that way until someone restarted it. Now `dice-keepup` watches: the desktop says it's up, and has drawn, every 20 seconds, and if it hasn't 2½ minutes after starting (or goes quiet later) it's started again by itself. After two tries since the computer started, it starts without the graphics chip until the next restart, and the desktop says so. Chromium's leftover "already open" lock is cleared first, too.
- **The helper can't get stuck.** It answers the desktop straight away (the slower setting up happens after), and systemd's watchdog starts it again if it ever stops answering. systemd never gives up starting it again, either.
- **diced is called Prism now.** Prism, DiceOS's helper (`daemon/prism.py`), does the real things: Wi-Fi, sound, files, power, updates and apps. Computers updating from before start it by the old name until Prism puts its new service file in place, by itself.
- Updates put new service files in place too (they only used to swap `/opt/dice`).
- DiceWeb 2.9.3.

## 2.9.2

- DiceWeb 2.9.2: This Dice, in Settings, About, has everything DiceOS is made of inside it instead of gears, and opened further it all rises up into a tower.

## 2.9.1

- DiceWeb 2.9.1: This Dice, in Settings, About, opens like a cabinet into a machine of geared plates, drawn sharp.

## 2.9.0

- **Smooth.** The desktop was stuck at about 7 frames a second on a Raspberry Pi, and keys and the mouse lagged. Three fixes: Chromium now draws with the graphics chip (a Pi's is on Chromium's "maybe not" list, so everything was left to the CPU); a Pi on a 4K TV draws at 1080p and lets the TV make it big (four times fewer dots; Settings, Screen keeps 4K if you like); and DiceWeb 2.9.0's Smooth glass skips the live blur behind every panel. Settings, Performance can turn the graphics chip off if a screen ever draws wrong with it.
- **SereneTab opens sites in its own tabs**, not in a slow second browser: Shield 2.4 takes off the headers that kept big sites out of other pages, in the desktop's tab only. Signing in, films and music get a window from the desktop's own Chromium, there at once, and Super + Esc closes it.
- **DiceLink's doorbell wakes a PC that's off like a TV.** diced listens for the doorbell itself (Chromium can slow the page right down while the screen is off), wakes the screen, and, on a device that helps wake others, sends a PC that's really off its Wake-on-LAN packet even while its own screen is off. The desktop no longer gets slowed down while the screen is off at all.
- **Apps from Flathub.** The apps picked on the website never got installed: the start-up service that read the list stopped when it was done, and took the installing with it. diced installs them now, once it's online, and the Store shows them going in. Apps that only speak X11 (lots of games, Steam, older apps) get the screen through Xwayland now, an app that stops straight away says why in the Store, big apps get up to four hours to download on slow Wi-Fi, and reading Flathub's list happens once instead of once per request (which slowed a Pi right down). The Terminal apps picked on the website install in a service of their own for the same reason.
- DiceWeb 2.9.0: sizes for the bar on top, the dock and the widgets, This Dice in Settings, About, and the rest in its changelog.

## 2.8.4

- **Fixed: the PC image's screen stayed black.** Its live system never made its "dice" user (the part of Debian that does that, user-setup, wasn't in the image), so the desktop had no one to start for, and a login prompt kept retrying on its screen. The PC emulator test now shows the start-up log, which is how this was found.
- The PC's first screen belongs to the desktop too, with no login prompt fighting it for the screen.
- The Raspberry Pi image is the same as 2.8.3's.

## 2.8.3

- **Fixed: a black screen after "Setting up" on a new Pi card.** On its very first start, systemd switches on every service that has no rule saying otherwise. That woke Raspberry Pi OS's own "new username" wizard on a hidden screen, and a login prompt that stopped the desktop from starting. The image now keeps every service exactly as it was made (a preset rule list), the wizard is masked for good, and the desktop's screen is the one shown.
- The same first start had also switched on SSH with the image's password, "dice". It stays off now until you turn it on. Updating a card made from 2.8.1 or 2.8.2 puts all of this right too.
- The desktop starts more surely: when systemd refuses to start it, dice-boot says why and tries again, instead of leaving the screen black.
- **Wi-Fi works on the first start.** Raspberry Pi OS keeps Wi-Fi switched off until a country is chosen, so Settings, Wi-Fi said "No networks in range". The image starts with Wi-Fi on (US rules until told otherwise), and looking for networks switches Wi-Fi on if it's off.
- **An American start:** a US keyboard (the image's British one swapped " and @, so Wi-Fi passwords came out wrong), New York's time and US English, until dice.json, Raspberry Pi Imager or Settings say otherwise.
- **Raspberry Pi Imager's "OS customisation" is used.** With cloud-init off it was ignored. DiceOS now reads Imager's settings itself: Wi-Fi, time zone, keyboard, computer name, password (the user name stays "dice") and SSH keys, then wipes the passwords out of those files. A dice.json still has the last word.
- The start-up screen stays up, saying what's happening, until the desktop is on its way, instead of going black while dice.json joins the Wi-Fi.
- **DICE-LAST-START.txt:** two minutes after every start, DiceOS writes how the start went on the card's bootfs drive (whether the desktop started, which screen was showing, any errors), so a black screen can be looked into from any computer.

## 2.8.2

- **Fixed: the screen flashed and reloaded every few seconds after starting.** DiceWeb mistook DiceOS 2.8.1 for an update it hadn't loaded yet (its own number was 2.8.0), so it kept reloading. It now reloads only when DiceOS really changes. (DiceWeb 2.8.2.)
- The Pi image switches cloud-init off. It only applies Raspberry Pi Imager's "OS customisation" (DiceOS sets itself up from dice.json, or asks on the screen), and on the first start it printed a screenful of errors (`nc: /run/cloud-init/share/config.sock`).

## 2.8.1

- **The first start on a Raspberry Pi never waits for a key.** A new card could stop after the first start with "Press Enter to continue". Raspberry Pi OS's own first-start questions and systemd's first-boot questions are now switched off in the image (DiceOS asks its own, on the screen), and the start-up screen shows any question that does come up instead of hiding it behind the die.
- **A "Setting up" screen on the first start**: the turning die says Setting up, with a line saying it takes a minute or two and there's nothing to press, then what it's doing (using your dice.json, starting DiceOS).
- **If start-up ever goes wrong**, DiceOS says so plainly, writes DICE-PROBLEM.txt on the card's bootfs drive (open it on any computer), tries to fix it and restarts, up to twice. Before, all it could say was "Press Enter to continue", and Enter did nothing, because the system account is locked.
- `dice-repair` (also `sudo dice-repair`): puts the card's ID back in /etc/fstab and cmdline.txt if they don't match (the classic reason a Pi stops at "Press Enter"), checks bootfs, and gives the person a login shell. bootfs is mounted so that a problem with it can't stop start-up.
- Fixed: on the Pi image, the Terminal closed straight away and the terminal apps couldn't install, because Raspberry Pi OS now gives its first user no login shell until its own wizard runs.
- The Pi image keeps the card's ID when it's made, checks cmdline.txt and /etc/fstab match it, and starts with a fresh machine ID, so every Pi gets its own.
- Image releases are published only once both images are in them, so the website's download button never points at a release without them.
- Updates now add ethtool too (DiceLink's Wake-on-LAN needs it).

## 2.8.0

- DiceWeb 2.8.0: DiceLink (use this PC from your laptop, anywhere), Inputs as its own app, the terminal apps as the real ones (hum, magpie, den, tidy, hey; gossip as it looks in a terminal), and a much more capable Terminal.
- diced: `/api/link` (the network card, turning Wake-on-LAN on, waking another PC on the network) and `/api/link/input`, a WebSocket that turns the laptop's keys and mouse into a virtual keyboard and mouse (uinput) while DiceLink is on and someone is connected. uinput is loaded at start, and ethtool is installed for Wake-on-LAN.
- Chromium may share the desktop for DiceLink without a button press, and only for DiceWeb's own page.

## 2.7.0

- DiceWeb 2.7.0: Axiom's calendar rebuilt (Day, Week, Month and List, repeating events, reminders, plain-words adding, .ics files in and out, subscribing to webcal links), Notes rebuilt (notebooks, Markdown, checklists, links between notes, tags, search), one Search for everything on Ctrl+Space, Terminal with tabs, panes, completion lists and history search, Deuce that does much more without its brain, and smoother typing and dragging.
- diced fetches calendars for Axiom (`/api/calendar?url=`): webcal:// and https:// (and http://) only, 20 seconds and 8 MB at most, and only an iCalendar (BEGIN:VCALENDAR) is passed back, so it can't be used to read other pages.
- Each Terminal tab or pane is its own shell over diced's WebSocket.
- Deuce looks words up through `/api/lookup` too (the Free Dictionary API, as well as ESPN's scoreboard).

## 2.6.0

- DiceWeb 2.6.0: the top bar and dock fit the screen, widescreen monitors, the Dice menu on the Windows key, a cinematic Traced start-up, SereneTab rebuilt with its tabs down the side, hum instead of Music, and tidy, hey, magpie, den and gossip built in.
- dice.json can bring more, from the website's Make it yours: `apps` (Flathub apps, installed in the background by `dice-boot --install-apps` once it's online, logged to /var/log/dice-apps.log), `webapps` and `layout` (your home screens, kept in settings for DiceWeb), and `files`, a dice-files.zip next to dice.json that's copied into your home folder at the first start. It's careful: never outside your home folder, never over a file that's there, never a link, no hidden files, and only if there's room. Then the zip is taken off the Pi's bootfs drive (or renamed on a USB stick).
- gossip in DiceWeb talks to gossip's hub through diced (`/api/gossip`), since the hub doesn't let web pages reach it directly. It only passes gossip's own messages on, and they're end-to-end encrypted before they leave DiceWeb.

## 2.5.0

- DiceWeb 2.5.0, with three things no other computer does: Oops (undo for the whole computer, your real files included: Super + Z, or "Deuce, undo that"), Lookouts (Deuce keeps watch for a game starting, the weather, a web page changing or saying something, the internet coming back, and tells you) and Show me how (ask how to do something, and Dice opens the place and puts a ring of light round the very switch). Also: reminders for "next time I open Netflix", Roll for it (the die picks something to watch), Float (a window on top in a corner, see-through until you point at it) and fridge notes on DiceTV for whoever's next.
- Lookouts on web pages use `/api/read`, which already refuses addresses on this computer or your network.

## 2.4.0

- Deuce's brain: diced sets up Ollama (from ollama.com, as a service listening only on 127.0.0.1, one model loaded at a time) with `bin/dice-brain`, picks a Qwen 3.5 model for the computer (2B to 35B, by memory, graphics card and whether it's a Pi), fetches it with progress, and keeps it loaded. `/api/brain` shows and changes it; `/api/brain/chat` passes Deuce's conversation and tools to the model and streams the answer back. Uninstalling DiceOS takes it away too.
- `/api/search` and `/api/read`, for Deuce's brain to look things up. Reading refuses addresses on this computer or your network.
- zstd is installed (Ollama's download is packed with it).
- DiceWeb 2.4.0: Deuce's brain, a desktop that looks like DiceTV with a Mac's way of working, and more Deuce knows without the brain.

## 2.3.0

- Shield: blocks ads and trackers for the whole computer through a block in /etc/hosts (a list of about 360 built in, and StevenBlack's list once a week), and inside SereneTab with its own extension (`shield/`, Manifest V3, declarativeNetRequest), which also cleans up YouTube's ads. `/api/shield` shows what it kept out and turns it on, off, or off for a site.
- SereneTab is the browser for everything: `dice-open` (and `x-www-browser`, `BROWSER`, mimeapps.list) opens every link in it, inside DiceOS when the desktop is running. Chromium windows get Shield and the SereneTab look, and the new tab page is SereneTab's.
- Deuce answers questions (`/api/ask`): it searches the web, reads the best pages and explains them, with its sources. An AI of your own can be added in Settings, Deuce (the key stays in a file only root can read).
- Traced mode's start-up splash: `plymouth/dice-traced/`, DiceWeb's hills painted by hand in pixels, made by `tools/make-splash.js` without a browser. It replaces the Heavenly one; a dice.json or settings saying `"looks": "heaven"` gets Traced mode, and the old theme is taken away.
- Restarting, shutting down and updating say so on the start-up splash.
- DiceWeb 2.3.0: Traced mode, a desktop more like a Mac, nine more widgets, Deuce on a PC, Modes and Routines, the Inputs guide, and a restart screen.

## 2.2.0

- Inputs on a PC: a screen's other inputs over DDC/CI (`ddcutil`, VCP 60), with what DiceOS was on remembered so it comes back. `/api/kvm` lists the TV's HDMI-CEC devices and the screens' inputs together; POST switches a screen or comes back. ddcutil and the i2c-dev driver are installed with DiceOS and by dice-update.
- This computer: `/api/device` shows and changes the computer's name, time zone, keyboard, Wi-Fi country, SSH and automatic updates, using dice-boot's own apply(), and takes a whole dice.json from Settings.
- `dice-boot --apply file.json` uses a dice.json any time, from Terminal.
- SSH can be turned on after install once a password of your own is set (DiceOS remembers that it was).
- dice.json keeps the new choices for DiceWeb: looks (Heavenly, now Traced mode), accent, text, clock, units, sounds, nightlight, motion, ambient, deuce, tv and desk.
- DiceWeb 2.2.0.

## 2.1.0

- Deuce's ears and voice: diced runs `dice-listen` (Vosk, offline, with a small English model, set up from Settings) while the remote's microphone button is held, and sends what it hears to DiceWeb. It says answers out loud with speech-dispatcher or espeak-ng, even with an app on top.
- The air mouse's Back, Home and microphone buttons, read straight from the remote; the microphone button can be taught in Settings for remotes that send something else.
- HDMI-CEC: the devices on the TV's other inputs (/api/cec/devices), switching the TV to one, passing the remote's buttons on to it, and coming back. The TV's own power changes are followed too.
- Standby: Turn off puts the screen (wlopm) and the TV to sleep, and the remote brings them back, so a Pi never needs its own button.
- Antenna channels: a tuner on your network (HDHomeRun) lists its channels (/api/tuner, local addresses only) and DiceOS plays them full screen with mpv (or VLC).
- Streaming services open as full-screen apps, each in its own profile, and Home closes them. libwidevinecdm0 is installed so the ones that protect their videos can play.
- `/api/lookup` fetches ESPN's public scoreboard for Deuce. Nothing else.
- Dice Cloud's folder: `/api/files/tree`, and writes that make their folders and keep a file's time.
- `dice-update` checks GitHub as well as the website and takes the newer, and installs the new helpers. The screen reloads itself after an update.
- cloudpc/: the Dice Cloud PC kit for a computer in the cloud: `dice-cloud-server` (keeps Dice Cloud's locked parts, with a key) and `install.sh` (HTTPS with Caddy at an sslip.io name, an optional Xfce desktop through noVNC behind a password, and Sunshine for games).
- DiceWeb 2.1.0.

## 2.0.0

- Real apps: diced installs Linux apps from Flathub with Flatpak (for everyone on the computer), shows their progress, opens them, and removes them. It reads Flatpak's own copy of Flathub's list, so searching works without asking a website each time. New installs get Flatpak, Flathub and Xwayland; older ones can get them from the Store with one button. `dice-update` updates the apps too.
- Apps (and websites opened from Dice) open on top of Dice. Home on a remote (the HDMI one or the air mouse) or Super + Esc on a keyboard closes the one on top, and Dice is back.
- DiceGaming: diced talks to Moonlight to pair with a gaming PC running Sunshine, list its games, start one (720p to 4K, 30 to 120 frames a second) and stop it.
- Files: a proper Trash (the standard Linux one, with notes of where things came from, so they can go back), moving, copying next to itself, emptying the Trash, and how much room is left.
- DiceWeb 2.0: Dice Cloud files, the new Files, the Store with real apps and web apps, and DiceGaming.

## 1.9.0

- diced can find files by name in your Home folder (/api/find), for the Dice Bar. It skips hidden folders and big ones like node_modules, and stops after a few thousand files so it's always quick.
- DiceWeb 1.9:
  - DiceTV's ground is a strip of your world's grass and soil under the apps, with the rows below it on frosted glass.
  - Apps open from their own block, with the icon kept its own size.
  - Small, quiet animations everywhere, all gone with Less motion.
  - Picture in picture for the news, Picture off (just the sound) and Last channel on the yellow button.
  - A lock screen with a PIN (Super + L), an emoji picker (Super + .) and files in the Dice Bar.

## 1.8.0

- DiceWeb 1.8:
  - DiceTV has its own look: your world full screen, a clock-first column, apps as blocks, and the rows on frosted glass, with a pixel-art frame on what's picked.
  - News channels (ABC, NBC, CBS, BBC, Sky, DW, France 24, Al Jazeera, Bloomberg), as their own live streams in YouTube's player.
  - Watch tiles with each site's own icon.
  - An on-screen keyboard that steps aside when you type on a real one.

## 1.7.0

- Air mice (like the iPazzPort remote with a keyboard on the back) and media keyboards. Their power button no longer switches the whole computer off:
  - logind is told to ignore a quick press (system/logind-dice.conf, put in /etc/systemd/logind.conf.d/). Holding it for 5 seconds still shuts down.
  - diced watches every keyboard-like device that has a power or sleep key (/dev/input) and passes the press to the desktop. There it sleeps DiceOS, asks first, or does nothing (Settings, Remotes).
  - The Raspberry Pi 5's own power button now sleeps DiceOS too.
  - Computers that get 1.7 as an update get the rule too: diced puts it in place when it starts.
- Chromium leaves the media keys (play, pause, next) to DiceOS instead of keeping them for itself, so they work everywhere.
- diced reports DiceOS's real version (it always said 1.0.0).
- DiceWeb 1.7:
  - Dice Cloud syncs item by item and never loses a change when two computers save at once. Its new app lists your computers, sends links to the TV (Dice Drop), adds a TV with a short code and goes back to older versions.
  - Air mouse support, and a pixelated fireplace.
  - Alarms that wake the TV through the HDMI cable.
  - A choice of what's behind the ambient clock.
  - Code, a code editor for your files.

## 1.6.0

- Your TV's own remote works, through the HDMI cable (HDMI-CEC). diced keeps cec-client (from libcec, what Kodi uses) running when there's a CEC port and passes each press to the desktop (/api/events, a stream only the desktop can open). DiceOS can turn the TV on and switch it to DiceOS when it starts, turn it off when DiceOS sleeps, and send the volume buttons to the TV (/api/remote; Settings, TV remote). cec-utils is installed with DiceOS. Remotes that plug in by USB or pair by Bluetooth work too.
- DiceWeb 1.6: TV remote buttons everywhere and an on-screen keyboard; clear numbers; Channels, Weather, Photos and Sketch; DiceTV's Live row; Axiom as a TV guide with study sessions; and on the desktop: snapping and layouts, four desktops, an overview, Alt + Tab, the Dice Bar (Ctrl + Space), widgets and clipboard history.
- Photos shows Pictures, Pictures/Screenshots and Pictures/Sketches; Sketch saves into Pictures/Sketches.

## 1.5.0

- Fixed the PC image stopping on "authentication error" instead of showing the desktop. The desktop borrowed the "login" sign-in rules, which also check the account, and that check failed for the live system's user. It now has its own small rules file (/etc/pam.d/dice-session) that only opens the session, keeps trying if it ever stops, and waits for the live system to make its user.
- If the emulator test still doesn't see the desktop, it signs in on the second text screen and copies the start-up log out through the serial port (serial.log, attached to the run), and prints the parts about the desktop.
- Bluetooth: pair controllers, headphones and speakers, connect, disconnect and forget them, in Settings, Bluetooth (and a row in Quick settings). diced does it with bluetoothctl (/api/bluetooth; only real device addresses are taken). bluez is installed with DiceOS.
- Screenshots: Print Screen, or Screenshot in Quick settings, saves the screen to Pictures/Screenshots (diced runs grim as you; /api/screenshot). grim is installed with DiceOS.
- DiceWeb 1.5: DiceTV gets Today (the time, the weather, Axiom, what's playing, a sleep timer), Watch (your streaming sites, opening in Chromium over DiceOS) and an ambient clock when it's left alone; Night light, Do not disturb, backups and a keyboard shortcuts sheet everywhere. Friends, the Performance tab and the Store are gone from DiceTV.
- The Tests workflow passes again: test_boot no longer tries to write to /var/log.

## 1.4.0

- It's called DiceOS everywhere now: the start-up splash, the installer, the helper's messages, the desktop's welcome and About.
- DiceWeb 1.4, with the Dice family: DiceTV (Big screen's new name), Dice Home (a wall screen with a clock, weather, Axiom's tasks and Home Assistant buttons), Dice Cloud (notes, Axiom and shortcuts the same on every computer, locked with your code) and the Dice Emulator. SereneTab gets suggestions, History, reopen closed tab and a focus timer. Games is gone.
- diced talks to Home Assistant for Dice Home (/api/ha: only states and services). The token you give it is kept in its own file (ha-token, beside the settings, readable only by the helper) and never goes back to the page.
- DiceOS can start straight into Dice Home: "start": "home" in dice.json.
- Fixed the PC image: Debian 13's live-build only copies config/includes.chroot_after_packages, so DiceOS's files now go there.

## 1.3.0

- DiceWeb 1.3: sharper backgrounds, and a new logo die drawn flat in the isometric view (the start-up splash now lands in the same pose). SereneTab replaces Web: a real browser with tabs and a calm new tab page (a city skyline under its real sky and weather, a glass clock, shortcuts and a note); sites that won't show inside it open in Chromium on top of Dice, as before. Axiom, the school planner, replaces Calendar and keeps what was on it. Games has the games from dpatel.dev.
- tools/sync-diceweb.sh copies DiceWeb's games/ folder too.

## 1.2.0

- DiceWeb 1.2: calm, detailed moving landscapes with no mascots behind the desktop, a cleaner desktop (just Home, a small dock of favourites, all apps in a grid), smaller clock corner, and new built-in apps: Calculator, Calendar, Clock and System Monitor (which shows this computer's real load, memory, storage and temperature).
- Try Dice before installing it: the emulator on the website (djp7.pythonanywhere.com/dice/try) starts Dice with your settings on a pretend Pi or PC, and shows what dice-boot did with them.
- A new workflow, Test the images in an emulator, starts the PC image in QEMU after each build and keeps pictures of the screen (image/test-pc.sh).
- On the Pi's 7 inch screen the dock no longer runs into the clock.

## 1.1.0

- Dice runs on PCs too. dice-amd64.iso is a Debian 13 live system with Dice in it: write it to a USB stick, start the PC from it, and pick Install to keep it. Or run the same one-line install on a PC with Debian or Ubuntu.
- The new Dice die (black, rounded edges, white dots) everywhere, from DiceWeb 1.1. The start-up splash is the die turning slowly with a loading bar, drawn by tools/make-splash.js from the same code DiceWeb uses.
- dice-boot only looks for dice.json on USB sticks and other removable drives, never the computer's own disks, opens them read-only until it finds one, and leaves alone the stick Dice started from. A dice.json that couldn't be tidied away (a read-only stick) is remembered so it's only used once.
- Wi-Fi from dice.json works with any Wi-Fi card (PCs don't call theirs wlan0).
- About shows a PC's maker and model.
- DiceWeb 1.1: opens on the Desktop, no games or achievements, Big screen instead of Gaming Mode.

## 1.0.0

- Dice: an operating system for the Raspberry Pi 5 and 4, built on Raspberry Pi OS Lite (64-bit), with DiceWeb as its desktop.
- Set it up on the website first (your name, password, Wi-Fi, time zone, keyboard, look, world, screen, apps, SSH and updates) and save it as dice.json. Drop that onto the card's bootfs drive, or onto a USB stick, and Dice sets itself up on the first start, then wipes the passwords out of the file.
- A ready-made image (dice-arm64.img.xz) to write onto a microSD card or an NVMe drive with Raspberry Pi Imager, built by GitHub Actions from the newest Raspberry Pi OS Lite.
- A one-line install for a Pi that already runs Raspberry Pi OS, with an optional setup code from the website.
- diced, the system helper: real Wi-Fi, speaker volume, screen brightness, files (your home folder and USB sticks), a real Terminal, the web browser, power and updates. It only answers the Pi itself, and only with the secret it gave the desktop.
- A boot splash: a pixel die whose dots light up as the Pi starts.
