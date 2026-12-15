/**
 * 原生 `tool_calls` 的地基：把内部工具引用翻成 DSH 的 `ToolSchema` 定义。
 *
 * 为什么要这一层：标记协议（`[工具:ref {...}]`）靠提示词告诉模型有什么工具；原生
 * `tool_calls` 走的是**结构化定义**——模型返回的是函数名与 JSON 参数，不再需要从正文里解析。
 * 两套协议必须指向同一批工具，所以先在引用与函数名之间建立**可逆**映射：
 *
 * - 宿主（DSH）的 `GenerateOptions.tools` 收 `ToolSchema[]`（`{ name, description, parameters }`，
 *   见 dsh-llm 的 types.ts）。函数名只允许 `[a-zA-Z0-9_-]{1,64}`，而我们的引用是
 *   `builtin:file.read` 这种形态，中间带 `:` 与 `.`，直接发过去会被拒；
 * - 映射必须能翻回来（`toolRefOfName`），否则模型调回来的函数我们对不上号。
 *
 * 只做形状转换，不发请求、不碰注册表状态。
 *
 * @module pet-xiaobai/src/host/agent/tool-schema
 */
import type { RegisteredTool } from './tool-registry.ts';
import type { ToolRef } from './contracts.ts';

/** OpenAI 函数名允许的字符集（其余一律替换）。 */
const INVALID_NAME_CHAR = /[^a-zA-Z0-9_-]/g;

/**
 * 工具引用 → 函数名。
 *
 * 规则：`:` 与 `.` 都换成 `_`，其余非法字符同样换成 `_`；前缀 `tool_` 保证不以数字开头。
 * 因为替换是**不可逆**的（`a_b` 与 `a.b` 撞名），所以反向映射靠注册表里的名字表，不靠猜。
 *
 * @param ref - 工具引用，如 `builtin:file.read`。
 * @returns 合法的函数名，如 `tool_builtin_file_read`。
 */
export function functionNameOf(ref: ToolRef): string {
  return 'tool_' + ref.replace(INVALID_NAME_CHAR, '_').replace(/^_+/, '');
}

/** 一条原生工具定义：与 DSH 的 `ToolSchema` 同形，直接放进 `GenerateOptions.tools`。 */
export interface NativeToolDef {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

/** 放开式的参数 schema：未知工具只声明「是个对象」，不臆造字段。 */
const OPEN_PARAMETERS: Record<string, unknown> = { type: 'object', additionalProperties: true };

/** 内置工具的入参 schema（与 tool-calls 里各 handler 的校验保持一致）。 */
const BUILTIN_PARAMETERS: Readonly<Record<string, Record<string, unknown>>> = {
  'builtin:file.read': {
    type: 'object',
    properties: { path: { type: 'string', description: '工作区内的相对路径' } },
    required: ['path'],
    additionalProperties: false,
  },
  'builtin:file.write': {
    type: 'object',
    properties: {
      path: { type: 'string', description: '工作区内的相对路径' },
      content: { type: 'string', description: '要写入的文本' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
};

/**
 * 造一条原生工具定义。
 *
 * 参数 schema 的优先级：MCP / 插件注册时带上的 `inputSchema`（外部声明，原样展示给模型）→
 * 内置工具的固定 schema → 「任意对象」。MCP 工具的真实 schema 必须带上，否则模型只能
 * 盲猜参数名（例如 `get_client` 要 `email`，退化成开放对象时它只会写 `{}`）。
 *
 * @param info - 注册表里的工具信息（描述会被当作不可信文本，这里只做展示用途）。
 * @returns DSH `ToolSchema` 形状的函数定义；参数 schema 未知时退化成「任意对象」。
 */
export function nativeToolDef(info: RegisteredTool): NativeToolDef {
  const declared = info.inputSchema;
  const parameters =
    declared !== null && typeof declared === 'object' && !Array.isArray(declared)
      ? (declared as Record<string, unknown>)
      : (BUILTIN_PARAMETERS[info.ref] ?? OPEN_PARAMETERS);
  return {
    name: functionNameOf(info.ref),
    description: info.description === undefined || info.description === '' ? info.name : info.description,
    parameters,
  };
}

/**
 * 造一份「函数名 → 引用」的反查表。
 *
 * 反向映射必须由调用方从**当前注册表**生成：函数名是有损压缩，名字相同的两次注册必须由
 * 注册表先拒掉（它本来就拒绝重复引用），这里再撞名就说明两份不同引用压成了同一个函数名。
 *
 * @param infos - 要暴露给模型的工具清单。
 * @returns 函数名到引用的映射，以及撞名清单（撞名的工具不会进映射）。
 */
export function nativeToolIndex(infos: readonly RegisteredTool[]): {
  readonly byName: ReadonlyMap<string, ToolRef>;
  readonly collisions: readonly string[];
} {
  const byName = new Map<string, ToolRef>();
  const collisions: string[] = [];
  for (const info of infos) {
    const name = functionNameOf(info.ref);
    const existing = byName.get(name);
    if (existing !== undefined && existing !== info.ref) {
      collisions.push(name + ' ← ' + existing + ' / ' + info.ref);
      continue;
    }
    byName.set(name, info.ref);
  }
  return { byName, collisions };
}
