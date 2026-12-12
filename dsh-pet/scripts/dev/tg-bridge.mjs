#!/usr/bin/env node
/**
 * TG（Telegram）机器人 ↔ 桌宠助理的薄桥：开发/自用工具，**不随宿主启动**，也不改宿主代码。
 *
 * 为什么需要它：宿主只认「通用 webhook」那三段协议（入站 `{conversationId,senderId,text}` +
 * Bearer 密钥；出站 `POST outboundUrl` 一个 JSON），而 Telegram 的 Update / sendMessage 形状不同。
 * 这个桥只做翻译，两个方向：
 *
 * 1. **TG → 宿主**：`getUpdates` 长轮询，取到文本消息后转成宿主协议，POST 到
 *    `<宿主>/pet-xiaobai/assistant/webhook/webhook`（头 `Authorization: Bearer <共享密钥>`）；
 * 2. **宿主 → TG**：在本地起一个 HTTP 端口收宿主的 `{conversationId, kind, text}`，调
 *    `sendMessage` 发出去。
 *
 * 配置全走环境变量（不落盘、不进日志）：
 *
 * | 变量 | 必填 | 说明 |
 * | --- | --- | --- |
 * | `TG_BOT_TOKEN` | 是 | @BotFather 给的 token |
 * | `PET_WEBHOOK_SECRET` | 是 | 与面板「助理 → 通道配置 → 通用 webhook → 入站共享密钥」一致 |
 * | `PET_WEBHOOK_URL` | 否 | 宿主入站地址；不填就读 `<数据根>/standalone-runtime.json` 里的实际端口（宿主端口被占会顺延），读不到才用 `http://127.0.0.1:3080/...` |
 * | `PET_DATA_DIR` | 否 | 数据根（`standalone-runtime.json` 所在目录）；默认按系统惯例推 `independent-ai-pet`，便携模式要显式指向 `<程序根>/data` |
 * | `TG_BRIDGE_PORT` | 否 | 桥的本地端口，默认 `8787` |
 * | `TG_API_BASE` | 否 | 只有自测用：假 Telegram 的地址（默认 `https://api.telegram.org`） |
 * | `TG_POLL_TIMEOUT` | 否 | 长轮询超时秒数，默认 `30` |
 * | `TG_ALLOWED_USERS` | 否 | 逗号分隔的 TG user id；填了只在桥这层先挡一道（宿主还会再校验白名单） |
 *
 * 用法（在 `dsh-pet/` 下）：
 *
 * ```bash
 * set TG_BOT_TOKEN=123:abc
 * set PET_WEBHOOK_SECRET=随机串
 * node scripts/dev/tg-bridge.mjs
 * ```
 *
 * 然后在面板里加一条「通用 webhook」：入站共享密钥填同一个随机串、出站地址填
 * `http://127.0.0.1:<TG_BRIDGE_PORT>/tg-out`、允许的发送者填你的 TG user id（数字），保存。
 *
 * 安全边界：宿主仍只监听回环（127.0.0.1），桥也不对公网暴露；token 与共享密钥只进进程环境，
 * 日志里只出现长度与 user/chat id。TG 来的消息在宿主侧算 `channel` 来源（不可信），
 * 写操作一样要人工确认。
 *
 * 退出码：0 = 正常收到 SIGINT/SIGTERM；非 0 = 配置缺失或 Telegram 明确拒绝（401/404）。
 * @module pet-xiaobai/scripts/dev/tg-bridge
 */
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 一次 sendMessage 的安全上限（Telegram 是 4096，留一点余量）。 */
const MAX_TEXT = 4000;

/** 读一个必需的环境变量。 */
function required(name) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.trim() === '') {
    console.error('[tg-bridge] 缺少环境变量 ' + name + '（见脚本头部的配置表）');
    process.exit(2);
  }
  return value.trim();
}

/** 读一个可选的环境变量。 */
function optional(name, fallback) {
  const value = process.env[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

const token = required('TG_BOT_TOKEN');
const secret = required('PET_WEBHOOK_SECRET');
/** 独立模式的数据根（与宿主 `appDataDir()` 同一套口径）。 */
function dataDir() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return join(appData, 'independent-ai-pet');
  }
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'independent-ai-pet');
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'independent-ai-pet');
}

