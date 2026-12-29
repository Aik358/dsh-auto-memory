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
      const search = async term => {
        await p.keyboard.press('/');
        await p.fill('#find', term);
      };
      const undo = () => p.locator('.msg').getByRole('button', {name:'撤销'}).click();
      for (const [term,key] of [['记忆库','library'],['备份','storage'],['唤起回顾','recall'],['导航排序','orderNav']]) {
        await search(term);
        assert.equal(await p.locator('.results button').first().getAttribute('data-a'),key);
        await p.keyboard.press('Escape');
      }
      await a('customize');
      await a('show:calendar');
      await a('close');
      await a('customize');
      await a('show:graph');
      await a('close');
      await undo();
      assert(!(await p.isVisible('#agenda')));
      assert(await p.isVisible('#overviewGraph'));
      await p.reload();
      await a('packs');
      await a('toggle:team');
      await a('apply');
      await a('menu');
      await a('orderNav');
      const teamSwitch = p.getByRole('switch', {name:'在导航显示团队协作'});
      await teamSwitch.click();
      await a('saveNav');
      await p.keyboard.press('Escape');
      await a('packs');
      await a('toggle:team');
      await a('apply');
      await undo();
      await a('menu');
      assert(await p.isVisible('nav [data-a=team]'));
      await a('orderNav');
      assert.equal(await teamSwitch.getAttribute('aria-checked'), 'true');
      await p.reload();
      await search('团队');
      await shot('discover');
      await p.keyboard.press('Enter');
      assert(await p.isVisible('.located [data-a="toggle:team"]'));
      await a('toggle:team');
      assert.match(await p.innerText('.located'), /保存后启用/);
      await a('apply');
      await shot('feedback');
      await p.locator('.msg').getByText('打开团队协作').click();
      assert.equal(await p.innerText('h1'),'团队协作');
      assert(await p.isVisible('.msg button'), 'Undo missing after opening newly enabled feature');
      await a('find');
      await p.keyboard.press('Escape');
      await undo();
      assert.equal(await p.innerText('h1'),'工作总览');
      assert(!(await p.isVisible('[data-a=team]')));
      await a('packs');
      await a('toggle:team');
      await a('apply');
      await a('home');
      await a('packs');
      await a('toggle:team');
      await a('apply');
      await undo();
      assert(await p.isVisible('[data-a=team]'));
      await a('customize');
      await a('show:calendar');
      await a('close');
      await undo();
      assert(await p.isVisible('#agenda'));
      await p.reload();
      assert(!(await p.isVisible('aside')));
      const center = async selector => {
        const { x, y, width, height } = await p.locator(selector).boundingBox();
        return [x + width / 2, y + height / 2];
      };
      assert.equal(await p.innerText('#top button:first-child'), 'Auto Memory');
      assert(await p.isVisible('.brand .logo'));
      assert.equal(await p.innerText('#top [data-a=menu]'), '');
      assert.equal(await p.innerText('#top [data-a=pin]'), '');
      const menu = await center('#top [data-a=menu]');
      await a('menu');
      await shot('nav');
      const pin = await center('#top [data-a=pin]');
      assert(Math.hypot(pin[0] - menu[0], pin[1] - menu[1]) < 48);
      await p.mouse.click(...pin);
      assert.deepEqual(await center('#top [data-a=pin]'), pin);
      await p.mouse.click(...pin);
      assert(!(await p.isVisible('aside')));
      await a('menu');
      await a('pin');
      assert(await p.isVisible('aside'));
      await p.setViewportSize({ width: 390, height: 820 });
      assert(!(await p.isVisible('aside')));
      await p.setViewportSize({ width: 1360, height: 850 });
      await p.waitForSelector('aside', { state: 'visible' });
      await a('pin');
      assert(!(await p.isVisible('aside')));
      await a('menu');
      await a('orderNav');
      await a('down');
      await a('navShow');
      await a('saveNav');
      assert.equal(await p.innerText('nav button:first-child'), '记忆管理');
      assert.equal(await p.locator('nav [data-a=recall]').count(), 0);
      await undo();
      assert.equal(await p.innerText('nav button:first-child'), '工作总览');
      assert.equal(await p.locator('nav [data-a=recall]').count(), 1);
      await a('menu');
      await a('orderNav');
      await a('resetNav');
      await p.keyboard.press('Escape');
      await a('customize');
      await a('skin');
      await a('close');
      await shot('cyber');
      await a('customize');
      await a('resetView');
      await a('packs');
      await shot('host');
      await a('down');
      await a('apply');
      await a('find');
      assert.equal(await p.locator('.results button').nth(3).getAttribute('data-a'), 'calendar');
      await p.keyboard.press('Escape');
      await a('packs');
      await a('down');
      await a('apply');
      await a('packs');
      await a('close');
      await a('customize');
      await a('show:graph');
      await a('close');
      for (const enabled of [false, true]) {
        await a('packs');
        await a('toggle:graph');
        await a('apply');
        assert(!(await p.isVisible('#overviewGraph')));
        await a('customize');
        assert.equal(await p.isVisible('[data-a="show:graph"]'), enabled);
        if (enabled)
          assert.equal(await p.getAttribute('[data-a="show:graph"]', 'aria-checked'), 'false');
        await a('close');
        await a('library');
        assert.equal(await p.isVisible('header [data-a="graph"]'), enabled);
        await a('home');
      }
      await a('customize');
      await a('resetView');
      assert(await p.isVisible('#overviewGraph'));
      await p.locator('#agenda input').first().check();
      await p.getByText('全部完成', { exact: true }).click();
      assert.equal(await p.locator('#agenda input:checked').count(), 4);
      await p.getByText('撤销全部完成').click();
      assert.equal(await p.locator('#agenda input:checked').count(), 1);
      await a('graph');
      await a('return');
      assert(await p.isVisible('#agenda'));
      await a('conflict');
      await a('resolve:自动收起');
      assert(!(await p.isVisible('dialog')));
      await a('conflict');
      await a('resolve:');
      await a('graph');
      await shot('graphFull');
      await a('return');
      await a('node:1');
      await a('doc:3');
      assert.match(await p.innerText('.hero'), /窄屏阅读/);
      await a('graph');
      assert.equal(await p.getAttribute('[data-a="node:1"]', 'aria-pressed'), 'true');
      await a('return');
      await shot('library');
      await fit();
      await a('menu');
      assert(await p.isVisible('aside'));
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
      await a('home');
      await a('customize');
      await a('show:calendar');
      await shot('customize');
      await a('close');
      assert(!(await p.isVisible('#agenda')));
      await p.keyboard.press('/');
      await p.fill('#find', '日程');
      await p.keyboard.press('Enter');
      assert.equal(await p.innerText('h1'), '日程管理');
      assert.equal(await p.locator('.body input:checked').count(), 1);
      await a('return');
      await a('customize');
      await a('resetView');
      await a('packs');
      await a('toggle:team');
      await a('close');
      assert(!(await p.isVisible('[data-a=team]')));
      await a('packs');
      await a('toggle:team');
      await a('toggle:skills');
      await shot('packs');
      await a('policy');
      await p.selectOption('#delivery', '仅观察');
      await a('apply');
      assert.equal(await p.locator('nav [data-a=skills]').count(), 0);
      assert.equal(await p.locator('nav [data-a=team]').count(), 0);
      await a('menu');
      await a('orderNav');
      await p.getByRole('switch', {name:'在导航显示团队协作'}).click();
      await a('saveNav');
      await p.click('nav [data-a=team]');
      await p.click('[data-id=design]');
      assert.equal(await p.getAttribute('[data-id=design]', 'aria-pressed'), 'true');
      await p.keyboard.press('/');
      await p.fill('#find', '技能');
      assert.equal(await p.locator('.results [data-a=skills]').count(), 0);
      assert.match(await p.innerText('.results'), /未启用/);
      await p.keyboard.press('Escape');
      await a('packs');
      assert.equal(await p.inputValue('#delivery'), '仅观察');
      assert.equal(await p.getAttribute('[data-a=policy]', 'aria-checked'), 'false');
      await a('toggle:skills');
      await a('apply');
      await a('menu');
      await a('handoff');
      await a('resume');
      assert.match(await p.innerText('.msg'), /模拟接续/);
      await a('menu');
      await a('skills');
      await p.locator('.setting').first().click();
      assert.equal(await p.locator('.setting').first().getAttribute('aria-pressed'), 'false');
      await a('menu');
      await a('recall');
      await p.getByText('有帮助', { exact: true }).first().click();
      assert.match(await p.innerText('.body'), /已反馈 1/);
      await a('menu');
      await a('storage');
      await shot('management');
      await p.click('[data-id="30d"]');
      assert.match(await p.innerText('#stats'), /642/);
      await p.getByText('创建演示备份').click();
      assert.match(await p.innerText('#storage'), /#1/);
      await p.getByText('模拟清理缓存', { exact: true }).click();
      await p.getByText('撤销模拟清理').click();
      await a('home');
      assert.match(await p.innerText('.body'), /2 条待反馈/);
      assert.match(await p.innerText('.body'), /2 项启用/);
      await a('library');
      assert.equal(await p.inputValue('#filter'), '写作');
      await a('type:日志');
      assert.equal(await p.inputValue('#filter'), '');
      assert.equal(await p.locator('.items button').count(), 2);
      await a('type:反思');
      assert.equal(await p.locator('.items button').count(), 1);
      await a('type:全部');
      assert.equal(await p.inputValue('#filter'), '写作');
      await a('conflict');
      await a('resolve:始终展开');
      await p.keyboard.press('/');
      await p.fill('#find', '反思');
      await p.keyboard.press('Enter');
      assert.equal(await p.getAttribute('[data-a="type:反思"]', 'aria-pressed'), 'true');
      await p.fill('#filter', '不存在的笔记');
      await a('clear');

      await p.fill('#filter', '最小示例');
      assert.equal(await p.locator('.items button').count(), 1);
      await a('append');
      await a('save');
      assert.match(await p.innerText('#noteError'), /标题/);
      await p.fill('#title', '<i>新建</i>');
      await p.fill('#text', '<img onerror=alert(1)>');
      await a('save');
      assert.equal(await p.locator('.article img,.article i').count(), 0);
      await p.reload();
      for (const width of [1024, 900, 560, 390, 320]) {
        await p.setViewportSize({ width, height: 820 });
        await fit();
        assert(await p.isVisible('.brand .logo'));
        if (width === 390) {
          await shot('mobile');
          await a('library');
          await shot('mobileLibrary');
          await a('doc:0');
          await shot('reading');
          await a('back');
          await a('menu');
          await a('skills');
          await fit();
          await a('menu');
          await a('library');
        }
      }
      await a('theme');
      await p.setViewportSize({ width: 1260, height: 830 });
      await a('home');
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
