// Everything found in the third review: two videos captioned at once, reminders, saved views, Undo of typed
// text, hashtags, moved captions, fixed words for Claude, the progress bar with a replay, and paid captions.
//   node third-look.cjs <assets> ["parts to run"]
const { say, clip, project, open, check, step: always, done } = require('./seed.cjs');
const { execSync } = require('child_process');
const S = process.argv[2];
const V = `${S}/hs.mp4`;
const ONLY = new RegExp(process.argv[3] || '.');
const words = say([[1, 'one two three'], [6, 'label key six'], [12, 'seven eight'], [21, 'second clip starts here my friend'], [34, 'late words outside clips']]);
const now = Date.now();
const DAY = 86400000;

/** stands in for the speech model; a terminated one never answers */
const fakes = () => {
    window.__heard = [];
    window.__told = [];
    const N = function (t, o) { window.__told.push(o.body); };
    N.permission = 'granted';
    N.requestPermission = async () => 'granted';
    window.Notification = N;
    const Real = window.Worker;
    window.Worker = function (url, o) {
        if (!String(url).includes('whisper')) return new Real(url, o);
        const w = new EventTarget();
        let dead = false;
        w.terminate = () => { dead = true; };
        w.postMessage = (m) => {
            window.__heard.push(m.model);
            setTimeout(() => dead || w.dispatchEvent(new MessageEvent('message', { data: { type: 'result', id: m.id, chunks: [{ text: 'fresh', timestamp: [1, 1.4] }, { text: 'words', timestamp: [1.5, 1.9] }] } })), window.__asrMs ?? 50);
        };
        return w;
    };
    window.Worker.prototype = Real.prototype;
};
const start = (ps, more = {}) => open(ps, { ...more, before: async (p) => { await p.addInitScript(fakes); await more.before?.(p); } });
const step = async (name, job) => {
    if (!ONLY.test(name)) return;
    let o;
    await always(name, async () => job(async (...a) => (o = await start(...a))));
    if (o) { check(`${name}: no errors on the page`, !o.errs.length, o.errs.slice(0, 2).join(' | ')); await o.browser.close(); }
};
const text = (p) => p.transcript.words.map((w) => w.text).join(' ');

