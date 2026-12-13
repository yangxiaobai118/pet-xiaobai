/**
 * 独立 AI 服务的装配根：初始化设置存储、维护就绪与暂停状态，把生成通道与连接测试接到门面上。
 *
 * 不解析请求（归 ./request）、不定义限额（归 ./limits）、不写通道细节（归 ./stream 与 ./test-connection）。
 * 必须始终成立：设置读不安全时整体失败，不顺势启用环境里的旧凭据。
 * @module pet-xiaobai/src/standalone/ai-provider/create
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type StandaloneLogger } from '../../core/host-api/context.ts';
import { createAiConfig, type StandaloneAiSettings, type StandaloneAiPublicSettings } from '../ai-config.ts';
import { SecretStorageError } from '../ai-storage.ts';
import { BUILTIN_SERVICES, CUSTOM_SERVICE, builtinService, sameEndpoint, serviceKeyName } from '../services.ts';
import type {
  AiRuntime,
  AiStore,
  ModelDiscoveryInput,
  StandaloneAiDependencies,
  StandaloneAiService,
} from './types.ts';
import { PROVIDER } from './limits.ts';
import { discoverModels } from './list-models.ts';
import { queryStandaloneBalance } from './balance.ts';
import { createTextStream } from './stream.ts';
import { testAiConnection } from './test-connection.ts';

/**
 * 设置页需要的服务商目录：与后端名录同源，前端不再抄一份地址。
 * 自定义排第一且没有地址——它的 profile 永远是用户自己填的那份。
 */
const SERVICE_CATALOG = [
  { id: CUSTOM_SERVICE, label: '自定义', keyName: 'CUSTOM_API_KEY' as const, protocol: 'openai-compatible' as const },
  ...BUILTIN_SERVICES,
];

/**
 * 把服务商目录附在设置视图上。
 * @param settings - 脱敏设置。
 * @returns 设置 + 目录；目录是静态数据，不含任何密钥。
 */
function withCatalog<T extends StandaloneAiPublicSettings>(settings: T): T & { services: typeof SERVICE_CATALOG } {
  return { ...settings, services: SERVICE_CATALOG };
}

/**
 * 保存设置：单飞、先中止在途请求，失败即暂停，等下一次保存成功才恢复。
 * @throws 服务已释放、另一次保存正在进行，或存储层校验/落盘失败时。
 */
async function saveSettings(runtime: AiRuntime, store: AiStore, input: unknown): Promise<StandaloneAiPublicSettings> {
  if (runtime.disposed) throw new Error('Standalone AI is disposed.');
  if (runtime.saving) throw new Error('Standalone AI settings are being saved.');
  runtime.saving = true;
  // 保存期间先中止在途请求，避免旧设置继续产生输出。
  runtime.active?.abort();
  try {
    const result = await store.save(input);
    if (!runtime.disposed) runtime.paused = false;
    return result;
  } catch (error) {
    runtime.paused = true;
    throw error;
  } finally {
    runtime.saving = false;
  }
}

/**
 * 内置服务的模型清单地址与对话地址不同级（opencode 就是），只有草稿地址命中该家时才用它。
 * @param settings - 当前成品配置。
 * @param input - 本次请求里用户填的地址。
 * @returns 显式清单地址；自定义或地址不符时返回 undefined，交回按 baseUrl 推导。
 */
function discoveryUrl(settings: Readonly<StandaloneAiSettings>, input: ModelDiscoveryInput): string | undefined {
  const def = builtinService(settings.service);
  if (!def?.modelsUrl) return undefined;
  const base = (input.baseUrl !== undefined ? input.baseUrl : settings.baseUrl).trim();
  return sameEndpoint(base, def.baseUrl) ? def.modelsUrl : undefined;
}

/**
 * 创建独立模式 AI 服务。
 *
 * 为什么是异步工厂：设置存储的加载要 `await`（密钥文件的加密接缝可能是异步的，见 ai-storage），
 * 而加载失败必须以**拒绝**收场——调用方据此 fail-closed，而不是拿到一个半残的服务。
 *
 * @param home - DSH_HOME。
 * @param logger - 日志出口。
 * @param dependencies - 测试注入的传输与时钟。
 * @returns AI 服务（Promise）。
 * @throws 设置无法安全读取时抛出。
 */
