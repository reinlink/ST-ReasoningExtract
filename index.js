/**
 * 扩展入口：把纯逻辑层 extract.js 接到 SillyTavern 的消息数据、消息按钮与悬浮设置面板上。
 * 所有 DOM 访问先判空，事件回调统一兜底，异常只记日志，不能打断 ST 主流程。
 */

import { getContext, extension_settings } from '../../../extensions.js';
import { saveSettings, saveSettingsDebounced, updateMessageBlock } from '../../../../script.js';
import { extractFromReasoning, hashText, normalizeConfig, shouldSkipExtract, stripLeadingCot } from './extract.js';

const SETTINGS_KEY = 'reasoningExtract';
const CLEAR_BUTTON_CLASS = 'rxe-clear-reasoning';
const ARMED_CLASS = 'rxe-armed';
/** 二次确认的自动解除时间：够点第二下，也不会一直挂着 */
const ARMED_TIMEOUT = 3000;
/** 位移小于这个值算点击，否则算拖动；手指抖动比鼠标大，阈值放宽 */
const DRAG_THRESHOLD = 5;
const TOUCH_DRAG_THRESHOLD = 12;
/** pointerup 已经处理过开关后，紧随其后的那次 click 要忽略多久（毫秒） */
const TAP_CLICK_GUARD_MS = 700;
const FAB_ROOT_ID = 'rxe-fab-root';
const SETTINGS_TEMPLATE = './settings.html';
const VIEWPORT_EDGE = 8;
const PANEL_GAP = 8;
const PANEL_MAX_WIDTH = 380;
/** 窄到这个宽度就当手机，面板改贴底抽屉 */
const MOBILE_BREAKPOINT = 600;

/** 事件名字面量：eventTypes 常量缺失时的回退 */
const EVENT_FALLBACK = {
    MESSAGE_RECEIVED: 'message_received',
    CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
    CHAT_ID_CHANGED: 'chat_id_changed',
    MORE_MESSAGES_LOADED: 'more_messages_loaded',
    CHAT_LOADED: 'chatLoaded',
};

/**
 * 两个标签块的字段名不同，集中成一张表，避免每处都写一遍 if。
 * selectId 同时是那一行按钮 id 的前缀（_new / _rename / _delete）。
 */
const PROFILE_SPECS = {
    body: { listKey: 'bodyProfiles', idKey: 'bodyProfileId', selectId: 'rxe_body_profile', rowClass: 'rxe-row-body' },
    thinking: { listKey: 'thinkingProfiles', idKey: 'thinkingProfileId', selectId: 'rxe_thinking_profile', rowClass: 'rxe-row-think' },
};
const PROFILE_KINDS = Object.keys(PROFILE_SPECS);

let initialized = false;
let floatingBound = false;
let panelBound = false;
let panelLoading = false;
/** 当前指针拖动状态，null 表示没有按下 */
let fabDrag = null;
/** 上一次指针序列是否真的拖动过：拖动松手后浏览器还会补一个 click，得吞掉 */
let fabDragged = false;
/** 上一次由 pointerup 完成的开关时间，用来忽略同一手势多出来的 click */
let lastTapToggleAt = 0;

/* ------------------------------ 通用工具 ------------------------------ */

/** 事件回调兜底：设置面板与消息按钮的异常都不允许冒泡到 ST */
function guard(fn) {
    return event => {
        try {
            fn(event);
        } catch (err) {
            console.warn('[rxe] 事件处理失败', err);
        }
    };
}

function toast(kind, message) {
    try {
        const fn = globalThis.toastr?.[kind];
        if (typeof fn === 'function') {
            fn.call(globalThis.toastr, message);
        }
    } catch (err) {
        console.warn('[rxe] 提示条不可用', err);
    }
}

