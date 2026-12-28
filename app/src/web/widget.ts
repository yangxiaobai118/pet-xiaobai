/**
 * 公开网页的宠物 widget：一个经典脚本，挂到任意网站页面里。
 *
 * 用法（站点全站 layout 加一次即可）：
 *   <script src="https://pet.soulcold.com/web/pet-widget.js"
 *           data-api="https://pet.soulcold.com" defer></script>
 *
 * 脚本只操作自己的 Shadow DOM；API 只访问 `/web/*`，不接触站点 DOM 与站点脚本的全局状态。
 * 会话靠 HttpOnly cookie（同站子域）或同源反代；位置 / 开关状态放 localStorage。
 * 这是普通脚本而非 ESM：tsdown 产物包一层 IIFE，页面刷新重复加载由全局标记挡住。
 * @module pet-xiaobai/src/web/widget
 */

interface WidgetPet {
  id?: string;
  name?: string;
  size?: number;
  entry?: string;
}

interface WidgetConfig {
  ok: boolean;
  pet?: WidgetPet;
  avatarUrl?: string;
  idleUrl?: string | null;
  chatAvailable?: boolean;
  notice?: string;
  limits?: { maxInputChars?: number; historyRounds?: number };
  endpoints?: { session?: string; history?: string; chat?: string; chatStream?: string };
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  left: number;
  top: number;
  moved: boolean;
}

interface WidgetGlobal {
  __petXiaobaiWebWidget?: boolean;
  PetXiaobaiWebWidget?: {
    open?: () => void;
    close?: () => void;
    toggle?: () => void;
  };
}

