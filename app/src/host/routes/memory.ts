/**
 * 记忆领域：`/memory/providers` 列出已注册的长期记忆实现，`/memory/overview` 给只读用量概览。
 *
 * 概览只回计数与时间，**绝不回消息正文**——面板要的是「占了多少、多久没动」，具体说了什么走 /chat。
 * 数据源是既有的记忆读写口与记忆文件字节数，本模块不解析、不改写记忆文件；契约见 openapi.yaml。
 * @module pet-xiaobai/src/host/routes/memory
 */
import { stat } from 'node:fs/promises';
import type { RouteResult } from '../http.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { failResult, methodNotAllowed, okResult } from './result.ts';

/** 记忆文件字节数：不存在 / 读不到的路径一律回 0，概览不因文件缺失失败。 */
async function fileBytesOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/** 一只宠物（或一个残留桶）的记忆概览：只有条数与时间，没有正文。 */
interface MemoryBucketOverview {
  petId: string;
  entry: string;
  rounds: number;
  messages: number;
  lastTs: number;
}

/** 按 petId 升序稳定排序（同 id 跨条目时保留文件里的先后）。 */
function byPetId(a: { petId: string }, b: { petId: string }): number {
  if (a.petId < b.petId) return -1;
  return a.petId > b.petId ? 1 : 0;
}

/** 记忆领域：未命中返回 undefined，命中返回应答。 */
export async function handleMemoryRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { method, rest } = input;

  // 实现目录：与配置项 memoryProvider 同源，前端据此渲染下拉。
  if (rest === 'memory/providers') {
    if (method !== 'GET') return methodNotAllowed();
    return okResult({ ok: true, ...deps.memory.list() });
  }

  // 用量概览（P1 控制面板）：每只宠物的轮数 / 条数 / 最后一条时间，外加已删宠物的残留桶。
  // 只是计数：消息正文在这个端点没有任何出口。
  if (rest === 'memory/overview') {
    if (method !== 'GET') return methodNotAllowed();
    try {
      // 一轮 = 一问一答：条数折半向上取整，所以孤零一条也记成一轮。
      const [mem, fileBytes, orphanBuckets] = await Promise.all([
        deps.readMemory(),
        fileBytesOf(deps.memoryPath),
        deps.orphanHistory(),
      ]);
      // 残留桶在 readMemory 里也在（配置里已没有这只宠物，只有 orphanHistory 认得出来），
      // 两个列表按它去重：pets 只放还在配置里的，orphans 只放已删的，别把同一桶算两遍。
      const orphanKeys = new Set(orphanBuckets.map((bucket) => bucket.entry + '\u0000' + bucket.petId));
      const pets: MemoryBucketOverview[] = [];
      for (const [entry, byPet] of Object.entries(mem)) {
        if (!byPet || typeof byPet !== 'object') continue;
        for (const [petId, leaf] of Object.entries(byPet)) {
          if (orphanKeys.has(entry + '\u0000' + petId)) continue;
          const list = Array.isArray(leaf?.messages) ? leaf.messages : [];
          pets.push({
            petId,
            entry,
            rounds: Math.ceil(list.length / 2),
            messages: list.length,
            lastTs: Number(list[list.length - 1]?.ts ?? 0),
          });
        }
      }
      pets.sort(byPetId);
      const orphans = orphanBuckets
        // 只挑公开字段：残留桶将来多存什么都不会顺带漏出正文。
        .map(({ petId, entry, messages, lastTs }) => ({ petId, entry, messages, lastTs }))
        .sort(byPetId);
      return okResult({ ok: true, fileBytes, pets, orphans });
    } catch (e) {
      // 读盘异常（权限 / 设备错误）如实报错，不吐 500：与 /chat 的失败口径一致。
      return failResult('generate-error', e instanceof Error ? e.message : String(e));
    }
  }

  return undefined;
}
