// Things a person can run into that the other tests don't cover: innocent words that look like swears,
// captions files, odd or cut-off answers from Claude, huge chat files, titles in other languages...
// The app's own code is loaded in the browser, exactly as the pages use it.
const { chromium } = require('playwright');
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('http://localhost:4321/studio');
  // runs in the page; an error becomes a readable result instead of stopping the test
  const run = (fn, arg) => page.evaluate(`(async () => { const mod = (n) => import('/src/' + n); try { return await (${fn})(mod, ${JSON.stringify(arg ?? null)}); } catch (e) { return { error: String(e && e.message || e) }; } })()`);

  // ---- swear words ----
  const safe = ["he'll", 'he’ll', "she'll", "we'll", 'cockpit', 'Peacock', 'cocktail', 'cocked', 'Dickens', 'prickly', 'swanky', 'snigger', 'Scunthorpe', 'retardant', 'wristwatch', 'hello', 'assassin', 'class', 'shell', 'shiitake', 'Hitchcock', 'cockroach'];
  const bad = ['fuck', 'Fucking!', "fuckin'", 'motherfucker', 'bullshit', 'shit,', "shit's", 'ass', 'asshole', 'dumbass', 'kick-ass', 'hell', "hell's", 'bitches', 'dickhead', 'cocksucker', 'goddamnit', 'f***', 'retarded', 'wanker', 'prick'];
  let r = await run(`async (mod, a) => { const m = await mod('lib/censor.ts'); return { safe: a.safe.filter((w) => m.isSwear(w) || m.censorText(w) !== w), bad: a.bad.filter((w) => !m.isSwear(w) || !m.censorText(w).includes('*')), same: [...a.safe, ...a.bad].filter((w) => m.isSwear(w) !== (m.bleepSpans([{ text: w, start: 0, end: 1 }]).length > 0)), ex: m.censorText("he'll say fucking hell") }; }`, { safe, bad });
  check('innocent words are never bleeped or starred', r.safe?.length === 0, r.error ?? r.safe.join(' '));
  check('real swears are always caught', r.bad?.length === 0, r.error ?? r.bad.join(' '));
  check('a mixed line keeps its innocent words', r.ex === "he'll say f****** h***", r.ex);
  // "hello" and "assume" must not count as swearing when moments are scored
  r = await run(`async (mod) => { const m = await mod('lib/moments.ts'); const line = (s) => s.split(' ').map((t, i) => ({ text: t, start: i * 0.4, end: i * 0.4 + 0.3 })); return { hello: m.hypeEvents(line('hello assume assist hello asset hello assignment')).length, real: m.hypeEvents(line('fuck shit what the hell fucking')).length }; }`);
  check('“hello” is not scored as swearing', r.hello === 0 && r.real === 1, JSON.stringify(r));

  // ---- captions file (.srt) ----
  const clip = { id: 'a', title: 'T', start: 10, end: 20, segs: [{ id: 's', start: 10, end: 20 }], hashtags: [], keywords: [], emojis: [] };
  const style = { template: 'punch', wordsPerLine: 3, position: 'bottom', aspect: '9:16', layout: 'fit', cropX: 0.5, highlight: '#fff', keywordHighlight: false, emojis: false };
  const words = Array.from({ length: 10 }, (_, i) => ({ text: `w${i}`, start: 10 + i, end: 10.9996 + i }));
  r = await run(`async (mod, a) => { const m = await mod('lib/captions.ts'); const base = m.buildSrt(a.words, a.clip, a.style);
    const tr = { ...a.clip, translation: { language: 'Spanish', lines: [{ start: 10, end: 12, text: 'hola amigo' }, { start: 13, end: 15, text: 'adios' }] } };
    const rep = { ...a.clip, replay: { start: 13, end: 15, speed: 0.5, at: 'moment' } };
    return { base, only: m.buildSrt(a.words, tr, { ...a.style, captionLang: 'translated' }), both: m.buildSrt(a.words, tr, { ...a.style, captionLang: 'both' }), rep: m.buildSrt(a.words, rep, a.style) }; }`, { words, clip, style });
  const times = (s) => [...(s ?? '').matchAll(/(\S+) --> (\S+)/g)].flatMap((m) => [m[1], m[2]]);
  const sec = (t) => { const m = t.match(/(\d+):(\d+):(\d+),(\d+)/); return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000; };
  check('every time in the captions file is valid', times(r.base).length > 0 && times(r.base).every((t) => /^\d\d:\d\d:\d\d,\d{3}$/.test(t)), r.error ?? times(r.base).slice(0, 4).join(' '));
  check('captions file uses the translation when it is on', /hola amigo/.test(r.only) && !/w0/.test(r.only), r.error);
  check('captions file has both languages when both are shown', /hola amigo/.test(r.both) && /w0/i.test(r.both));
  const a0 = times(r.base).map(sec), a1 = times(r.rep).map(sec);
  // the replay (2 s at half speed = 4 s) plays right after 15 s: later captions are 4 s later
  check('captions after a mid-clip replay are moved along with the video', Math.abs(a1[a1.length - 1] - a0[a0.length - 1] - 4) < 0.05 && Math.abs(a1[0] - a0[0]) < 0.01, `${a0[a0.length - 1]} -> ${a1[a1.length - 1]}`);

  // ---- answers pasted from Claude ----
  const answers = {
    'scores given as text': ['[{"title":"A","start":10,"end":30,"score":"91","subscores":{"hook":"90","flow":80,"value":70,"shareability":60}}]', (c) => c.length === 1 && c[0].score === 91 && c[0].subscores?.hook === 90],
    'times over 99 minutes': ['[{"title":"A","start":"125:30","end":"126:00","score":90}]', (c) => c.length === 1 && c[0].start === 7530],
    'a note with brackets before the list': ['Here are the clips [best first]:\n[{"title":"A [wow]","start":10,"end":30}]\nTimes are in seconds [approx].', (c) => c.length === 1 && c[0].title === 'A [wow]'],
    'a comma too many': ['[{"title":"A","start":10,"end":30,},{"title":"B","start":40,"end":60},]', (c) => c.length === 2],
    'an answer that was cut off': ['[{"title":"A","start":10,"end":30},{"title":"B","start":40,"end":60},{"title":"C","sta', (c) => c.length === 2],
    'the list wrapped in an object': ['{"clips":[{"title":"A","start":10,"end":30,"hashtags":["x"]}]}', (c) => c.length === 1 && c[0].hashtags.length === 1],
    'curly quotes around the text': ['[{“title”:“A”,“start”:10,“end”:30}]', (c) => c.length === 1 && c[0].title === 'A'],
    'two answers one after another': ['```json\n[{"title":"A","start":10,"end":30}]\n```\nand\n```json\n[{"title":"B","start":40,"end":60}]\n```', (c) => c.length === 2],
    'a normal answer': ['```json\n[{"title":"He said \\"no\\" {lol}","start":"1:10","end":"1:30","score":88}]\n```', (c) => c.length === 1 && c[0].start === 70 && c[0].title === 'He said "no" {lol}']
  };
  for (const [name, [text, ok]] of Object.entries(answers)) {
    r = await run(`async (mod, t) => (await mod('lib/freepick.ts')).parseChatAnswer(t, 9000)`, text);
    check(`Claude's answer is read: ${name}`, Array.isArray(r) && ok(r), r.error ?? JSON.stringify(r).slice(0, 120));
  }
  r = await run(`async (mod) => { const m = await mod('lib/freepick.ts'); const c = m.parseChatAnswer('[{"title":"A","start":10,"end":30},{"title":"B","start":10,"end":35}]', 100); return new Set(c.map((x) => x.id)).size; }`);
  check('clips from one answer never share an id', r === 2, String(r));
  r = await run(`async (mod) => (await mod('lib/freepick.ts')).parseChatAnswer('Sorry, I cannot do that.', 100)`);
  check('an answer without clips gives a clear message', /No list of clips|could not be read/.test(r.error ?? ''), r.error);
  r = await run(`async (mod) => (await mod('lib/fixwords.ts')).parseFixes('[{"wrong":"label key","right":"Lambo key"},{"wrong":"Jon","ri')`);
  check('a cut-off list of word fixes still works', Array.isArray(r) && r.length === 1, JSON.stringify(r).slice(0, 150));
  r = await run(`async (mod) => (await mod('lib/fixwords.ts')).parseFixes('[nothing here]')`);
  check('an unreadable list of fixes gives a clear message', !!r.error && !/JSON|token/i.test(r.error), r.error ?? JSON.stringify(r));

  // ---- chat replays ----
  r = await run(`async (mod) => { const m = await mod('lib/chat.ts'); const msgs = Array.from({ length: 200000 }, (_, i) => ({ t: i * 0.1, text: i % 5000 < 60 ? 'LOL 😂' : 'hi', user: 'u' })); const t0 = performance.now(); const s = m.chatSpikes(msgs); const kept = m.keepMessages(msgs); return { spikes: s.length, kept: kept.length, last: kept[kept.length - 1].t, ms: performance.now() - t0 }; }`);
  check('a very big chat (200,000 messages) works', r.spikes > 0, JSON.stringify(r));
  check('the end of a long stream keeps its chat messages', r.last > 19990 && r.kept <= 80000, JSON.stringify(r));
  r = await run(`async (mod) => { const m = await mod('lib/chat.ts'); return m.chatSpikes([{ t: -30, text: 'waiting' }, ...Array.from({ length: 50 }, (_, i) => ({ t: i, text: 'lol' }))]).length >= 0; }`);
  check('messages from before the stream started are fine', r === true, r.error);
  r = await run(`async (mod) => (await mod('lib/chat.ts')).parseChat('[125:30] bob: lol\\n[1:02:03] ann: hi').map((m) => m.t)`);
  check('chat times over 99 minutes are read', JSON.stringify(r) === '[7530,3723]', JSON.stringify(r));

  // ---- file names ----
  r = await run(`async (mod) => { const m = await mod('components/ProjectView.tsx'); return ['لحظة مضحكة', 'Él dijo “qué”?', 'a/b\\\\c:d*e', '😂😂', 'CON', 'end. '].map(m.safeName); }`);
  check('file names keep letters of every language', r[0] === 'لحظة مضحكة' && r[1] === 'Él dijo qué', JSON.stringify(r));
  check('file names are safe on Windows', Array.isArray(r) && !r.some((n) => /[\\/:*?"<>|]|[. ]$/.test(n) || /^con$/i.test(n)) && r[3] === 'clip', JSON.stringify(r));

  // ---- new trim points for a clip that is cut into parts ----
  r = await run(`async (mod) => { const m = await mod('lib/timeline.ts'); const c = { start: 10, end: 40, segs: [{ id: 'a', start: 10, end: 20 }, { id: 'b', start: 22, end: 40 }] }; const out = (s, e) => { const n = { ...c, ...m.trimTo(c, s, e) }; return [n.start, n.end, n.segs.map((x) => [x.start, x.end])]; }; return [out(8, 30), out(21, 45), out(50, 60)]; }`);
  check('new trim points really change the clip', JSON.stringify(r) === JSON.stringify([[8, 30, [[8, 20], [22, 30]]], [21, 45, [[21, 45]]], [50, 60, [[50, 60]]]]), JSON.stringify(r));

  console.log(`\n${pass}/${pass + fail} checks passed`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
