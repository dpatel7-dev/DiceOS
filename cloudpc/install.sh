#!/bin/sh
# Dice Cloud PC: turns a computer in the cloud (a VM you rent, with Ubuntu or Debian) into your
# own Dice Cloud PC. Run it on that computer, as root:
#
#   curl -fsSL https://raw.githubusercontent.com/dpatel7-dev/DiceOS/main/cloudpc/install.sh | sudo sh
#   curl -fsSL https://raw.githubusercontent.com/dpatel7-dev/DiceOS/main/cloudpc/install.sh | sudo sh -s -- --desktop
#   ... | sudo sh -s -- --desktop --gaming          (on a VM with an NVIDIA graphics card)
#
# What you get:
#   - Dice Cloud storage with all the room the disk has (your files arrive already locked).
#   - HTTPS, from Let's Encrypt through Caddy, at <your-ip>.sslip.io (or --domain your.name).
#   - With --desktop: a desktop (Xfce) you open from Dice, in the browser (noVNC), behind a password.
#   - With --gaming (on a VM with an NVIDIA card): NVIDIA's driver if it isn't there (then a restart and
#     the same line again), Xorg drawing on the card with a screen in memory, the desktop on that
#     screen, Steam, and Sunshine, so DiceGaming (Moonlight) plays its games. DiceGaming pairs with it
#     by itself, through this computer's Dice Cloud server.
# At the end it shows the address and the key to type into the Dice Cloud PC app.
set -eu

DESKTOP=0 GAMING=0 DOMAIN="" HTTPS=1
while [ $# -gt 0 ]; do
  case "$1" in
    --desktop) DESKTOP=1 ;;
    --gaming) GAMING=1; DESKTOP=1 ;;
    --domain) shift; DOMAIN="${1:-}" ;;
    --no-https) HTTPS=0 ;;  # a computer at home, used only from DiceOS on the same network
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
[ "$(id -u)" = 0 ] || { echo "Run it as root: curl ... | sudo sh" >&2; exit 1; }
command -v apt-get >/dev/null || { echo "This needs Ubuntu or Debian (apt-get)." >&2; exit 1; }
REPO="https://raw.githubusercontent.com/dpatel7-dev/DiceOS/main/cloudpc"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
export DEBIAN_FRONTEND=noninteractive

say "1. The basics"
apt-get update -q
apt-get install -y -q python3 curl ca-certificates gnupg

say "2. The Dice Cloud server"
mkdir -p /opt/dice-cloud /etc/dice-cloud /var/lib/dice-cloud
if [ -f "$(dirname "$0")/dice-cloud-server" ]; then cp "$(dirname "$0")/dice-cloud-server" /opt/dice-cloud/; else curl -fsSL "$REPO/dice-cloud-server" -o /opt/dice-cloud/dice-cloud-server; fi
chmod 755 /opt/dice-cloud/dice-cloud-server
id dicecloud >/dev/null 2>&1 || useradd --system --home /var/lib/dice-cloud --shell /usr/sbin/nologin dicecloud
chown -R dicecloud: /var/lib/dice-cloud
if [ ! -f /etc/dice-cloud/config.json ]; then
  KEY=$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')
  printf '{"key": "%s", "data": "/var/lib/dice-cloud", "name": "%s"}\n' "$KEY" "$(hostname)" > /etc/dice-cloud/config.json
fi
chown root:dicecloud /etc/dice-cloud/config.json; chmod 640 /etc/dice-cloud/config.json
KEY=$(python3 -c 'import json; print(json.load(open("/etc/dice-cloud/config.json"))["key"])')
LISTEN=127.0.0.1; [ "$HTTPS" = 0 ] && LISTEN=0.0.0.0
cat > /etc/systemd/system/dice-cloud.service <<EOF
[Unit]
Description=Dice Cloud PC (your Dice Cloud files, locked)
After=network-online.target
[Service]
User=dicecloud
ExecStart=/usr/bin/python3 /opt/dice-cloud/dice-cloud-server --host $LISTEN --port 8790
Restart=always
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/dice-cloud
ProtectHome=yes
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now dice-cloud.service
systemctl restart dice-cloud.service

