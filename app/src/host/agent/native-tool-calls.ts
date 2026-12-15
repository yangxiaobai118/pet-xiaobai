/**
 * 原生 `tool_calls` 的解析层：把流式增量折成完整的调用。
 *
 * OpenAI 兼容协议里，一次工具调用会被切成很多块：第一块带 `index` + `function.name`，
 * 之后各块只带 `function.arguments` 的**字符串片段**，参数要等拼完才是合法 JSON。
 * 这里只做纯粹的折叠（无 IO、无状态泄漏），传输层只管把块喂进来。
 *
 * 认识的三种块（对应两条传输链路）：
 * - OpenAI 形状：`{ choices:[{ delta:{ tool_calls:[…] } }] }` 或直接 `{ tool_calls:[…] }`；
 * - 独立模式包装：`{ type:'tool-call-delta', toolCalls:[…] }`（camelCase，内容仍是 OpenAI 增量）；
 * - DSH 适配器协议：`{ type:'tool-call-delta', index, id, name?, argumentsDelta }`，
 *   以及收尾的 `{ type:'block-end', block:{ type:'tool-call', id, name, arguments } }`。
 *
 * @module pet-xiaobai/src/host/agent/native-tool-calls
 */

/** 流里的一块 tool_call 增量（字段与 OpenAI 一致，全部可选）。 */
export interface ToolCallDelta {
  /** 多个并行调用靠它区分；缺省按 0 处理。 */
  readonly index?: number;
  readonly id?: string;
  readonly type?: string;
  readonly function?: { readonly name?: string; readonly arguments?: string };
  /**
   * 整块收尾（DSH 的 `block-end` 里的 tool-call 块）：同一 index 的参数以它为准，
   * 覆盖此前拼接的分片，避免「分片 + 整块」拼成两遍。
   */
  readonly complete?: boolean;
}

/** 下标：只认整数，其余交给折叠层按缺省处理。 */
function indexOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

/** 把一组候选增量收成对象数组（形状不对的条目直接跳过）。 */
function deltasFrom(raw: unknown): ToolCallDelta[] {
  if (!Array.isArray(raw)) return [];
  const out: ToolCallDelta[] = [];
  for (const one of raw) {
    if (one === null || typeof one !== 'object') continue;
    out.push(one as ToolCallDelta);
  }
  return out;
}

/** 折叠后的一次调用。 */
export interface FoldedToolCall {
  readonly index: number;
  /** server 侧的调用 id（原生协议必须原样回传，这里只记录）。 */
  readonly id?: string;
  /** 函数名（由 `tool-schema.functionNameOf` 生成，反查回引用由调用方做）。 */
  readonly name: string;
  /** 拼好的参数串（**尚未校验**是否为合法 JSON —— 收尾时统一判）。 */
  readonly argsJson: string;
}

