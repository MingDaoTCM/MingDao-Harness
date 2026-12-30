import { test, expect } from '@playwright/test';
import { gotoApp } from './helpers.mjs';

// 旅程①：发送消息 → 权限确认（ask）→ 停止。
// mock 首个 Agent 工具请求返回 write 工具调用；permission=ask → 前端弹内联确认卡。
test('发送消息 → 权限确认(ask) → 停止', async ({ page }) => {
  await gotoApp(page);

  await page.fill('#input', '创建一个测试文件');
  await page.click('#sendBtn');

  const card = page.locator('.perm-card');
  await card.waitFor({ state: 'visible', timeout: 20000 });
  await expect(card).toContainText('需要你确认');
  await expect(card).toContainText('write');

  // 通过确认卡上的「停止本轮」停止（与运行条 / 发送按钮同一条停止出口）。
  await card.locator('.perm-stop').click();

  // 停止优先于挂起的权限确认：banner 明确提示，确认卡被收掉。
  await expect(page.locator('#bannerSlot')).toContainText('已停止本轮', { timeout: 15000 });
  await expect(page.locator('#bannerSlot')).toContainText('挂起的权限确认', { timeout: 15000 });
  await expect(page.locator('.perm-card')).toHaveCount(0, { timeout: 15000 });
});

