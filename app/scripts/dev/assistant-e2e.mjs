#!/usr/bin/env node
/**
 * 助理 P0 的端到端自测：**不需要任何 IM 凭证，也不调用真实模型**。
 *
 * 干的事：起一个本机假模型（OpenAI 兼容，按脚本回工具标记）→ 起独立模式（`lib/standalone.js`，
 * 用临时数据根与随机端口）→ 用它自己的设置接口把模型指到假模型 → 从 `/assistant/inbound`
 * 投一句「帮我写个文件」→ 等出站队列出现审批卡片 → 从 `/assistant/approvals/:id` 批准
 * → 断言文件真的落盘、回帖真的回来；再拿另一条会话走一遍**拒绝**，断言文件没写。
 *
 * 它验的是 P0 的四层串起来是通的：回环通道（入站/出站）、会话映射（sessionId）、执行核复用
 * （run 账本 / 工具循环 / 审计）、审批转发（卡片发到会话、通道裁决回写网关）。
 * 另外覆盖 P1：假飞书机器人的事件 → 审批 → 回复；通用 webhook 的图片入站
 * （只有图片不写字也收，图片真的以 data URL 进了模型请求）。
 *
 * 用法（先构建：`pnpm run bundle`，然后）：
 *   node scripts/dev/assistant-e2e.mjs
 *
 * 全程只碰临时目录（`APPDATA` / `DSH_HOME` 都指向它），不读也不写用户真正的那份数据。
 *
 * 退出码：0 = 全部断言通过；1 = 有断言失败（打印失败项与数据根）。
 * 必须始终：子进程收尾在 finally 里（失败也不能留下孤儿进程）。
 * @module pet-xiaobai/scripts/dev/assistant-e2e
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
/** 断言的失败项。 */
/** 断言之外的中途失败（等超时、进程没起来之类）。 */
let thrown = null;
const failures = [];
/** 打印一条断言结果。 */
function check(ok, label, extra) {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${extra === undefined ? '' : `（${extra}）`}`);
  if (!ok) failures.push(label);
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** 等到 ok() 为真；超时抛错。 */
async function until(label, ok, timeoutMs = 20_000) {
  const startedAt = Date.now();
  while (!ok()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(50);
  }
}

/** 假模型：按「第几轮」决定回工具标记还是最终答复。 */
function startFakeModel() {
  const seen = [];
  const images = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      // 图片在多模态请求里是 `content: [{type:'image_url', image_url:{url:'data:...'}}]`：
      // 记下来供「图片真的进了模型请求」断言。
      const imageUrls = [];
      for (const message of messages) {
        if (!Array.isArray(message.content)) continue;
        for (const part of message.content) {
          if (part && part.type === 'image_url' && part.image_url && typeof part.image_url.url === 'string') {
            imageUrls.push(part.image_url.url);
            images.push(part.image_url.url);
          }
        }
      }
      // 真模型看的是整段历史，假模型也得看整段：工具结果不在「最后一条 user」里
      // （第二轮的最后一条是「继续」+ 工具清单），只盯最后一条会一直重复请求工具。
      const transcript = messages.map((one) => (typeof one.content === 'string' ? one.content : '')).join(' ');
      const lastUser = [...messages].reverse().find((one) => one.role === 'user');
      const text = typeof lastUser?.content === 'string' ? lastUser.content : '';
      seen.push(text);
      const toolResult = transcript.includes('工具执行结果');
      // 工具结果里说「成功」才算写成：被拒的那条要能看出「没写成」。
      const written = toolResult && transcript.includes('[工具结果:builtin:file.write] 成功');
      const wantWrite = !toolResult && transcript.includes('帮我写个');
      // 写哪个文件由正文里的 `noteN.txt` 决定：回环与飞书两条链路各自 assert 自己的文件，
      // 免得前一条已经写过的文件把后一条的断言顶成「假通过」。
      // 从整段 transcript 里找文件名而不是只看最后一条 user：工具续跑那一轮的最后一条是「继续」。
      // 取**最后**一次提到的文件名：历史是按宠物存的（助理会话共用同一只宠物的记忆），
      // 只取第一处会命中上一条会话里的 note.txt。
      const target = [...transcript.matchAll(/note[0-9]*[.]txt/g)].pop()?.[0] ?? 'note.txt';
      const reply =
        imageUrls.length > 0
          ? '看到图了。'
          : toolResult
            ? written
              ? '写好了，' + target + ' 已经落盘。'
              : '没写成（确认被拒或工具失败）。'
            : wantWrite
              ? '[工具:builtin:file.write ' + JSON.stringify({ path: target, content: '来自 e2e 的一行字' }) + ']'
              : '我在听，你说。';
      if (process.env.E2E_DEBUG_MODEL === '1') {
        console.error(
          '[model] target=' +
            target +
            ' wantWrite=' +
            String(wantWrite) +
            ' hasNote3=' +
            String(transcript.includes('note3')) +
            ' userTail=' +
            JSON.stringify(text.slice(-40)) +
            ' msgs=' +
            String(messages.length),
        );
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      // 分两片发：顺便证明增量解析没问题（内容与一次性发等价）。
      const half = Math.ceil(reply.length / 2);
      for (const piece of [reply.slice(0, half), reply.slice(half)]) {
        if (piece === '') continue;
        res.write(
          `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: piece } }] })}\n\n`,
        );
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((ready) => {
    server.listen(0, '127.0.0.1', () => {
      ready({ server, port: server.address().port, seen, images });
    });
  });
}

/**
 * 起独立模式子进程。
 *
 * 关键：**把整台机器的用户目录挪到临时目录**（`APPDATA` / `DSH_HOME`），自测因此
 * 不会读、也不会写用户真正的那份数据；同时把宠物改成 `display: web`，
 * 免得为了一次 HTTP 自测真的弹出一个桌面小窗。
 *
 * @param appData - 子进程的 `APPDATA`（产品数据目录落在它下面）。
 * @param home - 子进程的 `DSH_HOME`（隔离掉「从 DSH 目录搬旧数据」那条迁移）。
 * @param port - 监听端口。
 */
function startStandalone(appData, home, port, extraEnv = {}) {
  const child = spawn(process.execPath, [join(PACKAGE_ROOT, 'lib', 'standalone.js'), '--port', String(port)], {
    cwd: PACKAGE_ROOT,
    env: { ...process.env, APPDATA: appData, DSH_HOME: home, DSH_PET_LOG_DEBUG: '0', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (chunk) => log.push(String(chunk)));
  child.stderr.on('data', (chunk) => log.push(String(chunk)));
  return { child, log };
}

/** 带令牌请求。 */
async function call(base, token, path, init = {}) {
  const response = await fetch(base + path, {
    ...init,
    headers: {
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      'x-pet-xiaobai-token': token,
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

/**
 * 假飞书自定义机器人：把收到的出站文本记下来（`/hook`），供断言与取短码用。
 *
 * 只认 `msg_type: text`：这正是 P1 的口径（自定义机器人只能发文本，卡片留 P2）。
 */
function startFakeFeishuBot() {
  const received = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = {};
      }
      if (req.url === '/hook') {
        const text = body && body.content && typeof body.content.text === 'string' ? body.content.text : '';
        received.push({ text, at: Date.now() });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 0, msg: 'success' }));
    });
  });
  return new Promise((ready) => {
    server.listen(0, '127.0.0.1', () => ready({ server, port: server.address().port, received }));
  });
}

/**
 * 假飞书开放平台：只做收图需要的两件事——换 `tenant_access_token`、按
 * `message_id + image_key` 下载消息图片（`GET /open-apis/im/v1/messages/:id/resources/:key?type=image`）。
 * 每个请求都记下来供断言。
 */
function startFakeFeishuApi() {
  // 与通用 webhook 那条用的 PNG 字节不同，免得两条断言互相顶成「假通过」。
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x65, 0x32, 0x65]);
  const calls = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const raw = Buffer.concat(chunks);
      calls.push({
        method: req.method,
        path: url.pathname,
        query: url.search,
        authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : '',
        body: raw.toString('utf8'),
      });
      if (req.method === 'POST' && url.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 0, msg: 'ok', tenant_access_token: 'e2e-tenant-token', expire: 7200 }));
        return;
      }
      const resources = /^\/open-apis\/im\/v1\/messages\/[^/]+\/resources\/[^/]+$/.test(url.pathname);
      if (req.method === 'GET' && resources && url.searchParams.get('type') === 'image') {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(png.byteLength) });
        res.end(png);
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 404, msg: 'not found' }));
    });
  });
  return new Promise((ready) => {
    server.listen(0, '127.0.0.1', () => ready({ server, port: server.address().port, calls, png }));
  });
}

/** 假通用 webhook 对端：把收到的出站 JSON 记下来（`/hook`）。 */
function startFakeWebhookReceiver() {
  const received = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = {};
      }
      if (req.url === '/hook') received.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  return new Promise((ready) => {
    server.listen(0, '127.0.0.1', () => ready({ server, port: server.address().port, received }));
  });
}

/** 直接 POST 一个飞书事件到我们的 webhook（不带进程令牌：模拟 IM 打过来）。 */
async function postFeishuEvent(baseUrl, payload) {
  const response = await fetch(baseUrl + '/pet-xiaobai/assistant/webhook/feishu', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

/** 造一条飞书 2.0 消息事件（文本 / 图片共用）。 */
function feishuEvent({ token, eventId, senderId, chatId, text, messageType = 'text', imageKey = '' }) {
  return {
    schema: '2.0',
    header: { event_id: eventId, event_type: 'im.message.receive_v1', token, app_id: 'cli_e2e' },
    event: {
      sender: { sender_id: { open_id: senderId }, sender_type: 'user' },
      message: {
        message_id: 'om_' + eventId,
        chat_id: chatId,
        chat_type: 'p2p',
        message_type: messageType,
        content: JSON.stringify(messageType === 'image' ? { image_key: imageKey } : { text }),
      },
    },
  };
}

/** 等假机器人收到满足条件的文本。 */
async function untilFeishu(bot, label, predicate, timeoutMs = 30_000) {
  await until(label, () => bot.received.some(predicate), timeoutMs);
  return bot.received.find(predicate);
}

/** 从出站队列里取审批卡片（有就返回第一张 pending 的）。 */
async function pendingCard(base, token, after) {
  const { body } = await call(base, token, `/pet-xiaobai/assistant/outbox?after=${String(after)}`);
  const approvals = Array.isArray(body?.approvals) ? body.approvals : [];
  return approvals.find((one) => one.verdict === 'pending');
}

/** 跑完整条自测。 */
async function main() {
  if (!existsSync(join(PACKAGE_ROOT, 'lib', 'standalone.js'))) {
    console.error('缺少 lib/standalone.js：先跑 `pnpm run bundle`。');
    process.exitCode = 1;
    return;
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'assistant-e2e-'));
  const appData = join(tempRoot, 'appdata');
  const home = join(tempRoot, 'home');
  const dataDir = join(appData, 'independent-ai-pet');
  mkdirSync(dataDir, { recursive: true });
  // 宠物只在网页端显示：自测要的是 HTTP，不该为它弹一个桌面小窗（也就不会去拉 Electron）。
  writeFileSync(join(dataDir, 'main-config.jsonc'), JSON.stringify({ pets: [{ id: 'main', display: 'web' }] }), 'utf8');
  const model = await startFakeModel();
  // 假飞书机器人：出站文本全记下来（P1 的飞书通道不需要任何真实凭证）。
  const feishu = await startFakeFeishuBot();
  // 假飞书开放平台：收图要的换 token + 消息资源下载（真飞书联调之外的自测口径）。
  const feishuApi = await startFakeFeishuApi();
  // 假 webhook 对端：通用 webhook 的出站 JSON 记下来（图片链路要断言回复出站）。
  const webhookOut = await startFakeWebhookReceiver();
  const feishuToken = 'e2e-verification-token';
  const webhookSecret = 'e2e-webhook-secret';
  // 随机端口：避免与本机已在跑的桌宠撞车（它会在占用时顺延，但我们等的是自己那份 runtime 文件）。
  const port = 3200 + Math.floor(Math.random() * 400);
  const { child, log } = startStandalone(appData, home, port, {
    DSH_PET_FEISHU_VERIFICATION_TOKEN: feishuToken,
    DSH_PET_FEISHU_BOT_WEBHOOK: 'http://127.0.0.1:' + String(feishu.port) + '/hook',
    DSH_PET_FEISHU_ALLOWED_SENDERS: 'ou_e2e',
    // 收图凭证 + 假开放平台：只有图片消息会用到，文本 / 审批路径不受影响。
    DSH_PET_FEISHU_APP_ID: 'cli_e2e',
    DSH_PET_FEISHU_APP_SECRET: 'e2e-app-secret',
    DSH_PET_FEISHU_API_BASE: 'http://127.0.0.1:' + String(feishuApi.port),
    DSH_PET_WEBHOOK_INBOUND_SECRET: webhookSecret,
    DSH_PET_WEBHOOK_OUTBOUND_URL: 'http://127.0.0.1:' + String(webhookOut.port) + '/hook',
    DSH_PET_WEBHOOK_ALLOWED_SENDERS: 'alice',
  });
  const base = `http://127.0.0.1:${String(port)}`;
  const runtimeFile = join(dataDir, 'standalone-runtime.json');
  try {
    console.log(`数据根：${dataDir}\n假模型端口：${String(model.port)}  独立模式端口：${String(port)}`);
    await until('独立模式写出运行状态', () => existsSync(runtimeFile), 40_000);
    const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));
    const baseUrl = `http://127.0.0.1:${String(runtime.port)}`;
    const token = runtime.token;
    /** 等 /health 回 200（服务先监听再 apply，这里等的是 apply 完成之后的那一拍）。 */
    let healthy = false;
    for (let i = 0; i < 400 && !healthy; i += 1) {
      try {
        healthy = (await fetch(baseUrl + '/health')).ok;
      } catch {
        healthy = false;
      }
      if (!healthy) await sleep(100);
    }
    check(healthy, '独立模式起来并回答了 /health');

    // 设置接口是**严格**白名单：只收 service / keys / profiles 这类字段，
    // 塞 apiKey 或 model 到顶层会被整份拒绝（这正是它想拦的事）。
    const endpoint = `http://127.0.0.1:${String(model.port)}/v1`;
    const saved = await call(baseUrl, token, '/standalone-ai/settings', {
      method: 'POST',
      body: JSON.stringify({
        service: 'custom',
        keys: { CUSTOM_API_KEY: 'e2e-key' },
        profiles: { custom: { protocol: 'openai-compatible', baseUrl: endpoint, model: 'e2e-model' } },
      }),
    });
    check(
      saved.status === 200 && saved.body?.hasKey === true,
      '把模型指到本机假模型',
      `status=${String(saved.status)} ${JSON.stringify(saved.body)}`,
    );

    // —— 批准这条路 ——
    const inbound = await call(baseUrl, token, '/pet-xiaobai/assistant/inbound', {
      method: 'POST',
      body: JSON.stringify({ text: '帮我写个 note.txt', conversationId: 'c1', senderId: 'u1', channelId: 'loopback' }),
    });
    check(inbound.body?.ok === true && inbound.body?.state === 'queued', '入站被接受', JSON.stringify(inbound.body));
    check(
      inbound.body?.sessionId === 'assistant:loopback:c1',
      '会话映射给出稳定 sessionId',
      String(inbound.body?.sessionId),
    );

    let card;
    for (let i = 0; i < 400 && card === undefined; i += 1) {
      card = await pendingCard(baseUrl, token, 0);
      if (card === undefined) await sleep(100);
    }
    check(card !== undefined, 'L2 写操作产生了审批卡片（审批转发通了）');
    check(card?.tool === 'builtin:file.write', '卡片上是要写的那个工具', String(card?.tool));

    // 等确认期间 run 必须是 waiting-approval（6.5）：账本与卡片是同一件事的两面。
    const waitingRuns = await call(baseUrl, token, '/pet-xiaobai/agent/runs');
    const statusesWhileWaiting = (waitingRuns.body?.runs ?? []).map((one) => one.status);
    check(
      statusesWhileWaiting.includes('waiting-approval'),
      '等确认期间 run 处于 waiting-approval',
      JSON.stringify(statusesWhileWaiting),
    );

    const approved = await call(baseUrl, token, `/pet-xiaobai/assistant/approvals/${String(card?.id)}`, {
      method: 'POST',
      body: JSON.stringify({ verdict: 'approved' }),
    });
    check(approved.body?.resolved === true, '通道侧批准被网关接受', JSON.stringify(approved.body));

    let outbox;
    let reply;
    for (let i = 0; i < 400 && reply === undefined; i += 1) {
      outbox = await call(baseUrl, token, '/pet-xiaobai/assistant/outbox?after=0');
      const messages = Array.isArray(outbox.body?.messages) ? outbox.body.messages : [];
      reply = messages.find((one) => one.kind === 'reply');
      if (reply === undefined) await sleep(100);
    }
    if (reply === undefined) {
      const snapshot = await call(baseUrl, token, '/pet-xiaobai/assistant/outbox?after=0');
      console.error('出站快照：' + JSON.stringify(snapshot.body));
      console.error('假模型收到的请求数：' + String(model.seen.length));
    }
    check(reply !== undefined, '助理把最终答复送回了同一条会话', reply?.text);
    check(String(reply?.conversationId) === 'c1', '答复落在发起那一轮的那条会话');
    const target = join(dataDir, 'note.txt');
    check(existsSync(target), '批准之后文件真的写进了数据根', target);
    if (existsSync(target)) {
      check(readFileSync(target, 'utf8') === '来自 e2e 的一行字', '写入内容与工具参数一致');
    }
    const cardAfter = (outbox?.body?.approvals ?? []).find((one) => one.id === card?.id);
    check(cardAfter?.verdict === 'approved', '卡片变成终态 approved', String(cardAfter?.verdict));

    // 确认之后不能再挂在等待态：run 要么已经收尾，要么回到 running。
    const settledRuns = await call(baseUrl, token, '/pet-xiaobai/agent/runs');
    const statusesAfter = (settledRuns.body?.runs ?? []).map((one) => one.status);
    check(
      !statusesAfter.includes('waiting-approval'),
      '确认之后 run 不再挂在 waiting-approval',
      JSON.stringify(statusesAfter),
    );

    // —— 拒绝这条路 ——
    const deniedInbound = await call(baseUrl, token, '/pet-xiaobai/assistant/inbound', {
      method: 'POST',
      body: JSON.stringify({ text: '帮我写个 note2.txt', conversationId: 'c2', senderId: 'u1', channelId: 'loopback' }),
    });
    check(deniedInbound.body?.ok === true, '第二条会话的入站被接受');
    let card2;
    for (let i = 0; i < 400 && card2 === undefined; i += 1) {
      const { body } = await call(baseUrl, token, '/pet-xiaobai/assistant/outbox?after=0');
      const approvals = Array.isArray(body?.approvals) ? body.approvals : [];
      card2 = approvals.find((one) => one.verdict === 'pending');
      if (card2 === undefined) await sleep(100);
    }
    check(card2 !== undefined, '第二条会话也产生了审批卡片');
    await call(baseUrl, token, `/pet-xiaobai/assistant/approvals/${String(card2?.id)}`, {
      method: 'POST',
      body: JSON.stringify({ verdict: 'denied' }),
    });
    // 工具被拒不是「这一轮失败」：拒绝结果作为资料喂回模型，这一轮照常有正文。
    // 要断言的是两件事：模型看到的是「没写成」，以及文件真的没被写。
    let deniedReply;
    let deniedOutbox;
    for (let i = 0; i < 400 && deniedReply === undefined; i += 1) {
      deniedOutbox = await call(baseUrl, token, '/pet-xiaobai/assistant/outbox?after=0');
      const messages = Array.isArray(deniedOutbox.body?.messages) ? deniedOutbox.body.messages : [];
      deniedReply = messages.find((one) => one.kind === 'reply' && one.conversationId === 'c2');
      if (deniedReply === undefined) await sleep(100);
    }
    check(deniedReply !== undefined, '拒绝之后这一轮仍然回了话（工具失败是资料，不是这一轮挂了）', deniedReply?.text);
    check(String(deniedReply?.text ?? '').includes('没写成'), '模型看到的是「没写成」');
    check(!existsSync(join(dataDir, 'note2.txt')), '拒绝之后文件没有落盘');
    const card2After = (deniedOutbox?.body?.approvals ?? []).find((one) => one.id === card2?.id);
    check(card2After?.verdict === 'denied', '卡片变成终态 denied', String(card2After?.verdict));

    // —— 飞书通道（P1）：IM 事件进来、文本出去，整条链路不碰任何真实凭证 ——
    const channelList = (await call(baseUrl, token, '/pet-xiaobai/assistant/channels')).body?.channels ?? [];
    const feishuRow = channelList.find((one) => one.id === 'feishu');
    check(feishuRow !== undefined && feishuRow.webhook === true, '飞书通道已注册且声明 webhook 入站');
    check(feishuRow?.approvals === true, '飞书通道声明能回传审批');
    const webhookRow = channelList.find((one) => one.id === 'webhook');
    check(webhookRow !== undefined && webhookRow.webhook === true, '通用 webhook 通道已注册');

    // 挑战请求**不带**进程令牌：这条路径的凭证在通道手里（飞书不可能带我们的令牌）。
    const challenge = await postFeishuEvent(baseUrl, {
      type: 'url_verification',
      challenge: 'e2e-challenge',
      token: feishuToken,
    });
    check(
      challenge.body?.challenge === 'e2e-challenge',
      '订阅地址校验原样回挑战（不吃进程令牌）',
      JSON.stringify(challenge.body),
    );

    const badToken = await postFeishuEvent(
      baseUrl,
      feishuEvent({
        token: 'wrong-token',
        eventId: 'ev-bad',
        senderId: 'ou_e2e',
        chatId: 'oc_e2e',
        text: '帮我写个 note3.txt',
      }),
    );
    check(badToken.status === 403, 'Verification Token 不对回真实 403', String(badToken.status));

    const stranger = await postFeishuEvent(
      baseUrl,
      feishuEvent({
        token: feishuToken,
        eventId: 'ev-stranger',
        senderId: 'ou_stranger',
        chatId: 'oc_e2e',
        text: '帮我写个 note3.txt',
      }),
    );
    check(stranger.status === 403, '不在白名单的发送者被拒', String(stranger.status));
    check(!feishu.received.some((one) => one.text.includes('需要你确认')), '被拒的消息没有触发任何出站');

    const inboundFeishu = await postFeishuEvent(
      baseUrl,
      feishuEvent({
        token: feishuToken,
        eventId: 'ev-1',
        senderId: 'ou_e2e',
        chatId: 'oc_e2e',
        text: '帮我写个 note3.txt',
      }),
    );
    check(
      inboundFeishu.status === 200 && inboundFeishu.body?.accepted === 1,
      '飞书事件被接收',
      JSON.stringify(inboundFeishu.body),
    );
    const approval1 = await untilFeishu(feishu, '飞书收到审批卡片', (one) => one.text.includes('需要你确认'));
    check(approval1.text.includes('回复「批准」继续'), '卡片文本说清可以直接回「批准」', approval1.text);

    await postFeishuEvent(
      baseUrl,
      feishuEvent({
        token: feishuToken,
        eventId: 'ev-2',
        senderId: 'ou_e2e',
        chatId: 'oc_e2e',
        text: '批准',
      }),
    );
    const reply1 = await untilFeishu(feishu, '飞书收到最终答复', (one) => one.text.includes('写好了'));
    if (!String(reply1.text).includes('note3.txt')) {
      console.error('排查：飞书收到的全部文本 = ' + JSON.stringify(feishu.received.map((one) => one.text)));
      console.error('排查：假模型最后看到的正文 = ' + JSON.stringify(model.seen.slice(-4)));
    }
    check(String(reply1.text).includes('note3.txt'), '最终答复回到了飞书会话', reply1.text);
    check(existsSync(join(dataDir, 'note3.txt')), '在 IM 里批准之后文件真的落盘');

    // 拒绝这条路：同一条会话，换一个文件名。
    const beforeDeny = feishu.received.filter((one) => one.text.includes('需要你确认')).length;
    await postFeishuEvent(
      baseUrl,
      feishuEvent({
        token: feishuToken,
        eventId: 'ev-3',
        senderId: 'ou_e2e',
        chatId: 'oc_e2e',
        text: '帮我写个 note4.txt',
      }),
    );
    await until(
      '飞书收到第二张审批卡片',
      () => feishu.received.filter((one) => one.text.includes('需要你确认')).length > beforeDeny,
    );
    const approval2 = feishu.received.filter((one) => one.text.includes('需要你确认'))[beforeDeny];
    check(approval2 !== undefined, '第二张审批卡片收到了');
    await postFeishuEvent(
      baseUrl,
      feishuEvent({
        token: feishuToken,
        eventId: 'ev-4',
        senderId: 'ou_e2e',
        chatId: 'oc_e2e',
        text: '拒绝',
      }),
    );
    const reply2 = await untilFeishu(feishu, '飞书收到拒绝后的答复', (one) => one.text.includes('没写成'));
    check(String(reply2.text).includes('没写成'), '拒绝之后模型看到的是「没写成」', reply2.text);
    check(!existsSync(join(dataDir, 'note4.txt')), '在 IM 里拒绝之后文件没有落盘');

    // —— 飞书图片：App ID / App Secret 换 token → message_id + image_key 下载 → 进模型请求 ——
    const feishuImage = await postFeishuEvent(
      baseUrl,
      feishuEvent({
        token: feishuToken,
        eventId: 'ev-img',
        senderId: 'ou_e2e',
        chatId: 'oc_e2e',
        messageType: 'image',
        imageKey: 'img_key_e2e',
      }),
    );
    check(
      feishuImage.status === 200 && feishuImage.body?.accepted === 1,
      '飞书图片事件被接收（只有图片没有正文）',
      JSON.stringify(feishuImage.body),
    );
    const feishuImageUrl = 'data:image/png;base64,' + feishuApi.png.toString('base64');
    await until('模型收到飞书图片', () => model.images.includes(feishuImageUrl), 30_000);
    check(model.images.includes(feishuImageUrl), '飞书图片经桥接落盘后进了模型请求（data URL）');
    const feishuImageReply = await untilFeishu(feishu, '飞书收到图片那一轮的回复', (one) =>
      one.text.includes('看到图了'),
    );
    check(feishuImageReply.text === '看到图了。', '图片那一轮的回复回到了飞书会话', feishuImageReply.text);
    const tokenCall = feishuApi.calls.find((one) => one.path === '/open-apis/auth/v3/tenant_access_token/internal');
    check(
      tokenCall !== undefined && tokenCall.body.includes('cli_e2e') && tokenCall.body.includes('e2e-app-secret'),
      '用 App ID / App Secret 换 tenant_access_token',
    );
    const resourceCall = feishuApi.calls.find((one) => one.path.includes('/resources/'));
    check(
      resourceCall?.path === '/open-apis/im/v1/messages/om_ev-img/resources/img_key_e2e' &&
        resourceCall?.query === '?type=image',
      '按 message_id + image_key 走 messages/resources 下载（不是 images 上传接口）',
      JSON.stringify({ path: resourceCall?.path, query: resourceCall?.query }),
    );
    check(resourceCall?.authorization === 'Bearer e2e-tenant-token', '下载请求带 Bearer tenant_access_token');

    // —— 通用 webhook 图片：只有图片不写字也收，图片真的进了模型请求（§10.17）——
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
    const imageResponse = await fetch(baseUrl + '/pet-xiaobai/assistant/webhook/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + webhookSecret },
      body: JSON.stringify({
        conversationId: 'cw1',
        senderId: 'alice',
        images: [{ mediaType: 'image/png', data: pngBase64 }],
      }),
    });
    const imageBody = await imageResponse.json().catch(() => null);
    check(
      imageResponse.status === 200 && imageBody?.accepted === 1,
      '通用 webhook 只有图片的入站被接受',
      JSON.stringify(imageBody),
    );
    const expectedImageUrl = 'data:image/png;base64,' + pngBase64;
    await until('模型收到图片', () => model.images.includes(expectedImageUrl), 30_000);
    check(model.images.includes(expectedImageUrl), '图片经桥接落盘后进了模型请求（data URL）');
    await until(
      'webhook 收到图片那一轮的回复',
      () => webhookOut.received.some((one) => one.conversationId === 'cw1' && one.kind === 'reply'),
      30_000,
    );
    const imageReply = webhookOut.received.find((one) => one.conversationId === 'cw1' && one.kind === 'reply');
    check(imageReply?.text === '看到图了。', '图片那一轮的回复回到 webhook 会话', imageReply?.text);

    // —— 映射与审计 ——
    const sessions = await call(baseUrl, token, '/pet-xiaobai/assistant/sessions');
    const listed = Array.isArray(sessions.body?.sessions) ? sessions.body.sessions : [];
    check(
      listed.length === 4,
      '两条回环会话 + 一条飞书会话 + 一条 webhook 会话各映射一个内部会话',
      `count=${String(listed.length)}`,
    );
    check(
      listed.some((one) => String(one.sessionId).startsWith('assistant:feishu:')),
      '飞书会话的 sessionId 带通道前缀',
      listed.map((one) => one.sessionId).join(' / '),
    );
    check(
      listed.some((one) => String(one.sessionId) === 'assistant:webhook:cw1'),
      'webhook 会话映射到 assistant:webhook:cw1',
      listed.map((one) => one.sessionId).join(' / '),
    );
    const runs = await call(baseUrl, token, '/pet-xiaobai/agent/runs');
    const runList = Array.isArray(runs.body?.runs) ? runs.body.runs : [];
    check(runList.length >= 2, '每条 IM 消息都真的是一轮 run（run 账本有记录）', `runs=${String(runList.length)}`);
    check(
      runList.some((one) => String(one.model) === 'e2e-model'),
      'run 用的就是我们配的那个模型',
      String(runList[0]?.model),
    );
    // 审计按天分文件：`<数据根>/audit-YYYY-MM-DD.jsonl`（8.5 硬规则 6）。
    const auditFile = join(dataDir, 'audit-' + new Date().toISOString().slice(0, 10) + '.jsonl');
    if (existsSync(auditFile)) {
      const lines = readFileSync(auditFile, 'utf8').trim().split('\n');
      const toolLine = lines.map((line) => JSON.parse(line)).find((one) => one.action === 'tool');
      check(toolLine !== undefined, '审计里有这次工具执行');
      check(
        toolLine?.inputOrigin === 'channel',
        '审计把来源记成 channel（不是键盘输入）',
        String(toolLine?.inputOrigin),
      );
      check(toolLine?.approval === 'approved', '审计里有审批依据', String(toolLine?.approval));
    } else {
      check(false, '审计文件存在（8.5 硬规则 6）', auditFile);
    }
    thrown = null;
  } catch (error) {
    thrown = error;
  } finally {
    child.kill();
    model.server.close();
    feishu.server.close();
    feishuApi.server.close();
    webhookOut.server.close();
    const tail = log.join('').split('\n').slice(-25).join('\n');
    const broken = thrown !== null || failures.length > 0;
    if (broken) {
      console.error(`\n失败。数据根：${dataDir}`);
      if (thrown !== null)
        console.error('自测中途失败：' + (thrown instanceof Error ? thrown.message : String(thrown)));
      if (failures.length > 0) console.error(`断言失败 ${String(failures.length)} 项：\n- ` + failures.join('\n- '));
      if (tail.trim() !== '') console.error('—— 独立模式日志（末 120 行）——\n' + tail);
    } else {
      // 临时数据根一律留着：断言里打印过它，要排障时有现场；它在 OS 临时目录里，可以随手删。
      console.log(`\n全部通过 ✓ 数据根（临时目录，可删）：${dataDir}`);
    }
  }
  if (thrown !== null || failures.length > 0) process.exitCode = 1;
}

await main();
