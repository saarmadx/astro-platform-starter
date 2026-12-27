// The project page, the post planner, the brand kit and compilations, used the way a person would.
const { say, clip, project, open, check, step, done } = require('./seed.cjs');
const { execSync } = require('child_process');
const fs = require('fs');
const S = process.argv[2];
const V = `${S}/hs.mp4`, SILENT = `${S}/weak/silent.mp4`;
const words = say([[1, 'so I was driving to the bank'], [5, 'NO WAY what the hell bro!'], [12, 'oh my god look at this!'], [21, 'second clip starts here my friend'], [30, 'wait what no no no stop!']]);
const probe = (f) => execSync(`ffprobe -v error -show_entries stream=codec_type,duration -of csv=p=0 "${f}"`).toString().trim().split('\n').map((l) => l.split(','));
(async () => {
  // three hours of talking (never the same sentence: endless repeats are cleaned up), so the Claude prompt comes in several parts
  const long = say(Array.from({ length: 5400 }, (_, i) => [i * 2, `we talk about game${i}`]));
  const old = [clip('old', 5, 15, { title: 'My edited clip' })];
  const { browser, page, errs, get, openProject } = await open([
    project('p1', V, words, [clip('a', 1, 9, { title: 'My edited title' }), clip('b', 20, 25)], { chat: { name: 'good.json', spikes: [], messages: [{ t: 1, text: 'hi' }] } }),
    project('p2', V, long, old, { name: 'Long one', duration: 10800, status: 'awaiting-paste', options: { picker: 'chat' } }),
    project('p3', SILENT, say([[1, 'quiet']]), [clip('s1', 0, 3), clip('s2', 3, 6)], { name: 'Silent one', duration: 8 })
  ]);
  const home = () => page.click('text=All projects');

  await step('chat file', async () => {
    await openProject('Project p1', V);
    fs.writeFileSync(`${S}/wrong.txt`, 'shopping list\nmilk\n'); fs.writeFileSync(`${S}/right.txt`, Array.from({ length: 30 }, (_, i) => `0:${String(i).padStart(2, '0')} bob: lol`).join('\n'));
    const add = (f) => page.setInputFiles('label:has-text("Chat added") input[type=file]', f);
    await add(`${S}/wrong.txt`);
    let p = await get('p1');
    check('a wrong chat file does not replace the good chat', p.chat.name === 'good.json' && /No chat messages with times/.test(await page.locator('main').innerText()));
    await add(`${S}/right.txt`); p = await get('p1');
    check('the right file is added after that', p.chat.name === 'right.txt' && p.chat.messages.length === 30, p.chat.name);
  });
  await step('find new clips', async () => {
    await page.click('button:has-text("Find new clips")');
    await page.waitForSelector('[data-previous-clips]', { timeout: 90000 });
    let p = await get('p1');
    check('new clips are found, the edited ones are kept', p.clips.length > 0 && !p.clips.some((c) => c.title === 'My edited title') && p.previousClips.some((c) => c.title === 'My edited title'));
    for (let i = 0; i < 60 && (await get('p1')).status !== 'ready'; i++);
    await page.click('text=Switch back to them'); p = await get('p1');
    check('one click brings the edited clips back', p.clips[0].title === 'My edited title' && p.previousClips.length > 0 && p.status === 'ready');
    await home();
  });
  await step('answers in parts', async () => {
    await openProject('Long one');
    const boxes = page.locator('textarea[aria-label^="Claude\'s answer"]'); const n = await boxes.count();
    await boxes.nth(0).fill('Here you go [best first]: [{"title":"One","start":"1:00","end":"1:20","score":"90"}] Enjoy [lol]');
    await boxes.nth(1).fill('Sorry, something went wrong {');
    await page.locator('button', { hasText: /^Create/ }).click(); await page.waitForTimeout(400);
    check('a bad answer names the part it is in', n > 1 && /Part 2: /.test(await page.locator('main').innerText()), `${n} parts`);
    await boxes.nth(1).fill('[{"title":"Two","start":"125:30","end":"126:00","score":95},{"title":"Three","st');
    await page.locator('button', { hasText: /^Create/ }).click();
    const p = await get('p2');
    check('good answers from several parts become clips', p.status === 'ready' && p.clips.map((c) => c.title).join() === 'Two,One', p.clips.map((c) => `${c.title} ${c.start}`).join());
    check('the clips from before are still kept', p.previousClips?.[0]?.title === 'My edited clip');
    await home();
  });
  await step('compilation', async () => {
    await openProject('Silent one', SILENT);
    await page.click('button:has-text("Compilation")'); await page.click('.fixed button:has-text("720p")');
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 200000 }), page.click('button:has-text("Make video from 2 clips")')]);
    await d.saveAs(`${S}/comp.mp4`); const st = probe(`${S}/comp.mp4`);
    // 2 title cards of 1.5 s and 2 clips of 3 s
    check('a compilation has picture and sound of the same length', st.length === 2 && st.every(([, t]) => Math.abs(t - 9) < 0.3), st.join(' | '));
  });
  await step('watch all', async () => {
    await page.click('button:has-text("Watch all")'); await page.waitForTimeout(1200);
    check('“Watch all” plays', await page.evaluate(() => { const v = document.querySelector('.fixed video'); return v.currentTime > 0.2 && !v.paused; }));
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    await home();
  });
  await step('planner', async () => {
    await page.click('button:has-text("Post planner")'); await page.click('text=Auto-fill week');
    const plan = () => page.evaluate(() => JSON.parse(localStorage.getItem('clipsmith.plan')));
    const all = (await plan()).items.length; const cards = () => page.locator('[data-slot] button[draggable]').count();
    check('auto-fill plans every clip', all >= 6 && (await cards()) === all, `${await cards()} of ${all} shown`);
    // hours that are switched off: the clips planned there stay visible
    for (const h of (await plan()).hours.slice(1)) await page.locator('.panel button', { hasText: new RegExp(`^${await page.evaluate((h) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' }), h)}$`) }).last().click();
    check('planned clips stay visible when posting times change', (await cards()) === all, `${await cards()} of ${all}`);
    await page.locator('[data-slot] button[draggable]').last().click();
    const v = await page.inputValue('input[type="datetime-local"]'); await page.fill('input[type="datetime-local"]', v.slice(0, 11) + '15:35'); await page.click('.fixed button:text-is("Done")');
    check('a clip planned at 15:35 stays visible', (await cards()) === all && /3:35|15:35/.test(await page.locator('.grid-cols-7').innerText()));
    await page.locator('[data-slot]').last().evaluate((el) => { const dt = new DataTransfer(); dt.setData('text/plain', 'https://example.com'); el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true })); });
    check('dropping something else on the calendar does nothing', (await plan()).items.length === all);
    await page.locator('[data-slot] button[draggable]').first().click(); await page.click('text=Posted (it’s live)'); await page.fill('.fixed input[type=number]', '1234'); await page.click('.fixed button:text-is("Done")');
    await page.click('[role=tab]:has-text("Best times")'); check('views show up in “Best times”', /1[,.\s]?234 avg/.test(await page.locator('main').innerText()));
    await page.click('[role=tab]:has-text("Guides")'); check('the guides open', /YouTube Studio/.test(await page.locator('main').innerText()));
  });
  await step('brand kit', async () => {
    await page.click('button:has-text("Brand kit")'); await page.fill('[aria-label="Watermark text"]', '@Peanut');
    execSync(`ffmpeg -loglevel error -y -f lavfi -i color=c=0x00ff00:s=1600x900 -frames:v 1 "${S}/biglogo.jpg"`);
    await page.setInputFiles('label:has-text("Upload logo") input', `${S}/biglogo.jpg`); await page.waitForSelector('text=Replace logo');
    await page.reload(); await page.waitForSelector('text=Turn one long video'); await page.click('button:has-text("Brand kit")');
    check('name and logo are remembered', (await page.inputValue('[aria-label="Watermark text"]')) === '@Peanut' && (await page.locator('img[alt="Your logo"]').count()) === 1);
  });
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
  await browser.close();

  // the week the clocks go back (25 October 2026 in London): seven different days, same hours
  await step('clock change', async () => {
    const t = await open([], { context: { timezoneId: 'Europe/London' }, before: (p) => p.clock.setFixedTime(new Date('2026-10-22T10:00:00Z')) });
    await t.page.click('button:has-text("Post planner")');
    const slots = await t.page.$$eval('[data-slot]', (l) => l.map((e) => { const d = new Date(+e.dataset.slot); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}`; }));
    check('the planner is right in the week the clocks change', slots.length === 21 && new Set(slots).size === 21, slots.filter((x) => x.endsWith(' 12')).join(', '));
    await t.browser.close();
  });
  done();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