export async function createStandaloneAi(
  home: string,
  logger: StandaloneLogger,
  dependencies: StandaloneAiDependencies = {},
): Promise<StandaloneAiService> {
  let store: AiStore;
  try {
    store = await createAiConfig(home, dependencies.cipher);
  } catch (error) {
    // 只把「失败类型」写进日志与异常：文件内容、密钥、密文都不许出现。
    const kind = error instanceof SecretStorageError ? ' (' + error.failure + ')' : '';
    logger.error('Cannot securely load standalone AI settings' + kind + '.');
    // 持久化损坏、权限不安全，或密文文件在当前形态下解不开时不能顺势启用环境里的旧凭据，宁可整体失败。
    throw new Error('Cannot securely load standalone AI settings' + kind + '.', { cause: error });
  }
  /** 附件目录：独立模式的本地附件服务把图片存成 `<数据根>/attachments/<sha256>`（无扩展名）。 */
  const attachmentsDir = join(process.env.DSH_PET_DATA_DIR ?? join(home, 'pet-xiaobai'), 'attachments');
  const readImage = async (attachmentId: string): Promise<string | undefined> => {
    // id 形状先卡死：这个字符串会直接参与拼路径
    if (!/^sha256:[a-f0-9]{64}$/.test(attachmentId)) return undefined;
    try {
      const bytes = await readFile(join(attachmentsDir, attachmentId.slice('sha256:'.length)));
      return bytes.toString('base64');
    } catch {
      // 读不到（历史被清、附件被删）→ 交给上层降级成占位文本，不中断对话
      return undefined;
    }
  };
  const runtime: AiRuntime = {
    store,
    logger,
    readImage,
    fetcher: dependencies.fetch ?? globalThis.fetch.bind(globalThis),
    disposed: false,
    paused: false,
    saving: false,
    active: undefined,
    ready(): boolean {
      return (
        !runtime.disposed &&
        !runtime.paused &&
        !runtime.saving &&
        !!store.current().model &&
        !!store.current().baseUrl &&
        !!store.current().apiKey
      );
    },
  };
  const modelOf = (): string => store.current().model;

  return {
    currentSelection: () => ({ provider: PROVIDER, model: runtime.ready() ? modelOf() : '' }),
    listProviders: () => (runtime.ready() ? [{ id: PROVIDER, name: 'Standalone AI' }] : []),
    listModels: async (provider) =>
      runtime.ready() && provider === PROVIDER ? [{ id: modelOf(), name: modelOf() }] : [],
    resolveModelInfo: async (provider = PROVIDER, model = modelOf(), signal) =>
      runtime.ready() && !signal?.aborted && provider === PROVIDER && model === modelOf()
        ? { id: model, name: model }
        : undefined,
    stream: createTextStream(runtime),
    getSettings: () => withCatalog(store.publicSettings()),
    saveSettings: async (input) => withCatalog(await saveSettings(runtime, store, input)),
    isReady: () => runtime.ready(),
    balanceAuth: (provider?: string) => {
      // 传了就以该服务为准：余额服务商可以与对话服务商不同，密钥也就得取那一栏。
      const service = provider ?? store.current().service;
      return { provider: service, apiKey: store.current().keys[serviceKeyName(service)] };
    },
    deepseekKey: () => store.current().deepseekApiKey,
    azureSpeech: () => ({
      key: store.current().azureSpeechKey,
      region: store.current().azureSpeechRegion,
    }),
    testConnection: (input) =>
      runtime.disposed
        ? Promise.resolve({ ok: false, message: '服务已关闭' })
        : testAiConnection(runtime.fetcher, store.current(), input),
    discoverModels: (input) =>
      runtime.disposed
        ? Promise.resolve({ ok: false, code: 'input', message: '服务已关闭' })
        : discoverModels(runtime.fetcher, store.current(), {
            ...input,
            modelsUrl: discoveryUrl(store.current(), input),
          }),
    queryBalance: async () =>
      runtime.disposed
        ? { ok: false, provider: '', reason: 'unsupported' }
        : queryStandaloneBalance(store.current().service, store.current().apiKey),
    dispose() {
      runtime.disposed = true;
      runtime.active?.abort();
    },
  };
}
