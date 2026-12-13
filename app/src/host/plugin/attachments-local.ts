/**
 * 独立模式的本地附件服务（M4：让附图在独立模式里真的能用）。
 *
 * 为什么需要：`POST /chat` 的图片通道要宿主提供 `attachments` 服务，而独立模式没有 DSH，
 * 于是「附图」按钮与粘贴截图在独立模式里一律回「缺少附件服务」。这里用用户数据根下的
 * 一个目录补上同一份能力，形状与宿主一致（内容寻址、按 sha256 命名、无扩展名）。
 *
 * 安全边界：id 只接受 `sha256:` + 64 位小写 hex；磁盘路径由 id 现算，不接受外部传入的路径。
 *
 * @module pet-xiaobai/src/host/plugin/attachments-local
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import type { PetImageLocator, PetImageRef, PetImageSink } from '../image-attachment.ts';

/**
 * 单图上限：与 DSH 的 `@deepseek-ai/dsh-attachment-local` 一致（50 MiB）。
 *
 * 数值不是我拍的，是从 DSH 实装里读出来的：`DEFAULT_MAX_IMAGE_BYTES = 50 * 1024 * 1024`，
 * 同模块还有 `MAX_IMAGES_PER_MESSAGE = 20`、`MAX_MESSAGE_IMAGE_BYTES = 200 MiB`。
 * 前两个是「一条消息最多几张图 / 单张最大多少」的口径，多图改造会用到后两个常量。
 */
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

/** 附件 id 形状：`sha256:` + 64 位小写 hex。 */
const ATTACHMENT_ID = /^sha256:[a-f0-9]{64}$/;

/** 本地附件服务：既当 `PetImageSink` 用，也供取图端点定位文件。 */
export type LocalAttachmentStore = PetImageSink & {
  /** 附件目录（排查时用）。 */
  readonly dir: string;
  /** 本地实现一定有：按引用拿磁盘路径。 */
  readonly imageHostPath: (ref: PetImageLocator) => string | undefined;
};

/**
 * 造一个本地附件存储。
 *
 * @param dir - 存放目录（通常是 `<用户数据根>/attachments`）。
 * @returns 满足 `PetImageSink` 的存储；`saveImages` 内容寻址去重。
 */
export function createLocalAttachmentStore(dir: string): LocalAttachmentStore {
  /** 按 id 现算磁盘路径：只有合法 id 才会落到真实文件。 */
  const pathOf = (id: string): string | undefined => {
    if (!ATTACHMENT_ID.test(id)) return undefined;
    return join(dir, id.slice('sha256:'.length));
  };
  return {
    dir,
    imageLimits: { maxImageBytes: MAX_IMAGE_BYTES },
    async saveImages(inputs): Promise<readonly PetImageRef[]> {
      mkdirSync(dir, { recursive: true });
      const refs: PetImageRef[] = [];
      for (const input of inputs) {
        if (input.data.byteLength > MAX_IMAGE_BYTES) throw new Error('图片超出部署上限');
        const id = 'sha256:' + createHash('sha256').update(input.data).digest('hex');
        const file = pathOf(id);
        if (file === undefined) throw new Error('附件 id 非法');
        if (!existsSync(file)) writeFileSync(file, input.data);
        refs.push({
          attachmentId: id,
          mediaType: input.mediaType,
          bytes: input.data.byteLength,
          // 尺寸在客户端已算过并随消息一起存；服务端不重复解码（省一次图片库依赖）
          width: 0,
          height: 0,
        });
      }
      return refs;
    },
    imageHostPath(ref: PetImageLocator): string | undefined {
      const file = pathOf(ref.attachmentId);
      return file !== undefined && existsSync(file) ? file : undefined;
    },
  };
}

/**
 * 读一张附件的字节（给需要自己解码的调用方）。
 *
 * @param store - 本地附件存储。
 * @param id - 附件 id。
 * @returns 文件字节；不存在或 id 非法时 undefined。
 */
export function readLocalAttachment(store: LocalAttachmentStore, id: string): Uint8Array | undefined {
  const file = store.imageHostPath({ attachmentId: id } as PetImageLocator);
  if (file === undefined) return undefined;
  return readFileSync(file);
}