function newId(prefix) {
    const uuid = globalThis.crypto?.randomUUID?.();
    return uuid
        ? prefix + '-' + uuid
        : prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/* ------------------------------ 配置读写 ------------------------------ */

function getConfig() {
    const raw = extension_settings[SETTINGS_KEY];
    if (!raw || typeof raw !== 'object') {
        extension_settings[SETTINGS_KEY] = normalizeConfig(undefined);
    }
    return normalizeConfig(extension_settings[SETTINGS_KEY]);
}

/**
 * @param {object} config
 * @param {{immediate?: boolean}} [options] 切配置组这类“改完就想立刻关页面”的操作走立即保存，不吃防抖延迟
 */
function saveConfig(config, { immediate = false } = {}) {
    extension_settings[SETTINGS_KEY] = normalizeConfig(config);
    try {
        if (immediate) {
            void saveSettings();
        } else {
            saveSettingsDebounced();
        }
    } catch (err) {
        console.warn('[rxe] 保存设置失败', err);
    }
}

/** clearReasoning 依赖两个前置开关，任一关闭时强制作废 */
function commitConfig(config) {
    if (!(config.bodyExtract && config.cotExtract)) {
        config.clearReasoning = false;
    }
    saveConfig(config);
    syncSwitchUi(config);
}

/** 当前选中的配置组；id 指向不存在的组时 normalizeConfig 已纠到第一个 */
function activeProfile(config, kind) {
    const spec = PROFILE_SPECS[kind];
    const list = config[spec.listKey] ?? [];
    return list.find(profile => profile.id === config[spec.idKey]) ?? list[0] ?? null;
}

/** 增删改一律走 profiles[i].tags：bodyTags 只是当次解析的快照，保存后换成新数组就与配置组脱钩了 */
function activeTags(config, kind) {
    return activeProfile(config, kind)?.tags ?? [];
}

/** 补全设置也存在思考标签配置组里：改完必须写回当前组，否则保存时会被组里的旧值盖掉 */
function writeModesToThinkingProfile(config) {
    const profile = activeProfile(config, 'thinking');
    if (!profile) return;

    profile.openMode = config.openMode;
    profile.openPhrase = config.openPhrase;
    profile.closeMode = config.closeMode;
    profile.closePhrase = config.closePhrase;
}

/* ------------------------------ 消息数据 ------------------------------ */

function messageElement(idx) {
    return document.querySelector('#chat .mes[mesid="' + idx + '"]');
}

function hasReasoning(msg) {
    return typeof msg?.extra?.reasoning === 'string' && msg.extra.reasoning.trim() !== '';
}

/** 当前 swipe 与 swipe_info 都要跟着正文/推理块一起走，否则切换 swipe 会回滚 */
function syncSwipe(msg) {
    if (typeof msg.swipe_id !== 'number') return;

    if (Array.isArray(msg.swipes) && msg.swipe_id >= 0 && msg.swipe_id < msg.swipes.length) {
        msg.swipes[msg.swipe_id] = msg.mes;
    }

    const info = msg.swipe_info?.[msg.swipe_id];
    if (!info || !info.extra || typeof info.extra !== 'object') return;

    info.extra.reasoning = msg.extra?.reasoning ?? '';
    if (info.extra.reasoning === '') {
        info.extra.reasoning_duration = null;
        delete info.extra.reasoning_type;
        delete info.extra.reasoning_display_text;
    }
}

function persistChat() {
    try {
        const ctx = getContext();
        const save = typeof ctx?.saveChat === 'function' ? ctx.saveChat : ctx?.saveChatConditional;
        if (typeof save !== 'function') return;

        const pending = save.call(ctx);
        if (pending && typeof pending.catch === 'function') {
            pending.catch(err => console.warn('[rxe] 保存聊天失败', err));
        }
    } catch (err) {
        console.warn('[rxe] 保存聊天失败', err);
    }
}

/** updateMessageBlock 在消息 DOM 还不存在时会抛异常，所以先自己确认节点存在 */
function refreshMessage(idx) {
    const el = messageElement(idx);
    const msg = getContext()?.chat?.[idx];
    if (!el || !msg) return;

    try {
        updateMessageBlock(idx, msg);
    } catch (err) {
        console.warn('[rxe] 消息重渲染失败', err);
    }

    ensureClearButton(idx);
}

/**
 * 对单条消息执行提取。
 * @param {number} idx
 * @param {{force?: boolean}} options force 时跳过幂等保护
 */
function applyExtraction(idx, { force = false } = {}) {
    const ctx = getContext();
    const msg = ctx?.chat?.[idx];
    if (!msg || msg.is_user || msg.is_system) {
        return { ok: false, reason: 'not-applicable' };
    }

    const reasoning = typeof msg.extra?.reasoning === 'string' ? msg.extra.reasoning : '';

    if (!force) {
        // 只有「推理块」和「当时提取出的正文」都没被改过才跳过；
        // 用户手动改过正文就可以再提取一次（重新拿一份干净的正文覆盖）
        if (shouldSkipExtract(msg.extra?.reasoningExtract, { reasoning, mes: msg.mes ?? '' })) {
            return { ok: false, reason: 'done' };
        }
    }

    const config = getConfig();
    const marker = msg.extra?.reasoningExtract;
    // 同一段推理被再次提取（用户改过正文）时，先摘掉上次前置进正文的思维链块，避免出现两份
    const sameReasoning = Boolean(marker) && marker.reasoningSig === hashText(reasoning);
    const baseMes = sameReasoning ? stripLeadingCot(msg.mes ?? '', reasoning, config) : (msg.mes ?? '');

    const result = extractFromReasoning({
        mes: baseMes,
        reasoning,
        config,
    });

    if (result.changed !== true) {
        return { ok: false, reason: 'unchanged', branch: result.branch };
    }

    msg.mes = result.mes;
    msg.extra = msg.extra || {};
    msg.extra.reasoning = result.reasoning;
    if (result.reasoning === '') {
        msg.extra.reasoning_duration = null;
        delete msg.extra.reasoning_type;
        delete msg.extra.reasoning_display_text;
    }
    msg.extra.reasoningExtract = {
        at: Date.now(),
        reasoningSig: hashText(result.reasoning),
        mesSig: hashText(result.mes),
    };

    syncSwipe(msg);
    refreshMessage(idx);
    persistChat();

    return { ok: true, branch: result.branch };
}

/** 清空单条消息的推理块（与提取时的清空逻辑保持一致） */
function clearReasoningAt(idx) {
    const msg = getContext()?.chat?.[idx];
    if (!msg?.extra) {
        updateClearButtonState(idx);
        return false;
    }

    if (!hasReasoning(msg)) {
        updateClearButtonState(idx);
        return false;
    }

    msg.extra.reasoning = '';
    msg.extra.reasoning_duration = null;
    delete msg.extra.reasoning_type;
    delete msg.extra.reasoning_display_text;
    msg.extra.reasoningExtract = {
        at: Date.now(),
        reasoningSig: hashText(''),
        mesSig: hashText(msg.mes ?? ''),
    };

    syncSwipe(msg);
    refreshMessage(idx);
    persistChat();

    return true;
}

/* ------------------------------ 消息按钮 ------------------------------ */

/** 计时器挂在按钮节点上，消息重渲染换掉节点后自然失效 */
const armedTimers = new WeakMap();

function ensureClearButton(idx, node) {
    const el = node ?? messageElement(idx);
    if (!el) return;

    const buttons = el.querySelector('.mes_buttons');
    if (!buttons) return;

    let button = buttons.querySelector('.' + CLEAR_BUTTON_CLASS);
    if (!button) {
        button = document.createElement('div');
        button.className = 'mes_button ' + CLEAR_BUTTON_CLASS + ' fa-solid fa-broom';
        button.title = '清除推理块';
        button.setAttribute('role', 'button');
        button.addEventListener('click', guard(onClearButtonClick));

        const copy = buttons.querySelector('.mes_copy');
        if (copy && copy.parentElement === buttons) {
            buttons.insertBefore(button, copy);
        } else {
            buttons.appendChild(button);
        }
    }

    updateClearButtonState(idx, button);
}

function updateClearButtonState(idx, button) {
    const btn = button ?? messageElement(idx)?.querySelector('.' + CLEAR_BUTTON_CLASS);
    if (!btn) return;

    const msg = getContext()?.chat?.[idx];
    const has = hasReasoning(msg);
    btn.style.display = has ? '' : 'none';
    if (!has) disarmClearButton(btn);
}

function armClearButton(button) {
    disarmAllClearButtons(button);
    const timer = armedTimers.get(button);
    if (timer) clearTimeout(timer);

    button.classList.add(ARMED_CLASS);
    button.classList.remove('fa-broom');
    button.classList.add('fa-triangle-exclamation');
    button.title = '再点一次确认清除推理块';
    armedTimers.set(button, setTimeout(() => disarmClearButton(button), ARMED_TIMEOUT));
}

function disarmClearButton(button) {
    const timer = armedTimers.get(button);
    if (timer) {
        clearTimeout(timer);
        armedTimers.delete(button);
    }

    button.classList.remove(ARMED_CLASS);
    button.classList.remove('fa-triangle-exclamation');
    button.classList.add('fa-broom');
    button.title = '清除推理块';
}

function disarmAllClearButtons(except) {
    document.querySelectorAll('.' + CLEAR_BUTTON_CLASS + '.' + ARMED_CLASS).forEach(button => {
        if (button !== except) disarmClearButton(button);
    });
}

function onClearButtonClick(event) {
    // 别让点击继续冒泡到消息本体（会触发 ST 的选中/编辑）
    event.stopPropagation();

    const button = event.currentTarget;
    const host = button?.closest?.('.mes') ?? null;
    const raw = host?.getAttribute('mesid');
    if (raw === null || raw === undefined) return;

    const idx = Number(raw);
    if (!Number.isInteger(idx)) return;

    // 第一次点击只上膛，真正的清理留给 3 秒内的第二次点击
    if (!(button instanceof Element) || !button.classList.contains(ARMED_CLASS)) {
        if (button instanceof Element) armClearButton(button);
        return;
    }

    disarmClearButton(button);
    if (clearReasoningAt(idx)) {
        toast('info', '已清除推理块');
    }
}

function ensureAllClearButtons() {
    document.querySelectorAll('#chat .mes[mesid]').forEach(node => {
        const idx = Number(node.getAttribute('mesid'));
        if (Number.isInteger(idx)) {
            ensureClearButton(idx, node);
        }
    });
}

/* ------------------------------ 事件回调 ------------------------------ */

/** 续写/追加只回传增量，正文是累加的，整体替换会丢掉已经写好的部分 */
const INCREMENTAL_TYPES = new Set(['continue', 'append', 'appendFinal']);

function onMessageReceived(idx, type) {
    const messageId = Number(idx);
    if (!Number.isInteger(messageId)) return;
    if (INCREMENTAL_TYPES.has(String(type ?? ''))) return;
    applyExtraction(messageId);
}

function onMessageRendered(idx) {
    const messageId = Number(idx);
    if (Number.isInteger(messageId)) {
        ensureClearButton(messageId);
    }
}

function registerEvents() {
    const ctx = getContext();
    const eventSource = ctx?.eventSource;
    if (!eventSource || typeof eventSource.on !== 'function') {
        console.warn('[rxe] 事件总线不可用，自动提取未启用');
        return;
    }

    const eventTypes = ctx?.eventTypes;
    const nameOf = key => eventTypes?.[key] ?? EVENT_FALLBACK[key];

    eventSource.on(nameOf('MESSAGE_RECEIVED'), guard(onMessageReceived));
    eventSource.on(nameOf('CHARACTER_MESSAGE_RENDERED'), guard(onMessageRendered));
    eventSource.on(nameOf('CHAT_ID_CHANGED'), guard(() => ensureAllClearButtons()));
    eventSource.on(nameOf('MORE_MESSAGES_LOADED'), guard(() => ensureAllClearButtons()));
    eventSource.on(nameOf('CHAT_LOADED'), guard(() => ensureAllClearButtons()));
}

/* ------------------------------ 悬浮球与面板 ------------------------------ */

function ensureFabRoot() {
    let root = document.getElementById(FAB_ROOT_ID);
    if (root) return root;

    root = document.createElement('div');
    root.id = FAB_ROOT_ID;
    root.className = 'rxe-fab-root';
    // 量安全区用的探针（iOS 底部横条），没有它 safeAreaBottom() 恒为 0
    const probe = document.createElement('div');
    probe.id = 'rxe_safe_area_probe';
    probe.className = 'rxe-safe-probe';
    root.appendChild(probe);
    document.body.appendChild(root);
    return root;
}

function buildFab(root) {
    let fab = root.querySelector('#rxe_fab');
    if (fab) return fab;

    fab = document.createElement('button');
    fab.id = 'rxe_fab';
    fab.type = 'button';
    fab.className = 'rxe-fab fa-solid fa-wand-magic-sparkles';
    fab.title = '思维链正文提取设置';
    fab.setAttribute('aria-expanded', 'false');
    root.appendChild(fab);
    return fab;
}

function buildPanel(root) {
    let panel = root.querySelector('#rxe_panel');
    if (panel) return panel;

    panel = document.createElement('section');
    panel.id = 'rxe_panel';
    panel.className = 'rxe-panel';
    panel.innerHTML = [
        '<div class="rxe-panel-head">',
        '    <span class="rxe-panel-title">思维链正文提取</span>',
        '    <div class="rxe-panel-close fa-solid fa-xmark" title="收起"></div>',
        '</div>',
        '<div class="rxe-panel-body" id="rxe_panel_body"></div>',
    ].join('');
    root.appendChild(panel);
    return panel;
}

/** 把球限制在可视区内，避免拖到屏幕外再也抓不到 */
function clampFab(x, y, fab) {
    const size = fab?.offsetWidth || 44;
    const viewW = globalThis.innerWidth || 0;
    const viewH = globalThis.innerHeight || 0;
    const maxX = Math.max(VIEWPORT_EDGE, viewW - size - VIEWPORT_EDGE);
    const maxY = Math.max(VIEWPORT_EDGE, viewH - size - VIEWPORT_EDGE);
    return {
        x: Math.round(Math.min(Math.max(VIEWPORT_EDGE, x), maxX)),
        y: Math.round(Math.min(Math.max(VIEWPORT_EDGE, y), maxY)),
    };
}

/**
 * 视口坐标 → 包含块坐标的偏移量。
 * 酒馆移动端会给 <html> 加 transform，fixed 子元素的包含块因此变成高度可能为 0 的 html 盒，
 * 这时 right/bottom 会把元素推到屏幕外；根节点自己也是 inset:0，量它的位置就得到偏移。
 */
function containingOrigin() {
    const root = document.getElementById(FAB_ROOT_ID);
    if (!root) return { x: 0, y: 0 };
    const rect = root.getBoundingClientRect();
    return { x: rect.left, y: rect.top };
}

/** 改用 left/top 定位后就与样式里的 right/bottom 脱钩，必须显式清掉后者 */
function moveFabTo(fab, viewX, viewY) {
    const pos = clampFab(viewX, viewY, fab);
    const origin = containingOrigin();
    fab.style.left = (pos.x - origin.x) + 'px';
    fab.style.top = (pos.y - origin.y) + 'px';
    fab.style.right = 'auto';
    fab.style.bottom = 'auto';
    return pos;
}

/** 没有记录位置就用「视口右下角」作为默认位置（不依赖 CSS 的 right/bottom） */
function applyFabPosition(fab, pos) {
    const viewW = globalThis.innerWidth || 0;
    const viewH = globalThis.innerHeight || 0;
    const size = fab?.offsetWidth || 44;
    const target = pos ?? { x: viewW - size - 18, y: viewH - size - 96 };
    moveFabTo(fab, target.x, target.y);
}

function persistFabPos(fab) {
    const rect = fab.getBoundingClientRect();
    const config = getConfig();
    config.fabPos = clampFab(rect.left, rect.top, fab);
    saveConfig(config);
}

function releasePointerCapture(fab, pointerId) {
    try {
        fab.releasePointerCapture?.(pointerId);
    } catch (err) {
        console.warn('[rxe] 释放指针捕获失败', err);
    }
}

function bindFabDrag(fab) {
    fab.addEventListener('pointerdown', guard(event => {
        // 只跟主键与触摸，右键/中键留给浏览器
        if (typeof event.button === 'number' && event.button > 0) return;

        const rect = fab.getBoundingClientRect();
        fabDragged = false;
        fabDrag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            offsetX: event.clientX - rect.left,
            offsetY: event.clientY - rect.top,
            moved: false,
            threshold: event.pointerType === 'touch' ? TOUCH_DRAG_THRESHOLD : DRAG_THRESHOLD,
        };
        try {
            fab.setPointerCapture?.(event.pointerId);
        } catch (err) {
            console.warn('[rxe] 指针捕获失败', err);
        }
    }));

    fab.addEventListener('pointermove', guard(event => {
        if (!fabDrag || event.pointerId !== fabDrag.pointerId) return;

        const dx = event.clientX - fabDrag.startX;
        const dy = event.clientY - fabDrag.startY;
        if (!fabDrag.moved && Math.hypot(dx, dy) < fabDrag.threshold) return;

        if (!fabDrag.moved) {
            fabDrag.moved = true;
            // 球一动，面板与球的相对位置就失效了，直接收起
            const panel = document.getElementById('rxe_panel');
            if (panel?.classList.contains('rxe-open')) setPanelOpen(false);
        }

        moveFabTo(fab, event.clientX - fabDrag.offsetX, event.clientY - fabDrag.offsetY);
    }));

    fab.addEventListener('pointerup', guard(event => {
        if (!fabDrag || event.pointerId !== fabDrag.pointerId) return;

        const moved = fabDrag.moved;
        fabDrag = null;
        releasePointerCapture(fab, event.pointerId);

        if (moved) {
            fabDragged = true;
            persistFabPos(fab);
            return;
        }

        // 手指点按时浏览器不一定补发 click（位移、滚动、pointercancel 都可能吞掉它），
        // 所以没拖动就直接在这里开关面板，并让紧随其后的 click 不再重复触发
        fabDragged = false;
        lastTapToggleAt = Date.now();
        togglePanel();
    }));

    fab.addEventListener('pointercancel', guard(event => {
        if (!fabDrag || event.pointerId !== fabDrag.pointerId) return;

        const moved = fabDrag.moved;
        fabDrag = null;
        // 被系统取消（多半是滚动手势接管）既不算点击也不算拖动，别把下一次点击也吞掉
        fabDragged = false;
        releasePointerCapture(fab, event.pointerId);
        if (moved) persistFabPos(fab);
    }));

    // 键盘回车/空格没有 pointerup；鼠标的 click 也会走到这里，靠时间窗去重
    fab.addEventListener('click', guard(event => {
        event.stopPropagation();
        if (fabDragged) {
            fabDragged = false;
            return;
        }
        if (Date.now() - lastTapToggleAt < TAP_CLICK_GUARD_MS) return;
        togglePanel();
    }));
}

