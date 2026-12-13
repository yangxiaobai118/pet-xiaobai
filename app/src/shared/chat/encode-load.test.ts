/**
 * 图片解码的降级链（M4：两个渲染面的 CSP 不一样）。
 *
 * 设置页的 CSP 只放 `blob:`，桌面 helper 只放 `data:`——只走其中一条，另一面就会稳定失败，
 * 表现为用户看到的「这个文件解不出图片」。这里用桩把两条路都模拟一遍。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { loadImage } from './encode.ts';

/** 造一个假 File（只要 size/type/arrayBuffer 够用）。 */
function fakeFile(type = 'image/png', size = 2048): File {
  return { type, size, arrayBuffer: async () => new ArrayBuffer(size) } as unknown as File;
}

interface Harness {
  /** 记录被尝试过的地址前缀。 */
  readonly tried: string[];
  restore(): void;
}

/** 用桩模拟「哪条路能成功」。 */
function harness(options: { blobWorks: boolean; dataWorks: boolean }): Harness {
  const tried: string[] = [];
  const g = globalThis as unknown as Record<string, unknown>;
  const originalImage = g.Image;
  const originalURL = g.URL;
  const originalReader = g.FileReader;

  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 800;
    naturalHeight = 600;
    set src(value: string) {
      tried.push(value.slice(0, 5));
      const ok = value.startsWith('blob:') ? options.blobWorks : options.dataWorks;
      setTimeout(() => (ok ? this.onload?.() : this.onerror?.()), 0);
    }
  }
  g.Image = FakeImage;
  g.URL = Object.assign(function () {}, {
    createObjectURL: () => 'blob:fake',
    revokeObjectURL: () => undefined,
  });
  class FakeReader {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    result: string | null = null;
    readAsDataURL(): void {
      this.result = 'data:image/png;base64,AAAA';
      setTimeout(() => this.onload?.(), 0);
    }
  }
  g.FileReader = FakeReader;

  return {
    tried,
    restore: () => {
      g.Image = originalImage;
      g.URL = originalURL;
      g.FileReader = originalReader;
    },
  };
}

describe('loadImage —— 两条 CSP 都能走通', () => {
  test('设置页（放 blob:）：走 objectURL 就能成功，不需要 data URL', async () => {
    const kit = harness({ blobWorks: true, dataWorks: false });
    try {
      const img = await loadImage(fakeFile());
      assert.equal(img.naturalWidth, 800);
      assert.deepEqual(kit.tried, ['blob:']);
    } finally {
      kit.restore();
    }
  });

  test('桌面 helper（只放 data:）：objectURL 被拦后自动降级到 data URL', async () => {
    const kit = harness({ blobWorks: false, dataWorks: true });
    try {
      const img = await loadImage(fakeFile());
      assert.equal(img.naturalWidth, 800);
      assert.deepEqual(kit.tried, ['blob:', 'data:']);
    } finally {
      kit.restore();
    }
  });

  test('两条都不行：报错里带上类型与大小，便于用户与排障者判断', async () => {
    const kit = harness({ blobWorks: false, dataWorks: false });
    try {
      await assert.rejects(() => loadImage(fakeFile('image/webp', 4096)), /解不出图片（image\/webp，4 KB）/);
    } finally {
      kit.restore();
    }
  });
});
