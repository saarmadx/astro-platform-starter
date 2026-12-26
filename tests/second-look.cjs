// Everything that was found in the big code review: work that finishes late, captions and exports at the same
// time, recordings with odd sound or length, deleted projects, cuts, zooms and saved looks.
//   node second-look.cjs <assets> ["parts to run"]
const { say, clip, project, open, check, step: always, done } = require('./seed.cjs');
const { execSync } = require('child_process');
const fs = require('fs');
const S = process.argv[2];
const V = `${S}/hs.mp4`;
const ONLY = new RegExp(process.argv[3] || '.');
const step = (name, job) => (ONLY.test(name) ? always(name, job) : undefined);
const sh = (c) => execSync(c, { cwd: S, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const seg = (id, start, end, more = {}) => ({ id, start, end, ...more });
const words = say([[1, 'one two three'], [6, 'four five six'], [12, 'seven eight'], [21, 'second clip starts here my friend']]);

/** stands in for the speech model, and notes down what the video engines are asked to do */
const fakes = () => {
    window.__args = [];
    window.__heard = [];
    window.__asr = (model) => ({ chunks: [{ text: 'fresh', timestamp: [1, 1.4] }, { text: 'words', timestamp: [1.5, 1.9] }] });
    const Real = window.Worker;
    const post = Real.prototype.postMessage;
    Real.prototype.postMessage = function (m, ...rest) {
        if (m?.type === 'EXEC') {
            const a = m.data.args;
            window.__args.push(a.map(String));
            if (window.__breakCheck && a.includes('null')) { window.__breakCheck--; m = { ...m, data: { ...m.data, args: ['-nonsense'] } }; }
        }
        return post.call(this, m, ...rest);
    };
    window.Worker = function (url, o) {
        if (!String(url).includes('whisper')) return new Real(url, o);
        const w = new EventTarget();
        w.terminate = () => {};
        w.postMessage = (m) => {
            window.__heard.push(m.model);
            const r = window.__asr(m.model, m.audio.length / 16000);
            setTimeout(() => w.dispatchEvent(new MessageEvent('message', { data: r.error ? { type: 'error', id: m.id, message: r.error } : { type: 'result', id: m.id, chunks: r.chunks } })), window.__asrMs ?? 50);
        };
        return w;
    };
    window.Worker.prototype = Real.prototype;
};

(async () => {
    // a recording that doesn't say how long it is, and one whose sound stops long before the picture
    sh('ffmpeg -v error -y -f lavfi -i testsrc=s=320x180:r=15:d=7 -f lavfi -i sine=d=7 -c:v libvpx -b:v 300k -c:a libvorbis -f webm -live 1 - > nolength.webm');
    sh('ffmpeg -v error -y -f lavfi -i testsrc=s=160x90:r=5:d=260 -f lavfi -i sine=d=100 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac short_sound.mp4');
    // the movement crosses the picture fast, so it has clearly moved in several looks in a row
    sh(`ffmpeg -v error -y -f lavfi -i color=c=gray:s=640x360:r=30:d=9 -f lavfi -i "nullsrc=s=120x200:r=30:d=9,geq=lum='random(1)*255':cb=128:cr=128" -filter_complex "[0][1]overlay=x='min(510,max(20,20+(t-3)*500))':y=80" -c:v libx264 -preset ultrafast -pix_fmt yuv420p moves.mp4`);
    const ev = { start: 0, end: 0, strength: 1 };
    const ps = [
        project('late', V, words, [clip('a', 0.5, 16), clip('b', 20, 26, { title: 'Other one' })]),
        project('cut', V, words, [clip('c', 0.5, 16, { segs: [seg('1', 0.5, 1.33), seg('2', 1.7, 16)] })]),
        project('stop', V, words, [clip('d', 0.5, 16)], { status: 'clipping', options: { faceZoom: true, speedBoost: true } }),
        project('fresh', V, words, [clip('e', 0.5, 16)], { options: { captionsOnly: false } })
    ];
    const { browser, page, errs, get, openProject } = await open(ps, { before: (p) => p.addInitScript(fakes) });
    const ask = (fn, arg) => page.evaluate(fn, arg);
    const openClip = async (name, title) => { await openProject(name, V); await page.locator('main .panel.group', { hasText: title }).first().click(); await page.waitForSelector('.tl-seg'); };
    const home = async () => { await page.reload(); await page.waitForSelector('text=Turn one long video'); };

    for (const [id, f] of [['f1', 'short_sound.mp4'], ['f2', 'hs.mp4'], ['f3', 'moves.mp4']]) {
        await page.evaluate((id) => { const i = document.createElement('input'); i.type = 'file'; i.id = id; document.body.append(i); }, id);
        await page.setInputFiles(`#${id}`, `${S}/${f}`);
    }

    await step('silences', async () => {
        const r = await ask(async ({ words, ev }) => {
            const p = await import('/src/lib/presets.ts');
            const fx = { hookTitle: false, freeze: null, sfx: false, shakes: false, replay: false, zoomLaughs: false, silences: true };
            const c = (more) => ({ id: 'x', title: 't', start: 0.5, end: 11, hashtags: [], keywords: [], emojis: [], ...more });
            const laugh = [{ ...ev, start: 7.5, end: 10, type: 'reaction' }];
            const has = (n, t) => n.segs?.length ? n.segs.some((s) => t >= s.start && t < s.end) : true;
            const a = p.applyFx(c({}), fx, laugh, words.filter((w) => w.start < 7.2));
            const none = p.applyFx(c({}), fx, [], []);
            const awk = p.applyFx(c({ category: 'Awkward' }), fx, [], words);
            const split = p.currentFx(c({ segs: [{ id: '1', start: 0.5, end: 5 }, { id: '2', start: 5, end: 11 }] }));
            return { laugh: has(a, 8.5), pause: has(a, 4), none: has(none, 9), awk: has(awk, 4), split: split.silences, after: p.currentFx(a).silences };
        }, { words, ev });
        check('Remove silences keeps a laugh and still cuts the real pause', r.laugh && !r.pause, JSON.stringify(r));
        check('a clip without words, and an awkward clip, stay whole', r.none && r.awk);
        check('a clip that was only split doesn’t switch on Remove silences for others', r.split === false && r.after === true);
    });

    await step('captions and pauses', async () => {
        const r = await ask(async () => {
            const c = await import('/src/lib/captions.ts');
            const w = [[1, 1.3, 'wait'], [6, 6.3, 'what'], [6.4, 6.7, 'was'], [6.8, 7.1, 'that']].map(([start, end, text]) => ({ start, end, text }));
            const st = { template: 'punch', wordsPerLine: 4, highlight: '#fff' };
            const cl = { id: 'x', start: 0, end: 10, keywords: [], segs: [{ id: '1', start: 0, end: 2 }, { id: '2', start: 5.5, end: 10 }] };
            const g = (out) => c.groupWords(c.displayWords(w, cl, st, undefined, out), 4);
            return { shown: g(false).map((x) => x.map((y) => y.text).join(' ')), made: g(true).map((x) => x.map((y) => y.text).join(' ')), off: c.groupTimes(g(false))[0].end };
        });
        check('a caption ends at a long pause', r.shown.join('|') === 'wait|what was that' && r.off < 2.1, JSON.stringify(r));
        check('and the export breaks captions in the same places', r.shown.join('|') === r.made.join('|'));
    });

    await step('new captions and your fixes', async () => {
        const r = await ask(async () => {
            const { mergeRecaption } = await import('/src/lib/recaption.ts');
            const mk = (list) => ({ language: 'en', segments: [], words: list.map(([start, text]) => ({ start, end: start + 0.4, text })) });
            const before = mk([[1, 'the'], [1.5, 'penut'], [2, 'runs'], [3, 'awey']]);
            const now = { ...before, words: before.words.map((w) => (w.text === 'penut' ? { ...w, text: 'Peanut' } : w)) };
            const fresh = mk([[1.02, 'The'], [1.52, 'bean'], [2.02, 'runs'], [3.02, 'away']]);
            const t = (x) => x.words.map((w) => w.text).join(' ');
            const moved = { ...now, words: now.words.map((w) => ({ ...w, start: w.start + 0.5, end: w.end + 0.5 })) };
            const m = mergeRecaption(before, moved, fresh, 0.5);
            return { same: mergeRecaption(before, before, fresh) === fresh, fixed: t(mergeRecaption(before, now, fresh)), moved: t(m), at: m.words[0].start };
        });
        check('a word fixed meanwhile survives new captions', r.fixed === 'The Peanut runs away' && r.same, JSON.stringify(r));
        check('and so does moving all captions', r.moved === 'The Peanut runs away' && Math.abs(r.at - 1.52) < 0.01);
    });

    await step('sound', async () => {
        await page.route('**/api/transcribe', async (r) => { await new Promise((x) => setTimeout(x, 200)); return r.fulfill({ json: { language: 'en', words: [{ text: 'hi', start: 1, end: 1.3 }], segments: [{ text: 'hi', start: 1, end: 1.3 }] } }); });
        let sent = 0;
        page.on('request', (q) => q.url().includes('/api/transcribe') && sent++);
        const free = await ask(async () => { const a = await import('/src/lib/api.ts'); const t = await a.transcribeVideo(document.querySelector('#f1').files[0], 260, '', () => {}).catch((e) => e.message); return t.words ? { n: t.words.length, energy: !!t.energy } : t; });
        check('sound that stops before the picture: free captions still work', free.n >= 2 && free.energy, JSON.stringify(free));
        const part = await ask(async () => { const a = await import('/src/lib/api.ts'); const t = await a.recaptionRanges(document.querySelector('#f1').files[0], { language: 'en', words: [], segments: [] }, [{ start: 10, end: 30 }, { start: 200, end: 220 }], 'english', () => {}).catch((e) => e.message); return t.words?.length ?? t; });
        check('and so does redoing the clips', part === 2, String(part));
        const paid = await ask(async () => { const a = await import('/src/lib/api.ts'); const t = await a.transcribeVideo(document.querySelector('#f2').files[0], 1300, '', () => {}, { asr: 'openai', language: 'english', quality: 'fast' }).catch((e) => e.message); return t.words?.length ?? t; });
        check('and the paid captions, without paying for empty parts', paid === 1 && sent === 1, `${paid} words, ${sent} sent`);
        sent = 0;
        const stopped = await ask(async () => { const a = await import('/src/lib/api.ts'); let n = 0; return a.transcribeVideo(document.querySelector('#f2').files[0], 40, '', (l) => { if (/part 1/.test(l)) n++; }, { asr: 'openai', language: 'english', quality: 'fast' }, undefined, undefined, () => true).then(() => 'went on', (e) => e.message); });
        check('deleting a project stops paid captions', stopped === 'cancelled' && sent === 0, `${stopped}, ${sent} sent`);
        const best = await ask(async () => {
            const a = await import('/src/lib/api.ts'); const was = window.__asr; window.__heard = [];
            window.__asr = (m) => (window.__heard.length === 1 ? { error: 'needs-f16' } : was(m));
            const t = await a.recaptionRanges(document.querySelector('#f2').files[0], { language: 'en', words: [], segments: [] }, [{ start: 0, end: 10 }], 'english', () => {}, undefined, 'best').catch((e) => e.message);
            window.__asr = was; return { n: t.words?.length ?? t, models: window.__heard };
        });
        const redo = await ask(async () => { const a = await import('/src/lib/api.ts'); window.__heard = []; const e = await a.recaptionRanges(document.querySelector('#f2').files[0], { language: 'en', words: [], segments: [] }, [{ start: 0, end: 10 }], 'english', () => {}, () => true).then(() => 'went on', (x) => x.message); return `${e}, ${window.__heard.length} heard`; });
        check('and stops redoing its captions', redo === 'cancelled, 0 heard', redo);
        check('Best that can’t run becomes Accurate when redoing clips', best.n === 2 && best.models.length === 2 && best.models[0] !== best.models[1], JSON.stringify(best));
    });

    const render = `async (id, clip, more = {}) => { const v = await import('/src/lib/video.ts'); return v.renderClip({ file: document.querySelector(id).files[0], clip: { id: 'x', title: 't', hashtags: [], keywords: [], emojis: [], ...clip }, words: [], style: { template: 'none', wordsPerLine: 3, position: 'bottom', aspect: '9:16', layout: 'fit', cropX: 0.5, highlight: '#ffffff', ...more }, brand: {}, quality: 720, videoWidth: 640, videoHeight: 360, onProgress: () => {} }); }`;
    const hasSound = `async (b) => { try { const c = new OfflineAudioContext(1, 16000, 16000); return (await c.decodeAudioData(await b.arrayBuffer())).length > 0; } catch { return false; } }`;

    await step('exports', async () => {
        const both = await ask(`(async () => { const render = ${render}; const v = await import('/src/lib/video.ts'); const f = document.querySelector('#f1').files[0]; const errs = [];
            const seen = []; const [b, chunks] = await Promise.all([render('#f2', { start: 1, end: 13 }).catch((e) => (errs.push('export: ' + e.message), null)), v.extractAudioChunks(f, 100, (r) => seen.push(r), 20, 3, true).catch((e) => (errs.push('sound: ' + e.message), []))]);
            return { size: b?.size ?? 0, chunks: chunks.length, errs, down: seen.some((x, i) => i && x < seen[i - 1] - 0.3) }; })()`);
        check('captioning one video while another exports: both work', both.size > 50000 && both.chunks === 5 && !both.errs.length && !both.down, JSON.stringify(both));
        const sound = await ask(`(async () => { const render = ${render}, hasSound = ${hasSound}; const was = document.querySelector('#f2').files[0]; const dt = new DataTransfer(); dt.items.add(new File([was], 'copy.mp4')); document.querySelector('#f2').files = dt.files; window.__breakCheck = 1; const b = await render('#f2', { start: 1, end: 4 }); return hasSound(b); })()`);
        check('a sound check that crashes doesn’t make a silent export', sound === true);
        const z = await ask(`(async () => { const render = ${render}; window.__args = [];
            await render('#f2', { start: 0, end: 8, segs: [{ id: '1', start: 0, end: 2 }, { id: '2', start: 2.5, end: 8 }], transition: { kind: 'zoom', sound: null }, zooms: [{ start: 1, end: 5, scale: 1.5 }] });
            const g = window.__args.map((a) => a.find((x) => x.includes('zoompan'))).find((x) => x && x.includes('1.200')); return /z='if\\(between[^']*/.exec(g ?? '')?.[0]; })()`);
        // the outermost "if" decides, so it has to be the punch
        check('a punch zoom wins over a longer zoom in the export', /^z='if\(between\([^)]*\),1\.200,/.test(z ?? ''), (z ?? 'none').slice(0, 90));
        const aim = await ask(`(async () => { const render = ${render}; window.__args = [];
            await render('#f2', { start: 0, end: 7, track: Array.from({ length: 29 }, (_, i) => ({ t: i / 4, x: Math.min(0.7, Math.max(0.3, 0.3 + (i / 4 - 3) * 0.4)), y: 0.5, s: 0.1 })), trackFor: [[0, 7]], trackKind: 'face', zooms: [{ start: 1, end: 2, scale: 1.5, fx: 0.3, fy: 0.5, face: true }, { start: 5, end: 6, scale: 1.5, fx: 0.7, fy: 0.5, face: true }] }, { layout: 'auto' });
            const gs = window.__args.map((a) => a.find((x) => x.includes('zoompan'))).filter(Boolean).join(' '); return [...gs.matchAll(/,(\\d\\.\\d{4})\\*iw-iw/g)].map((m) => +m[1]); })()`);
        check('every face zoom aims at the face where the camera is then', aim.length >= 2 && aim.every((x) => Math.abs(x - 0.5) < 0.12), JSON.stringify(aim));
    });

    await step('follow the action', async () => {
        const t = await ask(async () => { const a = await import('/src/lib/action.ts'), f = await import('/src/lib/faces.ts'); const v = await f.openVideo(URL.createObjectURL(document.querySelector('#f3').files[0])); const r = await a.analyseAction(v, { start: 0, end: 8.5 }, { layout: 'manual' }); f.closeVideo(v); return r; });
        check('two quick moves in a row never go back in time', t.length >= 6 && t.every((p, i) => !i || p.t >= t[i - 1].t), t.map((p) => `${p.t.toFixed(1)}:${p.x.toFixed(2)}`).join(' '));
    });

    await step('a search that ends after you left', async () => {
        await home(); await openClip('Project late', 'Clip a');
        await page.click('.ed-tab:has-text("Layout")'); await page.waitForTimeout(200);
        await page.locator('.ed-layout[data-layout="manual"]').click(); await page.waitForTimeout(200);
        await page.locator('[data-follow-action] input[type=checkbox]').click();
        await page.click('[aria-label="Back to all clips"]');
        await page.fill('[aria-label="Project name"]', 'My new name');
        let p; for (let i = 0; i < 25 && !p?.clips[0].actionTrack; i++) p = await get('late');
        check('it is saved without undoing your changes', p.name === 'My new name' && p.clips[0].actionTrack?.length > 0, `${p.name}, ${p.clips[0].actionTrack?.length} points`);
        await page.locator('main .panel.group', { hasText: 'Clip a' }).first().click(); await page.waitForSelector('.tl-seg'); await page.click('.ed-tab:has-text("Layout")');
        await page.click('button:has-text("Find the action again")'); await page.click('[aria-label="Back to all clips"]');
        await page.click('text=Delete project'); await page.click('button:text-is("Delete")'); await page.waitForTimeout(6000);
        check('a deleted project doesn’t come back', !(await get('late')) && (await page.locator('main').getByText('My new name').count()) === 0);
        const r = await ask(async () => { const m = await import('/src/lib/useFollow.ts'); const auto = [{ t: 0, x: 0.1 }], hand = [{ t: 0, x: 0.9 }], found = { track: [{ t: 0, x: 0.5 }], trackKind: 'face' }; return [m.withFound({ track: hand, trackKind: 'hand' }, found, auto).track[0].x, m.withFound({ track: auto }, found, auto).track[0].x]; });
        check('a face you clicked is not replaced by a search that was still going', r[0] === 0.9 && r[1] === 0.5, r.join(' '));
    });

    await step('caption across a cut', async () => {
        await home(); await openClip('Project cut', 'Clip c');
        await page.locator('.tl-cap').first().click(); await page.waitForSelector('.tl-capedit input');
        const shown = await page.inputValue('.tl-capedit input');
        await page.fill('.tl-capedit input', shown.replace('three', 'THREE')); await page.keyboard.press('Enter');
        const p = await get('cut'); const w = p.transcript.words; const s = p.clips[0].segs;
        const seen = w.filter((x) => s.some((q) => (x.start + x.end) / 2 >= q.start && (x.start + x.end) / 2 < q.end)).map((x) => x.text);
        check('fixing a word keeps every word in the picture', shown === 'one three' && seen.slice(0, 2).join(' ') === 'one THREE', `${shown} -> ${seen.slice(0, 3).join(' ')}`);
        check('and the word hidden in the cut is still there', w.slice(0, 3).map((x) => x.text).join(' ') === 'one two THREE', w.slice(0, 3).map((x) => x.text).join(' '));
    });

    await step('thumbnail and looks', async () => {
        await home(); await ask(() => { localStorage.setItem('clipsmith.presets', JSON.stringify([{ name: 'old look', style: { layout: 'split', faceAim: { x: 0.1, y: 0.1 }, cropX: 0.1 }, fx: {} }])); });
        const look = await ask(async () => (await import('/src/lib/presets.ts')).loadPresets()[0].style);
        check('a saved look leaves out the face that was clicked in one video', look.layout === 'split' && !look.faceAim && look.cropX === undefined, JSON.stringify(look));
        const two = project('thumbs', V, words, [clip('f', 0.5, 16), clip('g', 20, 26, { title: 'Other one', score: 60 })]);
        await ask((p) => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const t = o.result.transaction('projects', 'readwrite'); t.objectStore('projects').put(p); t.oncomplete = () => { o.result.close(); res(); }; }; }), two);
        await home(); await openClip('Project thumbs', 'Clip f'); await page.click('.ed-tab:has-text("Thumbnail")'); await page.waitForTimeout(300);
        await page.click('[aria-label="Next clip"]'); await page.waitForTimeout(400);
        const texts = await page.locator('.ed-panel input.input').evaluateAll((l) => l.map((x) => x.value));
        check('the thumbnail text belongs to the clip', texts.includes('OTHER ONE'), texts.join('|'));
    });

    await step('continue after a stop', async () => {
        await home(); await openProject('Project stop', V); await ask(() => { window.__heard = []; });
        await page.click('button:text-is("Continue")');
        let p; for (let i = 0; i < 60; i++) { p = await get('stop'); if (p.status === 'ready' && p.clips[0].zooms?.some((z) => z.face)) break; }
        check('the final captions and face zooms are still made', (await ask(() => window.__heard.length)) > 0 && p.clips[0].zooms?.some((z) => z.face), `${p.status}, ${p.clips[0].zooms?.length ?? 0} zooms`);
    });

    await step('captions being redone while you fix one', async () => {
        await home(); await openClip('Project fresh', 'Clip e'); await page.click('[aria-label="Back to all clips"]'); await ask(() => { window.__asrMs = 5000; });
        await page.click('button:has-text("Redo captions")'); await page.click('button:has-text("Just the clips")');
        await page.locator('main .panel.group').first().click(); await page.waitForSelector('.tl-seg');
        await page.locator('.tl-cap').nth(1).click(); await page.waitForSelector('.tl-capedit input'); await page.fill('.tl-capedit input', 'FOUR FIVE'); await page.keyboard.press('Enter');
        let w; for (let i = 0; i < 25 && !/fresh/.test(w ?? ''); i++) w = (await get('fresh')).transcript.words.map((x) => x.text).join(' ');
        check('your fix stays and the rest is new', /fresh words/.test(w) && /FOUR FIVE/.test(w) && !/one two/.test(w), w);
    });

    await step('odd length and deleting', async () => {
        await home(); await ask(() => { window.__asrMs = 100; });
        await page.setInputFiles('main input[type=file][multiple]', `${S}/nolength.webm`); await page.waitForSelector('text=click to change');
        const go = page.locator('main button.btn-accent').first(); await go.click();
        await page.waitForSelector('[aria-label="Project name"]', { timeout: 60000 }).catch(() => {});
        const all = () => ask(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const r = o.result.transaction('projects').objectStore('projects').getAll(); r.onsuccess = () => { o.result.close(); res(r.result.map((p) => ({ id: p.id, name: p.name, duration: p.duration, words: p.transcript?.words.length ?? 0 }))); }; }; }));
        let n; for (let i = 0; i < 20 && !n?.words; i++) { await page.waitForTimeout(1000); n = (await all()).find((p) => p.name === 'nolength'); }
        check('a recording without a length gets its real length and captions', n && Math.abs(n.duration - 7) < 0.3 && n.words > 0, JSON.stringify(n));
        await home(); await ask(() => { window.__asrMs = 4000; });
        fs.copyFileSync(V, `${S}/first.mp4`); fs.copyFileSync(V, `${S}/second.mp4`);
        await page.setInputFiles('main input[type=file][multiple]', [`${S}/first.mp4`, `${S}/second.mp4`]); await page.waitForTimeout(800);
        await page.locator('main button.btn-accent').first().click(); await page.waitForTimeout(1500);
        const two = (await all()).filter((p) => ['first', 'second'].includes(p.name));
        for (const name of ['second', 'first']) {
            await page.click('[aria-label="Home"], a:has-text("Home"), button:has-text("Projects"), header button').catch(() => {});
            await page.locator('main').getByText(name, { exact: true }).last().click(); await page.waitForSelector('[aria-label="Project name"]');
            await page.click('text=Delete project'); await page.click('button:text-is("Delete")'); await page.waitForTimeout(500);
        }
        check('deleting projects that work clears “working” at the top', two.length === 2 && (await page.getByText(/videos? working/).count()) === 0, `${two.length} made`);
        await page.waitForTimeout(8000);
        const last = await ask((id) => localStorage.getItem('clipsmith.lastStep.' + id), two.find((p) => p.name === 'second')?.id);
        check('a deleted video in the line is not captioned after all', /Waiting in line/.test(last ?? '') && (await page.getByText(/videos? working/).count()) === 0, last);
    });

    check('no errors on the page', !errs.length, errs.slice(0, 2).join(' | '));
    await browser.close();
    done();
})().catch((e) => { console.log('CRASH', e.message); process.exit(1); });