/** 安全区（刘海屏底部），不支持时按 0 算 */
function safeAreaBottom() {
    const probe = document.getElementById('rxe_safe_area_probe');
    if (!probe) return 0;
    return Number.parseFloat(getComputedStyle(probe).paddingBottom) || 0;
}

/**
 * 面板定位：全部换算成视口坐标后再减包含块偏移，绝不使用 bottom/right
 * （酒馆移动端给 html 加 transform 后，包含块高度可能是 0）。
 * 窄屏当贴底抽屉，宽屏贴着球摆放。
 */
function positionPanel(panel, fab) {
    const viewW = globalThis.innerWidth || 0;
    const viewH = globalThis.innerHeight || 0;
    if (!viewW || !viewH) return;

    const origin = containingOrigin();
    const narrow = viewW <= MOBILE_BREAKPOINT;
    const width = narrow ? viewW - VIEWPORT_EDGE * 2 : Math.min(Math.round(viewW * 0.92), PANEL_MAX_WIDTH);

    panel.style.bottom = 'auto';
    panel.style.right = 'auto';
    panel.style.width = width + 'px';
    panel.style.left = Math.round((narrow ? VIEWPORT_EDGE : 0) - origin.x) + 'px';

    if (narrow) {
        panel.style.maxHeight = Math.round(viewH * 0.72) + 'px';
        const height = panel.getBoundingClientRect().height;
        const bottom = Math.max(VIEWPORT_EDGE, 12 + safeAreaBottom());
        panel.style.top = Math.round(Math.max(VIEWPORT_EDGE, viewH - height - bottom) - origin.y) + 'px';
        return;
    }

    const rect = fab.getBoundingClientRect();
    const spaceAbove = rect.top - PANEL_GAP - VIEWPORT_EDGE;
    const spaceBelow = viewH - rect.bottom - PANEL_GAP - VIEWPORT_EDGE;
    const natural = Math.min(viewH * 0.7, panel.scrollHeight || viewH * 0.7);
    const placeAbove = spaceAbove >= Math.min(natural, 260);

    panel.style.maxHeight = Math.round(Math.max(160, Math.min(viewH * 0.7, placeAbove ? spaceAbove : spaceBelow))) + 'px';
    const height = panel.getBoundingClientRect().height;

    const left = Math.min(Math.max(VIEWPORT_EDGE, rect.left), Math.max(VIEWPORT_EDGE, viewW - width - VIEWPORT_EDGE));
    const top = placeAbove
        ? Math.max(VIEWPORT_EDGE, rect.top - PANEL_GAP - height)
        : Math.min(rect.bottom + PANEL_GAP, viewH - VIEWPORT_EDGE - height);

    panel.style.left = Math.round(left - origin.x) + 'px';
    panel.style.top = Math.round(top - origin.y) + 'px';
}