/**
 * 宿主入站地址：优先用显式 `PET_WEBHOOK_URL`；否则读运行状态里的实际端口
 * （宿主默认 3080，被占用会顺延，写死端口会连错），最后才回落到 3080。
 */
function hostWebhookUrl() {
  const explicit = optional('PET_WEBHOOK_URL', '');
  if (explicit !== '') return explicit;
  const file = join(optional('PET_DATA_DIR', dataDir()), 'standalone-runtime.json');
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      const port = Number(parsed && parsed.port);
      if (Number.isInteger(port) && port > 0) {
        return 'http://127.0.0.1:' + String(port) + '/pet-xiaobai/assistant/webhook/webhook';
      }
    } catch {
      /* 坏文件 / 半截文件：退回默认端口，下面会打日志说明实际用了哪个。 */
    }
  }
  return 'http://127.0.0.1:3080/pet-xiaobai/assistant/webhook/webhook';
}

const hostUrl = hostWebhookUrl();
const bridgePort = Number(optional('TG_BRIDGE_PORT', '8787'));
const apiBase = optional('TG_API_BASE', 'https://api.telegram.org').replace(/\/+$/, '');
const pollTimeout = Math.max(1, Number(optional('TG_POLL_TIMEOUT', '30')));
const allowedUsers = new Set(
  optional('TG_ALLOWED_USERS', '')
    .split(',')
    .map((one) => one.trim())
    .filter(Boolean),
);

if (!Number.isInteger(bridgePort) || bridgePort <= 0 || bridgePort > 65535) {
  console.error('[tg-bridge] TG_BRIDGE_PORT 不是合法端口：' + String(bridgePort));
  process.exit(2);
}

/** 打一行日志（绝不带 token / 共享密钥）。 */
const log = (line) => console.log(new Date().toISOString().slice(11, 19) + ' ' + line);

/** Telegram API 的 URL（token 已在路径里，日志永远不打它）。 */
const api = (method) => apiBase + '/bot' + token + '/' + method;

