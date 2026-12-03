#!/usr/bin/env bash
# DiceOS for a Raspberry Pi (64-bit Raspberry Pi OS) or a PC (64-bit Debian or Ubuntu).
#
# On a Pi that already runs Raspberry Pi OS, or a PC that runs Debian or Ubuntu:
#   curl -fsSL https://djp7.pythonanywhere.com/dice/install.sh | sudo bash
# With your settings from the website (the setup code it gave you):
#   curl -fsSL https://djp7.pythonanywhere.com/dice/install.sh | sudo bash -s -- K7Q2XM
#
# The DiceOS images are built with this same script (image/build.sh for the Pi,
# image/build-pc.sh for PCs).
# To take DiceOS off again:  sudo /opt/dice/bin/dice-uninstall
set -euo pipefail

SITE="${DICE_SITE:-https://djp7.pythonanywhere.com}"
CODE="${1:-}"
IMAGE="${DICE_IMAGE:-}"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || fail "DiceOS needs to be installed with sudo:  curl -fsSL $SITE/dice/install.sh | sudo bash"
[ -f /etc/os-release ] && . /etc/os-release
case " ${ID:-} ${ID_LIKE:-} " in *debian*|*raspbian*|*ubuntu*) ;; *) fail "DiceOS needs Raspberry Pi OS, Debian or Ubuntu.";; esac
if [ -n "$CODE" ] && ! printf '%s' "$CODE" | grep -Eq '^[A-Za-z0-9]{4,12}$'; then fail "That setup code doesn't look right: $CODE"; fi
ARCH=$(dpkg --print-architecture)
case "$ARCH" in arm64|amd64) ;; *) say "Note: DiceOS is made for 64-bit computers (arm64 or amd64). This is $ARCH, so it may not work.";; esac

# a Raspberry Pi, or a PC?
# (DICE_IMAGE=pi or pc says so when building an image, where the build machine is neither)
PI=0
if grep -qi 'raspberry pi' /proc/device-tree/model 2>/dev/null || [ -f /boot/firmware/config.txt ]; then PI=1; fi
case "$IMAGE" in pi) PI=1;; pc) PI=0;; esac
BOOT=/boot/firmware; [ -d "$BOOT" ] || BOOT=/boot
# where the settings from the website go: the Pi's card, or DiceOS's own folder on a PC
if [ "$PI" = 1 ]; then SETTINGS_FILE="$BOOT/dice.json"; THIS="the Pi"; else SETTINGS_FILE=/etc/dice/dice.json; THIS="the computer"; fi

say "1 of 5: Getting what DiceOS needs. This takes a while..."
export DEBIAN_FRONTEND=noninteractive
apt-get update
CHROME=chromium
apt-cache show chromium >/dev/null 2>&1 || CHROME=chromium-browser
PKGS="cage $CHROME python3 curl zstd ca-certificates plymouth plymouth-themes wlr-randr pipewire pipewire-pulse wireplumber fonts-noto-color-emoji network-manager rfkill iw alsa-utils bluez grim cec-utils"
# the graphics chip's drivers (Mesa): without them the processor draws everything, and slowly. (Before
# 2.11 only PCs got them, so a Pi drew the desktop at 7 frames a second.) A PC also wants a sound card's
# firmware, where Debian has it.
for p in libgl1-mesa-dri libegl-mesa0 libgles2 libgbm1 mesa-vulkan-drivers; do apt-cache show "$p" >/dev/null 2>&1 && PKGS="$PKGS $p"; done
if [ "$PI" = 0 ]; then
  for p in firmware-linux-free firmware-sof-signed; do apt-cache show "$p" >/dev/null 2>&1 && PKGS="$PKGS $p"; done
fi
# windows for apps (labwc), real apps (from Flathub, with Flatpak), and Xwayland for the ones that still need X11
# (and wlopm turns the picture off for standby, mpv plays an antenna tuner's channels,
#  speech-dispatcher and espeak-ng let Deuce talk, python3-venv is for Deuce's ears, and
#  libwidevinecdm0 is the video protection Netflix, Disney+ and the rest need to play, and
#  ddcutil switches a PC's screen to its other inputs, for Inputs)
for p in labwc flatpak xwayland wlopm mpv speech-dispatcher espeak-ng python3-venv libwidevinecdm0 ddcutil ethtool; do apt-cache show "$p" >/dev/null 2>&1 && PKGS="$PKGS $p"; done
# shellcheck disable=SC2086
apt-get install -y --no-install-recommends $PKGS
# (screens answer ddcutil through the i2c-dev driver: load it now and at every start)
echo i2c-dev > /etc/modules-load.d/dice-i2c.conf
modprobe i2c-dev 2>/dev/null || true
if command -v flatpak >/dev/null 2>&1; then
  flatpak remote-add --system --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo || say "Couldn't add Flathub now; the Dice Store can do it later."