# ---- games, part 1: the graphics card (NVIDIA's driver, and a screen on the card itself) ----
# A cloud graphics card has no monitor, so Xorg runs on it with a screen in memory ("Virtual"): games
# draw on the card, and Sunshine streams that screen. (The plain desktop below draws on the processor,
# which is fine for files and a browser, and far too slow for games.)
GPU_X=0
if [ "$GAMING" = 1 ]; then
  say "3. Games: the graphics card"
  apt-get install -y -q pciutils >/dev/null 2>&1 || true
  if ! lspci 2>/dev/null | grep -qi nvidia; then
    echo "This computer has no NVIDIA graphics card, so it can't play games. Rent one that has one (a T4, L4, A10G or RTX card), then run this again with --gaming."
    GAMING=0
  elif ! nvidia-smi >/dev/null 2>&1; then
    if command -v ubuntu-drivers >/dev/null || apt-get install -y -q ubuntu-drivers-common >/dev/null 2>&1; then
      echo "Getting NVIDIA's driver (a few minutes)..."
      ubuntu-drivers install || { echo "Couldn't install NVIDIA's driver. Your cloud company's guide for its graphics cards has the way." >&2; exit 1; }
      say "NVIDIA's driver is in. Now restart this computer (sudo reboot), wait a minute, and run the same line again to finish."
      exit 0
    fi
    echo "Install NVIDIA's driver for this computer first (your cloud company's guide has it), restart, and run this again with --gaming."
    GAMING=0
  fi
