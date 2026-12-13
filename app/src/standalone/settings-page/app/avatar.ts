/**
 * 宠物头像行：预览当前头像、选图后压缩上传，成功即换版本号刷新预览（A1 迁移：`script/avatar.ts`）。
 *
 * 后端就是插件自己的 /logo 与 /pet-avatar——独立模式经 apply() 原样挂载，不另开接口。
 * 超长边的图会先缩到上限再编 PNG；已在上限内则原样上传，透明与动图都不掉。
 * 常量（logo 地址与长边上限）从启动数据取，不再靠模板插值。
 * @module pet-xiaobai/src/standalone/settings-page/app/avatar
 */

import { API, boot, make, setStatus, state, TOKEN } from './core.ts';

/** 头像版本号：每次上传成功自增，用来绕过浏览器缓存。 */
let avatarVersion = 1;

/** 头像请求地址：内置条目不带 `root`，文件宠物按素材根分。 */
export function avatarSrc(assetRoot: string | null | undefined): string {
  const root = String(assetRoot ?? '').trim();
  const query = root === '' ? '' : 'root=' + encodeURIComponent(root) + '&';
  return boot.logoUrl + '?' + query + 'v=' + avatarVersion;
}

/** 文件转 base64（去掉 data URL 前缀）。 */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

/** 超长边的图先缩到上限再编 PNG；已在上限内原样返回。 */
export async function encodeAvatar(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  if (longest <= boot.avatarMaxSide) return fileToBase64(file);
  const scale = boot.avatarMaxSide / longest;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持缩放这张图');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/png');
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

/**
 * 取头像并渲染。
 *
 * 不能把地址直接放进 `img src`：同源图片请求不带 Origin，打包版会把它判成文件来源而要令牌，结果是 403 裂图。
 * 所以带令牌 fetch 成 blob 再挂上去；取不到就留空白，预览失败不该挡住其它字段。
 */
export async function loadAvatar(image: HTMLImageElement, assetRoot: string): Promise<void> {
  try {
    const response = await fetch(avatarSrc(assetRoot), {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Pet-Xiaobai-Token': TOKEN },
    });
    if (!response.ok) return;
    const blob = await response.blob();
    const previous = image.dataset.blobUrl;
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(blob);
    image.dataset.blobUrl = url;
    image.src = url;
  } catch {
    // 预览失败保持空白。
  }
}

/** 上传头像：编码 → POST → 换版本号 → 重新取图。 */
export async function uploadAvatar(
  assetRoot: string,
  file: Blob,
  result: HTMLElement | null,
  image: HTMLImageElement,
): Promise<void> {
  setStatus(result, '正在上传…');
  try {
    const base64 = await encodeAvatar(file);
    const response = await fetch(API + '/pet-avatar?root=' + encodeURIComponent(assetRoot), {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Pet-Xiaobai-Token': TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64 }),
    });
    if (response.status === 403) throw new Error('打开凭据已失效。请从桌宠菜单重新打开设置。');
    const data: unknown = await response.json().catch(() => null);
    const record = (data ?? {}) as { ok?: unknown; message?: unknown };
    if (!data) throw new Error('本机接口没有返回结果，请重试。');
    if (record.ok !== true) throw new Error(typeof record.message === 'string' ? record.message : '上传失败');
    // 用自增而不是 Date.now()：同一毫秒内连着传两张时，版本号必须仍然变化。
    avatarVersion += 1;
    await loadAvatar(image, assetRoot);
    setStatus(result, '头像已更新。', 'ok');
  } catch (error) {
    setStatus(result, error instanceof Error ? error.message : String(error), 'error');
  }
}

/** 头像行：预览 + 上传按钮（内置条目只预览）。 */
export function avatarRow(pet: { assetRoot?: string } | null | undefined): HTMLElement {
  // 条目名就是素材根（/config 的 pets 上没有 assetRoot，那是客户端拍平时补的）。
  const assetRoot = pet?.assetRoot || state.entry;
  // pet/ 只归 pet pack：内置条目用包内 logo，只给预览不给上传，与服务端的拒绝保持一致。
  const editable = assetRoot !== 'main';
  const image = make('img', { class: 'avatarImg', alt: '头像' });
  void loadAvatar(image, editable ? assetRoot : '');
  const result = make('p', { class: 'status' });
  const children: HTMLElement[] = [
    make('p', {
      class: 'fieldHint',
      text: editable
        ? '头像按素材根保存，同一素材根的宠物共用一张；支持 PNG / JPEG / WebP / GIF，超过长边 ' +
          String(boot.avatarMaxSide) +
          ' 会自动缩小。'
        : '内置条目固定用包里的 logo，不能单独换；要给文件宠物换头像，请切到它所在的条目。',
    }),
  ];
  if (editable) {
    const input = make('input', {
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/gif',
      hidden: true,
    });
    const upload = make('button', { class: 'btn', type: 'button', text: '上传头像' });
    upload.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (file) void uploadAvatar(assetRoot, file, result, image);
    });
    children.push(upload, input);
  }
  children.push(result);
  return make('div', { class: 'avatarRow' }, [image, make('div', { class: 'avatarBox' }, children)]);
}
