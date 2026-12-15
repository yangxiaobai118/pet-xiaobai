/**
 * 入站消息的图片形状解析：把线上 JSON 的 `images`（`{mediaType, data}` 数组）变成通道层的
 * `InboundImage[]`。媒体类型白名单、规范 base64、张数与总字节上限全部复用 `image-attachment`，
 * 与 `/chat` 的 `attachments` 是同一份事实；这里只补「缺省 / 空数组 = 没带图」与错误文案。
 * 不做 IO、不落盘（落盘归桥接层的 `saveImage`）。
 * @module pet-xiaobai/src/host/assistant/image-input
 */
import { parseImageAttachments } from '../image-attachment.ts';
import type { InboundImage } from './channel.ts';

/** 解析结论；失败时 message 可直接作为 400 / bad-request 的文案。 */
export type ParsedInboundImages =
  { readonly ok: true; readonly images: readonly InboundImage[] } | { readonly ok: false; readonly message: string };

/**
 * 解析入站 JSON 的 `images`。
 *
 * 规则与 `/chat` 的 `attachments` 完全一致（见 {@link parseImageAttachments}）：
 * 每项 `{ mediaType, data }`，`data` 是规范 base64，最多 20 张、合计 200 MiB，
 * 任一张不合格整体拒绝。`undefined` 与空数组都按「没带图」处理。
 *
 * @param raw - 请求体里的 `images` 原值。
 * @returns 按顺序的入站图片，或一句可下发的失败文案。
 */
export function parseInboundImages(raw: unknown): ParsedInboundImages {
  if (raw === undefined) return { ok: true, images: [] };
  if (!Array.isArray(raw)) return { ok: false, message: 'images 必须是数组（每项 { mediaType, data }）' };
  if (raw.length === 0) return { ok: true, images: [] };
  const parsed = parseImageAttachments(raw);
  if (!parsed.ok) return { ok: false, message: 'images 不合法：' + parsed.message };
  return { ok: true, images: parsed.images.map((one) => ({ mediaType: one.mediaType, data: one.bytes })) };
}
