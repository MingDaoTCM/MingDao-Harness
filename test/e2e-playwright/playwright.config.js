import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 测试目标服务由 helpers.mjs 的 globalSetup 临时起（mock 端点 + WebUI + 临时 MINGDAO_HOME），
// 实际 baseURL 写入 test/e2e-playwright/.runtime.json，spec 经 helpers.baseURL() 读取。
export default defineConfig({
  testDir: __dirname,
  testMatch: '*.spec.js',
  globalSetup: path.join(__dirname, 'helpers.mjs'),
  // 顺序执行（单 worker）：各 spec 共享同一临时 home/config，避免并发写同一会话/配置互相干扰。
  workers: 1,
  fullyParallel: false,
  timeout: 60000,
  expect: { timeout: 15000 },
  reporter: [['list']],
  // 产物（trace/.last-run.json）落回本目录，由本目录 .gitignore 忽略，不污染仓库根。
  outputDir: path.join(__dirname, 'test-results'),
  use: {
    browserName: 'chromium',
    // 默认用 `npx playwright install` 下载的 Chromium（CI 的 `--with-deps chromium` 走这里）；
    // 本机若下载被网络/沙箱拦截，可用已装的 Chrome：PW_CHANNEL=chrome npm run test:e2e:playwright。
    channel: process.env.PW_CHANNEL || undefined,
    headless: true,
    viewport: { width: 1280, height: 900 },
    actionTimeout: 15000,
    trace: 'retain-on-failure',
  },
});

