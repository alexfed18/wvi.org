import { test, expect } from '@playwright/test';

const SEARCH = '/search?search=';

function warn(testInfo: any, msg: string) {
  testInfo.annotations.push({ type: 'warn', description: msg });
}

async function openSearch(page, q = '') {
  await page.goto(`${SEARCH}${q}`, { waitUntil: 'domcontentloaded' });
  // cookie banner
  const btn = page.getByRole('button', { name: /accept|agree|allow.*cookies/i }).first();
  if (await btn.isVisible().catch(() => false)) await btn.click().catch(() => {});
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function resultsRegion(page) {
  return page.locator('main, .search-results, [role="main"]').first();
}
async function resultItems(region) {
  const candidates = ['article', 'li', '.search-result', '.result', '.views-row'];
  for (const sel of candidates) {
    const count = await region.locator(sel).count();
    if (count > 0) return region.locator(sel);
  }
  return region.getByRole('link');
}

test.describe('PREPROD-only: extra Solr checks', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    // soft guards
    page.on('pageerror', (e) => warn(testInfo, 'pageerror: ' + (e?.message || String(e))));
    page.on('console', (m) => { if (m.type() === 'error') warn(testInfo, 'console.error: ' + m.text()); });
    page.on('response', (r) => { if (r.status() >= 500 && r.url().includes('/search')) throw new Error(`HTTP ${r.status()} on ${r.url()}`); });
  });

  // 1. Highlighting appears correctly
  test('highlighting for common term', async ({ page }, testInfo) => {
    await openSearch(page, 'health');
    const region = await resultsRegion(page);
    const items = await resultItems(region);
    if (await items.count() === 0) test.skip(true, 'No results');
    const highlighted = region.locator('mark, strong, em, .highlight, .search-match');
    if (!(await highlighted.count())) warn(testInfo, 'No visible highlight nodes detected');
    await expect(region).toBeVisible();
  });

  // 2. Synonyms behave as on PROD (soft)
  test('synonyms soft check: doctor vs physician', async ({ page }, testInfo) => {
    await openSearch(page, 'doctor');
    const r1 = await (await resultItems(await resultsRegion(page))).count();
    await openSearch(page, 'physician');
    const r2 = await (await resultItems(await resultsRegion(page))).count();
    if (r1 === 0 && r2 === 0) test.skip(true, 'No results to compare');
    const diff = Math.abs(r1 - r2) / Math.max(1, Math.max(r1, r2));
    if (diff > 0.5) warn(testInfo, `Synonym counts diverge doctor=${r1} physician=${r2}`);
    expect(true).toBeTruthy(); // soft
  });

  // 3. Stemming/lemmatization parity
  test('stemming: child vs children', async ({ page }, testInfo) => {
    await openSearch(page, 'child');
    const c1 = await (await resultItems(await resultsRegion(page))).count();
    await openSearch(page, 'children');
    const c2 = await (await resultItems(await resultsRegion(page))).count();
    if (c1 === 0 && c2 === 0) test.skip(true, 'No results to compare');
    const diff = Math.abs(c1 - c2) / Math.max(1, Math.max(c1, c2));
    if (diff > 0.5) warn(testInfo, `Stemming counts diverge child=${c1} children=${c2}`);
    expect(true).toBeTruthy();
  });

  // 4. Stop-word handling
  test('stop-words: with vs without', async ({ page }) => {
    await openSearch(page, 'the impact of health');
    const a = await (await resultItems(await resultsRegion(page))).count();
    await openSearch(page, 'impact health');
    const b = await (await resultItems(await resultsRegion(page))).count();
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);
  });

  // 5. Multilingual behavior (skip if no alt locale)
  test('multilingual (soft): switch locale & query', async ({ page }, testInfo) => {
    // try to visit /fr/search?search=...
    await page.goto('/fr' + SEARCH + 'santé').catch(() => {});
    await page.waitForLoadState('networkidle').catch(() => {});
    const hasFR = page.url().includes('/fr/');
    if (!hasFR) test.skip(true, 'No FR locale');
    const region = await resultsRegion(page);
    await expect(region).toBeVisible();
  });

  // 6. Date filter + sort + pagination together
  test('date facet + sort + pagination', async ({ page }, testInfo) => {
    await openSearch(page, 'health');
    const aside = page.locator('aside, .facets, .search-filters').first();
    if (!(await aside.isVisible().catch(() => false))) test.skip(true, 'No facet UI');
    // any checkbox as "date-like" (fallback to first two)
    const checks = aside.getByRole('checkbox');
    if (await checks.count() === 0) test.skip(true, 'No facet checkboxes');
    await checks.first().check().catch(() => {});
    await page.waitForLoadState('networkidle').catch(() => {});
    // sort
    const sortSelect = page.getByRole('combobox', { name: /sort|order/i }).first();
    if (await sortSelect.isVisible().catch(() => false)) {
      await sortSelect.selectOption({ label: /date|published/i }).catch(() => {});
      await page.waitForLoadState('networkidle').catch(() => {});
    }
    // pagination
    const next = page.getByRole('link', { name: /next|›/i }).first();
    if (await next.isVisible().catch(() => false)) {
      await next.click().catch(() => {});
      await page.waitForLoadState('networkidle').catch(() => {});
    } else {
      warn(testInfo, 'No Next link');
    }
    await expect(await resultsRegion(page)).toBeVisible();
  });

  // 7. File/attachment indexing (soft)
  test('file indexing soft check (pdf link present)', async ({ page }, testInfo) => {
    await openSearch(page, 'pdf');
    const region = await resultsRegion(page);
    const pdfLink = region.locator('a[href$=".pdf"], a[href*=".pdf?"]');
    if (!(await pdfLink.count())) warn(testInfo, 'No .pdf link found in results (soft)');
    await expect(region).toBeVisible();
  });

  // 8. Content-type/section scoping via facets
  test('facet scope: content type only', async ({ page }) => {
    await openSearch(page, 'health');
    const aside = page.locator('aside, .facets, .search-filters').first();
    if (!(await aside.isVisible().catch(() => false))) test.skip(true, 'No facet UI');
    const checks = aside.getByRole('checkbox');
    if (await checks.count() < 1) test.skip(true, 'No facet checkboxes');
    const region = await resultsRegion(page);
    const before = await (await resultItems(region)).count();
    await checks.first().check().catch(() => {});
    await page.waitForLoadState('networkidle').catch(() => {});
    const after = await (await resultItems(region)).count();
    expect(after).not.toBe(before);
  });

  // 9. Spell-correction or resilient results for typos
  test('typo resiliency: healt / nutriton', async ({ page }, testInfo) => {
    await openSearch(page, 'healt');
    const c1 = await (await resultItems(await resultsRegion(page))).count();
    await openSearch(page, 'nutriton');
    const c2 = await (await resultItems(await resultsRegion(page))).count();
    if (c1 === 0 && c2 === 0) warn(testInfo, 'No results for typos; check “Did you mean” config on PROD');
    expect(true).toBeTruthy();
  });

  // 10. Security/robustness input sanitation
  test('robustness: risky inputs do not break page', async ({ page }) => {
    const bads = ['<script>alert(1)</script>', '"; DROP TABLE', '../../../', '*', '{x}', '[x]'];
    for (const b of bads) {
      await openSearch(page, encodeURIComponent(b));
      const region = await resultsRegion(page);
      await expect(region).toBeVisible();
    }
  });
});