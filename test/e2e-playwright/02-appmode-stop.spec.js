import { test, expect } from '@playwright/test';
import { gotoApp } from './helpers.mjs';

// 旅程②：应用模式（联网搜索）发送 → 停止。
// config.appApi.enabled=true → #appSearchBtn 可见；开启后发送走应用端点（Anthropic mock 慢流）。
test('应用模式（搜索）发送 → 停止', async ({ page }) => {
  await gotoApp(page);

  const appBtn = page.locator('#appSearchBtn');
  await appBtn.waitFor({ state: 'visible', timeout: 15000 });
  await appBtn.click();
  await expect(appBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(appBtn).toContainText('应用模式');

  await page.fill('#input', '搜索一下今天的新闻');
  await page.click('#sendBtn');

  // 生成中：发送按钮复用为停止。
  const sendBtn = page.locator('#sendBtn');
  await expect(sendBtn).toContainText('停止', { timeout: 15000 });
  // 应用接口流式正文已开始渲染。
  await expect(page.locator('#chat')).toContainText('应用模式回答片段', { timeout: 15000 });

  await sendBtn.click();
  await expect(page.locator('#bannerSlot')).toContainText('已停止本轮', { timeout: 15000 });
});

