/**
 * MCP server 清单的解析（`<用户数据根>/mcp.json`）。
 *
 * 设计目标只有一个：**不绑定任何具体服务**。飞书、Telegram、filesystem 都只是这一份清单里的
 * 一行，写什么连什么。所以这里只做格式校验，不认识任何服务名。
 *
 * 校验规则（错误文案直接给用户看）：
 * - `name` 会进工具引用 `mcp:<name>:<tool>`，所以只允许 `[a-z0-9_-]`，且不许重名；
 * - `type` 只有 `stdio` / `http` 两种；
 * - `stdio` 必须有 `command`；`http` 必须有合法 `http(s)` 地址。
 *
 * @module pet-xiaobai/src/host/agent/mcp-config
 */

/** 一个 MCP server 的配置。 */
export type McpServerConfig =
  | {
      readonly name: string;
      readonly type: 'stdio';
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly cwd?: string;
    }
  | {
      readonly name: string;
      readonly type: 'http';
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
    };

/** 解析结论。 */
export type McpConfigResult =
  | { readonly ok: true; readonly servers: readonly McpServerConfig[] }
  | { readonly ok: false; readonly message: string };

/** server 名允许的字符：它会成为工具引用的一段。 */
const NAME = /^[a-z0-9_-]{1,32}$/;

/** 判断一个未知值是不是普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 只接受字符串数组（其余当作没填）。 */
function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const one of value) {
    if (typeof one !== 'string') return undefined;
    out.push(one);
  }
  return out;
}

/** 只接受字符串字典。 */
function stringMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, one] of Object.entries(value)) {
    if (typeof one !== 'string') return undefined;
    out[key] = one;
  }
  return out;
}

/**
 * 解析一份清单。
 *
 * @param raw - 文件里读出来的对象（通常是 `{ servers: [...] }`）。
 * @returns 通过校验的 server 清单，或一条可直接展示的错误。
 */
export function parseMcpConfig(raw: unknown): McpConfigResult {
  if (!isRecord(raw)) return { ok: false, message: 'mcp.json 顶层必须是对象' };
  const list = raw.servers;
  if (list === undefined) return { ok: true, servers: [] };
  if (!Array.isArray(list)) return { ok: false, message: 'servers 必须是数组' };

  const servers: McpServerConfig[] = [];
  const seen = new Set<string>();
  for (const [index, one] of list.entries()) {
    const at = 'servers[' + String(index) + ']';
    if (!isRecord(one)) return { ok: false, message: at + ' 必须是对象' };
    const name = typeof one.name === 'string' ? one.name : '';
    // 名字进引用：不合规会让工具引用解析失败，宁可在加载期就拒掉
    if (!NAME.test(name)) return { ok: false, message: at + '.name 只允许小写字母、数字、_ 与 -（1–32 位）' };
    if (seen.has(name)) return { ok: false, message: at + '.name 重复：' + name };
    seen.add(name);

    if (one.type === 'stdio') {
      const command = typeof one.command === 'string' ? one.command.trim() : '';
      if (command === '') return { ok: false, message: at + '.command 不能为空（stdio 需要可执行文件）' };
      const args = one.args === undefined ? undefined : stringList(one.args);
      if (one.args !== undefined && args === undefined) return { ok: false, message: at + '.args 必须是字符串数组' };
      const env = one.env === undefined ? undefined : stringMap(one.env);
      if (one.env !== undefined && env === undefined) return { ok: false, message: at + '.env 必须是字符串字典' };
      const cwd = typeof one.cwd === 'string' && one.cwd !== '' ? one.cwd : undefined;
      servers.push({
        name,
        type: 'stdio',
        command,
        ...(args === undefined ? {} : { args }),
        ...(env === undefined ? {} : { env }),
        ...(cwd === undefined ? {} : { cwd }),
      });
      continue;
    }

    if (one.type === 'http') {
      const url = typeof one.url === 'string' ? one.url.trim() : '';
      let parsed: URL | undefined;
      try {
        parsed = new URL(url);
      } catch {
        parsed = undefined;
      }
      if (parsed === undefined || !['http:', 'https:'].includes(parsed.protocol)) {
        return { ok: false, message: at + '.url 必须是 http(s) 地址' };
      }
      const headers = one.headers === undefined ? undefined : stringMap(one.headers);
      if (one.headers !== undefined && headers === undefined) {
        return { ok: false, message: at + '.headers 必须是字符串字典' };
      }
      servers.push({ name, type: 'http', url, ...(headers === undefined ? {} : { headers }) });
      continue;
    }

    return { ok: false, message: at + '.type 只能是 stdio 或 http' };
  }
  return { ok: true, servers };
}

/**
 * 命令是否被 `main.mcp.allowedRunners` 放行。
 *
 * 两种写法都认（与 `config/validate.ts` 对白名单的校验口径一致）：
 * - **裸命令名**：大小写不敏感，`.exe` 可省（`npx` / `NPX` / `node.exe`）；
 * - **路径**：必须整条出现在白名单里（大小写与斜杠方向不敏感，`.exe` 可省）。
 *
 * 路径不因为「文件真的存在」就放行——这一层只读配置，不去猜用户想运行什么。
 *
 * @param command - server 的 `command`（调用方通常已 trim）。
 * @param runners - 配置里的 `main.mcp.allowedRunners`。
 * @returns 是否放行；空命令恒为 false。
 */
export function runnerAllowed(command: string, runners: readonly string[]): boolean {
  const target = command.trim().toLowerCase().replace(/\\/g, '/');
  if (target === '') return false;
  const stripExe = (value: string): string => value.replace(/\.exe$/, '');
  const normalized = normalizePath(target);
  const list = runners.map((one) => normalizePath(one.trim().toLowerCase())).filter((one) => one !== '');
  // 有没有斜杠（或盘符）决定它是名字还是路径：两者的匹配口径不同。
  if (!target.includes('/') && !/^[a-z]:/.test(target)) {
    const bare = stripExe(normalized);
    return list.some((one) => stripExe(one) === bare);
  }
  return list.some((one) => one === normalized || stripExe(one) === stripExe(normalized));
}

/** 路径比较前统一斜杠方向（`C:/x` 与 `C:\x` 是同一个）。 */
function normalizePath(value: string): string {
  return value.replace(/\\/g, '/');
}