/** 开关面板：点击、触摸、键盘都走这里 */
function togglePanel() {
    const panel = document.getElementById('rxe_panel');
    setPanelOpen(!panel?.classList.contains('rxe-open'));
}

function setPanelOpen(open) {
    const root = ensureFabRoot();
    const panel = buildPanel(root);
    const fab = buildFab(root);

    if (open) {
        panel.classList.add('rxe-open');
        fab.setAttribute('aria-expanded', 'true');
        fab.classList.add('rxe-fab-active');
        // 先显示才能量到内容高度，位置必须在同一帧里算完，避免闪一下
        positionPanel(panel, fab);
        // 首次展开才加载模板，之后复用同一份 DOM，输入框焦点不会被重建打断
        void loadPanelContent();
    } else {
        panel.classList.remove('rxe-open');
        fab.setAttribute('aria-expanded', 'false');
        fab.classList.remove('rxe-fab-active');
    }
}

function onViewportResize() {
    const fab = document.getElementById('rxe_fab');
    if (!fab) return;

    // 只有拖动过的球才有 left，没拖过的交给样式里的右下角
    if (fab.style.left) {
        const rect = fab.getBoundingClientRect();
        moveFabTo(fab, rect.left, rect.top);
    }

    const panel = document.getElementById('rxe_panel');
    if (panel?.classList.contains('rxe-open')) positionPanel(panel, fab);
}