fi

say "2 of 5: Putting DiceOS in /opt/dice..."
if [ -n "${DICE_SRC:-}" ]; then
  SRC="$DICE_SRC"
else
  TMP=$(mktemp -d)
  curl -fsSL "$SITE/dice/dice.tar.gz" | tar -xz -C "$TMP"
  SRC="$TMP/dice"
fi
[ -f "$SRC/daemon/prism.py" ] || fail "The DiceOS download wasn't right. Nothing was changed."
rm -rf /opt/dice.new
cp -r "$SRC" /opt/dice.new
rm -rf /opt/dice.new/.git /opt/dice.new/dist
if [ -d /opt/dice ]; then rm -rf /opt/dice.old; mv /opt/dice /opt/dice.old; fi
mv /opt/dice.new /opt/dice
chmod +x /opt/dice/bin/*
mkdir -p /etc/dice /var/lib/dice
[ -f /etc/dice/settings.json ] || echo '{}' > /etc/dice/settings.json

say "3 of 5: Setting DiceOS to start with $THIS..."
cp /opt/dice/system/*.service /opt/dice/system/*.timer /etc/systemd/system/
install -m 644 /opt/dice/system/dice-session.pam /etc/pam.d/dice-session  # the desktop's own sign-in rules
mkdir -p /etc/systemd/logind.conf.d  # a remote's power button sleeps DiceOS instead of switching everything off
install -m 644 /opt/dice/system/logind-dice.conf /etc/systemd/logind.conf.d/dice.conf
systemctl kill -s HUP systemd-logind 2>/dev/null || true
systemctl daemon-reload 2>/dev/null || true
systemctl enable dice.service dice-boot.service dice-update.timer dice-firstboot.service dice-report.timer
# if start-up ever goes wrong: say so plainly, write DICE-PROBLEM.txt, fix what it can and
# restart (bin/dice-rescue), instead of a locked "Press Enter to continue"
mkdir -p /etc/systemd/system/emergency.service.d
install -m 644 /opt/dice/system/emergency-dice.conf /etc/systemd/system/emergency.service.d/dice.conf
# Raspberry Pi OS ships its first user with no login shell until its own wizard runs
# (DiceOS replaces it): the Terminal and the terminal apps need one
WHO1000=$(getent passwd 1000 | cut -d: -f1 || true)
if [ -n "$WHO1000" ]; then
  case "$(getent passwd 1000 | cut -d: -f7)" in */nologin|*/false|"") usermod -s /bin/bash "$WHO1000";; esac
fi
# DiceOS takes the screen, so the usual desktop (if there is one) steps aside
for dm in lightdm gdm3 sddm; do
  if systemctl is-enabled "$dm" >/dev/null 2>&1; then echo "$dm" >> /var/lib/dice/display-managers; systemctl disable "$dm"; fi
done
systemctl set-default multi-user.target

