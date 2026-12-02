// Lens's start page (Dice's page at 127.0.0.1:7070/?lens=1) asks for "Back to Dice" with an
// event, because a web page can't close the browser itself. This passes it to bg.js.
'use strict';
if (/[?&](lens|serene)=1(&|$)/.test(location.search)) {
  // the start page shows its Back to Dice button only where it will work: in Lens
  document.documentElement.dataset.lens = '1';
  window.addEventListener('dice-lens-home', () => { chrome.runtime.sendMessage({ home: true }); });
}
