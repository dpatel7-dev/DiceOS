// The calendar's know-how, with no screen of its own (Axiom uses it; test/cal.test.js checks it):
//   parse(text)            an iCal (.ics) file into events: one-off and repeating, all-day and timed,
//                          in any time zone (moved into yours), with skipped dates and changed ones
//   occurrences(ev, a, b)  when an event happens between two days, repeats and all
//   quick(text, now)       plain words into an event: "Soccer every Tuesday at 5pm",
//                          "Dentist Friday 3pm for an hour", "Trip Dec 20 to Dec 27"
//   ics(events, name)      events back into an .ics file, for other calendars
//   webcal(url)            webcal:// and other calendar links into the address to fetch
// An event: { id, title, start, end, allDay, where, notes, rule, skip, remind, uid }, where start and
// end are your local time, 'YYYY-MM-DDTHH:MM' (or 'YYYY-MM-DD' all day, end not included), and rule is
// { freq: daily|weekly|monthly|yearly, every, days: [0-6], nth: [[n, day]], monthDays, months, until, count }.
(function (root) {
  'use strict';
  const two = (n) => String(n).padStart(2, '0');
  const dayKey = (d) => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  const stamp = (d) => dayKey(d) + 'T' + two(d.getHours()) + ':' + two(d.getMinutes());
  const addDays = (key, n) => { const [y, m, d] = key.split('-').map(Number); return dayKey(new Date(y, m - 1, d + n)); };
  // 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' → a Date, in your time
  function toDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(s || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : null;
  }
  const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const MAX = 5000; // events from one file, and steps through one repeating event

  // ---- time zones: a wall-clock time in a named zone → the moment it is ----
  const WINDOWS = {
    'eastern standard time': 'America/New_York', 'central standard time': 'America/Chicago', 'mountain standard time': 'America/Denver', 'us mountain standard time': 'America/Phoenix',
    'pacific standard time': 'America/Los_Angeles', 'alaskan standard time': 'America/Anchorage', 'hawaiian standard time': 'Pacific/Honolulu', 'atlantic standard time': 'America/Halifax',
    'gmt standard time': 'Europe/London', 'greenwich standard time': 'Atlantic/Reykjavik', 'w. europe standard time': 'Europe/Berlin', 'romance standard time': 'Europe/Paris',
    'central europe standard time': 'Europe/Budapest', 'e. europe standard time': 'Europe/Bucharest', 'india standard time': 'Asia/Kolkata', 'china standard time': 'Asia/Shanghai',
    'tokyo standard time': 'Asia/Tokyo', 'korea standard time': 'Asia/Seoul', 'aus eastern standard time': 'Australia/Sydney', 'singapore standard time': 'Asia/Singapore',
    'arabian standard time': 'Asia/Dubai', 'utc': 'UTC', 'coordinated universal time': 'UTC',
  };
  function zoneOf(tz) {
    if (!tz) return null;
    let z = String(tz).replace(/^"|"$/g, '').replace(/^\/[^/]+\/[^/]+\//, '').trim(); // "/mozilla.org/20050126_1/America/New_York"
    if (WINDOWS[z.toLowerCase()]) z = WINDOWS[z.toLowerCase()];
    try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return z; } catch (e) { return null; }
  }
  const fmts = {};
  function offsetMin(date, tz) {
    const f = fmts[tz] || (fmts[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    const p = {};
    f.formatToParts(date).forEach((x) => { p[x.type] = x.value; });
    return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - date.getTime()) / 60000;
  }
  function zoned(y, mo, d, hh, mi, ss, tz) {
    const guess = Date.UTC(y, mo, d, hh, mi, ss);
    const o1 = offsetMin(new Date(guess), tz);
    let t = guess - o1 * 60000;
    const o2 = offsetMin(new Date(t), tz);
    if (o2 !== o1) t = guess - o2 * 60000;
    return new Date(t);
  }
  // an iCal time ("20261128T150000Z", "20261128T150000" with a zone, "20261128") → { date, allDay }
  function icsTime(v, params) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(v || '').trim());
    if (!m) return null;
    const [y, mo, d] = [+m[1], +m[2] - 1, +m[3]];
    if (!m[4] || (params && /^DATE$/i.test(params.VALUE || ''))) return { date: new Date(y, mo, d), allDay: true };
    const hh = +m[4], mi = +m[5], ss = +(m[6] || 0);
    if (m[7]) return { date: new Date(Date.UTC(y, mo, d, hh, mi, ss)), allDay: false };
    const z = params && zoneOf(params.TZID);
    return { date: z ? zoned(y, mo, d, hh, mi, ss, z) : new Date(y, mo, d, hh, mi, ss), allDay: false };
  }
  // "P1D", "PT1H30M", "-PT15M" → minutes
  function duration(v) {
    const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(v || '').trim());
    if (!m) return null;
    const mins = (+(m[2] || 0)) * 10080 + (+(m[3] || 0)) * 1440 + (+(m[4] || 0)) * 60 + (+(m[5] || 0)) + Math.round((+(m[6] || 0)) / 60);
    return m[1] === '-' ? -mins : mins;
  }
  const unescape = (s) => String(s || '').replace(/\\([nN,;\\])/g, (x, c) => (c === 'n' || c === 'N' ? '\n' : c));

  // ---- an .ics file → events ----
  function lines(text) {
    // unfold: a line starting with a space or tab carries on the one before
    return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n').filter((l) => l.trim());
  }
  function prop(line) {
    // NAME;PARAM=VALUE;PARAM2="a:b":the value
    let i = 0, q = false;
    for (; i < line.length; i++) { const c = line[i]; if (c === '"') q = !q; else if (c === ':' && !q) break; }
    const head = line.slice(0, i), value = line.slice(i + 1), bits = head.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/), params = {};
    bits.slice(1).forEach((b) => { const k = b.indexOf('='); if (k > 0) params[b.slice(0, k).toUpperCase()] = b.slice(k + 1).replace(/^"|"$/g, ''); });
    return { name: bits[0].toUpperCase(), params, value };
  }
  function rruleOf(v, startDate) {
    const o = {};
    String(v || '').split(';').forEach((kv) => { const [k, x] = kv.split('='); if (k && x !== undefined) o[k.toUpperCase()] = x; });
    const freq = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' }[(o.FREQ || '').toUpperCase()];
    if (!freq) return null;
    const rule = { freq, every: Math.max(1, Math.min(999, parseInt(o.INTERVAL, 10) || 1)) };
    if (o.COUNT) rule.count = Math.max(1, Math.min(MAX, parseInt(o.COUNT, 10) || 1));
    if (o.UNTIL) { const u = icsTime(o.UNTIL, {}); if (u) rule.until = u.allDay ? dayKey(u.date) : stamp(u.date); }
    if (o.BYDAY) {
      const days = [], nth = [];
      o.BYDAY.split(',').forEach((d) => { const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(d.trim()); if (!m) return; const i = DAYS.indexOf(m[2].toUpperCase()); if (m[1]) nth.push([+m[1], i]); else days.push(i); });
      if (days.length) rule.days = days;
      if (nth.length) rule.nth = nth;
      // "every Monday" in a monthly rule means every Monday of the month
      if (days.length && (freq === 'monthly' || freq === 'yearly') && !nth.length) { rule.nth = days.map((d) => [0, d]); delete rule.days; }
    }
    if (o.BYMONTHDAY) rule.monthDays = o.BYMONTHDAY.split(',').map(Number).filter((n) => n && Math.abs(n) <= 31);
    if (o.BYMONTH) rule.months = o.BYMONTH.split(',').map((n) => +n - 1).filter((n) => n >= 0 && n < 12);
    if (freq === 'weekly' && !rule.days) rule.days = [startDate.getDay()];
    return rule;
  }
  function parse(text) {
    const out = [], overrides = [];
    let ev = null, depth = 0, calName = '', inAlarm = false;
    lines(text).forEach((line) => {
      const p = prop(line);
      if (p.name === 'BEGIN') { if (p.value.toUpperCase() === 'VEVENT') { ev = { p: {} }; depth = 1; } else if (ev) { depth++; if (p.value.toUpperCase() === 'VALARM') inAlarm = true; } return; }
      if (p.name === 'END') {
        if (ev && p.value.toUpperCase() === 'VEVENT') { if (out.length + overrides.length < MAX) (ev.p['RECURRENCE-ID'] ? overrides : out).push(ev); ev = null; depth = 0; }
        else if (ev) { depth--; if (p.value.toUpperCase() === 'VALARM') inAlarm = false; }
        return;
      }
      if (!ev) { if (p.name === 'X-WR-CALNAME') calName = unescape(p.value).trim(); return; }
      if (inAlarm) { if (p.name === 'TRIGGER' && !('alarm' in ev)) { const d = duration(p.value); if (d !== null && d <= 0) ev.alarm = -d; } return; }
      if (depth !== 1) return;
      if (p.name === 'EXDATE') (ev.ex || (ev.ex = [])).push(p);
      else if (!ev.p[p.name]) ev.p[p.name] = p;
    });
    const events = [];
    const toEvent = (raw) => {
      const P = raw.p;
      if (!P.DTSTART || (P.STATUS && /CANCELLED/i.test(P.STATUS.value))) return null;
      const s = icsTime(P.DTSTART.value, P.DTSTART.params);
      if (!s) return null;
      let e = P.DTEND ? icsTime(P.DTEND.value, P.DTEND.params) : null;
      if (!e && P.DURATION) { const mins = duration(P.DURATION.value); if (mins !== null) e = { date: new Date(s.date.getTime() + mins * 60000), allDay: s.allDay }; }
      if (!e) e = { date: s.allDay ? new Date(s.date.getFullYear(), s.date.getMonth(), s.date.getDate() + 1) : s.date, allDay: s.allDay };
      if (e.date < s.date) e = { date: s.date, allDay: s.allDay };
      const x = {
        uid: P.UID ? P.UID.value.trim().slice(0, 300) : '', title: unescape(P.SUMMARY && P.SUMMARY.value).trim().slice(0, 300) || 'Untitled',
        allDay: s.allDay, start: s.allDay ? dayKey(s.date) : stamp(s.date), end: s.allDay ? dayKey(e.date) : stamp(e.date),
        where: unescape(P.LOCATION && P.LOCATION.value).trim().slice(0, 300), notes: unescape(P.DESCRIPTION && P.DESCRIPTION.value).trim().slice(0, 4000),
      };
      if (s.allDay && x.end <= x.start) x.end = addDays(x.start, 1);
      if (P.URL) x.url = P.URL.value.trim().slice(0, 500);
      if (P.RRULE) { const r = rruleOf(P.RRULE.value, s.date); if (r) x.rule = r; }
      if (raw.ex) {
        x.skip = [];
        raw.ex.forEach((q) => q.value.split(',').forEach((v) => { const t = icsTime(v, q.params); if (t) x.skip.push(s.allDay || t.allDay ? dayKey(t.date) : stamp(t.date)); }));
      }
      if (raw.alarm !== undefined) x.remind = Math.min(raw.alarm, 40320);
      if (P['RECURRENCE-ID']) { const t = icsTime(P['RECURRENCE-ID'].value, P['RECURRENCE-ID'].params); if (t) x.recurrenceOf = s.allDay || t.allDay ? dayKey(t.date) : stamp(t.date); }
      return x;
    };
    out.forEach((raw) => { const x = toEvent(raw); if (x) events.push(x); });
    // a changed occurrence of a repeating event: skip it in the series, and keep it as its own
    overrides.forEach((raw) => {
      const x = toEvent(raw);
      if (!x) {
        // a cancelled occurrence still takes its date out of the series
        const P = raw.p, rid = P['RECURRENCE-ID'] && icsTime(P['RECURRENCE-ID'].value, P['RECURRENCE-ID'].params), master = P.UID && events.find((m) => m.uid === P.UID.value.trim() && m.rule);
        if (rid && master) (master.skip || (master.skip = [])).push(master.allDay ? dayKey(rid.date) : stamp(rid.date));
        return;
      }
      const master = events.find((m) => m.uid && m.uid === x.uid && m.rule);
      if (master) (master.skip || (master.skip = [])).push(master.allDay ? x.recurrenceOf.slice(0, 10) : x.recurrenceOf);
      delete x.recurrenceOf;
      events.push(x);
    });
    return { name: calName, events };
  }

  // ---- when a (repeating) event happens between two days (keys, both included) ----
  function nthDay(y, m, n, wd) {
    if (n > 0) { const first = new Date(y, m, 1).getDay(), d = 1 + ((wd - first + 7) % 7) + (n - 1) * 7; return d <= new Date(y, m + 1, 0).getDate() ? d : 0; }
    const last = new Date(y, m + 1, 0), d = last.getDate() - ((last.getDay() - wd + 7) % 7) + (n + 1) * 7;
    return d >= 1 ? d : 0;
  }
  function occurrences(ev, fromKey, toKey) {
    const s0 = toDate(ev.start), e0 = toDate(ev.end) || s0;
    if (!s0) return [];
    const len = Math.max(0, e0 - s0), lo = toDate(fromKey), hi = toDate(addDays(toKey, 1)), out = [];
    const skip = new Set(ev.skip || []);
    const add = (d) => {
      const k = ev.allDay ? dayKey(d) : stamp(d);
      if (skip.has(k) || skip.has(dayKey(d))) return;
      const end = new Date(d.getTime() + len);
      if (end > lo || (len === 0 && d >= lo)) if (d < hi) out.push({ ev, start: d, end, key: dayKey(d) });
    };
    const r = ev.rule;
    if (!r) { add(s0); return out; }
    const until = r.until ? toDate(r.until.length === 10 ? r.until + 'T23:59' : r.until) : null;
    const H = s0.getHours(), Mi = s0.getMinutes();
    let n = 0, steps = 0;
    const take = (d) => {
      if (d < s0) return true;
      if (until && d > until) return false;
      if (r.count && n >= r.count) return false;
      n++;
      add(d);
      return true;
    };
    const every = r.every || 1;
    if (r.freq === 'daily') {
      let i = 0;
      // without a count, jump close to the days asked for
      if (!r.count) { const gap = Math.floor((lo - s0) / 864e5) - 1; if (gap > every) i = Math.floor(gap / every) * every; }
      for (; steps++ < MAX; i += every) {
        const d = new Date(s0.getFullYear(), s0.getMonth(), s0.getDate() + i, H, Mi);
        if (d >= hi) break;
        if (r.days && !r.days.includes(d.getDay())) continue;
        if (!take(d)) break;
      }
    } else if (r.freq === 'weekly') {
      const days = (r.days && r.days.length ? r.days : [s0.getDay()]).slice().sort();
      const week0 = new Date(s0.getFullYear(), s0.getMonth(), s0.getDate() - s0.getDay());
      let w = 0;
      if (!r.count) { const gap = Math.floor((lo - week0) / (7 * 864e5)) - 1; if (gap > every) w = Math.floor(gap / every) * every; }
      for (; steps++ < MAX; w += every) {
        let past = false;
        for (const wd of days) {
          const d = new Date(week0.getFullYear(), week0.getMonth(), week0.getDate() + w * 7 + wd, H, Mi);
          if (d >= hi) { past = true; break; }
          if (!take(d)) { past = true; break; }
        }
        if (past) break;
      }
    } else if (r.freq === 'monthly' || r.freq === 'yearly') {
      const yearly = r.freq === 'yearly';
      let i = 0;
      if (!r.count && !yearly) { const gap = (lo.getFullYear() - s0.getFullYear()) * 12 + lo.getMonth() - s0.getMonth() - 1; if (gap > every) i = Math.floor(gap / every) * every; }
      if (!r.count && yearly) { const gap = lo.getFullYear() - s0.getFullYear() - 1; if (gap > every) i = Math.floor(gap / every) * every; }
      for (; steps++ < MAX; i += every) {
        const months = yearly ? (r.months && r.months.length ? r.months : [s0.getMonth()]).map((m) => [s0.getFullYear() + i, m]) : [[s0.getFullYear(), s0.getMonth() + i]];
        let past = false;
        for (const [yy, mm0] of months) {
          const y = yy + Math.floor(mm0 / 12), m = ((mm0 % 12) + 12) % 12;
          const dim = new Date(y, m + 1, 0).getDate();
          let dates = [];
          if (r.nth && r.nth.length) r.nth.forEach(([k, wd]) => {
            if (k === 0) { for (let d = 1; d <= dim; d++) if (new Date(y, m, d).getDay() === wd) dates.push(d); }
            else { const d = nthDay(y, m, k, wd); if (d) dates.push(d); }
          });
          else (r.monthDays && r.monthDays.length ? r.monthDays : [s0.getDate()]).forEach((md) => { const d = md < 0 ? dim + md + 1 : md; if (d >= 1 && d <= dim) dates.push(d); });
          dates = Array.from(new Set(dates)).sort((a, b) => a - b);
          for (const dd of dates) {
            const d = new Date(y, m, dd, H, Mi);
            if (d >= hi) { past = true; break; }
            if (!take(d)) { past = true; break; }
          }
          if (past) break;
        }
        if (past) break;
      }
    }
    return out;
  }
  // what a rule says, in words: "every Tuesday and Thursday", "every 2 weeks", "every month on the 3rd Monday"
  const DAYNAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const ORD = (n) => (n === -1 ? 'last' : ['', 'first', 'second', 'third', 'fourth', 'fifth'][n] || n + 'th');
  function ruleWords(r) {
    if (!r) return '';
    const and = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
    const ev = r.every > 1 ? r.every + ' ' : '';
    let w;
    if (r.freq === 'daily') w = r.days && r.days.length === 5 && !r.days.includes(0) && !r.days.includes(6) ? 'every weekday' : 'every ' + (ev ? ev + 'days' : 'day');
    else if (r.freq === 'weekly') {
      const ds = (r.days || []).slice().sort();
      w = ds.length === 5 && !ds.includes(0) && !ds.includes(6) && !ev ? 'every weekday' : 'every ' + (ev ? ev + 'weeks on ' : '') + and(ds.map((d) => DAYNAMES[d]));
    } else if (r.freq === 'monthly') w = 'every ' + (ev ? ev + 'months' : 'month') + (r.nth && r.nth.length ? ' on the ' + and(r.nth.map(([k, d]) => (k ? ORD(k) + ' ' : 'every ') + DAYNAMES[d])) : '');
    else w = 'every ' + (ev ? ev + 'years' : 'year');
    if (r.until) w += ', until ' + toDate(r.until).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    else if (r.count) w += ', ' + r.count + ' times';
    return w;
  }

  // ---- plain words → an event ----
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const WD_RE = '(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?';
  const wdOf = (s) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(String(s).slice(0, 3).toLowerCase());
  const SMALL = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, half: 0.5, 'half an': 0.5, 'half a': 0.5 };
  function quick(text, now) {
    now = now || new Date();
    let s = ' ' + String(text || '').replace(/\s+/g, ' ').trim() + ' ';
    const cut = (re, fn) => { const m = re.exec(s); if (!m) return null; const r = fn ? fn(m) : m; s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length); return r; };
    const today = dayKey(now);
    let day = null, endDay = null, t1 = null, t2 = null, mins = null, rule = null, where = '';
    // the coming Friday (today, if it's Friday); "next Friday" is never today
    const upcoming = (wd, next) => { let d = (wd - now.getDay() + 7) % 7; if (next && d === 0) d = 7; return addDays(today, d); };

    // how often: "every Tuesday and Thursday", "every other week", "daily", "every year"
    cut(/ (?:every|each) other (day|week|month|year) /i, (m) => { rule = { freq: { day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' }[m[1].toLowerCase()], every: 2 }; });
    if (!rule) cut(new RegExp(' (?:every|each|on) ' + WD_RE + '((?:(?:,| and|,? &) ' + WD_RE + ')*)s? ', 'i'), (m) => {
      const words = m[0].replace(/ (every|each|on) /i, ' ').split(/,| and | & /i).map((x) => wdOf(x.trim())).filter((x) => x >= 0);
      if (/^ (every|each)/i.test(m[0]) || /s $/i.test(m[0])) rule = { freq: 'weekly', every: 1, days: Array.from(new Set(words)) };
      else day = upcoming(words[0], false); // "on Friday": just the coming Friday
    });
    if (!rule) cut(/ (?:every|each) (weekday|weekend|day|week|month|year)s? | (daily|weekly|monthly|yearly|annually) /i, (m) => {
      const w = (m[1] || m[2]).toLowerCase();
      if (w === 'weekday') rule = { freq: 'weekly', every: 1, days: [1, 2, 3, 4, 5] };
      else if (w === 'weekend') rule = { freq: 'weekly', every: 1, days: [0, 6] };
      else rule = { freq: { day: 'daily', daily: 'daily', week: 'weekly', weekly: 'weekly', month: 'monthly', monthly: 'monthly', year: 'yearly', yearly: 'yearly', annually: 'yearly' }[w], every: 1 };
    });
    if (rule) cut(new RegExp(' until ' + MONTH_RE + ' (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))? ', 'i'), (m) => {
      const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()); let y = m[3] ? +m[3] : now.getFullYear(); if (!m[3] && new Date(y, mo, +m[2]) < now) y++; rule.until = dayKey(new Date(y, mo, +m[2]));
    });

    // how long: "for 2 hours", "for 45 minutes", "for an hour", "for half an hour"
    cut(/ for (\d+(?:\.\d+)?|an?|one|two|three|four|five|six|half an?) (hours?|hrs?|h|minutes?|mins?|m) /i, (m) => {
      const n = isNaN(+m[1]) ? SMALL[m[1].toLowerCase()] : +m[1]; mins = Math.round(n * (/^h/i.test(m[2]) ? 60 : 1));
    });

    // the time: "3pm", "3:30 pm", "at 15:00", "7-9pm", "from 2 to 4pm", "noon", "midnight", "tonight"
    const hm = (h, mi, ap, guessPm) => {
      let hh = +h; const mm = +(mi || 0);
      if (ap) { ap = ap.replace(/\./g, '').toLowerCase(); if (ap === 'pm' && hh < 12) hh += 12; if (ap === 'am' && hh === 12) hh = 0; }
      else if (guessPm && hh >= 1 && hh <= 7) hh += 12;
      return hh < 24 && mm < 60 ? two(hh) + ':' + two(mm) : null;
    };
    const AP = '(am|pm|a\\.m\\.|p\\.m\\.)';
    cut(new RegExp(' (?:from )?(\\d{1,2})(?::(\\d{2}))? ?' + AP + '? ?(?:-|–|to|until|till) ?(\\d{1,2})(?::(\\d{2}))? ?' + AP + ' ', 'i'), (m) => {
      const ap2 = m[6]; t2 = hm(m[4], m[5], ap2);
      let ap1 = m[3]; if (!ap1) ap1 = +m[1] > +m[4] && /p/i.test(ap2) ? 'am' : ap2;
      t1 = hm(m[1], m[2], ap1);
    });
    if (!t1) cut(new RegExp(' (?:at |@ ?)?(\\d{1,2})(?::(\\d{2}))? ?' + AP + ' ', 'i'), (m) => { t1 = hm(m[1], m[2], m[3]); });
    if (!t1) cut(/ (?:at|@) (\d{1,2}):(\d{2}) /i, (m) => { t1 = hm(m[1], m[2], null, true); });
    if (!t1) cut(/ (?:at|@) (\d{1,2}) (?!(?:st|nd|rd|th)\b)/i, (m) => { t1 = hm(m[1], 0, null, true); });
    if (!t1) cut(/ (?:at )?(noon|midday|midnight) /i, (m) => { t1 = /midnight/i.test(m[1]) ? '00:00' : '12:00'; });
    if (!t1) cut(/ (?:in the |this )(morning|afternoon|evening) /i, (m) => { t1 = { morning: '09:00', afternoon: '14:00', evening: '18:00' }[m[1].toLowerCase()]; });
    cut(/ tonight /i, () => { day = day || today; if (!t1) t1 = '19:00'; });

    // the day: today, tomorrow, Friday, next Monday, Dec 20, 20 December, 12/20, 2026-12-20, in 3 days, and to another day
    const dateRe = '(?:' + MONTH_RE + ' (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?|(\\d{1,2})(?:st|nd|rd|th)? (?:of )?' + MONTH_RE + '(?:,? (\\d{4}))?|(\\d{1,2})/(\\d{1,2})(?:/(\\d{2,4}))?|(\\d{4})-(\\d{2})-(\\d{2}))';
    const dateOf = (m, o) => {
      let y, mo, d;
      if (m[o]) { mo = MONTHS.indexOf(m[o].slice(0, 3).toLowerCase()); d = +m[o + 1]; y = m[o + 2] ? +m[o + 2] : null; }
      else if (m[o + 3]) { d = +m[o + 3]; mo = MONTHS.indexOf(m[o + 4].slice(0, 3).toLowerCase()); y = m[o + 5] ? +m[o + 5] : null; }
      else if (m[o + 6]) { mo = +m[o + 6] - 1; d = +m[o + 7]; y = m[o + 8] ? (+m[o + 8] < 100 ? 2000 + +m[o + 8] : +m[o + 8]) : null; }
      else if (m[o + 9]) { y = +m[o + 9]; mo = +m[o + 10] - 1; d = +m[o + 11]; }
      if (mo < 0 || mo > 11 || d < 1 || d > 31) return null;
      if (y === null) { y = now.getFullYear(); if (dayKey(new Date(y, mo, d)) < today) y++; }
      return dayKey(new Date(y, mo, d));
    };
    cut(new RegExp(' (?:from |on )?' + dateRe + ' ?(?:-|–|to|until|through|thru) ?' + dateRe + ' ', 'i'), (m) => { day = dateOf(m, 1); endDay = dateOf(m, 13); });
    if (!day) cut(new RegExp(' (?:on |from )?(?:the )?' + dateRe + ' ', 'i'), (m) => { day = dateOf(m, 1); });
    if (!day) cut(/ (?:on )?(?:the )?(\d{1,2})(?:st|nd|rd|th) /i, (m) => { const d = +m[1]; let k = dayKey(new Date(now.getFullYear(), now.getMonth(), d)); if (k < today) k = dayKey(new Date(now.getFullYear(), now.getMonth() + 1, d)); day = k; });
    if (!day) cut(/ (day after tomorrow|tomorrow|today|tmrw|tmr) /i, (m) => { const w = m[1].toLowerCase(); day = w === 'today' ? today : addDays(today, w === 'day after tomorrow' ? 2 : 1); });
    if (!day && !(rule && rule.days)) cut(new RegExp(' (?:on |this |next )?' + WD_RE + ' ', 'i'), (m) => { day = upcoming(wdOf(m[1]), /^ next/i.test(m[0])); });
    if (!day) cut(/ in (\d+|a|an|one|two|three|four|five|six|seven) (days?|weeks?) /i, (m) => { const n = isNaN(+m[1]) ? SMALL[m[1].toLowerCase()] : +m[1]; day = addDays(today, n * (/week/i.test(m[2]) ? 7 : 1)); });
    if (!day) cut(/ next week /i, () => { day = addDays(today, 8 - (now.getDay() || 7)); });
    // a repeating event starts on its first day
    if (rule && rule.days && !day) { const d = rule.days.map((wd) => (wd - now.getDay() + 7) % 7).sort((a, b) => a - b)[0]; day = addDays(today, d); }

    // where: "at the library", "in Room 204", "@ Sam's"
    cut(/ (?:at|in|@) ((?:the |room |rm )?[a-z0-9'’][\w'’ .-]*?) $/i, (m) => { if (!/^\d/.test(m[1]) || /^(room|rm) /i.test(m[1])) where = m[1].trim(); else s += ' ' + m[0]; });

    const title = s.replace(/\s+/g, ' ').replace(/^ ?(?:on|at|from|for|and|to|the) /i, '').replace(/ (?:on|at|from|for|and|to|until|starting) ?$/i, '').trim();
    if (!day && !t1 && !rule) return null;
    day = day || today;
    const ev = { title: title ? title.charAt(0).toUpperCase() + title.slice(1) : 'New event', where };
    if (!t1) { ev.allDay = true; ev.start = day; ev.end = addDays(endDay && endDay >= day ? endDay : day, 1); }
    else {
      ev.allDay = false; ev.start = day + 'T' + t1;
      const st = toDate(ev.start), end = t2 ? toDate((endDay || day) + 'T' + t2) : new Date(st.getTime() + (mins || 60) * 60000);
      ev.end = stamp(end <= st ? new Date(end.getTime() + 864e5) : end);
    }
    if (rule) {
      if (rule.freq === 'weekly' && !rule.days) rule.days = [toDate(day).getDay()];
      ev.rule = rule;
    }
    return ev;
  }

  // ---- events → an .ics file ----
  const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
  function fold(line) {
    const out = [];
    let cur = '', bytes = 0;
    for (const ch of line) { const b = new TextEncoder().encode(ch).length; if (bytes + b > 74) { out.push(cur); cur = ' '; bytes = 1; } cur += ch; bytes += b; }
    out.push(cur);
    return out.join('\r\n');
  }
  const icsStamp = (s) => s.replace(/[-:]/g, '') + (s.length > 10 ? '00' : '');
  function ics(events, name) {
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dice//Axiom//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:' + esc(name || 'Axiom')];
    const now = new Date(), dtstamp = now.getUTCFullYear() + two(now.getUTCMonth() + 1) + two(now.getUTCDate()) + 'T' + two(now.getUTCHours()) + two(now.getUTCMinutes()) + two(now.getUTCSeconds()) + 'Z';
    (events || []).forEach((e) => {
      L.push('BEGIN:VEVENT', 'UID:' + (e.uid || e.id + '@dice'), 'DTSTAMP:' + dtstamp);
      if (e.allDay) L.push('DTSTART;VALUE=DATE:' + icsStamp(e.start), 'DTEND;VALUE=DATE:' + icsStamp(e.end || addDays(e.start, 1)));
      else L.push('DTSTART:' + icsStamp(e.start), 'DTEND:' + icsStamp(e.end || e.start));
      L.push('SUMMARY:' + esc(e.title));
      if (e.where) L.push('LOCATION:' + esc(e.where));
      if (e.notes) L.push('DESCRIPTION:' + esc(e.notes));
      if (e.rule) {
        const r = e.rule, bits = ['FREQ=' + r.freq.toUpperCase()];
        if (r.every > 1) bits.push('INTERVAL=' + r.every);
        if (r.days && r.days.length) bits.push('BYDAY=' + r.days.map((d) => DAYS[d]).join(','));
        if (r.nth && r.nth.length) bits.push('BYDAY=' + r.nth.map(([k, d]) => (k || '') + DAYS[d]).join(','));
        if (r.monthDays && r.monthDays.length) bits.push('BYMONTHDAY=' + r.monthDays.join(','));
        if (r.months && r.months.length) bits.push('BYMONTH=' + r.months.map((m) => m + 1).join(','));
        if (r.until) bits.push('UNTIL=' + icsStamp(r.until.length === 10 ? r.until : r.until));
        else if (r.count) bits.push('COUNT=' + r.count);
        L.push('RRULE:' + bits.join(';'));
      }
      if (e.skip && e.skip.length) e.skip.forEach((k) => L.push(e.allDay || k.length === 10 ? 'EXDATE;VALUE=DATE:' + icsStamp(k.slice(0, 10)) : 'EXDATE:' + icsStamp(k)));
      if (e.remind !== undefined && e.remind !== null) L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(e.title), 'TRIGGER:-PT' + e.remind + 'M', 'END:VALARM');
      L.push('END:VEVENT');
    });
    L.push('END:VCALENDAR');
    return L.map(fold).join('\r\n') + '\r\n';
  }

  // a calendar link: webcal:// is https:// for fetching
  function webcal(u) {
    let s = String(u || '').trim();
    if (/^webcals?:\/\//i.test(s)) s = 'https://' + s.replace(/^webcals?:\/\//i, '');
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    try { const x = new URL(s); return /^https?:$/.test(x.protocol) && x.hostname.includes('.') ? x.href : null; } catch (e) { return null; }
  }

  const api = { parse, occurrences, quick, ics, webcal, ruleWords, toDate, dayKey, stamp, addDays, zoneOf, duration };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DiceCal = api;
})(this);