if [ -n "$IMAGE" ] && [ "$PI" = 1 ]; then
  # the Pi image's own user: "dice", password "dice" (Settings, You, changes it).
  # (The PC image's live system makes its own "dice" user when it starts, and
  # its installer asks for a name and password.)
  if getent passwd 1000 >/dev/null; then
    OLD=$(getent passwd 1000 | cut -d: -f1)
    if [ "$OLD" != dice ]; then
      usermod -l dice -d /home/dice -m "$OLD"
      groupmod -n dice "$OLD" 2>/dev/null || true
    fi
  else
    useradd -m -u 1000 -s /bin/bash dice
  fi
  for g in sudo video audio input render netdev plugdev gpio i2c spi users; do getent group "$g" >/dev/null && usermod -aG "$g" dice; done
  echo 'dice:dice' | chpasswd
  echo 'dice ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/010_dice-nopasswd
  chmod 440 /etc/sudoers.d/010_dice-nopasswd
  usermod -s /bin/bash dice
  # no first-boot questions on the screen: DiceOS asks its own, nicely. (Raspberry Pi OS's
  # keyboard-and-name wizard, and systemd's own first-boot questions, would each wait for
  # a key behind the start-up screen.)
  # (masked, not just disabled: on the first start systemd switches back on every service
  # with no rule saying otherwise, and the wizard then hid behind the desktop: a black screen)
  systemctl disable userconfig.service 2>/dev/null || true
  systemctl mask userconfig.service 2>/dev/null || true
  systemctl mask systemd-firstboot.service 2>/dev/null || true
  # cloud-init only applies Raspberry Pi Imager's "OS customisation" (DiceOS sets itself up from
  # dice.json, or asks on the screen), and on the first start it printed a screenful of errors
  # (DiceOS reads Raspberry Pi Imager's settings itself instead: dice-boot, imager_settings)
  if [ -d /etc/cloud ]; then touch /etc/cloud/cloud-init.disabled; fi
  # Raspberry Pi OS starts out British: a UK keyboard (" and @ swapped, so Wi-Fi passwords came
  # out wrong) and London's time. DiceOS starts out American, on New York's time, until dice.json,
  # Raspberry Pi Imager's settings or Settings, This computer, say otherwise.
  if [ -f /etc/default/keyboard ]; then sed -i 's/^XKBLAYOUT=.*/XKBLAYOUT="us"/; s/^XKBVARIANT=.*/XKBVARIANT=""/' /etc/default/keyboard; fi
  ln -sf /usr/share/zoneinfo/America/New_York /etc/localtime && echo America/New_York > /etc/timezone
  if [ -f /etc/locale.gen ] && command -v locale-gen >/dev/null 2>&1; then
    sed -i 's/^# *\(en_US.UTF-8 UTF-8\)/\1/' /etc/locale.gen
    locale-gen >/dev/null 2>&1 && update-locale LANG=en_US.UTF-8 2>/dev/null || true
  fi
  # Wi-Fi: Raspberry Pi OS keeps it switched off until a country is chosen, so the first start
  # found no networks at all. US rules until told otherwise, and Wi-Fi on.
  if [ -f "$BOOT/cmdline.txt" ] && ! grep -q 'cfg80211.ieee80211_regdom=' "$BOOT/cmdline.txt"; then
    sed -i '1 s/[[:space:]]*$/ cfg80211.ieee80211_regdom=US/' "$BOOT/cmdline.txt"
  fi
  mkdir -p /var/lib/NetworkManager
  if [ -f /var/lib/NetworkManager/NetworkManager.state ] && grep -q '^WirelessEnabled=' /var/lib/NetworkManager/NetworkManager.state; then
    sed -i 's/^WirelessEnabled=.*/WirelessEnabled=true/' /var/lib/NetworkManager/NetworkManager.state
  else
    printf '[main]\nWirelessEnabled=true\n' > /var/lib/NetworkManager/NetworkManager.state
  fi
  rm -f /etc/ssh/sshd_config.d/rename_user.conf
  # bootfs is found by the card's ID. If that ID ever changes, this keeps start-up going
  # (instead of stopping at "Press Enter to continue"), and dice-repair puts the ID right.
  if grep -Eq '^[^#]+[[:space:]]/boot/firmware[[:space:]]+vfat[[:space:]]+defaults[[:space:]]' /etc/fstab; then
    sed -i -E 's#^([^#]+[[:space:]]/boot/firmware[[:space:]]+vfat[[:space:]]+)defaults([[:space:]])#\1defaults,nofail,x-systemd.before=local-fs.target,x-systemd.device-timeout=20s\2#' /etc/fstab
  fi
fi
# On a Pi, the desktop owns the screen (tty1): no login prompt there to fight it for the screen,
# and never Raspberry Pi OS's username wizard. This also puts right a card made from the 2.8.1
# or 2.8.2 image, where the first start had switched them (and SSH) back on.
if [ "$PI" = 1 ]; then
  systemctl mask userconfig.service 2>/dev/null || true
  systemctl disable getty@tty1.service 2>/dev/null || true
  # SSH on with the image's password still "dice" is an open door: off, until it's asked for
  # (Settings, This computer, or "ssh" in dice.json, which also make you set a password)
  if [ -z "$IMAGE" ] && [ -n "$WHO1000" ] && [ -f "$BOOT/DICE-README.txt" ] && systemctl is-enabled ssh.service >/dev/null 2>&1; then
    HASH=$(getent shadow "$WHO1000" 2>/dev/null | cut -d: -f2 || true)
    if [ -n "$HASH" ] && perl -e 'exit(crypt("dice", $ARGV[0]) eq $ARGV[0] ? 0 : 1)' "$HASH" 2>/dev/null; then
      systemctl disable ssh.service ssh.socket 2>/dev/null || true
      echo "SSH was on with the password still \"dice\", so it's off now. Settings, This computer, turns it on (after setting a password)."
    fi
  fi
  # NetworkManager does the network: systemd-networkd beside it only makes start-up wait
  if systemctl is-enabled NetworkManager.service >/dev/null 2>&1; then
    systemctl disable systemd-networkd.service systemd-networkd.socket systemd-networkd-wait-online.service 2>/dev/null || true
  fi
