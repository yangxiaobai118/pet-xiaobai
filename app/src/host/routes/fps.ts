/**
 * 帧率上报与读取：`POST /fps` 收渲染端样本，`GET /fps` 读聚合读数。
 *
 * 为什么单开一个端点而不是塞进 `/state`：这是**验收指标**，不是页面的轮询数据——塞进 S 会让
 * 每个 1s 轮询都带一份帧率，且要改前端类型；单端点还能被排障脚本一条命令读到。
 * 为什么只做协议校验：帧率的含义（窗口多长、抖动多少算差）属于采样端与验收口径，宿主只存数字。
 * 失败一律 HTTP 200 + 失败实体；方法错由协议构造器给真实状态码。
 * @module pet-xiaobai/src/host/routes/fps
 */
import { type RouteResult } from '../http.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { failResult, invalidJson, methodNotAllowed, okResult } from './result.ts';

/** 帧率上限：桌面窗口不可能超过显示刷新率太多。超过按坏请求处理，不污染窗口均值。 */
const FPS_MAX = 240;

/** 宠物 id 的最大长度：只用于分栏，不是标识符校验。 */
const PET_ID_MAX = 64;

/** 帧率领域：未命中返回 undefined，命中返回应答。 */
export async function handleFpsRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { body, method, rest } = input;
  // 写成与字面量的相等判断：check-openapi 按这种写法收集宿主实现的路由
  const isFps = rest === 'fps';
  if (!isFps) return undefined;

  if (method === 'GET') return okResult({ ok: true, ...deps.fps.snapshot() });
  if (method !== 'POST') return methodNotAllowed();

  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? '');
  } catch {
    return invalidJson();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalidJson();
  const payload = parsed as { fps?: unknown; petId?: unknown };
  // 数字与「非空数字字符串」都收（渲染端可能把值 JSON 化成字符串）；
  // 其余一律坏请求——Number(null)/Number('') 都会算出 0，不先挡掉就会把空值统计成「0 fps」。
  const raw = payload.fps;
  const fps = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(fps) || fps < 0 || fps > FPS_MAX) {
    return failResult('bad-request', `fps 必须是 0..${FPS_MAX} 之间的数字`);
  }
  const petId = typeof payload.petId === 'string' ? payload.petId.trim().slice(0, PET_ID_MAX) : '';

  const first = deps.fps.snapshot().samples === 0;
  const reading = deps.fps.report(petId, fps);
  // 每只宠物约 2s 一拍：首拍进 info（让排查日志里能看到埋点确实活着），之后只进 debug。
  const line = `[pet-xiaobai] 渲染端帧率 pet=${petId || '(未标注)'} fps=${fps}`;
  if (first) deps.log.info(line + '（首拍）');
  else deps.log.debug(line);
  return okResult({ ok: true, petId, ...reading });
}
