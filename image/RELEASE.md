Dice for a Raspberry Pi or a PC.

**Raspberry Pi 5 or 4:** write **dice-arm64.img.xz** onto a microSD card or an NVMe drive with Raspberry Pi Imager ("Use custom"), then drop your dice.json from https://djp7.pythonanywhere.com/dice onto the card's "bootfs" drive (or use Imager's own OS customisation: DiceOS uses its Wi-Fi, time zone, keyboard and password). The user is `dice`, password `dice`, until you change it. The first start is black for a moment, then says **Setting up** under the turning die and takes a minute or two; there's nothing to press. Two minutes after every start, **DICE-LAST-START.txt** on the bootfs drive says how it went. If a start ever goes wrong, DiceOS says so, tries to fix it and restarts, and leaves **DICE-PROBLEM.txt** there too.

**PC (64-bit Intel or AMD):** write **dice-amd64.iso** onto a USB stick with Raspberry Pi Imager ("Use custom") or balenaEtcher, then start the PC from the stick. Pick "Install" on its menu to keep Dice on the PC's own drive.