/** 从一块 chunk 里取出 tool_call 增量（不是这种块就返回空数组）。 */
export function toolCallDeltasOf(chunk: unknown): readonly ToolCallDelta[] {
  if (chunk === null || typeof chunk !== 'object') return [];
  const record = chunk as {
    type?: unknown;
    tool?: unknown;
    tool_calls?: unknown;
    toolCalls?: unknown;
    choices?: unknown;
    block?: unknown;
    index?: unknown;
    id?: unknown;
    name?: unknown;
    argumentsDelta?: unknown;
  };
  // 独立模式的包装：`{ type:'tool-call-delta', toolCalls:[OpenAI 增量…] }`
  if (Array.isArray(record.toolCalls)) return deltasFrom(record.toolCalls);
  // DSH 适配器协议：`{ type:'tool-call-delta', index, id, name?, argumentsDelta }`
  if (record.type === 'tool-call-delta' && typeof record.argumentsDelta === 'string') {
    const index = indexOf(record.index);
    const id = typeof record.id === 'string' && record.id !== '' ? record.id : undefined;
    const name = typeof record.name === 'string' && record.name !== '' ? record.name : undefined;
    return [
      {
        ...(index === undefined ? {} : { index }),
        ...(id === undefined ? {} : { id }),
        function: { ...(name === undefined ? {} : { name }), arguments: record.argumentsDelta },
      },
    ];
  }
  // DSH 的整块收尾：`{ type:'block-end', block:{ type:'tool-call', id, name, arguments } }`
  if (record.type === 'block-end') {
    const block = record.block;
    if (block === null || block === undefined || typeof block !== 'object') return [];
    const one = block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
    if (one.type !== 'tool-call' || typeof one.name !== 'string' || one.name === '') return [];
    const index = indexOf(record.index);
    const id = typeof one.id === 'string' && one.id !== '' ? one.id : undefined;
    return [
      {
        ...(index === undefined ? {} : { index }),
        ...(id === undefined ? {} : { id }),
        function: { name: one.name, arguments: typeof one.arguments === 'string' ? one.arguments : '' },
        complete: true,
      },
    ];
  }
  // 独立模式的整块协议：`{ type: 'tool-call', ... }` 直接给完整调用
  if (record.type === 'tool-call' && typeof record.tool === 'string') return [];
  const raw = Array.isArray(record.tool_calls)
    ? record.tool_calls
    : Array.isArray(record.choices)
      ? (record.choices as { delta?: { tool_calls?: unknown } }[]).flatMap((choice) =>
          Array.isArray(choice.delta?.tool_calls) ? (choice.delta?.tool_calls as unknown[]) : [],
        )
      : [];
  return deltasFrom(raw);
}

/**
 * 把一批增量折成完整调用（按 index 归组，保持出现顺序）。
 *
 * 规则：
 * - 同名 index 的 `arguments` 依次拼接（这是协议本身的分片方式）；
 * - `id` / `name` 取最后一次出现的非空值（少数实现在后续块里重复下发）；
 * - 没有任何 `name` 的分组丢弃（拼不出调用）。
 *
 * @param deltas - 按到达顺序的增量。
 * @returns 完整的调用清单（按 index 升序）。
 */
export function foldToolCalls(deltas: readonly ToolCallDelta[]): readonly FoldedToolCall[] {
  const groups = new Map<number, { id?: string; name: string; args: string }>();
  for (const one of deltas) {
    const index = typeof one.index === 'number' && Number.isInteger(one.index) ? one.index : 0;
    const group = groups.get(index) ?? { name: '', args: '' };
    if (typeof one.id === 'string' && one.id !== '') group.id = one.id;
    if (typeof one.function?.name === 'string' && one.function.name !== '') group.name = one.function.name;
    if (typeof one.function?.arguments === 'string') {
      // 整块（block-end）覆盖分片拼接的结果；普通增量继续往后拼
      group.args = one.complete === true ? one.function.arguments : group.args + one.function.arguments;
    }
    groups.set(index, group);
  }
  const out: FoldedToolCall[] = [];
  for (const [index, group] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    if (group.name === '') continue;
    out.push({
      index,
      ...(group.id === undefined ? {} : { id: group.id }),
      name: group.name,
      argsJson: group.args,
    });
  }
  return out;
}

/** 参数串的解析结论：合法 JSON 对象才算调用成立。 */
export type ParsedArgs =
  { readonly ok: true; readonly args: unknown } | { readonly ok: false; readonly message: string };

/**
 * 校验并解析参数串。
 *
 * @param argsJson - 折叠出来的参数串（空串按 `{}` 处理：无参调用常见这样）。
 * @returns 解析后的参数，或一条可直接回给模型的原因。
 */
export function parseToolArgs(argsJson: string): ParsedArgs {
  const text = argsJson.trim() === '' ? '{}' : argsJson;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: '参数不是合法 JSON' };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, message: '参数必须是 JSON 对象' };
  }
  return { ok: true, args: value };
}