(() => {
  const win = window as Window & WidgetGlobal;
  if (win.__petXiaobaiWebWidget === true) return;

  const currentScript = document.currentScript as HTMLScriptElement | null;
  const scriptSrc = currentScript?.src !== undefined && currentScript.src !== '' ? currentScript.src : '';
  const declaredApi = currentScript?.dataset.api?.trim() ?? '';
  const fallbackOrigin = window.location.origin;
  let apiBase = declaredApi !== '' ? declaredApi : scriptSrc !== '' ? new URL(scriptSrc).origin : fallbackOrigin;
  apiBase = apiBase.replace(/\/+$/, '');
  if (apiBase === '') {
    // 页面在 file:// 或极老浏览器里没有可用的 origin：静默退出，不给站点制造异常。
    return;
  }
  const endpoint = (path: string): string => apiBase + path;

  const host = document.createElement('div');
  host.id = 'pet-xiaobai-web-root';
  host.setAttribute('data-pet-xiaobai', '');
  let shadow: ShadowRoot;
  try {
    shadow = host.attachShadow({ mode: 'open' });
  } catch {
    return;
  }
  const styleLink = document.createElement('link');
  styleLink.rel = 'stylesheet';
  styleLink.href = endpoint('/web/pet-widget.css');
  shadow.appendChild(styleLink);

  const dock = document.createElement('div');
  dock.className = 'pet-dock';
  // 全部是固定模板，不含任何服务端 / 用户文本；动态内容一律走 textContent。
  dock.innerHTML =
    '<div class="pet-bubble" hidden></div>' +
    '<section class="pet-panel" hidden role="dialog" aria-label="和桌宠聊天">' +
    '  <div class="pet-head"><span class="pet-head-name"></span>' +
    '    <button type="button" class="pet-close" aria-label="关闭聊天">×</button></div>' +
    '  <div class="pet-messages" role="log" aria-live="polite"></div>' +
    '  <form class="pet-form">' +
    '    <textarea class="pet-input" rows="1" maxlength="2000" placeholder="说点什么…" aria-label="消息"></textarea>' +
    '    <button type="submit" class="pet-send">发送</button>' +
    '  </form>' +
    '  <div class="pet-foot" hidden></div>' +
    '</section>' +
    '<button type="button" class="pet-stage" aria-label="点一下桌宠，打开聊天">' +
    '  <video class="pet-media pet-video" muted loop playsinline autoplay hidden></video>' +
    '  <img class="pet-media pet-avatar" alt="" hidden>' +
    '</button>';
  shadow.appendChild(dock);

  const bubbleEl = dock.querySelector('.pet-bubble') as HTMLDivElement;
  const panelEl = dock.querySelector('.pet-panel') as HTMLElement;
  const headNameEl = dock.querySelector('.pet-head-name') as HTMLSpanElement;
  const closeEl = dock.querySelector('.pet-close') as HTMLButtonElement;
  const messagesEl = dock.querySelector('.pet-messages') as HTMLDivElement;
  const formEl = dock.querySelector('.pet-form') as HTMLFormElement;
  const inputEl = dock.querySelector('.pet-input') as HTMLTextAreaElement;
  const sendEl = dock.querySelector('.pet-send') as HTMLButtonElement;
  const footEl = dock.querySelector('.pet-foot') as HTMLDivElement;
  const stageEl = dock.querySelector('.pet-stage') as HTMLButtonElement;
  const videoEl = dock.querySelector('.pet-video') as HTMLVideoElement;
  const avatarEl = dock.querySelector('.pet-avatar') as HTMLImageElement;

  let config: WidgetConfig | null = null;
  let chatAvailable = true;
  let panelOpen = false;
  let busy = false;
  let history: ChatMessage[] = [];
  let bubbleTimer: number | undefined;
  let drag: DragState | undefined;
  let suppressClick = false;
  let storageKey = 'pet-xiaobai:web-widget:v1';

  const readStorage = (): { left?: number; top?: number } => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) return {};
      const parsed = JSON.parse(raw) as { left?: unknown; top?: unknown };
      return {
        ...(typeof parsed.left === 'number' && Number.isFinite(parsed.left) ? { left: parsed.left } : {}),
        ...(typeof parsed.top === 'number' && Number.isFinite(parsed.top) ? { top: parsed.top } : {}),
      };
    } catch {
      return {};
    }
  };

  const saveStorage = (): void => {
    try {
      const rect = dock.getBoundingClientRect();
      window.localStorage.setItem(storageKey, JSON.stringify({ left: rect.left, top: rect.top }));
    } catch {
      // 隐私模式 / 存储禁用：位置不持久化即可，不阻断使用。
    }
  };

  const showBubble = (text: string, ms = 4200): void => {
    if (text === '' || panelOpen) return;
    bubbleEl.textContent = text;
    bubbleEl.hidden = false;
    if (bubbleTimer !== undefined) window.clearTimeout(bubbleTimer);
    if (ms > 0) {
      bubbleTimer = window.setTimeout(() => {
        bubbleEl.hidden = true;
        bubbleTimer = undefined;
      }, ms);
    }
  };

  const hideBubble = (): void => {
    bubbleEl.hidden = true;
    if (bubbleTimer !== undefined) {
      window.clearTimeout(bubbleTimer);
      bubbleTimer = undefined;
    }
  };

  const clampToViewport = (): void => {
    const rect = dock.getBoundingClientRect();
    const width = Math.max(120, rect.width);
    const height = Math.max(80, rect.height);
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    const left = Math.min(Math.max(8, rect.left), maxLeft);
    const top = Math.min(Math.max(8, rect.top), maxTop);
    dock.style.left = left + 'px';
    dock.style.top = top + 'px';
    dock.style.right = 'auto';
    dock.style.bottom = 'auto';
  };

  const applyPosition = (): void => {
    const saved = readStorage();
    if (saved.left === undefined || saved.top === undefined) return;
    dock.style.left = saved.left + 'px';
    dock.style.top = saved.top + 'px';
    dock.style.right = 'auto';
    dock.style.bottom = 'auto';
  };

  const renderEmpty = (text: string): void => {
    messagesEl.textContent = '';
    const empty = document.createElement('div');
    empty.className = 'pet-empty';
    empty.textContent = text;
    messagesEl.appendChild(empty);
  };

  const appendMessage = (role: 'user' | 'assistant', content: string, typing = false): HTMLDivElement => {
    const empty = messagesEl.querySelector('.pet-empty');
    if (empty) empty.remove();
    const node = document.createElement('div');
    node.className = 'pet-msg ' + role + (typing ? ' typing' : '');
    node.textContent = content;
    messagesEl.appendChild(node);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return node;
  };

  const renderHistory = (): void => {
    if (history.length === 0) {
      renderEmpty(chatAvailable ? '和' + petName() + '打个招呼吧～' : '管理员还没有配置模型，暂时只能看看我。');
      return;
    }
    messagesEl.textContent = '';
    for (const message of history) appendMessage(message.role, message.content);
  };

  const petName = (): string => {
    const name = config?.pet?.name;
    return typeof name === 'string' && name.trim() !== '' ? name.trim() : '桌宠';
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    sendEl.disabled = value || !chatAvailable;
    inputEl.disabled = value || !chatAvailable;
  };

  const placePanel = (): void => {
    if (!panelOpen) return;
    // 默认在宠物上方；宠物被拖到屏幕顶部、上方放不下时，翻到宠物下方。
    panelEl.classList.remove('below');
    const rect = dock.getBoundingClientRect();
    if (rect.top - panelEl.offsetHeight - 10 < 8) panelEl.classList.add('below');
  };

  const openPanel = (): void => {
    if (panelOpen) return;
    panelOpen = true;
    hideBubble();
    panelEl.hidden = false;
    window.requestAnimationFrame(() => {
      placePanel();
      if (chatAvailable) inputEl.focus();
    });
  };

  const closePanel = (): void => {
    if (!panelOpen) return;
    panelOpen = false;
    panelEl.hidden = true;
    inputEl.blur();
  };

  const togglePanel = (): void => {
    if (panelOpen) closePanel();
    else if (!chatAvailable) showBubble('管理员还没有配置模型，晚点再来找我聊天吧。');
    else openPanel();
  };

  const loadHistory = async (): Promise<void> => {
    try {
      const response = await fetch(endpoint('/web/history'), {
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) return;
      const body = (await response.json()) as { ok?: boolean; messages?: unknown };
      if (body.ok !== true || !Array.isArray(body.messages)) return;
      history = body.messages
        .filter((one): one is ChatMessage => {
          const item = one as { role?: unknown; content?: unknown };
          return (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string';
        })
        .map((one) => ({ role: one.role, content: one.content }));
    } catch {
      // 历史只是体验增强；失败时聊天仍可发送，服务端仍会建立会话。
    }
  };

  const parseSseBlock = (block: string): unknown => {
    const lines = block.split('\n');
    const data: string[] = [];
    for (const line of lines) {
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length === 0) return undefined;
    try {
      return JSON.parse(data.join('\n')) as unknown;
    } catch {
      return undefined;
    }
  };

  const setTextareaHeight = (): void => {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(96, Math.max(36, inputEl.scrollHeight)) + 'px';
  };

  const sendMessage = async (text: string): Promise<void> => {
    if (busy) return;
    if (!chatAvailable) {
      showBubble('管理员还没有配置模型，晚点再来找我聊天吧。');
      return;
    }
    setBusy(true);
    history.push({ role: 'user', content: text });
    if (history.length > 40) history = history.slice(-40);
    appendMessage('user', text);
    const replyEl = appendMessage('assistant', '', true);
    let replyText = '';
    let finished = false;

    const finish = (finalText: string): void => {
      finished = true;
      replyEl.classList.remove('typing');
      const textOut = finalText !== '' ? finalText : replyText;
      if (textOut === '' && replyEl.textContent === '') replyEl.remove();
      if (textOut !== '') {
        history.push({ role: 'assistant', content: textOut });
        if (history.length > 40) history = history.slice(-40);
      }
      messagesEl.scrollTop = messagesEl.scrollHeight;
    };

    try {
      const response = await fetch(endpoint('/web/chat/stream'), {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) {
        let message = '暂时无法回答，请稍后再试。';
        try {
          const body = (await response.json()) as { message?: unknown };
          if (typeof body.message === 'string' && body.message !== '') message = body.message;
        } catch {
          // 服务端只是回了一个非 JSON；沿用通用提示。
        }
        replyEl.textContent = message;
        replyEl.classList.remove('typing');
        return;
      }
      if (!response.body) {
        replyEl.textContent = '浏览器不支持流式回答，请刷新页面再试。';
        replyEl.classList.remove('typing');
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamError = '';
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        let index = buffer.indexOf('\n\n');
        while (index >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const event = parseSseBlock(block) as { type?: unknown; text?: unknown; message?: unknown } | undefined;
          if (event?.type === 'delta' && typeof event.text === 'string') {
            replyText += event.text;
            replyEl.classList.remove('typing');
            replyEl.textContent = replyText;
            messagesEl.scrollTop = messagesEl.scrollHeight;
          } else if (event?.type === 'done') {
            if (replyText === '' && typeof event.text === 'string') replyText = event.text;
            finish(typeof event.text === 'string' && event.text !== '' ? event.text : replyText);
          } else if (event?.type === 'error') {
            streamError = typeof event.message === 'string' ? event.message : '暂时无法回答，请稍后再试。';
          }
          index = buffer.indexOf('\n\n');
        }
      }
      if (!finished) {
        replyEl.classList.remove('typing');
        if (streamError !== '') {
          replyEl.textContent = streamError;
        } else if (replyText !== '') {
          finish(replyText);
        } else {
          replyEl.textContent = '回答中断了，请再试一次。';
        }
      }
    } catch {
      replyEl.classList.remove('typing');
      if (replyEl.textContent === '') replyEl.textContent = '连不上服务，请稍后再试。';
    } finally {
      setBusy(false);
      inputEl.focus();
    }
  };

  /** 应用公开宠物配置：名字、头像、待机动画与聊天可用性。 */
  const applyConfig = (): void => {
    const cfg = config;
    if (!cfg) return;
    chatAvailable = cfg.chatAvailable !== false;
    const name =
      cfg.pet?.name !== undefined && String(cfg.pet.name).trim() !== '' ? String(cfg.pet.name).trim() : '桌宠';
    headNameEl.textContent = name;
    stageEl.setAttribute('aria-label', '点一下' + name + '，打开聊天');
    const configuredSize = Number(cfg.pet?.size);
    const width = Math.min(
      180,
      Math.max(96, Math.round((Number.isFinite(configuredSize) ? configuredSize : 462) * 0.38)),
    );
    dock.style.setProperty('--pw-pet-width', width + 'px');
    const maxInput = Number(cfg.limits?.maxInputChars);
    if (Number.isFinite(maxInput) && maxInput > 0) inputEl.maxLength = Math.min(8000, Math.floor(maxInput));
    if (typeof cfg.notice === 'string' && cfg.notice.trim() !== '') {
      footEl.textContent = cfg.notice.trim();
      footEl.hidden = false;
    }
    const avatarUrl = typeof cfg.avatarUrl === 'string' && cfg.avatarUrl !== '' ? endpoint(cfg.avatarUrl) : '';
    const idleUrl = typeof cfg.idleUrl === 'string' && cfg.idleUrl !== '' ? endpoint(cfg.idleUrl) : '';
    avatarEl.alt = name;
    let avatarShown = false;
    const showAvatar = (): void => {
      if (avatarUrl === '') return;
      avatarEl.src = avatarUrl;
      avatarEl.hidden = false;
      avatarShown = true;
      videoEl.hidden = true;
    };
    avatarEl.addEventListener('load', () => {
      if (videoEl.hidden) avatarEl.hidden = false;
    });
    avatarEl.addEventListener('error', () => {
      avatarEl.hidden = true;
      if (videoEl.hidden) showBubble('我的头像加载失败…');
    });
    if (idleUrl !== '') {
      videoEl.src = idleUrl;
      if (avatarUrl !== '') videoEl.poster = avatarUrl;
      videoEl.addEventListener('error', () => {
        videoEl.hidden = true;
        showAvatar();
      });
      videoEl.addEventListener('playing', () => {
        videoEl.hidden = false;
        avatarEl.hidden = true;
      });
      videoEl.hidden = false;
      // 视频加载前用头像兜底；能播时由 playing 事件切到视频。
      if (avatarUrl !== '') {
        avatarEl.src = avatarUrl;
        avatarEl.hidden = false;
      }
    } else {
      showAvatar();
    }
    if (!avatarShown && idleUrl === '') showBubble('我的外观还没配置好…');
    if (!chatAvailable) {
      setBusy(false);
      inputEl.placeholder = '管理员还没有配置模型';
    }
    if (history.length === 0) renderHistory();
    showBubble('我是' + name + '，点我聊天～');
  };

  const loadConfig = async (): Promise<void> => {
    const response = await fetch(endpoint('/web/config'), {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('config failed');
    const body = (await response.json()) as WidgetConfig;
    if (body.ok !== true) throw new Error('config not ok');
    config = body;
    if (typeof body.pet?.id === 'string' && body.pet.id !== '') {
      storageKey = 'pet-xiaobai:web-widget:v1:' + body.pet.id;
    }
    applyConfig();
    await loadHistory();
    renderHistory();
    applyPosition();
    window.requestAnimationFrame(clampToViewport);
  };

  // ---- 拖拽 / 点击 ----
  stageEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: dock.getBoundingClientRect().left,
      top: dock.getBoundingClientRect().top,
      moved: false,
    };
    try {
      stageEl.setPointerCapture(event.pointerId);
    } catch {
      // 某些嵌入式浏览器不支持 capture；后续仍能收到 pointermove。
    }
    dock.classList.add('dragging');
  });
  stageEl.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    const rect = dock.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - Math.max(120, rect.width) - 8);
    const maxTop = Math.max(8, window.innerHeight - Math.max(80, rect.height) - 8);
    dock.style.left = Math.min(Math.max(8, drag.left + dx), maxLeft) + 'px';
    dock.style.top = Math.min(Math.max(8, drag.top + dy), maxTop) + 'px';
    dock.style.right = 'auto';
    dock.style.bottom = 'auto';
    if (panelOpen) placePanel();
  });
  const finishDrag = (event: PointerEvent): void => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const moved = drag.moved;
    drag = undefined;
    dock.classList.remove('dragging');
    try {
      stageEl.releasePointerCapture(event.pointerId);
    } catch {
      // 没有 capture 时释放会抛错，忽略。
    }
    if (moved) {
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 0);
      saveStorage();
    }
  };
  stageEl.addEventListener('pointerup', finishDrag);
  stageEl.addEventListener('pointercancel', finishDrag);
  stageEl.addEventListener('click', () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    togglePanel();
  });

  closeEl.addEventListener('click', closePanel);
  formEl.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = inputEl.value.trim();
    if (text === '' || busy) return;
    inputEl.value = '';
    setTextareaHeight();
    void sendMessage(text);
  });
  inputEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      formEl.requestSubmit();
    }
  });
  inputEl.addEventListener('input', setTextareaHeight);
  window.addEventListener('resize', () => {
    window.requestAnimationFrame(() => {
      if (panelOpen || readStorage().left !== undefined) clampToViewport();
      if (panelOpen) placePanel();
    });
  });
  window.addEventListener('beforeunload', () => {
    if (busy) {
      setBusy(false);
    }
  });

  win.PetXiaobaiWebWidget = {
    open: openPanel,
    close: closePanel,
    toggle: togglePanel,
  };

  document.documentElement.appendChild(host);
  win.__petXiaobaiWebWidget = true;
  void loadConfig().catch(() => {
    // API 不可达 / 配置未开启：静默撤销，别让站点页面上凭空多一个空节点。
    host.remove();
    win.__petXiaobaiWebWidget = false;
    delete win.PetXiaobaiWebWidget;
  });
})();
