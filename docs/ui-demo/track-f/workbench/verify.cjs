const { chromium } = require('playwright'),
  path = require('path'),
  { pathToFileURL } = require('url'),
  assert = require('node:assert/strict');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.EDGE_PATH || undefined });
  try {
    for (const file of ['../F-board.html', '../F-workbench.html', 'index.html']) {
      const p = await b.newPage({
        offline: true,
        colorScheme: 'light',
        viewport: { width: 1360, height: 850 },
      });
      p.setDefaultTimeout(2500);
      const errors = [];
      p.on('pageerror', (e) => {
        errors.push(e.message);
        console.error(e);
      });
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      await p.goto(pathToFileURL(path.resolve(__dirname, file)).href);
      if (file.includes('board')) {
        await p.click('[data-choice=defer]');
        await p.click('#undo');
        assert.equal(await p.innerText('.counter'), '0');
        assert.deepEqual(errors, []);
        await p.close();
        continue;
      }
      const a = (k) =>
        p
          .locator('[data-a="' + k + '"]:visible')
          .first()
          .click();
      const shot = async (n) => {
        if (process.env.F_DEMO_OUT)
          await p.screenshot({ path: path.join(process.env.F_DEMO_OUT, 'W-' + n + '.png') });
      };
      const fit = async () =>
        assert(
          await p.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth,
          ),
          file + ' overflow',
        );
      await shot('start');
      await a('node:1');
      await a('doc:3');
      assert.match(await p.innerText('.hero'), /窄屏阅读/);
      await a('graph');
      assert.equal(await p.getAttribute('[data-a="node:1"]', 'aria-pressed'), 'true');
      await a('return');
      await shot('library');
      await fit();
      await a('menu');
      assert(await p.locator('body.compact').count());
      await a('menu');
      await p.fill('#filter', '写作');
      await a('doc:1');
      await a('focus');
      assert(!(await p.isVisible('.list')));
      await p.keyboard.press('Escape');
      await a('graph');
      await a('plus');
      await a('fit');
      await p.selectOption('#scope', 'local');
      assert.equal(await p.locator('.canvas button').count(), 6);
      await a('node:2');
      await a('focus');
      await shot('graph');
      await p.keyboard.press('Escape');
      await a('return');
      assert.equal(await p.inputValue('#filter'), '写作');
      assert.match(await p.innerText('.hero'), /写作/);
      await a('packs');
      await a('toggle:team');
      await a('toggle:skills');
      await shot('packs');
      assert.equal(await p.locator('nav [data-a=skills]').count(), 0);
      await a('team');
      await p.keyboard.press('/');
      await p.fill('#find', '技能');
      await p.keyboard.press('Enter');
      await a('defaults');
      for (const key of [
        'home',
        'handoff',
        'calendar',
        'skills',
        'recall',
        'stats',
        'storage',
        'advanced',
      ]) {
        await a(key);
        await fit();
        assert((await p.innerText('.body')).length > 20);
        if (key === 'handoff') {
          await a('preview');
          await a('resume');
        } else if (key !== 'home') {
          const control = p.locator('.body button:visible,.body input:visible').first();
          await control.click();
        }
      }
      await a('library');
      await p.selectOption('#view', '全文检索');
      await p.fill('#filter', '最小示例');
      assert.equal(await p.locator('.items button').count(), 1);
      await a('append');
      await p.fill('#title', '<i>新建</i>');
      await p.fill('#text', '<img onerror=alert(1)>');
      await a('save');
      assert.equal(await p.locator('.article img,.article i').count(), 0);
      await p.reload();
      for (const width of [1024, 900, 560, 390, 320]) {
        await p.setViewportSize({ width, height: 820 });
        await fit();
        if (width === 390) {
          await shot('mobile');
          await a('return');
          await a('doc:0');
          await shot('reading');
          await a('back');
          await a('menu');
          await a('calendar');
          await fit();
          await a('menu');
          await a('library');
        }
      }
      await a('theme');
      await p.setViewportSize({ width: 1260, height: 830 });
      await shot('dark');
      assert.deepEqual(errors, []);
      console.log('PASS', file);
      await p.close();
    }
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
