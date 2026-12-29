const fs = require('node:fs'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url'),
  { chromium } = require('playwright-core');
const reviewFile = path.join(__dirname, 'F-graph-compare.html');
const out = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'graph-demo-'));
const group = path.join(out, 'F-graph-share.html');
fs.writeFileSync(group, fs.readFileSync(reviewFile, 'utf8').replace('data-review="yes"', 'data-review="no"'));
const url = (f) => pathToFileURL(f).href;
(async () => {
  const b = await chromium.launch({ headless: true, executablePath: process.env.EDGE_PATH || undefined });
  try {
    const p = await b.newPage({ viewport: { width: 1360, height: 850 }, offline: true });
    const assert = require('node:assert/strict');
    p.setDefaultTimeout(2800);
    let issues = [],
      net = [];
    p.on('pageerror', (e) => issues.push(e.message));
    p.on('request', (r) => {
      if (!r.url().startsWith('file:')) net.push(r.url());
    });
    for (const [file, review] of [
      [group, false],
      [reviewFile, true],
    ]) {
      await p.goto(url(file));
      assert.equal(await p.locator('[data-tab]').count(), review ? 4 : 3);
      for (const [width, height] of [
        [1360, 850],
        [1024, 680],
        [390, 820],
        [320, 650],
      ]) {
        await p.setViewportSize({ width, height });
        for (const tab of review ? ['branch', 'semantic', 'split', 'old'] : ['branch', 'split', 'old']) {
          await p.click('[data-tab=' + tab + ']');
          const problems = await p.evaluate(() => {
            const errors = [];
            if (document.documentElement.scrollWidth > innerWidth) errors.push('page overflow');
            for (const v of document.querySelectorAll('.viewport')) {
              const list = [...v.querySelectorAll('button.node,button.pair')];
              const box = v.getBoundingClientRect();
              list.forEach((el, i) => {
                const a = el.getBoundingClientRect();
                if (
                  a.left < box.left - 1 ||
                  a.right > box.right + 1 ||
                  a.top < box.top - 1 ||
                  a.bottom > box.bottom + 1
                )
                  errors.push('clip ' + el.innerText);
                for (const other of list.slice(i + 1)) {
                  let r = other.getBoundingClientRect();
                  if (
                    Math.min(r.right, a.right) - Math.max(r.left, a.left) > 3 &&
                    Math.min(r.bottom, a.bottom) - Math.max(r.top, a.top) > 3
                  )
                    errors.push(el.innerText + '/' + other.innerText);
                }
              });
            }
            return errors;
          });
          if (problems.length) issues.push([width, tab, problems]);
        }
      }
      await p.setViewportSize({ width: 1360, height: 850 });
      await p.click('[data-tab=branch]');
      for (let i of [
        '0.0',
        '0.0.0',
        '0.0.1',
        '0.1',
        '0.1.0',
        '0.1.1',
        '0.1.2',
        '0.2',
        '0.2.0',
        '0.2.1',
        '0.3',
        '0.3.0',
      ]) {
        await p.click('[data-id="' + i + '"]');
        await p.click('footer button');
        assert.ok(await p.locator('dialog[open] article').count());
        await p.keyboard.press('Escape');
      }
      for (let i of ['1', '2']) {
        await p.click('[data-id="' + i + '"]');
        assert.ok(await p.locator('[data-id="' + i + '.0.0"]').count());
        await p.click('[data-id="0"]');
      }
      await p.selectOption('#scope', '1');
      assert.equal(await p.locator('.other').count(), 0);
      await p.click('#reset');
      await p.click('[data-zoom="1"]');
      assert.equal(await p.locator('output').innerText(), '110%');
      await p.click('.fit');
      assert.equal(await p.locator('output').innerText(), '100%');
      await p.click('[data-tab=old]');
      await p.click('[data-old="2"]');
      await p.click('footer button');
      assert.equal(await p.locator('dialog article').count(), 2);
      await p.click('#close');
      await p.click('#reset');
      await p.click('[data-tab=split]');
      assert.equal(await p.locator('.pane').count(), 2);
      if (review) {
        for (let comb of ['old,semantic', 'old,branch', 'branch,semantic']) {
          await p.selectOption('#compare', comb);
          assert.equal(
            await p.locator('.pane').evaluateAll((els) => els.map((e) => e.dataset.type).join(',')),
            comb,
          );
        }
        for (let i of [0, 1]) {
          await p.click('button[data-pair="' + i + '"]');
          await p.click('.semantic footer button');
          assert.equal(await p.locator('dialog article').count(), 2);
          await p.click('#close');
        }
        await p.click('[data-tab=semantic]');
        const line = await p.locator('path[data-pair="0"]').boundingBox();
        await p.mouse.click(line.x + line.width * 0.32, line.y);
        assert.equal(await p.locator('.semantic footer button').innerText(), '对照原文');
      } else {
        assert.equal(await p.locator('.old').count(), 1);
        assert.equal(await p.locator('.branch').count(), 1);
      }
      console.log(file, 'interactions passed');
    }
    console.log('layout/errors:', JSON.stringify(issues), 'network:', net.length);
    assert.equal(issues.length + net.length, 0);
  } finally {
    await b.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
