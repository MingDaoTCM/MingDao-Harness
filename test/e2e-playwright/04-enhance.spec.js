import { test, expect } from '@playwright/test';
import { gotoApp, ENHANCED_TEXT } from './helpers.mjs';

// 旅程④：增强提示词：输入 → ✨ 增强 → 应用 → 撤销。
test('增强提示词：输入 → ✨ 增强 → 应用 → 撤销', async ({ page }) => {
  await gotoApp(page);

  const original = '帮我写一个周报总结';
  await page.fill('#input', original);

  await page.click('#enhanceBtn');
  await page.waitForSelector('#enhancePanel:not([hidden])', { timeout: 20000 });
  await expect(page.locator('#enhanceAfter')).toHaveText(ENHANCED_TEXT, { timeout: 15000 });

  // 应用：输入框被替换为优化结果。
  await page.click('#enhanceApplyBtn');
  await expect(page.locator('#input')).toHaveValue(ENHANCED_TEXT);

  // 撤销：恢复到原文。
  await page.click('#enhanceUndoBtn');
  await expect(page.locator('#input')).toHaveValue(original);
});