fi
if [ "$GAMING" = 1 ]; then
  apt-get install -y -q xserver-xorg-core x11-xserver-utils
  # Xorg names the card by its place, in decimal: 00000000:00:1E.0 -> PCI:0:30:0
  BUSID=$(nvidia-smi --query-gpu=pci.bus_id --format=csv,noheader | head -n 1 | python3 -c '
import sys
dom, bus, rest = sys.stdin.read().strip().split(":")
dev, fn = rest.split(".")
d = int(dom, 16)
print("PCI:%d%s:%d:%d" % (int(bus, 16), "@%d" % d if d else "", int(dev, 16), int(fn, 16)))')
  cat > /etc/X11/dice-gpu.conf <<EOF
# Dice Cloud PC: Xorg on the graphics card, with no monitor: a 1920 x 1080 screen in memory
Section "ServerLayout"
  Identifier "dice"
  Screen 0 "screen"
EndSection
Section "Device"
  Identifier "card"
  Driver "nvidia"
  BusID "$BUSID"
  Option "AllowEmptyInitialConfiguration" "True"
  Option "UseDisplayDevice" "None"
  Option "HardDPMS" "False"
EndSection
Section "Screen"
  Identifier "screen"
  Device "card"
  DefaultDepth 24
  Option "AllowEmptyInitialConfiguration" "True"
  SubSection "Display"
    Depth 24
    Virtual 1920 1080
  EndSubSection
EndSection
EOF
  cat > /etc/systemd/system/dice-gpu-x.service <<'EOF'
[Unit]
Description=Dice Cloud PC screen on the graphics card (Xorg, with a screen in memory)
After=systemd-user-sessions.service
[Service]
ExecStart=/usr/lib/xorg/Xorg :0 -config /etc/X11/dice-gpu.conf -nolisten tcp -noreset
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
EOF
  GPU_X=1
fi

# ---- the desktop: Xfce, seen through noVNC (only through Caddy, with a password) ----
DESK_PW=""
if [ "$DESKTOP" = 1 ]; then
  say "4. A desktop (Xfce), opened in the browser"
  apt-get install -y -q xfce4 xfce4-goodies dbus-x11 tigervnc-standalone-server novnc websockify firefox-esr 2>/dev/null \
    || apt-get install -y -q xfce4 xfce4-goodies dbus-x11 tigervnc-standalone-server novnc websockify
  id dice >/dev/null 2>&1 || useradd --create-home --shell /bin/bash dice
  DESK_PW=$(python3 -c 'import secrets; print(secrets.token_urlsafe(12))')
  DUID=$(id -u dice)
  # the picture is only reachable on this computer; the way in from outside is Caddy, with a password
  if [ "$GPU_X" = 1 ]; then
    apt-get install -y -q x11vnc pipewire-pulse wireplumber 2>/dev/null || apt-get install -y -q x11vnc pulseaudio
    # (the person's own services, sound among them, run without anyone logging in)
    loginctl enable-linger dice 2>/dev/null || true
    cat > /opt/dice-cloud/desktop.sh <<'EOF'
#!/bin/sh
# Xfce on the graphics card's screen (:0, from dice-gpu-x.service); x11vnc shows it to the browser
export DISPLAY=:0
until xset q >/dev/null 2>&1; do sleep 1; done
x11vnc -display :0 -localhost -rfbport 5901 -forever -shared -nopw -noxdamage -quiet &
exec dbus-launch --exit-with-session startxfce4
EOF
    DESK_AFTER="dice-gpu-x.service"
  else
    cat > /opt/dice-cloud/desktop.sh <<'EOF'
#!/bin/sh
# a screen in memory (TigerVNC, on this computer only), with Xfce on it
Xtigervnc :1 -geometry 1920x1080 -depth 24 -localhost -SecurityTypes None -rfbport 5901 -AlwaysShared &
X=$!
sleep 2
DISPLAY=:1 dbus-launch --exit-with-session startxfce4 &
wait $X
EOF
    DESK_AFTER="network.target"
  fi
  chmod 755 /opt/dice-cloud/desktop.sh
  cat > /etc/systemd/system/dice-desktop.service <<EOF
[Unit]
Description=Dice Cloud PC desktop (seen only on this computer; the browser's way in is through Caddy)
After=$DESK_AFTER
Wants=$DESK_AFTER
[Service]
User=dice
WorkingDirectory=/home/dice
Environment=XDG_RUNTIME_DIR=/run/user/$DUID
ExecStart=/opt/dice-cloud/desktop.sh
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/systemd/system/dice-novnc.service <<'EOF'
[Unit]
Description=Dice Cloud PC desktop in the browser (noVNC)
After=dice-desktop.service
[Service]
User=dice
ExecStart=/usr/bin/websockify --web /usr/share/novnc 127.0.0.1:6080 127.0.0.1:5901
Restart=always
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  [ "$GPU_X" = 1 ] && systemctl enable --now dice-gpu-x.service
  systemctl enable dice-desktop.service dice-novnc.service
  systemctl restart dice-desktop.service dice-novnc.service
  # (the Dice Cloud PC app shows the password to whoever has the key)
  printf '{"desktop": true, "user": "dice", "password": "%s"}\n' "$DESK_PW" > /etc/dice-cloud/desktop.json
  chown root:dicecloud /etc/dice-cloud/desktop.json; chmod 640 /etc/dice-cloud/desktop.json
fi

# (run again without --desktop: the desktop that's there stays reachable)
if [ "$DESKTOP" = 0 ] && [ -f /etc/dice-cloud/desktop.json ]; then
  DESKTOP=1
  DESK_PW=$(python3 -c 'import json; print(json.load(open("/etc/dice-cloud/desktop.json")).get("password", ""))')
fi

# ---- games, part 2: Steam, and Sunshine to stream them to DiceGaming (Moonlight) ----
if [ "$GAMING" = 1 ]; then
  say "5. Games: Steam and Sunshine"
  DUID=$(id -u dice)
  # Steam (32-bit parts too, and the graphics card's 32-bit drawing for them); best effort
  dpkg --add-architecture i386 && apt-get update -q >/dev/null 2>&1 || true
  echo steam steam/question select "I AGREE" | debconf-set-selections
  echo steam steam/license note '' | debconf-set-selections
  GL=$(dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' 'libnvidia-gl-*' 2>/dev/null | awk '/^ii/ {print $2; exit}')
  apt-get install -y -q steam-installer ${GL:+"$GL:i386"} >/dev/null 2>&1 && echo "Steam is in." || echo "(Steam couldn't be installed now: in its desktop, get it from store.steampowered.com.)"
  . /etc/os-release
  DEB="sunshine-ubuntu-${VERSION_ID:-24.04}-amd64.deb"
  if command -v sunshine >/dev/null || { curl -fsSL "https://github.com/LizardByte/Sunshine/releases/latest/download/$DEB" -o "/tmp/$DEB" && apt-get install -y -q "/tmp/$DEB"; }; then
    rm -f "/tmp/$DEB"
    # the keyboard, mouse and controller you play with arrive through uinput
    usermod -aG input,video,render dice 2>/dev/null || true
    echo uinput > /etc/modules-load.d/dice-uinput.conf; modprobe uinput 2>/dev/null || true
    echo 'KERNEL=="uinput", SUBSYSTEM=="misc", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' > /etc/udev/rules.d/60-dice-uinput.rules
    udevadm control --reload-rules 2>/dev/null || true; udevadm trigger 2>/dev/null || true
    # Sunshine's own page answers this computer only; the Dice Cloud server hands it the PIN (POST /api/pin)
    install -d -o dice -g dice /home/dice/.config /home/dice/.config/sunshine
    cat > /home/dice/.config/sunshine/sunshine.conf <<'EOF'
sunshine_name = Dice Cloud PC
capture = x11
encoder = nvenc
origin_web_ui_allowed = pc
EOF
    chown dice:dice /home/dice/.config/sunshine/sunshine.conf
    if [ ! -f /etc/dice-cloud/sunshine.json ]; then
      SUN_PW=$(python3 -c 'import secrets; print(secrets.token_urlsafe(18))')
      runuser -u dice -- env HOME=/home/dice sunshine --creds dice "$SUN_PW" >/dev/null 2>&1 || true
      printf '{"user": "dice", "password": "%s", "port": 47990}\n' "$SUN_PW" > /etc/dice-cloud/sunshine.json
      chown root:dicecloud /etc/dice-cloud/sunshine.json; chmod 640 /etc/dice-cloud/sunshine.json
    fi
    cat > /etc/systemd/system/dice-sunshine.service <<EOF
[Unit]
Description=Dice Cloud PC games: Sunshine, streaming the graphics card's screen to DiceGaming
After=dice-desktop.service
Wants=dice-desktop.service
[Service]
User=dice
Environment=DISPLAY=:0 HOME=/home/dice XDG_RUNTIME_DIR=/run/user/$DUID
ExecStartPre=/bin/sh -c 'until DISPLAY=:0 xset q >/dev/null 2>&1; do sleep 1; done'
ExecStart=/usr/bin/sunshine
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl enable dice-sunshine.service; systemctl restart --no-block dice-sunshine.service
    if command -v ufw >/dev/null && ufw status | grep -q active; then
      ufw allow 47984/tcp; ufw allow 47989/tcp; ufw allow 48010/tcp; ufw allow 47998:48000/udp
    fi
    echo "Sunshine is in. In your cloud company's firewall, let in TCP 47984, 47989 and 48010, and UDP 47998 to 48000 (for the games)."
  else
    echo "Couldn't get Sunshine for this Ubuntu ($DEB). Ubuntu 24.04 is the one to use."
  fi
fi

# ---- HTTPS, in front of everything ----
ADDR=""
if [ "$HTTPS" = 1 ]; then
  say "6. HTTPS (Caddy, with a free certificate from Let's Encrypt)"
  if [ -z "$DOMAIN" ]; then
    IP=$(curl -fsS4 https://api.ipify.org || true)
    [ -n "$IP" ] || { echo "Couldn't find this computer's public address. Run again with --domain your.name" >&2; exit 1; }
    DOMAIN="$(echo "$IP" | tr . -).sslip.io"  # sslip.io: a name that points at the address in it
  fi
  if ! command -v caddy >/dev/null; then
    apt-get install -y -q caddy 2>/dev/null || {
      apt-get install -y -q debian-keyring debian-archive-keyring apt-transport-https
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
      apt-get update -q && apt-get install -y -q caddy
    }
  fi
  DESK_BLOCK=""
  if [ -n "$DESK_PW" ]; then
    HASH=$(caddy hash-password --plaintext "$DESK_PW")
    DESK_BLOCK="  handle_path /desktop/* {
    basicauth {
      dice $HASH
    }
    reverse_proxy 127.0.0.1:6080
  }"
  fi
  cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
  encode gzip
$DESK_BLOCK
  handle {
    reverse_proxy 127.0.0.1:8790
  }
}
EOF
  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl restart caddy
  if command -v ufw >/dev/null && ufw status | grep -q active; then ufw allow 80/tcp; ufw allow 443/tcp; fi
  ADDR="https://$DOMAIN"
else
  ADDR="http://$(hostname -I | awk '{print $1}'):8790"
  if command -v ufw >/dev/null && ufw status | grep -q active; then ufw allow 8790/tcp; fi
fi

say "Done. Your Dice Cloud PC:"
echo "  Address:  $ADDR"
echo "  Key:      $KEY"
[ -n "$DESK_PW" ] && echo "  Desktop:  $ADDR/desktop/vnc.html   (name: dice, password: $DESK_PW)"
echo
echo "On your Dice: open Dice Cloud PC, pick Add your Cloud PC, and type the address and key."
echo "(Your provider's firewall must let in ports 80 and 443. The first visit can take a minute while the certificate arrives.)"
exit 0
