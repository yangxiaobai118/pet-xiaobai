/**
 * 独立模式的宠物页（`/pet/`）：让配置里的 `display=web` 在独立应用里也有「浏览器那一半」。
 *
 * 为什么要有它：独立应用只提供 `/`（状态 JSON）与 `/standalone-ai/`（设置页），没有任何页面渲染宠物，
 * `display` 的 `web` 档因此形同虚设。这里给一个**自包含**页面：2 秒轮询 `GET /pet-xiaobai/state`，
 * 画名字 / 立绘 / 气泡；点一下宠物发一次交互。
 *
 * 必须始终成立：
 * 1. **不写内联脚本与样式**（CSP `default-src 'none'`）：HTML 只引 `/pet/pet.css` 与 `/pet/pet.js`；
 * 2. **只读 GET 不需要令牌**（`request-security` 的 `publicRead` 放行这三条），写动作要令牌——
 *    页面从地址片段 `#token=` 取，拿不到就提示「从桌宠右键菜单打开」；
 * 3. **只监听回环**：这里不做出网、不做跨域，页面与 API 同源。
 * @module pet-xiaobai/src/standalone/pet-page
 */

/** 轮询间隔（ms）：与设置页/桌面端的 1–2 秒节拍一致。 */
export const PET_PAGE_POLL_MS = 2000;

/** 宠物页 HTML（不含内联脚本/样式）。 */
export const petPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>桌宠</title><link rel="icon" type="image/png" href="/standalone-ai/icon.png"><link rel="stylesheet" href="/pet/pet.css">
<script src="/pet/pet.js" defer></script></head><body>
<main class="stage">
<div class="bubble" id="bubble" hidden></div>
<div class="petWrap" id="pet-wrap" role="button" tabindex="0" aria-label="点一下桌宠">
<img class="pet" id="pet" alt="桌宠" hidden>
<div class="placeholder" id="placeholder">正在找桌宠…</div>
</div>
<p class="name" id="name"></p>
<p class="hint" id="hint">点一下桌宠，它会回应你。</p>
</main>
<noscript>需要启用 JavaScript 才能看到桌宠。</noscript>
</body></html>`;

/** 宠物页样式（独立文件：CSP 不允许内联 style）。 */
export const petPageCss = `:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:transparent;
font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2328}
.stage{position:relative;display:flex;flex-direction:column;align-items:center;gap:12px;padding:24px}
.bubble{max-width:min(560px,80vw);padding:10px 14px;border-radius:14px;background:#fff;
border:1px solid #e3e6ea;box-shadow:0 6px 20px rgba(15,23,42,.08);white-space:pre-wrap;word-break:break-word}
.petWrap{position:relative;display:grid;place-items:center;min-width:180px;min-height:180px;
cursor:pointer;user-select:none;-webkit-user-select:none}
.pet{max-width:min(360px,70vw);max-height:52vh;image-rendering:auto;transition:transform .12s ease}
.petWrap:active .pet{transform:scale(.96)}
.placeholder{font-size:13px;color:#6b7280}
.name{margin:0;font-weight:600}
.hint{margin:0;font-size:12px;color:#6b7280}
@media (prefers-color-scheme:dark){body{color:#e6edf3}.bubble{background:#161b22;border-color:#30363d}
.placeholder,.hint{color:#9aa4af}}`;

/** 宠物页脚本（独立文件：CSP 不允许内联 script）。 */
export const petPageJs = `(function () {
  var POLL_MS = ${String(PET_PAGE_POLL_MS)};
  var TOKEN = new URLSearchParams(location.hash.slice(1)).get('token') || '';
  var bubble = document.getElementById('bubble');
  var image = document.getElementById('pet');
  var placeholder = document.getElementById('placeholder');
  var nameEl = document.getElementById('name');
  var hint = document.getElementById('hint');
  var petId = '';

  function text(value) {
    return typeof value === 'string' ? value : '';
  }

  function showBubble(value) {
    if (!bubble) return;
    if (value === '') { bubble.hidden = true; bubble.textContent = ''; return; }
    bubble.textContent = value;
    bubble.hidden = false;
  }

  function render(state) {
    var pets = Array.isArray(state && state.pets) ? state.pets : [];
    var pet = pets[0] || (state && state.pet) || null;
    if (!pet) { placeholder.textContent = '还没有桌宠，先去设置里加一只。'; return; }
    var id = text(pet.id);
    if (id !== '' && id !== petId) {
      petId = id;
      image.src = '/pet-xiaobai/pet-avatar?pet=' + encodeURIComponent(id);
      image.hidden = false;
      placeholder.hidden = true;
      placeholder.textContent = '';
    }
    nameEl.textContent = text(pet.name);
    showBubble(text(state && state.bubble) || text(state && state.notification));
  }

  function poll() {
    fetch('/pet-xiaobai/state', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (state) { if (state) render(state); })
      .catch(function () { placeholder.textContent = '连不上本机服务，稍后重试…'; });
  }

  function poke() {
    if (petId === '') return;
    if (TOKEN === '') {
      hint.textContent = '交互需要打开凭据：请从桌宠右键菜单重新打开本页。';
      return;
    }
    hint.textContent = '它看到了。';
    fetch('/pet-xiaobai/interaction?pet=' + encodeURIComponent(petId), {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'X-Pet-Xiaobai-Token': TOKEN },
      body: '{}'
    }).catch(function () { hint.textContent = '这次交互没送出去。'; });
  }

  var wrap = document.getElementById('pet-wrap');
  if (wrap) {
    wrap.addEventListener('click', poke);
    wrap.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); poke(); }
    });
  }
  image.addEventListener('error', function () {
    image.hidden = true;
    placeholder.hidden = false;
    placeholder.textContent = '这只桌宠还没有头像素材。';
  });

  poll();
  setInterval(poll, POLL_MS);
})();`;