(async () => {
    await step('planner', async (go) => {
        const plan = { hours: [12, 17, 20], items: [
            { id: 'gone', projectId: 'gone', clipId: 'x', at: now - 3 * DAY, done: {}, posted: true, views: 5000 },
            { id: 'kept', projectId: 'a', clipId: 'b', at: now - 2 * DAY, done: {}, posted: true, views: 700 },
            { id: 'due', projectId: 'a', clipId: 'a', at: now - 60000, done: {} }] };
        const { page } = await go([project('a', V, words, [clip('a', 0.5, 16), clip('b', 20, 26)])], { local: { 'clipsmith.plan': plan } });
        const told = () => page.evaluate(() => window.__told);
        await page.waitForTimeout(2000);
        check('a post reminder arrives on the home page', (await told()).join() === 'Clip a', (await told()).join());
        // moved to another time after its reminder: it is told again then
        await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('clipsmith.plan')); p.items.find((i) => i.id === 'due').at = Date.now() - 1000; localStorage.setItem('clipsmith.plan', JSON.stringify(p)); });
        await page.waitForTimeout(21000);
        check('a post moved to a later time gets a new reminder', (await told()).length === 2, `${(await told()).length}`);
        await page.locator('nav').getByText(/plan/i).first().click();
        await page.waitForTimeout(1500);
        check('and only once for each time', (await told()).length === 2);
        check('the planner still says a clip is due', await page.getByText('A clip is due now').isVisible());
        await page.getByRole('tab', { name: 'Best times' }).click();
        const t = await page.locator('main').innerText();
        check('views of a deleted clip still count for the best times', /2 posts|2 results|Add 4 more/.test(t) && /5,000|2,850/.test(t), (t.match(/.*(avg|more result).*/g) || []).join(' | '));
    });

    await step('editing', async (go) => {
        const { page, get, openProject } = await go([project('a', V, words, [clip('a', 0.5, 16)], { options: { picker: 'chat' } })]);
        await openProject('Project a', V);
        await page.locator('main .panel.group').first().click();
        await page.waitForSelector('.tl-seg');
        const tab = (n) => page.getByRole('tab', { name: n }).click();
        const undo = () => page.locator('button[title*="Undo"]').first().click();
        const redo = () => page.locator('button[title*="Redo"]').first().click();
        await tab(/effects/i);
        await page.getByText('Freeze-frame ending').click();
        await tab(/post/i);
        const d = page.locator('span:text-is("Description") ~ textarea').first();
        await d.click(); await d.press('Control+a'); await d.pressSequentially('my long description');
        await undo();
        const c1 = (await get('a')).clips[0];
        check('Undo takes back what was typed last, in one go', c1.description === 'words' && !!c1.freeze, `${c1.description}, freeze ${!!c1.freeze}`);
        await undo();
        check('and then the effect before it', !(await get('a')).clips[0].freeze);
        await redo(); await redo();
        const c2 = (await get('a')).clips[0];
        check('Redo brings both back', c2.description === 'my long description' && !!c2.freeze, c2.description);

        const h = page.getByLabel('Hashtags');
        await h.click(); await h.press('Control+a'); await h.pressSequentially('fun gta, clips ');
        check('hashtags can be typed with spaces', (await h.inputValue()) === 'fun gta, clips ' && (await get('a')).clips[0].hashtags.join('|') === 'fun|gta|clips', await h.inputValue());
        await undo();
        check('Undo shows in the hashtags box too', (await h.inputValue()) === 'fun', await h.inputValue());

        await tab(/captions/i);
        await page.getByLabel('Caption size').click();
        await page.keyboard.press('t');
        await page.waitForTimeout(200);
        check('shortcuts work after using a slider', (await get('a')).clips[0].stickers?.length === 1);
        await page.keyboard.press('End'); await page.waitForTimeout(400); await page.keyboard.press('z');
        const z = (await get('a')).clips[0].zooms?.[0];
        check('a zoom added at the very end has a length', z && z.end - z.start > 0.4, JSON.stringify(z));
        await tab(/captions/i);
        const s = page.getByLabel('Caption size'); await s.focus();
        const was = await s.inputValue(); await page.keyboard.press('ArrowLeft');
        check('the arrow keys still move the slider', (await s.inputValue()) !== was);
        // one press is one step for Undo, however long it is held; two presses are two
        await tab(/effects/i);
        const fs = page.locator('input[type=range][min="0.5"][max="5"]').first(); await fs.scrollIntoViewIfNeeded();
        const secs = async () => (await get('a')).clips[0].freeze.seconds;
        const s0 = await secs(); const bx = await fs.boundingBox();
        const at = (k) => page.mouse.move(bx.x + bx.width * k, bx.y + bx.height / 2);
        await at(0.5); await page.mouse.down(); await at(0.6); await page.waitForTimeout(1800); await at(0.95); await page.mouse.up();
        const s1 = await secs(); await at(0.3); await page.mouse.down(); await page.mouse.up(); await at(0.8); await page.mouse.down(); await page.mouse.up();
        const s3 = await secs(); await undo(); const s2 = await secs(); await undo(); const back = await secs(); await undo();
        check('one press of the mouse is one step for Undo', s1 > 4 && s2 < 2.5 && s3 > 3.5 && back === s1 && (await secs()) === s0, [s0, s1, s2, s3, back].join());
        await tab(/captions/i);
        await page.getByLabel('Find').fill('six t');
        check('letters typed in a box stay letters', (await page.getByLabel('Find').inputValue()) === 'six t' && (await get('a')).clips[0].stickers?.length === 1);

        await page.getByLabel('Find').fill('label key'); await page.getByLabel('Replace with').fill('Lambo key'); await page.getByText('Replace everywhere').click();
        await get('a');
        await page.click('[aria-label="Back to all clips"]');
        await page.click('button:has-text("Find new clips")');
        const p = page.getByLabel('Prompt', { exact: true });
        await p.waitFor({ timeout: 30000 });
        const v = await p.inputValue();
        check('Claude reads the words as you fixed them', /Lambo key/.test(v) && !/label key/.test(v));
    });

    await step('moved captions', async (go) => {
        const { page, get, openProject } = await go([project('a', V, words, [clip('a', 0.5, 16, { translation: { language: 'Spanish', lines: [{ start: 1, end: 2, text: 'uno' }] } })])]);
        await openProject('Project a', V);
        await page.locator('main .panel.group').first().click();
        await page.waitForSelector('.tl-seg');
        await page.getByRole('tab', { name: /captions/i }).click();
        await page.click('button:has-text("0.5s later")');
        const late = (p) => p.transcript.words.find((w) => w.text === 'late').start;
        const a = await get('a');
        await page.click('[aria-label="Back to all clips"]');
        await page.click('button:has-text("Redo captions")'); await page.click('button:has-text("Just the clips")');
        let b; for (let i = 0; i < 20 && !/fresh/.test(b ? text(b) : ''); i++) b = await get('a');
        check('after redoing the clips, all captions sit at the time the app shows', Math.abs(late(a) - 34.5) < 0.01 && Math.abs(late(b) - 34) < 0.01 && b.captionShift === 0, `${late(a)} -> ${late(b)}, shift ${b.captionShift}`);
        check('translated lines move along', Math.abs(b.clips[0].translation.lines[0].start - 1) < 0.01, `${b.clips[0].translation.lines[0].start}`);
        const m = await page.evaluate(async () => {
            const { mergeRecaption, shiftTranscript } = await import('/src/lib/recaption.ts');
            const mk = (list) => ({ language: 'en', segments: [], words: list.map(([start, text]) => ({ start, end: start + 0.4, text })) });
            // captions stood 0.5 s late; while the new ones were made, "penut" was fixed
            const before = mk([[1.5, 'the'], [2, 'penut'], [2.5, 'runs']]);
            const cur = { ...before, words: before.words.map((w) => (w.text === 'penut' ? { ...w, text: 'Peanut' } : w)) };
            return mergeRecaption(shiftTranscript(before, -0.5), shiftTranscript(cur, -0.5), mk([[1, 'the'], [1.5, 'bean'], [2, 'runs']])).words.map((w) => `${w.text}@${w.start}`).join(' ');
        });
        check('a word fixed meanwhile is kept at the right time', m === 'the@1 Peanut@1.5 runs@2', m);
    });

    await step('two videos at once', async (go) => {
        const { page, get, openProject } = await go([project('b', V, words, [clip('b', 0.5, 16)])]);
        const heard = () => page.evaluate(() => window.__heard.length);
        const home = () => page.locator('nav').getByText('Home').first().click();
        await openProject('Project b', V);
        await page.evaluate(() => { window.__asrMs = 9000; });
        await page.click('button:has-text("Redo captions")'); await page.click('button:has-text("Just the clips")');
        for (let i = 0; i < 40 && !(await heard()); i++) await page.waitForTimeout(250);
        await home();
        await page.setInputFiles('main input[type=file][multiple]', V); await page.waitForSelector('text=click to change');
        await page.locator('main button.btn-accent').first().click();
        const faster = page.locator('button:has-text("Too slow?")');
        await faster.waitFor(); await page.getByText(/Waiting for the captions of another video/).waitFor({ timeout: 8000 });
        check('a second video waits for its turn with the speech model', (await heard()) === 1, `${await heard()} at once`);
        const t0 = Date.now();
        await faster.click();
        await page.getByText(/Switching to faster/).waitFor({ timeout: 3000 }).catch(() => {});
        await page.getByText(/Waiting for the captions of another video/).waitFor({ timeout: 6000 });
        check('switching a waiting video doesn’t have to wait', Date.now() - t0 < 6000);
        await home();
        await page.locator('main').getByText('Project b').last().click();
        let b; for (let i = 0; i < 25 && !/fresh/.test(b ? text(b) : ''); i++) b = await get('b');
        const t = await page.locator('main').innerText();
        check('the other video’s captions carry on and get done', /fresh words/.test(text(b)) && !/failed|cancelled/i.test(t), (t.match(/.*(failed|cancelled).*/i) || [''])[0]);
        for (let i = 0; i < 20 && (await heard()) < 2; i++) await page.waitForTimeout(250);
        check('then it is the second one’s turn', (await heard()) === 2, `${await heard()}`);
        // deleting the video that is being captioned frees the speech model at once
        await home(); await page.locator('main').getByText('hs', { exact: true }).last().click();
        await page.click('text=Delete project'); await page.click('button:text-is("Delete")');
        await page.evaluate(() => { window.__asrMs = 50; window.__n = window.__heard.length; });
        await page.locator('main').getByText('Project b').last().click();
        await page.click('button:has-text("Redo captions")'); await page.click('button:has-text("Just the clips")');
        let free = false; for (let i = 0; i < 20 && !free; i++) { await page.waitForTimeout(250); free = await page.evaluate(() => window.__heard.length > window.__n); }
        check('deleting a video frees the speech model straight away', free);
    });

    await step('taking turns', async (go) => {
        const { page } = await go([]);
        const m = await page.evaluate(async () => {
            const { takeTurn, quickWaiting } = await import('/src/lib/localAsr.ts');
            const log = []; const no = () => false; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            // two whole videos of 3 pieces and, meanwhile, one quick job
            const whole = async (name) => { let done = null; for (let i = 0; i < 3; i++) { const aside = !!done && quickWaiting(); if (aside) { done(); done = null; } done ??= await takeTurn(no, aside ? 'back' : 'whole'); log.push(name); await wait(20); } done(); };
            const quick = async () => { await wait(30); const done = await takeTurn(no, 'quick'); log.push('q'); done(); };
            await Promise.all([whole('a'), whole('b'), quick()]);
            return log.join('');
        });
        check('whole videos don’t swap the speech model back and forth, a quick job goes in between', m === 'aaqabbb', m);
        const j = await page.evaluate(async () => {
            const { joinPieces } = await import('/src/lib/api.ts');
            const w = (text, mid) => ({ text, start: mid - 0.1, end: mid + 0.1 });
            const run = (one, two) => { const add = joinPieces(); const all = []; add(all, one, { from: 0, to: 600 }, false); add(all, two, { from: 600, to: 1200 }, true); return all.map((x) => x.text).join(' '); };
            return [
                run([w('the', 599.5), w('bank', 599.95), w('is', 600.5)], [w('the', 599.55), w('bank', 600.05), w('is', 600.5)]),
                run([w('the', 599.5), w('bank', 600.05), w('is', 600.5)], [w('the', 599.55), w('bank', 599.95), w('is', 600.5)]),
                run([w('no', 599.6), w('no', 599.9), w('no', 600.15)], [w('no', 599.6), w('no', 599.9), w('no', 600.15)])
            ].join(' | ');
        });
        check('a word on the border of two pieces is there exactly once', j === 'the bank is | the bank is | no no no', j);
        const t = await page.evaluate(async () => {
            const { sentencesOf } = await import('/src/lib/localAsr.ts');
            const words = 'so I took the Lambo and he said no way'.split(' ').map((text, i) => ({ text, start: i, end: i + 0.5 }));
            return sentencesOf({ words, segments: [{ start: 0, end: 4.5, text: 'So I took the label.' }, { start: 5, end: 9.5, text: 'And he said no way!' }] }).map((s) => s.text).join(' | ');
        });
        check('sentences without full stops in the words keep their breaks and your fixes', t === 'so I took the Lambo. | And he said no way!', t);
    });

    await step('pictures and prompts', async (go) => {
        const { page, openProject } = await go([project('b', V, words, [clip('b', 0.5, 10.5)])], { before: (p) => p.route(/blaze_face/, (r) => r.abort()) });
        const r = await page.evaluate(async () => {
            const d = await import('/src/lib/draw.ts');
            const c = document.createElement('canvas'); c.width = 540; c.height = 960;
            const x = c.getContext('2d', { willReadFrequently: true });
            const pic = document.createElement('canvas'); pic.width = 640; pic.height = 360; pic.videoWidth = 640; pic.videoHeight = 360;
            const style = { template: 'none', wordsPerLine: 3, position: 'bottom', aspect: '9:16', layout: 'fit', cropX: 0.5, highlight: '#ff0000', progressBar: true };
            const bar = (at, t, more) => {
                const clip = { id: 'b', title: 't', start: 0, end: 10, hashtags: [], keywords: [], emojis: [], replay: { start: 4, end: 6, speed: 0.5, at }, freeze: { seconds: 2, text: '' } };
                x.clearRect(0, 0, 540, 960);
                d.drawScene(x, pic, t, { clip, style, brand: { watermark: { text: '' } }, groups: [], logo: null, chat: [], ...more });
                const row = x.getImageData(0, 957, 540, 1).data;
                let n = 0; for (let i = 0; i < 540; i++) if (row[i * 4] > 200 && row[i * 4 + 1] < 60) n++;
                return Math.round((n / 540) * 16); // seconds of the 16 s video
            };
            // 10 s clip + 4 s replay + 2 s freeze
            return [bar('end', 9.99), bar('end', 5, { replaying: true }), bar('end', 9.99, { freezing: 0.5 }), bar('moment', 5), bar('moment', 5, { replaying: true }), bar('moment', 9)].join();
        });
        check('the progress bar counts the replay and the ending, like the export', r === '10,12,15,5,8,13', r);
        const f = await page.evaluate(async () => {
            const { fixPrompts } = await import('/src/lib/fixwords.ts');
            const ws = Array.from({ length: 30000 }, (_, i) => ({ text: `w${i}`, start: i, end: i + 1 }));
            const ps = fixPrompts(ws, '');
            return { n: ps.length, one: fixPrompts(ws.slice(0, 10), '').length, all: ps.map((p) => p.match(/<transcript>\n([\s\S]*)\n<\/transcript>/)[1]).join(' ') === ws.map((w) => w.text).join(' ') };
        });
        check('every word of a long stream is checked for mishearings', f.n > 1 && f.one === 1 && f.all, JSON.stringify(f));
        await openProject('Project b', V);
        await page.locator('main .panel.group').first().click(); await page.waitForSelector('.tl-seg');
        await page.getByRole('tab', { name: /layout/i }).click();
        await page.locator('[data-layout="split"]').first().click();
        await page.click('button:text-is("Find the facecam automatically")');
        await page.getByText('Couldn’t look for the facecam').waitFor({ timeout: 15000 });
        check('when the face finder can’t load, it says so', true);
    });

    await step('paid captions', async (go) => {
        execSync('ffmpeg -v error -y -f lavfi -i testsrc=s=160x90:r=2:d=640 -f lavfi -i sine=d=640 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -b:a 32k ten_min.mp4', { cwd: S });
        const sent = [];
        const w = (word, start) => ({ text: word, start, end: start + 0.8 });
        const { page, get, openProject } = await go([project('p', `${S}/ten_min.mp4`, words, [], { duration: 640, transcript: undefined, status: 'transcribing', options: { asr: 'openai', language: 'spanish', picker: 'chat', eyeScan: false } })], {
            before: (p) => p.route('**/api/transcribe', (r) => {
                sent.push(r.request().postDataBuffer().toString('latin1').match(/name="language"\r\n\r\n(\w+)/)?.[1]);
                // the first piece runs from 0, the second from 597: both hear the word said at 599.7
                const words = sent.length === 1 ? [w('hola', 5), w('frontera', 599.7), w('despues', 601.5)] : [w('cortada', 0), w('frontera', 2.7), w('despues', 4.5), w('adios', 30)];
                return r.fulfill({ json: { language: 'spanish', words, segments: sent.length === 1 ? [{ start: 5, end: 5.8, text: '¡Hola!' }, { start: 599.7, end: 602.3, text: 'Frontera, despues.' }] : [{ start: 2.7, end: 5.3, text: 'Frontera, despues.' }, { start: 30, end: 30.8, text: 'Adios.' }] } });
            })
        });
        await openProject('Project p', `${S}/ten_min.mp4`);
        await page.click('button:text-is("Continue")');
        let p; for (let i = 0; i < 40 && !p?.transcript; i++) p = await get('p');
        check('the chosen language is sent along', sent.join() === 'spanish,spanish', sent.join());
        check('a word on the border of two pieces is kept, once', text(p) === 'hola frontera despues adios' && Math.abs(p.transcript.words[1].start - 599.7) < 0.01, text(p));
        check('the sentences of the service are kept', p.transcript.segments.map((s) => s.text).join(' | ') === '¡Hola! | Frontera, despues. | Adios.', p.transcript.segments.map((s) => s.text).join(' | '));
        check('the loudness still covers the whole video', Math.abs(p.transcript.energy.db.length * p.transcript.energy.step - 640) < 2, `${p.transcript.energy.db.length * p.transcript.energy.step}`);
    });
    await step('english menu', async (go) => {
        const sent = [];
        const { page, get, openProject } = await go([project('e', V, words, [], { transcript: undefined, status: 'transcribing', options: { asr: 'openai', language: 'english', picker: 'chat', eyeScan: false } })], {
            before: (p) => p.route('**/api/transcribe', (r) => { sent.push(/name="language"/.test(r.request().postDataBuffer().toString('latin1'))); return r.fulfill({ json: { language: 'spanish', words: [{ text: 'hola', start: 1, end: 2 }], segments: [] } }); })
        });
        await openProject('Project e', V); await page.click('button:text-is("Continue")');
        let p; for (let i = 0; i < 20 && !p?.transcript; i++) p = await get('e');
        check('with the menu left on English, OpenAI works out the language itself', sent.join() === 'false' && text(p) === 'hola', sent.join());
    });
    done();
})().catch((e) => { console.log('CRASH', e.message); process.exit(1); });
