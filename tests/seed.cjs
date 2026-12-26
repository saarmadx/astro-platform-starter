// Opens the app with ready-made projects, so a test can go straight to what it wants to try.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const URL_ = process.env.APP_URL || 'http://localhost:4321/studio';
const STYLE = { template: 'punch', wordsPerLine: 3, position: 'bottom', aspect: '9:16', layout: 'fit', cropX: 0.5, highlight: '#ffd60a', keywordHighlight: false, emojis: false };
/** words said one after another: "[t] text" lines, each word 0.35 s */
const say = (lines) => lines.flatMap(([t, text]) => text.split(' ').map((w, i) => ({ text: w, start: +(t + i * 0.35).toFixed(2), end: +(t + i * 0.35 + 0.3).toFixed(2) })));
const clip = (id, start, end, more = {}) => ({ id, title: `Clip ${id}`, start, end, hook: 'hook', score: 80, reason: 'because', description: 'words', hashtags: ['fun'], keywords: [], emojis: [], thumb: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', ...more });
function project(id, video, words, clips, more = {}) {
    const segments = [];
    for (let i = 0; i < words.length; i += 8) segments.push({ start: words[i].start, end: words[Math.min(words.length, i + 8) - 1].end, text: words.slice(i, i + 8).map((w) => w.text).join(' ') });
    const { options, style, ...rest } = more;
    return { id, name: `Project ${id}`, fileName: path.basename(video), fileSize: fs.statSync(video).size, duration: 40, width: 640, height: 360, createdAt: Date.now(), status: 'ready', clips, transcript: { language: 'english', words, segments }, style: { ...STYLE, ...style }, options: { minSeconds: 5, maxSeconds: 20, maxClips: 4, topic: '', mode: 'funny', modes: ['funny'], picker: 'laughs', asr: 'local', language: 'english', eyeScan: false, ...options }, ...rest };
}
async function open(projects, { context = {}, local = {}, before } = {}) {
    const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'], ...context });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    if (before) await before(page);
    // the browser's own file window can't be used in a test: fall back to the normal file button
    await page.addInitScript(() => { delete window.showOpenFilePicker; });
    await page.goto(URL_);
    await page.waitForSelector('text=Turn one long video');
    await page.evaluate(({ projects, local }) => new Promise((res, rej) => {
        for (const [k, v] of Object.entries(local)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
        const o = indexedDB.open('clipsmith', 1);
        o.onerror = () => rej(o.error);
        o.onupgradeneeded = () => o.result.createObjectStore('projects', { keyPath: 'id' });
        o.onsuccess = () => { const t = o.result.transaction('projects', 'readwrite'); projects.forEach((p) => t.objectStore('projects').put(p)); t.oncomplete = () => { o.result.close(); res(); }; };
    }), { projects, local });
    await page.reload();
    await page.waitForSelector('text=Turn one long video');
    const get = async (id) => { await page.waitForTimeout(700); return page.evaluate((id) => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const r = o.result.transaction('projects').objectStore('projects').get(id); r.onsuccess = () => { const p = r.result; if (p?.music) p.music = { ...p.music, blob: p.music.blob.size }; o.result.close(); res(p); }; }; }), id); };
    const openProject = async (name, video) => {
        await page.locator('main').getByText(name, { exact: false }).last().click();
        await page.waitForSelector('[aria-label="Project name"]');
        if (video) { await page.setInputFiles('[data-missing-video] input[type=file]', video); await page.waitForSelector('[data-missing-video]', { state: 'detached' }); }
    };
    return { browser, page, errs, get, openProject };
}
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
/** a step that breaks is one failed check, and the rest still runs */
const step = async (n, fn) => { try { await fn(); } catch (e) { check(n, false, String(e.message).split('\n')[0].slice(0, 250)); } };
const done = () => console.log(`\n${pass}/${pass + fail} checks passed`);
module.exports = { say, clip, project, open, check, step, done };