/** 调一次 Telegram API；非 2xx 视为失败并带上 description。 */
async function callTelegram(method, payload, timeoutMs) {
  const response = await fetch(api(method), {
    method: payload === undefined ? 'GET' : 'POST',
    headers: payload === undefined ? {} : { 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body === null || body.ok !== true) {
    const why = body && body.description ? String(body.description) : 'HTTP ' + String(response.status);
    throw new Error(method + ' 失败：' + why);
  }
  return body.result;
}

/** 把长文本切成 Telegram 能接受的多条。 */
function chunks(text) {
  const out = [];
  let rest = text;
  while (rest.length > MAX_TEXT) {
    out.push(rest.slice(0, MAX_TEXT));
    rest = rest.slice(MAX_TEXT);
  }
  if (rest !== '' || out.length === 0) out.push(rest);
  return out;
}

/** 宿主入站：把一条 TG 文本转成通用 webhook 协议。 */
async function forwardToHost(message) {
  const chatId = message && message.chat && message.chat.id;
  const userId = message && message.from && message.from.id;
  const text = message && typeof message.text === 'string' ? message.text.trim() : '';
  if (chatId === undefined || userId === undefined || text === '') return;
  if (allowedUsers.size > 0 && !allowedUsers.has(String(userId))) {
    log('跳过：user ' + String(userId) + ' 不在 TG_ALLOWED_USERS 里');
    return;
  }
  const response = await fetch(hostUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
    body: JSON.stringify({ conversationId: String(chatId), senderId: String(userId), text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    // 抛出去让调用方「不推进 offset」：下轮轮询会再拿到这一条，宿主恢复后不丢消息。
    throw new Error('宿主拒绝：HTTP ' + String(response.status) + ' ' + body.slice(0, 120));
  }
  const size = text.length;
  log('→ 宿主：chat ' + String(chatId) + ' / user ' + String(userId) + ' / ' + String(size) + ' 字');
}

/** 收宿主出站消息后发给 TG。 */
async function sendToTelegram(conversationId, text) {
  const parts = chunks(text);
  for (const part of parts) {
    await callTelegram('sendMessage', { chat_id: conversationId, text: part }, 20_000);
  }
  log('← TG：chat ' + String(conversationId) + ' / ' + String(text.length) + ' 字（' + String(parts.length) + ' 条）');
}

let running = true;
let offset = 0;

/** 长轮询：一条一条处理，转发失败就不推进 offset（下一轮重试同一条）。 */
async function pollOnce() {
  const updates = await callTelegram(
    'getUpdates?timeout=' + String(pollTimeout) + '&offset=' + String(offset),
    undefined,
    (pollTimeout + 10) * 1000,
  );
  const list = Array.isArray(updates) ? updates : [];
  for (const update of list) {
    const id = Number(update && update.update_id) || 0;
    const message = update && update.message;
    try {
      if (message && message.text) await forwardToHost(message);
    } catch (error) {
      log('转发失败（下轮重试同一条）：' + (error instanceof Error ? error.message : String(error)));
      return;
    }
    if (id > 0) offset = id + 1;
  }
}

async function pollLoop() {
  while (running) {
    try {
      await pollOnce();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 401/404 是 token 或网络边界错了，重试没有意义：直接退出让人去改配置。
      if (/401|404|Unauthorized|Not Found/i.test(message)) {
        console.error('[tg-bridge] Telegram 拒绝（' + message + '），停止。token 对吗？');
        running = false;
        process.exitCode = 1;
        return;
      }
      log('轮询出错，2 秒后重试：' + message);
      await new Promise((done) => setTimeout(done, 2_000));
    }
  }
}

/** 造桥的 HTTP 服务：只收宿主的出站 JSON。 */
function outboundServer() {
  return createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || (req.url ?? '').split('?')[0] !== '/tg-out') {
      send(404, { ok: false, error: 'not-found' });
      return;
    }
    const authorization = String(req.headers.authorization ?? '');
    const bearer = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (bearer === null || bearer[1] !== secret) {
      send(401, { ok: false, error: 'unauthorized' });
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        send(400, { ok: false, error: 'invalid-json' });
        return;
      }
      const conversationId =
        body && body.conversationId !== undefined && body.conversationId !== null ? String(body.conversationId) : '';
      const text = body && typeof body.text === 'string' ? body.text : '';
      if (conversationId === '' || text === '') {
        // 宿主「本机界面抢先处理了那张卡」的提示不带 conversationId：别往随便一个会话里发。
        log('忽略一条没有会话的出站消息（kind=' + String(body && body.kind) + '）');
        send(200, { ok: true, ignored: 'no-conversation' });
        return;
      }
      sendToTelegram(conversationId, text).then(
        () => send(200, { ok: true }),
        (error) => {
          log('出站失败：' + (error instanceof Error ? error.message : String(error)));
          send(502, { ok: false, error: 'telegram-failed' });
        },
      );
    });
  });
}

/** 启动：先 getMe 确认 token，再起本地端口、开长轮询。 */
async function main() {
  let me;
  try {
    me = await callTelegram('getMe', undefined, 15_000);
  } catch (error) {
    console.error('[tg-bridge] getMe 失败：' + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
  const server = outboundServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(bridgePort, '127.0.0.1', resolve);
  });
  log(
    '桥已就绪：@' +
      String(me && me.username ? me.username : '?') +
      '（本地 http://127.0.0.1:' +
      String(bridgePort) +
      '/tg-out）',
  );
  log(
    '面板「助理 → 通道配置 → 通用 webhook」：出站地址 = 上面这个地址；入站共享密钥 = PET_WEBHOOK_SECRET；允许的发送者 = 你的 TG user id',
  );
  log('宿主入站：' + hostUrl);

  const stop = () => {
    running = false;
    server.close();
    log('收到退出信号，已停。');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await pollLoop();
}

await main();
