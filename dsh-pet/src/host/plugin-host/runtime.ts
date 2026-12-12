/**
 * 插件运行时：把一份 `plugin.json` 的 `runtime` 段拉成一个能调用的子进程。
 *
 * 生命周期只有四态：`stopped` → `starting` → `ready` →（`failed` 可回到 `starting`）。
 * 硬约定：
 * 1. **子进程只跑插件入口**：`execPath` 固定为宿主自己的 Node（Electron 下靠 `ELECTRON_RUN_AS_NODE`），
 *    不接受插件指定解释器/参数——否则等于给它一个任意命令执行口；
 * 2. **能力白名单**：`call()` 先校验「方法属于哪种能力」且「这种能力声明过」，再发出去；
 * 3. **有超时、有兜底**：单次调用超时、握手超时、子进程退出都会 reject 在途请求，不留悬挂 Promise。
 *
 * 不做注册（归 ./capabilities）、不做启停编排（归 ./supervisor）、不碰 MCP。
 * @module pet-xiaobai/src/host/plugin-host/runtime
 */
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  RUNTIME_API_VERSION,
  capabilityOfMethod,
  parseProvides,
  type HostToPlugin,
  type PluginToHost,
  type RuntimeCapability,
  type RuntimeProvides,
} from './runtime-protocol.ts';

/** 握手超时：插件起不来（缺依赖、入口抛错）不该让宿主等太久。 */
export const DEFAULT_START_TIMEOUT_MS = 15_000;

/** 单次调用缺省超时。 */
export const DEFAULT_CALL_TIMEOUT_MS = 20_000;

/** 子进程输出保留多少行（排障用，不往日志里灌）。 */
const OUTPUT_KEEP = 20;

/** 运行时状态。 */
export type RuntimeState = 'stopped' | 'starting' | 'ready' | 'failed';

/** 对外可见的状态（不含密钥；`error` 只放一句话）。 */
export interface RuntimeStatus {
  readonly state: RuntimeState;
  /** 失败原因（`state === 'failed'` 时有值）。 */
  readonly error?: string;
  /** 握手自报的能力元数据。 */
  readonly provides?: RuntimeProvides;
}

/** 构造参数。 */
export interface PluginRuntimeOptions {
  /** 插件包目录（子进程的 cwd，入口必须在它之内）。 */
  readonly pluginDir: string;
  /** 插件 id（进环境变量与日志）。 */
  readonly pluginId: string;
  /** 入口文件（相对包目录；由清单校验过没有 `..`）。 */
  readonly entry: string;
  /** 清单声明的能力。 */
  readonly capabilities: readonly RuntimeCapability[];
  /** 单次调用超时。 */
  readonly timeoutMs?: number;
  /** 握手超时。 */
  readonly startTimeoutMs?: number;
  /** 日志出口。 */
  readonly log?: { warn(message: string): void };
  /** 测试注入：替换 fork。 */
  readonly forkImpl?: typeof fork;
  /** 测试注入：替换时钟（只用于日志时间，不影响超时计时）。 */
  readonly now?: () => number;
}

/** 插件运行时。 */
export interface PluginRuntime {
  readonly pluginId: string;
  /** 当前状态。 */
  status(): RuntimeStatus;
  /** 启动并等握手完成；已在运行则直接返回。 */
  start(): Promise<void>;
  /** 停止子进程（幂等；不等它退出，要等就轮询 {@link pid}）。 */
  stop(): void;
  /** 当前子进程的 pid（没在跑返回 undefined；排障与「等它真的退出」用）。 */
  pid(): number | undefined;
  /** 调一个方法（白名单 + 超时 + 中止信号）。 */
  call<T = unknown>(method: string, params: unknown, signal?: AbortSignal): Promise<T>;
  /** 停止并清空（卸载用；与 stop 同义，语义更明确）。 */
  dispose(): void;
}

/** 在途请求的登记项。 */
interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly onAbort?: () => void;
  readonly signal?: AbortSignal;
}

/**
 * 造一个插件运行时（构造不启动）。
 *
 * @param options - 包目录、入口、能力与超时。
 * @returns 运行时句柄。
 */