/**
 * 文档级 pointerdown 一次性处理两件事：点空白收起面板、点别处解除按钮的二次确认。
 * 用捕获阶段，免得 ST 在消息区把事件 stopPropagation 掉。
 */
function onDocumentPointerDown(event) {
    const target = event.target instanceof Element ? event.target : null;

    if (!target?.closest('.' + CLEAR_BUTTON_CLASS)) {
        disarmAllClearButtons();
    }

    const root = document.getElementById(FAB_ROOT_ID);
    const panel = document.getElementById('rxe_panel');
    if (!root || !panel || !panel.classList.contains('rxe-open')) return;
    if (target && root.contains(target)) return;

    setPanelOpen(false);
}

async function loadPanelContent() {
    if (panelBound || panelLoading) return;

    const body = document.getElementById('rxe_panel_body');
    if (!body) return;

    panelLoading = true;
    try {
        const response = await fetch(new URL(SETTINGS_TEMPLATE, import.meta.url));
        if (!response.ok) {
            throw new Error('HTTP ' + response.status);
        }
        body.innerHTML = await response.text();
    } catch (err) {
        console.warn('[rxe] 设置面板模板加载失败', err);
        body.textContent = '设置面板加载失败，请查看浏览器控制台。';
        panelLoading = false;
        return;
    }

    bindPanel(body);
    renderPanel(getConfig());

    // 内容填进来后高度会变，重新摆一次，别让面板从底部溢出
    const panel = document.getElementById('rxe_panel');
    const fab = document.getElementById('rxe_fab');
    if (panel?.classList.contains('rxe-open') && fab) positionPanel(panel, fab);
}