fi
if [ "$IMAGE" = pc ]; then
  # the desktop owns the first screen (tty1), as on a Pi: no login prompt there to fight it
  systemctl disable getty@tty1.service 2>/dev/null || true
  # the PC image starts fresh every time from the USB stick (a live system): no "Setting up" screen
  mkdir -p /var/lib/dice && date -Is > /var/lib/dice/ready
fi

say "4 of 5: The start-up splash..."
rm -rf /usr/share/plymouth/themes/dice /usr/share/plymouth/themes/dice-heaven /usr/share/plymouth/themes/dice-traced
cp -r /opt/dice/plymouth/dice /usr/share/plymouth/themes/dice
cp -r /opt/dice/plymouth/dice-traced /usr/share/plymouth/themes/dice-traced
# Traced mode (in the dice.json from the website) gets the hand-painted start-up splash
SPLASH=dice
if [ -f "$SETTINGS_FILE" ] && grep -Eq '"looks"[[:space:]]*:[[:space:]]*"(traced|heaven)"' "$SETTINGS_FILE"; then SPLASH=dice-traced; fi
plymouth-set-default-theme "$SPLASH" 2>/dev/null || true
if command -v update-initramfs >/dev/null 2>&1; then update-initramfs -u >/dev/null 2>&1 || true; fi
if [ "$PI" = 1 ] && [ -f "$BOOT/cmdline.txt" ]; then
  LINE=$(head -n1 "$BOOT/cmdline.txt")
  for w in quiet splash plymouth.ignore-serial-consoles logo.nologo vt.global_cursor_default=0; do
    case " $LINE " in *" $w "*) ;; *) LINE="$LINE $w";; esac
  done
  printf '%s\n' "$LINE" > "$BOOT/cmdline.txt"
fi
if [ "$PI" = 1 ] && [ -f "$BOOT/config.txt" ] && ! grep -q '^disable_splash=1' "$BOOT/config.txt"; then printf '\n# DiceOS\ndisable_splash=1\n' >> "$BOOT/config.txt"; fi
# on a PC the splash needs "quiet splash" on the GRUB line instead
if [ "$PI" = 0 ] && [ -f /etc/default/grub ]; then
  if ! grep -q 'splash' /etc/default/grub; then
    sed -i 's/^GRUB_CMDLINE_LINUX_DEFAULT="\(.*\)"/GRUB_CMDLINE_LINUX_DEFAULT="\1 quiet splash"/' /etc/default/grub
    command -v update-grub >/dev/null 2>&1 && update-grub >/dev/null 2>&1 || true
  fi
fi

say "5 of 5: Your settings..."
if [ -n "$CODE" ]; then
  if curl -fsSL "$SITE/dice/setup/$CODE.json" -o "$SETTINGS_FILE"; then
    [ "$PI" = 0 ] && chmod 600 "$SETTINGS_FILE"  # it can hold your Wi-Fi password
    echo "Got your settings ($CODE). They'll be used when $THIS restarts."
  else
    echo "Couldn't get the settings for $CODE (codes last 30 days). DiceOS will ask instead."
  fi
else
  echo "No setup code, so DiceOS will ask the questions on the screen."
fi

# An image's first start: systemd "presets" every service, and anything without a rule is
# switched ON (Raspberry Pi OS's username wizard, a login prompt on the desktop's screen, SSH,
# systemd-networkd...). This rule list keeps every service exactly as the image was made.
if [ -n "$IMAGE" ]; then
  mkdir -p /etc/systemd/system-preset
  {
    echo "# DiceOS: on the first start, keep each service as the image was made (install.sh)."
    echo "disable userconfig.service"
    echo "disable getty@.service"
    find /etc/systemd/system -mindepth 2 -maxdepth 2 -type l \( -path '*.wants/*' -o -path '*.requires/*' -o -path '*.upholds/*' \) -printf '%f\n' \
      | sed -e '/^getty@/d' -e '/^userconfig/d' | sort -u | sed 's/^/enable /'
    echo "disable *"
  } > /etc/systemd/system-preset/00-dice.preset
fi

if [ -z "$IMAGE" ]; then
  say "DiceOS is installed. Restart $THIS to start it:  sudo reboot"
  echo "(To take DiceOS off again later:  sudo /opt/dice/bin/dice-uninstall)"
fi
