// Notes' formatting (Markdown), with no screen of its own (Notes uses it; test/notes.test.js checks it).
//   render(text)   Markdown to safe HTML: headings, **bold**, *italic*, ~~struck~~, `code`, code blocks,
//                  lists, checklists ("- [ ] milk", clickable), quotes, tables, links, [[links to notes]]
//                  and #tags. Anything else typed in is shown as text (nothing in a note can run).
//   tasks(text)    how many checklist items, and how many are ticked
//   toggle(text, n)  tick or untick the checklist item on line n
//   tags(text), links(text)   the #tags and [[notes]] a note mentions
//   enter(line)    what pressing Enter on a list line should add ("- ", "2. ", "- [ ] "), or null
(function (root) {
  'use strict';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const safeUrl = (u) => (/^(https?:|mailto:)/i.test(u) ? u : /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(u) ? 'https://' + u : null);
  const TAG = /(^|[\s(])#([a-z][\w-]{1,30})\b/gi;

  // the bits inside a line
  function inline(s) {
    const code = [];
    // `code` first, so nothing inside it is formatted
    let t = String(s).replace(/`([^`]+)`/g, (m, c) => { code.push(c); return '\u0000' + (code.length - 1) + '\u0000'; });
    t = esc(t);
    t = t.replace(/\[\[([^\]|\n]{1,120})(?:\|([^\]\n]{1,120}))?\]\]/g, (m, name, label) => '<a class="md-wiki" data-note="' + name.trim() + '" href="#">' + (label || name).trim() + '</a>');
    t = t.replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g, (m, label, url) => { const u = safeUrl(url.replace(/&amp;/g, '&')); return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + label + '</a>' : m; });
    t = t.replace(/(^|[\s(])(https?:\/\/[^\s<)]{2,500})/g, (m, pre, url) => pre + '<a href="' + url + '" target="_blank" rel="noopener">' + url.replace(/^https?:\/\//, '').slice(0, 60) + '</a>');
    t = t.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/__([^_\n]+)__/g, '<b>$1</b>');
    t = t.replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\s][^_\n]*?)_(?!\w)/g, '$1<i>$2</i>');
    t = t.replace(/~~([^~\n]+)~~/g, '<s>$1</s>').replace(/==([^=\n]+)==/g, '<mark>$1</mark>');
    t = t.replace(TAG, (m, pre, tag) => pre + '<a class="md-tag" data-tag="' + tag.toLowerCase() + '" href="#">#' + tag + '</a>');
    return t.replace(/\u0000(\d+)\u0000/g, (m, i) => '<code>' + esc(code[+i]) + '</code>');
  }

  function render(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n'), out = [];
    let i = 0;
    const listOf = (l) => /^(\s*)([-*+]|\d{1,3}[.)])\s+(\[( |x|X)\]\s+)?(.*)$/.exec(l);
    while (i < lines.length) {
      const l = lines[i];
      // a code block
      if (/^```/.test(l)) {
        const lang = l.slice(3).trim(), body = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
        i++;
        out.push('<pre class="md-code"' + (lang ? ' data-lang="' + esc(lang) + '"' : '') + '><code>' + esc(body.join('\n')) + '</code></pre>');
        continue;
      }
      if (!l.trim()) { i++; continue; }
      let m;
      if ((m = /^(#{1,4})\s+(.*)$/.exec(l))) { const n = m[1].length; out.push('<h' + n + ' class="md-h">' + inline(m[2]) + '</h' + n + '>'); i++; continue; }
      if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
      // a quote
      if (/^>\s?/.test(l)) {
        const body = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
        out.push('<blockquote>' + render(body.join('\n')) + '</blockquote>');
        continue;
      }
      // a table: | a | b |, then | --- | --- |
      if (/^\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
        const head = cells(l);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push('<table class="md-table"><thead><tr>' + head.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
        continue;
      }
      // a list (and checklists in it), one level of indenting
      if ((m = listOf(l))) {
        const ordered = /\d/.test(m[2]);
        const items = [];
        while (i < lines.length && (m = listOf(lines[i]))) {
          const check = m[4] !== undefined, done = /x/i.test(m[4] || '');
          const cls = [m[1].length >= 2 ? 'md-in' : '', check ? 'md-task' : '', done ? 'done' : ''].filter(Boolean).join(' ');
          items.push('<li' + (cls ? ' class="' + cls + '"' : '') + '>' +
            (check ? '<input type="checkbox" data-line="' + i + '"' + (done ? ' checked' : '') + ' aria-label="Done"> ' : '') + '<span>' + inline(m[5]) + '</span></li>');
          i++;
        }
        out.push(ordered ? '<ol>' + items.join('') + '</ol>' : '<ul>' + items.join('') + '</ul>');
        continue;
      }
      // a paragraph: lines together until a blank one (each line break kept)
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|>|(-{3,}|\*{3,})\s*$)/.test(lines[i]) && !listOf(lines[i])) para.push(inline(lines[i++]));
      out.push('<p>' + para.join('<br>') + '</p>');
    }
    return out.join('\n');
  }

  function tasks(text) {
    let total = 0, done = 0;
    String(text || '').split('\n').forEach((l) => { const m = /^\s*([-*+]|\d{1,3}[.)])\s+\[( |x|X)\]/.exec(l); if (m) { total++; if (/x/i.test(m[2])) done++; } });
    return { total, done };
  }
  function toggle(text, n) {
    const lines = String(text || '').split('\n');
    if (lines[n] === undefined) return text;
    lines[n] = lines[n].replace(/^(\s*(?:[-*+]|\d{1,3}[.)])\s+)\[( |x|X)\]/, (m, pre, c) => pre + (c === ' ' ? '[x]' : '[ ]'));
    return lines.join('\n');
  }
  function tags(text) {
    const out = new Set();
    // not inside code
    String(text || '').replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '').replace(TAG, (m, pre, t) => { out.add(t.toLowerCase()); return m; });
    return Array.from(out);
  }
  function links(text) {
    const out = new Set();
    String(text || '').replace(/\[\[([^\]|\n]{1,120})(?:\|[^\]\n]*)?\]\]/g, (m, n) => { out.add(n.trim()); return m; });
    return Array.from(out);
  }
  // Enter at the end of a list line: the next one starts the same way
  function enter(line) {
    const m = /^(\s*)([-*+]|(\d{1,3})([.)]))\s+(\[( |x|X)\]\s+)?(.*)$/.exec(line);
    if (!m) return null;
    if (!m[7].trim()) return ''; // an empty item ends the list
    const mark = m[3] ? (+m[3] + 1) + m[4] : m[2];
    return m[1] + mark + ' ' + (m[5] ? '[ ] ' : '');
  }
  // the first words, for a list of notes
  function snippet(text, n) {
    return String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/^#{1,4}\s+/gm, '').replace(/^\s*([-*+]|\d+[.)])\s+(\[( |x|X)\]\s+)?/gm, '').replace(/[*_~`>#=|]|\[\[|\]\]/g, '').replace(/\s+/g, ' ').trim().slice(0, n || 120);
  }

  const api = { render, inline, tasks, toggle, tags, links, enter, snippet };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DiceMD = api;
})(this);