function initFloatingUi() {
    if (!document.body) return;

    const root = ensureFabRoot();
    const fab = buildFab(root);
    const panel = buildPanel(root);

    // 位置在首帧就落地，否则会先出现在默认右下角再跳过去
    applyFabPosition(fab, getConfig().fabPos);

    if (floatingBound) return;
    floatingBound = true;

    bindFabDrag(fab);

    panel.querySelector('.rxe-panel-close')?.addEventListener('click', guard(event => {
        event.stopPropagation();
        setPanelOpen(false);
    }));

    // 面板内的点击不再传给 ST 的 document 级处理器，避免顺带关掉别的东西
    panel.addEventListener('click', event => event.stopPropagation());

    globalThis.addEventListener?.('resize', guard(onViewportResize));
    document.addEventListener('pointerdown', guard(onDocumentPointerDown), true);
}

/* ------------------------------ 设置面板渲染 ------------------------------ */

function bindPanel(body) {
    if (panelBound) return;
    panelBound = true;

    body.addEventListener('change', guard(onPanelChange));
    body.addEventListener('input', guard(onPanelInput));
    body.addEventListener('click', guard(onPanelClick));
}

function renderPanel(config) {
    const body = document.getElementById('rxe_panel_body');
    if (!body) return;

    renderProfileBar('body', config);
    renderProfileBar('thinking', config);
    renderBodyTags(config);
    renderThinkingTags(config);

    // 旧配置可能残留一个不满足前置条件的 clearReasoning，落盘纠正，避免界面显示与实际行为不一致
    if (config.clearReasoning && !(config.bodyExtract && config.cotExtract)) {
        config.clearReasoning = false;
        saveConfig(config);
    }

    syncSwitchUi(config);
    syncModeUi(config);
}

function renderProfileBar(kind, config) {
    const spec = PROFILE_SPECS[kind];
    const list = config[spec.listKey] ?? [];
    const profile = activeProfile(config, kind);

    const select = document.getElementById(spec.selectId);
    if (select) {
        select.replaceChildren(...list.map(item => {
            const option = document.createElement('option');
            option.value = item.id;
            option.textContent = item.name;
            return option;
        }));
        if (profile) select.value = profile.id;
    }

    const del = document.getElementById(spec.selectId + '_delete');
    if (del) {
        const locked = list.length <= 1;
        del.classList.toggle('rxe-profile-locked', locked);
        del.title = locked ? '至少保留一个配置' : '删除当前配置';
        del.setAttribute('aria-disabled', locked ? 'true' : 'false');
    }
}

function syncSwitchUi(config) {
    const states = {
        rxe_body_extract: config.bodyExtract,
        rxe_cot_extract: config.cotExtract,
        rxe_cot_prepend: config.cotPrepend,
    };

    for (const [id, value] of Object.entries(states)) {
        const box = document.getElementById(id);
        if (box) box.checked = value === true;
    }

    const clear = document.getElementById('rxe_clear_reasoning');
    if (!clear) return;

    const allowed = config.bodyExtract && config.cotExtract;
    clear.disabled = !allowed;
    clear.checked = allowed && config.clearReasoning === true;
    clear.title = allowed ? '提取后清空推理块' : '需要同时开启“正文提取”和“思维链提取”';
    clear.closest('.rxe-switch')?.classList.toggle('rxe-disabled', !allowed);
}

function syncModeUi(config) {
    const openValue = config.openMode === 'phrase' ? 'phrase' : 'start';
    const closeValue = config.closeMode === 'phrase' ? 'phrase' : 'bodyTag';

    const openRadio = document.querySelector('input[name="rxe_open_mode"][value="' + openValue + '"]');
    if (openRadio) openRadio.checked = true;

    const closeRadio = document.querySelector('input[name="rxe_close_mode"][value="' + closeValue + '"]');
    if (closeRadio) closeRadio.checked = true;

    const openPhrase = document.getElementById('rxe_open_phrase');
    if (openPhrase) {
        openPhrase.value = config.openPhrase;
        openPhrase.disabled = config.openMode !== 'phrase';
    }

    const closePhrase = document.getElementById('rxe_close_phrase');
    if (closePhrase) {
        closePhrase.value = config.closePhrase;
        closePhrase.disabled = config.closeMode !== 'phrase';
    }
}

function renderBodyTags(config) {
    const list = document.getElementById('rxe_body_tags');
    if (!list) return;

    list.replaceChildren();

    const tags = activeTags(config, 'body');
    if (tags.length === 0) {
        list.appendChild(buildEmptyHint('这组配置还没有标签，点下面加一个。'));
        return;
    }

    for (const entry of tags) {
        list.appendChild(buildBodyTagRow(entry));
    }
}

function renderThinkingTags(config) {
    const list = document.getElementById('rxe_thinking_tags');
    if (!list) return;

    list.replaceChildren();

    const tags = activeTags(config, 'thinking');
    if (tags.length === 0) {
        list.appendChild(buildEmptyHint('这组配置还没有标签，点下面加一个。'));
        return;
    }

    for (const entry of tags) {
        list.appendChild(buildThinkingTagRow(entry));
    }
}

function buildEmptyHint(text) {
    const hint = document.createElement('div');
    hint.className = 'rxe-empty';
    hint.textContent = text;
    return hint;
}

