const fs = require('fs'),
  path = require('path'),
  { pathToFileURL } = require('url'),
  { chromium } = require('playwright'),
  assert = require('node:assert/strict');
const src = __dirname + path.sep,
  out =
    (process.env.F_DEMO_OUT || fs.mkdtempSync(path.join(require('os').tmpdir(), 'f-board-'))) + path.sep,
  single = out + 'F-board-demo.html';
const html = fs
  .readFileSync(src + 'index.html', 'utf8')
  .replace(
    /<script src="(\w+\.js)"><\/script>/g,
    (_, name) => '<script>' + fs.readFileSync(src + name, 'utf8') + '</script>',
  );
fs.writeFileSync(single, html);
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.EDGE_PATH || undefined,
    headless: true,
  });
  try {
    console.log(browser.version());
    for (const file of [src + 'index.html', single]) {
      const p = await browser.newPage({
        offline: true,
        colorScheme: 'light',
        viewport: { width: 1440, height: 900 },
      });
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      p.setDefaultTimeout(2500);
      const click = (s) => p.locator(s).first().click(),
        shot = (name) => p.screenshot({ animations: 'disabled', path: out + 'F-' + name + '.png' }),
        size = (width) => p.setViewportSize({ width, height: 900 });
      const fit = async () =>
        assert(
          await p.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              [...document.querySelectorAll('.actions button,.card-head button')].every(
                (e) => e.getBoundingClientRect().right <= innerWidth,
              ),
          ),
        );
      await p.goto(pathToFileURL(path.resolve(file)).href);
      console.log(file, errors);
      assert.equal(await p.locator('.row').count(), 3);
      await shot('desktop');
      await click('#more');
      assert(
        await p.evaluate(() => {
          const n = document.querySelector('#evidence');
          return n.innerText.length > 600 && n.scrollHeight > n.clientHeight;
        }),
      );
      await shot('evidence');
      await click('#more');
      for (const w of [900, 560, 390, 320]) {
        await size(w);
        await fit();
        if (w === 390) await shot('mobile');
        await click('.row');
        await click('.point summary');
        await fit();
        await click('.point summary');
        await click('.row');
      }
      await size(900);
      await click('#theme');
      await p.mouse.move(0, 0);
      await shot('dark');
      await click('#fold');
      await click('.row');
      await click('[data-tab=tracks]');
      assert.equal(await p.locator('.group').count(), 2);
      await click('[data-tab=history]');
      assert.equal(await p.locator('.row').count(), 2);
      await click('[data-tab=current]');
      assert(await p.locator('.detail').first().isVisible());
      await p.keyboard.press('/');
      assert(await p.locator('#query').evaluate((n) => n === document.activeElement));
      for (const s of ['访谈记录', '参与者', '历史事件中的来源', '不存在的搜索词']) {
        await p.fill('#query', s);
        assert.equal(await p.locator('.row').count(), s.startsWith('不存在') ? 0 : 1);
      }
      await click('#clear');
      await click('#fold');
      await click('#add');
      const note = '<b>备注</b>';
      await p.fill('textarea', note);
      await p.locator('[data-choice=reject]').dblclick();
      assert.equal(await p.innerText('.counter'), '1');
      assert(await p.locator('.missing').isVisible());
      await click('#more');
      assert(!(await p.innerText('#evidence')).includes('用户原话'));
      await click('#add');
      await p.fill('textarea', '第二条');
      await click('#undo');
      assert.equal(await p.inputValue('textarea'), note);
      await click('[data-choice=defer]');
      assert.equal(await p.inputValue('textarea'), '第二条');
      await p.reload();
      await click('#records');
      assert.equal(await p.innerText('.record p'), note);
      await click('[data-edit]');
      await click('[data-choice=confirm]');
      await click('#undo');
      assert.match(await p.innerText('.left-count'), /待定/);
      await click('#cancel');
      await click('[data-choice=reject]');
      await p.waitForTimeout(420);
      await click('[data-choice=confirm]');
      assert.match(await p.innerText('#feedback'), /已完成/);
      await click('#review');
      assert.equal(await p.locator('.record').count(), 3);
      await p.keyboard.press('Escape');
      await p.reload();
      await click('#undo');
      await click('#undo');
      assert.equal(await p.innerText('.counter'), '1');
      await p.evaluate(() => localStorage.setItem('unrelated', 'ok'));
      await click('#reset');
      await click('#yes');
      await p.reload();
      assert.equal(await p.innerText('.counter'), '0');
      assert.equal(await p.evaluate(() => localStorage.getItem('unrelated')), 'ok');
      await p.addInitScript(() => {
        Storage.prototype.setItem = () => {
          throw Error('blocked');
        };
      });
      await p.reload();
      await click('[data-choice=reject]');
      assert(await p.isVisible('#warning'));
      assert.deepEqual(errors, []);
      console.log('PASS', file);
      await p.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
