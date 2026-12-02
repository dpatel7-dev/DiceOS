// Lens, DiceOS's web browser: the "Back to Dice" button.
//
// Lens is Chromium, in a window of its own on top of the Dice desktop. Going back to Dice
// is closing Lens: the desktop is right there underneath, and Lens opens your tabs again
// next time (DiceOS starts it with --restore-last-session). Prism closes it the same way
// for Home on a remote, Super + Esc, or holding Esc.
'use strict';

async function backToDice() {
  const wins = await chrome.windows.getAll();
  for (const w of wins) {
    try { await chrome.windows.remove(w.id); } catch (e) { /* already closed */ }
  }
}

chrome.action.onClicked.addListener(backToDice);

// Lens's start page has a Back to Dice button too (home.js passes it on). Only Dice's own
// pages can ask.
chrome.runtime.onMessage.addListener((m, sender) => {
  if (m && m.home && sender.url && sender.url.startsWith('http://127.0.0.1:7070/')) backToDice();
});