function buildBodyTagRow(entry) {
    const row = document.createElement('div');
    row.className = 'rxe-row rxe-row-body';
    row.dataset.id = entry.id;

    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.className = 'rxe-enabled';
    enabled.checked = entry.enabled !== false;
    enabled.title = '启用该标签';

    const text = document.createElement('input');
    text.type = 'text';
    text.className = 'rxe-body-tag-text text_pole';
    text.placeholder = '<main_Story>';
    text.value = entry.tag;

    const removeLabel = document.createElement('label');
    removeLabel.className = 'rxe-inline';
    const remove = document.createElement('input');
    remove.type = 'checkbox';
    remove.className = 'rxe-body-tag-remove';
    remove.checked = entry.remove === true;
    removeLabel.append(remove, document.createTextNode(' 清除标签'));

    row.append(enabled, text, removeLabel, buildDeleteButton());
    return row;
}

function buildThinkingTagRow(entry) {
    const row = document.createElement('div');
    row.className = 'rxe-row rxe-row-think';
    row.dataset.id = entry.id;

    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.className = 'rxe-enabled';
    enabled.checked = entry.enabled !== false;
    enabled.title = '启用该标签';

    const open = document.createElement('input');
    open.type = 'text';
    open.className = 'rxe-think-open text_pole';
    open.placeholder = '<thinking>';
    open.value = entry.open;

    const close = document.createElement('input');
    close.type = 'text';
    close.className = 'rxe-think-close text_pole';
    close.placeholder = '</thinking>';
    close.value = entry.close;

    row.append(enabled, open, close, buildDeleteButton());
    return row;
}

function buildDeleteButton() {
    const del = document.createElement('div');
    del.className = 'rxe-del fa-solid fa-trash-can';
    del.title = '删除';
    del.setAttribute('role', 'button');
    return del;
}

/* ------------------------------ 配置组操作 ------------------------------ */

function switchProfile(kind, profileId) {
    const spec = PROFILE_SPECS[kind];
    const config = getConfig();
    if (!config[spec.listKey].some(profile => profile.id === profileId)) return;
    if (config[spec.idKey] === profileId) return;

    config[spec.idKey] = profileId;
    saveConfig(config, { immediate: true });
    renderPanel(getConfig());
}

/** 复制当前组（深拷贝 tags 并换新 id），命名「新配置 N」后切过去 */
function addProfile(kind) {
    const spec = PROFILE_SPECS[kind];
    const config = getConfig();
    const list = config[spec.listKey];
    const current = activeProfile(config, kind);

    const taken = new Set(list.map(profile => profile.name));
    let index = 1;
    while (taken.has('新配置 ' + index)) index += 1;

    const profile = {
        id: newId(kind + '-profile'),
        name: '新配置 ' + index,
        tags: (current?.tags ?? []).map(tag => ({ ...tag, id: newId(kind + '-tag') })),
    };

    // 思考标签组连补全设置一起复制，新组不会莫名其妙跳回默认位置
    if (kind === 'thinking') {
        profile.openMode = current?.openMode ?? config.openMode;
        profile.openPhrase = current?.openPhrase ?? config.openPhrase;
        profile.closeMode = current?.closeMode ?? config.closeMode;
        profile.closePhrase = current?.closePhrase ?? config.closePhrase;
    }

    list.push(profile);
    config[spec.idKey] = profile.id;
    saveConfig(config, { immediate: true });
    renderPanel(getConfig());
}

function renameProfile(kind) {
    const spec = PROFILE_SPECS[kind];
    const config = getConfig();
    const profile = activeProfile(config, kind);
    if (!profile) return;

    const input = globalThis.prompt?.('配置名称', profile.name);
    if (typeof input !== 'string') return;

    const name = input.trim();
    if (!name || name === profile.name) return;

    profile.name = name;
    saveConfig(config, { immediate: true });
    renderPanel(getConfig());
}

function deleteProfile(kind) {
    const spec = PROFILE_SPECS[kind];
    const config = getConfig();
    const list = config[spec.listKey];

    if (list.length <= 1) {
        toast('info', '至少保留一个配置');
        renderProfileBar(kind, config);
        return;
    }

    const current = activeProfile(config, kind);
    const rest = list.filter(profile => profile.id !== current?.id);
    config[spec.listKey] = rest;
    config[spec.idKey] = rest[0].id;
    saveConfig(config, { immediate: true });
    renderPanel(getConfig());
}

/* ------------------------------ 设置面板交互 ------------------------------ */

