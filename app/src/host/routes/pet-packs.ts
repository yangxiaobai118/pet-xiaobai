/**
 * 宠物包的 HTTP 面：列包、导出、导入。
 *
 * 宠物包是**本机目录**形态：导出写进 `<数据根>/pet-packs/<素材根>-<时间>`，导入只认这个目录下的包。
 * 不做「上传压缩包」那一套——搬移靠文件管理器，HTTP 面只负责把这件事做对（校验、覆盖确认、可恢复）。
 * 业务在 `host/pet-pack`，本模块只做入参校验与结论映射。
 *
 * 全部写操作在独立模式下由 `standalone/request-security` 统一要求能力令牌（与其它写端点同一层）。
 * @module pet-xiaobai/src/host/routes/pet-packs
 */
import { type RouteResult } from '../http.ts';
import { PetPackConflictError } from '../pet-pack.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { failResult, invalidJson, methodNotAllowed, okResult } from './result.ts';

/**
 * 解析一个 JSON 对象体。
 *
 * @param body - 原始请求体。
 * @returns 对象；坏 JSON / 非对象返回 undefined。
 */
function parseObjectBody(body: string | undefined): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? 'null');
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  return parsed as Record<string, unknown>;
}

/** 宠物包领域：未命中返回 undefined，命中返回应答。 */
export async function handlePetPackRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { body, method, rest } = input;

  // 已导出的包清单：界面据此画「导入」按钮。坏包的 problem 一起带回去，不让它静默消失。
  if (rest === 'pet-packs') {
    if (method !== 'GET') return methodNotAllowed();
    return okResult({ ok: true, dir: deps.petPacks.dir, packs: deps.petPacks.list() });
  }

  // 导出：body = { entry }（素材根 = 文件宠物条目 key）。main 条目不是文件宠物，导不出来。
  if (rest === 'pet-packs/export') {
    if (method !== 'POST') return methodNotAllowed();
    const parsed = parseObjectBody(body);
    if (parsed === undefined) return invalidJson();
    const entry = typeof parsed.entry === 'string' ? parsed.entry.trim() : '';
    if (entry === '') return failResult('bad-request', 'entry 必填（文件宠物的素材根）');
    try {
      return okResult({ ok: true, pack: deps.petPacks.create(entry) });
    } catch (error) {
      return failResult('bad-request', error instanceof Error ? error.message : String(error));
    }
  }

  // 导入：body = { name, overwrite? }。目标已存在且没要覆盖时回 needOverwrite，
  // 界面据此弹一次确认再带 overwrite 重发（不靠解析文案）。
  if (rest === 'pet-packs/import') {
    if (method !== 'POST') return methodNotAllowed();
    const parsed = parseObjectBody(body);
    if (parsed === undefined) return invalidJson();
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
    if (name === '') return failResult('bad-request', 'name 必填（pet-packs/ 下的包目录名）');
    try {
      return okResult({ ok: true, pack: deps.petPacks.restore(name, { overwrite: parsed.overwrite === true }) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof PetPackConflictError) return failResult('bad-request', message, { needOverwrite: true });
      return failResult('bad-request', message);
    }
  }

  return undefined;
}
