import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { gotoApp, runtime } from './helpers.mjs';

async function openRuntimePanel(page) {
  await page.click('#cfgBtn');
  await page.waitForSelector('#cfgModal:not([hidden])');
  await page.click('#cfgModal .cfg-nav-btn[data-panel="runtime"]');
  await page.waitForSelector('#appApiEnabledChk:visible');
}

// 旅程③：设置面板保存 appApi（开关 / 字段）→ 刷新后仍生效。
test('设置面板保存 appApi（开关/字段）→ 刷新后仍生效', async ({ page }) => {
  await gotoApp(page);

  // 关闭总开关 + 改字段 → 保存。
  await openRuntimePanel(page);
  await page.uncheck('#appApiEnabledChk');
  await page.selectOption('#appApiSafetySel', 'low');
  await page.fill('#appApiMaxTokensInput', '16384');
  await page.fill('#appApiMaxTurnsInput', '4');
  await page.uncheck('#appApiCleanupChk');
  await page.click('#cfgSave');
  await page.waitForSelector('#cfgModal', { state: 'hidden', timeout: 15000 });

  // 刷新后仍生效。
  await page.reload();
  await openRuntimePanel(page);
  await expect(page.locator('#appApiEnabledChk')).not.toBeChecked();
  await expect(page.locator('#appApiSafetySel')).toHaveValue('low');
  await expect(page.locator('#appApiMaxTokensInput')).toHaveValue('16384');
  await expect(page.locator('#appApiMaxTurnsInput')).toHaveValue('4');
  await expect(page.locator('#appApiCleanupChk')).not.toBeChecked();

  // 重新开启总开关（恢复，避免依赖用例执行顺序），并再次保存。
  await page.check('#appApiEnabledChk');
  await page.click('#cfgSave');
  await page.waitForSelector('#cfgModal', { state: 'hidden', timeout: 15000 });

  // 磁盘真源持久化校验（config.json 已落盘，而非仅内存态）。
  const cfg = JSON.parse(fs.readFileSync(path.join(runtime().home, 'config.json'), 'utf8'));
  expect(cfg.appApi.enabled).toBe(true);
  expect(cfg.appApi.safetyLevel).toBe('low');
  expect(cfg.appApi.maxTokens).toBe(16384);
  expect(cfg.appApi.maxTurns).toBe(4);
  expect(cfg.appApi.cleanupFiles).toBe(false);
});