function onPanelChange(event) {
    const target = event.target;

    if (target instanceof HTMLSelectElement) {
        for (const kind of PROFILE_KINDS) {
            if (target.id === PROFILE_SPECS[kind].selectId) {
                switchProfile(kind, target.value);
                return;
            }
        }
        return;
    }

    if (!(target instanceof HTMLInputElement)) return;

    if (target.id === 'rxe_body_extract' || target.id === 'rxe_cot_extract'
        || target.id === 'rxe_cot_prepend' || target.id === 'rxe_clear_reasoning') {
        const config = getConfig();
        switch (target.id) {
            case 'rxe_body_extract':
                config.bodyExtract = target.checked;
                break;
            case 'rxe_cot_extract':
                config.cotExtract = target.checked;
                break;
            case 'rxe_cot_prepend':
                config.cotPrepend = target.checked;
                break;
            default:
                config.clearReasoning = target.checked;
                break;
        }
        commitConfig(config);
        return;
    }

    if (target.name === 'rxe_open_mode' || target.name === 'rxe_close_mode') {
        const config = getConfig();
        const open = document.querySelector('input[name="rxe_open_mode"]:checked');
        const close = document.querySelector('input[name="rxe_close_mode"]:checked');
        config.openMode = open?.value === 'phrase' ? 'phrase' : 'start';
        config.closeMode = close?.value === 'phrase' ? 'phrase' : 'bodyTag';
        writeModesToThinkingProfile(config);
        commitConfig(config);
        syncModeUi(config);
        return;
    }

    const row = target.closest('.rxe-row');
    if (!row || !row.dataset.id) return;

    const config = getConfig();

    if (row.classList.contains(PROFILE_SPECS.body.rowClass)) {
        const entry = activeTags(config, 'body').find(item => item.id === row.dataset.id);
        if (!entry) return;
        if (target.classList.contains('rxe-enabled')) {
            entry.enabled = target.checked;
        } else if (target.classList.contains('rxe-body-tag-remove')) {
            entry.remove = target.checked;
        } else {
            return;
        }
        commitConfig(config);
        return;
    }

    if (row.classList.contains(PROFILE_SPECS.thinking.rowClass)) {
        const entry = activeTags(config, 'thinking').find(item => item.id === row.dataset.id);
        if (!entry || !target.classList.contains('rxe-enabled')) return;
        entry.enabled = target.checked;
        commitConfig(config);
    }
}

function onPanelInput(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== 'text') return;

    if (target.id === 'rxe_open_phrase' || target.id === 'rxe_close_phrase') {
        const config = getConfig();
        if (target.id === 'rxe_open_phrase') {
            config.openPhrase = target.value;
        } else {
            config.closePhrase = target.value;
        }
        writeModesToThinkingProfile(config);
        saveConfig(config);
        return;
    }

    const row = target.closest('.rxe-row');
    if (!row || !row.dataset.id) return;

    const config = getConfig();

    if (row.classList.contains(PROFILE_SPECS.body.rowClass) && target.classList.contains('rxe-body-tag-text')) {
        const entry = activeTags(config, 'body').find(item => item.id === row.dataset.id);
        if (!entry) return;
        entry.tag = target.value;
        saveConfig(config);
        return;
    }

    if (row.classList.contains(PROFILE_SPECS.thinking.rowClass)) {
        const entry = activeTags(config, 'thinking').find(item => item.id === row.dataset.id);
        if (!entry) return;
        if (target.classList.contains('rxe-think-open')) {
            entry.open = target.value;
        } else if (target.classList.contains('rxe-think-close')) {
            entry.close = target.value;
        } else {
            return;
        }
        saveConfig(config);
    }
}

function onPanelClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    for (const kind of PROFILE_KINDS) {
        const selectId = PROFILE_SPECS[kind].selectId;
        if (target.closest('#' + selectId + '_new')) {
            addProfile(kind);
            return;
        }
        if (target.closest('#' + selectId + '_rename')) {
            renameProfile(kind);
            return;
        }
        if (target.closest('#' + selectId + '_delete')) {
            deleteProfile(kind);
            return;
        }
    }

    const del = target.closest('.rxe-del');
    if (del) {
        const row = del.closest('.rxe-row');
        const id = row?.dataset.id;
        if (!row || !id) return;

        const kind = row.classList.contains(PROFILE_SPECS.body.rowClass) ? 'body'
            : row.classList.contains(PROFILE_SPECS.thinking.rowClass) ? 'thinking'
                : null;
        if (!kind) return;

        const config = getConfig();
        const tags = activeTags(config, kind);
        const at = tags.findIndex(item => item.id === id);
        if (at < 0) return;

        tags.splice(at, 1);
        saveConfig(config);
        renderPanel(getConfig());
        return;
    }

    if (target.closest('#rxe_add_body_tag')) {
        const config = getConfig();
        activeTags(config, 'body').push({ id: newId('body-tag'), tag: '', remove: false, enabled: true });
        saveConfig(config);
        renderBodyTags(getConfig());
        return;
    }

    if (target.closest('#rxe_add_thinking_tag')) {
        const config = getConfig();
        activeTags(config, 'thinking').push({ id: newId('think-tag'), open: '', close: '', enabled: true });
        saveConfig(config);
        renderThinkingTags(getConfig());
        return;
    }

    if (target.closest('#rxe_apply_latest')) {
        applyToLatest();
    }
}

function applyToLatest() {
    const chat = getContext()?.chat;
    if (!Array.isArray(chat) || chat.length === 0) {
        toast('info', '当前没有可处理的消息');
        return;
    }

    // 不强制绕过幂等保护：推理块与正文都没变时重复提取会把思维链再前置一次
    const result = applyExtraction(chat.length - 1);

    if (result.ok) {
        toast('success', '已对最近一条消息执行提取');
    } else if (result.reason === 'done') {
        toast('info', '推理块与正文都没变化，跳过');
    } else if (result.reason === 'unchanged') {
        toast('info', '最近一条消息没有可提取的内容');
    } else if (result.reason === 'not-applicable') {
        toast('info', '最近一条消息不是角色消息');
    } else {
        toast('info', '最近一条消息无需处理');
    }
}

/* ------------------------------ 启动 ------------------------------ */

function init() {
    if (initialized) return;
    initialized = true;

    try {
        initFloatingUi();
    } catch (err) {
        console.warn('[rxe] 悬浮面板初始化失败', err);
    }

    try {
        registerEvents();
    } catch (err) {
        console.warn('[rxe] 事件注册失败', err);
    }

    try {
        ensureAllClearButtons();
    } catch (err) {
        console.warn('[rxe] 补按钮失败', err);
    }
}

function whenReady(callback) {
    const jq = globalThis.jQuery;
    if (typeof jq === 'function') {
        jq(callback);
        return;
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', callback, { once: true });
    } else {
        callback();
    }
}

whenReady(init);