export function createPluginRuntime(options: PluginRuntimeOptions): PluginRuntime {
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS);
  const startTimeoutMs = Math.max(100, options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);
  const warn = options.log?.warn ?? (() => undefined);
  const entryPath = resolve(options.pluginDir, options.entry);

  let child: ChildProcess | undefined;
  let state: RuntimeState = 'stopped';
  let failure: string | undefined;
  let provides: RuntimeProvides | undefined;
  let starting: Promise<void> | undefined;
  let nextId = 1;
  const pending = new Map<number, Pending>();
  const output: string[] = [];
  /** 启动等待器：握手成功/失败/退出都靠它收尾（不轮询）。 */
  let settleStart: (() => void) | undefined;

  /** 记一行子进程输出（保留末尾若干行）。 */
  const remember = (line: string): void => {
    const text = line.trim();
    if (text === '') return;
    output.push(text);
    while (output.length > OUTPUT_KEEP) output.shift();
  };

  /** 状态变成失败：把在途请求一起 reject，promise 不会悬挂。 */
  const fail = (message: string): void => {
    failure = message;
    state = 'failed';
    provides = undefined;
    warn('[pet-xiaobai] 插件运行时失败 ' + options.pluginId + '：' + message);
    for (const [id, item] of pending) {
      clearTimeout(item.timer);
      if (item.signal !== undefined && item.onAbort !== undefined) {
        item.signal.removeEventListener('abort', item.onAbort);
      }
      item.reject(new Error('插件运行时已失败：' + message));
      pending.delete(id);
    }
    settleStart?.();
  };

  /** 发一条消息给插件（没起来就抛）。 */
  const post = (message: HostToPlugin): void => {
    if (child === undefined || !child.connected) throw new Error('插件进程没在运行');
    child.send(message);
  };

  /** 处理子进程消息。 */
  const onMessage = (raw: unknown): void => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return;
    const message = raw as PluginToHost;
    if (message.type === 'ready') {
      if (message.apiVersion !== RUNTIME_API_VERSION) {
        fail('协议版本不匹配：需要 ' + String(RUNTIME_API_VERSION) + '，实际 ' + String(message.apiVersion));
        child?.kill();
        return;
      }
      const parsed = parseProvides((message as { provides?: unknown }).provides, options.capabilities);
      if (!parsed.ok) {
        fail('握手信息不合法：' + parsed.message);
        child?.kill();
        return;
      }
      provides = parsed.provides;
      state = 'ready';
      settleStart?.();
      return;
    }
    if (message.type === 'result') {
      const item = pending.get(message.id);
      if (item === undefined) return; // 超时后才回来的结果：丢掉
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (item.signal !== undefined && item.onAbort !== undefined) {
        item.signal.removeEventListener('abort', item.onAbort);
      }
      if (message.ok) item.resolve(message.value);
      else item.reject(new Error(message.error ?? '插件调用失败'));
    }
  };

  /**
   * 子进程的环境：继承宿主，但**去掉**测试/调试注入的开关。
   *
   * `NODE_OPTIONS` 与 `NODE_TEST_CONTEXT` 会改变子进程的启动方式（单测里宿主自己就是被测进程，
   * 子进程会被带进测试上下文），插件要的是「干净地跑它自己的 JS」。
   */
  const childEnv = (): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_PET_PLUGIN_ID: options.pluginId };
    delete env.NODE_OPTIONS;
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_V8_COVERAGE;
    return env;
  };

  /** 起子进程并等握手。 */
  const doStart = (): Promise<void> => {
    if (state === 'ready') return Promise.resolve();
    if (existsSync(entryPath) === false) {
      fail('入口文件不存在：' + options.entry);
      return Promise.resolve();
    }
    state = 'starting';
    failure = undefined;
    const forkImpl = options.forkImpl ?? fork;
    const spawned = forkImpl(entryPath, [], {
      cwd: options.pluginDir,
      // 固定用宿主自己的 Node：Electron 里靠 ELECTRON_RUN_AS_NODE 让它以 Node 身份跑。
      execPath: process.execPath,
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      // 不继承宿主的 execArgv：那里面是宿主自己的 loader/类型剥离参数（`--import ./scripts/...`），
      // 插件的 cwd 是它自己的包目录，照抄过去只会 MODULE_NOT_FOUND。插件必须是能直接跑的 JS。
      execArgv: [],
    });
    child = spawned;
    spawned.stdout?.on('data', (chunk: Buffer | string) => remember(String(chunk)));
    spawned.stderr?.on('data', (chunk: Buffer | string) => remember(String(chunk)));
    // 只认「当前这一代」子进程的事件：stop 之后立刻 start 时，上一代的 exit 会晚到，
    // 不判身份就会把新一代判成崩溃（实测会卡到握手超时）。
    spawned.on('error', (error: Error) => {
      if (child !== spawned) return;
      fail('子进程启动失败：' + error.message);
    });
    spawned.on('exit', (code, signal) => {
      if (child !== spawned) return;
      child = undefined;
      if (state === 'stopped') return;
      // 还没握手就退出 = 启动失败；握手后退出 = 插件崩了。两者都不自动重启（避免崩溃循环）。
      const detail = output.length === 0 ? '' : '（最后输出：' + output[output.length - 1] + '）';
      fail('插件进程退出 code=' + String(code) + ' signal=' + String(signal) + detail);
    });
    spawned.on('message', onMessage);

    return new Promise<void>((resolveStart) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        settleStart = undefined;
        resolveStart();
      };
      const timer = setTimeout(() => {
        if (state !== 'ready') {
          fail('握手超时（' + String(startTimeoutMs) + 'ms）');
          spawned.kill();
        }
        done();
      }, startTimeoutMs);
      // 握手成功（onMessage → ready）、失败（fail）、子进程退出都从这里收尾。
      settleStart = done;
      spawned.once('exit', done);
      try {
        post({ type: 'init', pluginId: options.pluginId, capabilities: options.capabilities });
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
        done();
      }
    });
  };

  return {
    pluginId: options.pluginId,
    status(): RuntimeStatus {
      return {
        state,
        ...(failure === undefined ? {} : { error: failure }),
        ...(provides === undefined ? {} : { provides }),
      };
    },
    async start(): Promise<void> {
      if (state === 'ready' || state === 'starting') {
        await (starting ?? Promise.resolve());
        return;
      }
      starting = doStart();
      await starting;
      starting = undefined;
    },
    pid(): number | undefined {
      return child?.pid;
    },
    stop(): void {
      state = 'stopped';
      provides = undefined;
      failure = undefined;
      for (const [id, item] of pending) {
        clearTimeout(item.timer);
        if (item.signal !== undefined && item.onAbort !== undefined) {
          item.signal.removeEventListener('abort', item.onAbort);
        }
        item.reject(new Error('插件运行时已停止'));
        pending.delete(id);
      }
      settleStart?.();
      const spawned = child;
      child = undefined;
      if (spawned !== undefined) {
        try {
          spawned.kill();
        } catch {
          /* 已经退出 */
        }
      }
    },
    call<T = unknown>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
      const capability = capabilityOfMethod(method);
      if (capability === undefined) {
        return Promise.reject(new Error('插件协议里没有这个方法：' + method));
      }
      if (!options.capabilities.includes(capability)) {
        return Promise.reject(new Error('这条能力没有在 plugin.json 里声明：' + capability));
      }
      if (state !== 'ready') {
        return Promise.reject(new Error('插件运行时没在运行（' + state + '）'));
      }
      if (signal?.aborted === true) return Promise.reject(new Error('调用已取消'));
      const id = nextId++;
      return new Promise<T>((resolveCall, rejectCall) => {
        const onAbort = (): void => {
          const item = pending.get(id);
          if (item === undefined) return;
          pending.delete(id);
          clearTimeout(item.timer);
          item.reject(new Error('调用已取消'));
        };
        const timer = setTimeout(() => {
          const item = pending.get(id);
          if (item === undefined) return;
          pending.delete(id);
          item.reject(new Error('插件调用超时（' + String(timeoutMs) + 'ms）：' + method));
        }, timeoutMs);
        pending.set(id, {
          resolve: resolveCall as (value: unknown) => void,
          reject: rejectCall,
          timer,
          onAbort,
          ...(signal === undefined ? {} : { signal }),
        });
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          post({ type: 'call', id, method, params });
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          rejectCall(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    dispose(): void {
      this.stop();
    },
  };
}

/** 入口文件的绝对路径（supervisor 判存在用；与 `call` 同一份解析规则）。 */
export function runtimeEntryPath(pluginDir: string, entry: string): string {
  return resolve(pluginDir, entry);
}
