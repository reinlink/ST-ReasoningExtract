/**
 * 推理块内容提取 —— 纯逻辑层。
 *
 * 不依赖 DOM / SillyTavern，可在 Node 中直接单测。
 * 输入的 reasoning 是消息的 `extra.reasoning`（推理块），mes 是消息正文。
 */

/** 正文块与思维链块拼接时保留的间隙 */
const JOIN = '\n\n';

export const DEFAULT_CONFIG = {
    /** 正文提取：推理块内出现正文标签时，把标签之后的内容搬到正文 */
    bodyExtract: false,
    /** 思维链提取：拆分出思维链部分时保留它（打包思考标签） */
    cotExtract: false,
    /** 纯思维链前置：推理块内没有正文标签时，把整段推理当作思维链前置到正文顶部 */
    cotPrepend: false,
    /** 开头补全方式：start=思维链最前面，phrase=特定短语前面 */
    openMode: 'start',
    openPhrase: '',
    /** 结尾补全方式：bodyTag=正文标签前面（即思维链末尾），phrase=特定短语后面 */
    closeMode: 'bodyTag',
    closePhrase: '',
    /** 清除推理块（仅在真的提取了内容后才清空） */
    clearReasoning: false,
    /** 正文标签配置组：一套预设一套配置，切换 bodyProfileId 即切换 */
    bodyProfiles: [
        { id: 'body-default', name: '默认', tags: [{ id: 'body-tag-1', tag: '<main_Story>', remove: false, enabled: true }] },
    ],
    bodyProfileId: 'body-default',
    /** 思考标签配置组：标签 + 补全设置成对保存，一套预设一套 */
    thinkingProfiles: [
        {
            id: 'think-default',
            name: '默认',
            tags: [{ id: 'think-tag-1', open: '<thinking>', close: '</thinking>', enabled: true }],
            openMode: 'start',
            openPhrase: '',
            closeMode: 'bodyTag',
            closePhrase: '',
        },
    ],
    thinkingProfileId: 'think-default',
    /** 悬浮球位置（拖动后记住），null 表示用样式里的默认位置 */
    fabPos: null,
};

function normalizeBodyTags(list) {
    if (!Array.isArray(list)) return [];
    return list
        .filter(entry => entry && typeof entry === 'object')
        .map((entry, index) => ({
            id: String(entry.id ?? `body-tag-${index + 1}`),
            tag: String(entry.tag ?? ''),
            remove: entry.remove === true,
            enabled: entry.enabled !== false,
        }));
}

function normalizeThinkingTags(list) {
    if (!Array.isArray(list)) return [];
    return list
        .filter(entry => entry && typeof entry === 'object')
        .map((entry, index) => ({
            id: String(entry.id ?? `think-tag-${index + 1}`),
            open: String(entry.open ?? ''),
            close: String(entry.close ?? ''),
            enabled: entry.enabled !== false,
        }));
}

function cloneProfiles(profiles) {
    return profiles.map(profile => ({ ...profile, tags: profile.tags.map(tag => ({ ...tag })) }));
}

/**
 * 整理配置组列表；缺省时用默认组，旧版扁平标签数组（bodyTags / thinkingTags）自动迁移成「默认」组。
 * @param {unknown} rawProfiles 配置组数组
 * @param {unknown} legacyTags 旧版扁平标签数组
 * @param {Array} fallback 默认配置组
 * @param {(list: unknown) => Array} normalizeTags 标签整理函数
 * @param {string} prefix 生成 id 用的前缀
 */
function normalizeProfiles(rawProfiles, legacyTags, fallback, normalizeTags, prefix, normalizeExtra = () => ({})) {
    let profiles = Array.isArray(rawProfiles)
        ? rawProfiles
            .filter(profile => profile && typeof profile === 'object')
            .map((profile, index) => ({
                id: String(profile.id ?? `${prefix}-profile-${index + 1}`),
                name: String(profile.name ?? `配置 ${index + 1}`),
                tags: normalizeTags(profile.tags),
                ...normalizeExtra(profile),
            }))
        : [];

    if (profiles.length === 0 && Array.isArray(legacyTags)) {
        profiles = [{ id: `${prefix}-default`, name: '默认', tags: normalizeTags(legacyTags), ...normalizeExtra({}) }];
    }

    return profiles.length > 0 ? profiles : cloneProfiles(fallback);
}

function pickProfile(profiles, id) {
    return profiles.find(profile => profile.id === id) ?? profiles[0];
}

function normalizeFabPos(pos) {
    if (!pos || typeof pos !== 'object') return null;
    const { x, y } = pos;
    if (typeof x !== 'number' || typeof y !== 'number') return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: Math.round(x), y: Math.round(y) };
}

/**
 * 把任意来源的配置整理成完整、可直接运算的形状。
 * 输出的 `bodyTags` / `thinkingTags` 是当前配置组的解析结果，引擎只认这两个字段。
 * @param {object} raw
 * @returns {typeof DEFAULT_CONFIG & { bodyTags: Array, thinkingTags: Array }}
 */
export function normalizeConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};

    // 补全设置属于「思考标签配置组」：老配置里它是全局的，这里作为缺省值喂进每个组
    const legacyModes = {
        openMode: src.openMode === 'phrase' ? 'phrase' : 'start',
        openPhrase: String(src.openPhrase ?? ''),
        closeMode: src.closeMode === 'phrase' ? 'phrase' : 'bodyTag',
        closePhrase: String(src.closePhrase ?? ''),
    };
    const normalizeModes = profile => ({
        openMode: (profile.openMode ?? legacyModes.openMode) === 'phrase' ? 'phrase' : 'start',
        openPhrase: String(profile.openPhrase ?? legacyModes.openPhrase),
        closeMode: (profile.closeMode ?? legacyModes.closeMode) === 'phrase' ? 'phrase' : 'bodyTag',
        closePhrase: String(profile.closePhrase ?? legacyModes.closePhrase),
    });

    const bodyProfiles = normalizeProfiles(src.bodyProfiles, src.bodyTags, DEFAULT_CONFIG.bodyProfiles, normalizeBodyTags, 'body');
    const thinkingProfiles = normalizeProfiles(src.thinkingProfiles, src.thinkingTags, DEFAULT_CONFIG.thinkingProfiles, normalizeThinkingTags, 'think', normalizeModes);

    const bodyProfile = pickProfile(bodyProfiles, src.bodyProfileId);
    const thinkingProfile = pickProfile(thinkingProfiles, src.thinkingProfileId);

    return {
        bodyExtract: src.bodyExtract === true,
        cotExtract: src.cotExtract === true,
        cotPrepend: src.cotPrepend === true,
        openMode: thinkingProfile.openMode ?? legacyModes.openMode,
        openPhrase: thinkingProfile.openPhrase ?? legacyModes.openPhrase,
        closeMode: thinkingProfile.closeMode ?? legacyModes.closeMode,
        closePhrase: thinkingProfile.closePhrase ?? legacyModes.closePhrase,
        clearReasoning: src.clearReasoning === true,
        bodyProfiles,
        bodyProfileId: bodyProfile.id,
        bodyTags: bodyProfile.tags,
        thinkingProfiles,
        thinkingProfileId: thinkingProfile.id,
        thinkingTags: thinkingProfile.tags,
        fabPos: normalizeFabPos(src.fabPos),
    };
}

/**
 * FNV-1a 32 位摘要：只用来判断“这条消息有没有被动过”，不需要抗碰撞。
 * @param {unknown} text
 * @returns {string}
 */
export function hashText(text) {
    const value = String(text ?? '');
    let hash = 0x811c9dc5;

    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }

    return (hash >>> 0).toString(36);
}

/**
 * 判断是否该跳过本次提取。
 * 只有「推理块」与「当时提取出的正文」都没被动过才跳过：
 * 用户改过正文（改错想重来）就应该允许重新提取。
 * @param {{reasoningSig?: string, mesSig?: string} | null | undefined} marker 上次提取留下的记号
 * @param {{reasoning?: string, mes?: string}} current 当前消息内容
 * @returns {boolean}
 */
export function shouldSkipExtract(marker, { reasoning = '', mes = '' } = {}) {
    if (!marker || typeof marker !== 'object') return false;
    if (typeof marker.reasoningSig !== 'string' || typeof marker.mesSig !== 'string') return false;

    return marker.reasoningSig === hashText(reasoning) && marker.mesSig === hashText(mes);
}

/**
 * 标签是否位于行首（前面只允许空格、制表符、回车）。
 * 思考过程里为了确认而提到的标签（如“…<time_point>应更新为 11:30…”）不算结构化输出。
 * @param {string} text
 * @param {number} index 标签起始位置
 * @returns {boolean}
 */
export function isLineStart(text, index) {
    for (let i = index - 1; i >= 0; i--) {
        const char = text[i];
        if (char === ' ' || char === '\t' || char === '\r') continue;
        return char === '\n';
    }

    return true;
}

/**
 * 找出从 from 起第一个位于行首的标签。
 * @param {string} text
 * @param {string} tag
 * @param {number} [from]
 * @returns {number} 命中位置，没命中返回 -1
 */
export function findTagAtLineStart(text, tag, from = 0) {
    if (!tag) return -1;

    let index = text.indexOf(tag, from);
    while (index !== -1) {
        if (isLineStart(text, index)) return index;
        index = text.indexOf(tag, index + 1);
    }

    return -1;
}

/**
 * 文本里是否存在一整套标签（开标签在行首，闭合标签在其后）。
 * @param {string} text
 * @param {{open: string, close: string} | null} tag
 * @returns {boolean}
 */
export function hasCompleteTagBlock(text, tag) {
    if (!tag?.open || !tag?.close) return false;

    const openIndex = findTagAtLineStart(text, tag.open);
    if (openIndex < 0) return false;

    return text.indexOf(tag.close, openIndex + tag.open.length) > openIndex;
}

/**
 * 找出推理块里最早出现的正文标签（只认行首出现的）。多个标签同时命中取位置最靠前的；同位置取更长的。
 * @param {string} reasoning
 * @param {Array<{tag: string, enabled: boolean, remove: boolean}>} bodyTags
 * @returns {{tag: string, index: number, remove: boolean} | null}
 */
export function findBodyTag(reasoning, bodyTags) {
    let best = null;

    for (const entry of bodyTags) {
        if (!entry || entry.enabled === false) continue;
        const tag = String(entry.tag ?? '');
        if (!tag) continue;

        const index = findTagAtLineStart(reasoning, tag);
        if (index === -1) continue;

        if (!best || index < best.index || (index === best.index && tag.length > best.tag.length)) {
            best = { tag, index, remove: entry.remove === true };
        }
    }

    return best;
}

/**
 * 取出当前生效的思考标签对。
 * @param {typeof DEFAULT_CONFIG} config
 * @returns {{open: string, close: string} | null}
 */
export function getActiveThinkingTag(config) {
    const entry = config.thinkingTags.find(item => item.enabled !== false && item.open && item.close);
    return entry ? { open: entry.open, close: entry.close } : null;
}

/**
 * 给思维链内容补全思考标签。
 * @param {string} cotText 已 trim 的思维链文本
 * @param {typeof DEFAULT_CONFIG} config
 * @returns {string}
 */
export function wrapCot(cotText, config) {
    const tag = getActiveThinkingTag(config);
    if (!tag) return cotText;

    // 推理块里已经带了思考标签（模型没被过滤时）就不再补，只补缺失的那一侧；
    // 开标签同样只认行首，避免把正文里顺口提到的 <thinking> 当成结构化标签
    const openAt = findTagAtLineStart(cotText, tag.open);
    const closeAt = openAt >= 0
        ? cotText.indexOf(tag.close, openAt + tag.open.length)
        : cotText.indexOf(tag.close);

    if (openAt >= 0 && closeAt > openAt) return cotText;
    if (openAt >= 0) return `${cotText}\n${tag.close}`;
    if (closeAt >= 0) return `${tag.open}\n${cotText}`;

    let body = cotText;

    if (config.openMode === 'phrase' && config.openPhrase) {
        const at = body.indexOf(config.openPhrase);
        if (at > 0) {
            // 锚点即思维链真正的开头，之前的跑题内容丢弃
            body = body.slice(at);
        }
    }

    let endIndex = body.length;
    if (config.closeMode === 'phrase' && config.closePhrase) {
        const at = body.lastIndexOf(config.closePhrase);
        if (at >= 0) {
            endIndex = at + config.closePhrase.length;
        }
    }

    const content = body.slice(0, endIndex).trim();
    if (!content) return cotText;

    return `${tag.open}\n${content}\n${tag.close}`;
}

/**
 * 清除正文标签时，顺带把与之配对的闭合标签从正文末尾去掉。
 * 仅处理形如 `<name>` 的开标签；闭合标签必须位于正文末尾。
 * @param {string} text
 * @param {string} openTag
 * @returns {string}
 */
export function stripDerivedCloseTag(text, openTag) {
    const matched = /^<\s*([A-Za-z0-9_:.-]+)\s*>$/.exec(String(openTag ?? '').trim());
    if (!matched) return text;

    const closeTag = `</${matched[1]}>`;
    const trimmed = text.trimEnd();
    if (!trimmed.toLowerCase().endsWith(closeTag.toLowerCase())) return text;

    return trimmed.slice(0, trimmed.length - closeTag.length).trimEnd();
}

/**
 * 把思维链块拼到正文顶部。
 * @param {string} block
 * @param {string} mes
 * @returns {string}
 */
function joinTop(block, mes) {
    const rest = mes.trim();
    return rest ? `${block}${JOIN}${rest}` : block;
}

/**
 * 重新提取前，把上一次已经前置进正文的思维链块摘掉，避免同一段思考出现两遍。
 * 只有“无正文标签、纯前置”这类整段前插的场景才可能出现重复，但这里统一处理最省心。
 * @param {string} mes 当前正文（可能已被用户改过）
 * @param {string} reasoning 当前推理块
 * @param {object} config
 * @returns {string} 摘掉开头的思维链块后的正文
 */
export function stripLeadingCot(mes, reasoning, config) {
    const cfg = normalizeConfig(config);
    const text = String(mes ?? '');
    const source = String(reasoning ?? '');
    if (!text.trim() || !source.trim()) return text;

    const match = findBodyTag(source, cfg.bodyTags);
    const hasBodyTag = match !== null;
    if (hasBodyTag && !cfg.bodyExtract) return text;
    if (!hasBodyTag && !cfg.cotPrepend && !cfg.cotExtract) return text;

    const cotText = (hasBodyTag ? source.slice(0, match.index) : source).trim();
    if (!cotText) return text;

    const keepCot = hasBodyTag ? cfg.cotExtract : true;
    if (!keepCot) return text;

    const block = wrapCot(cotText, cfg);
    const trimmed = text.replace(/^\s+/, '');
    if (!block || !trimmed.startsWith(block)) return text;

    return trimmed.slice(block.length).replace(/^\s+/, '');
}

/**
 * 主入口：根据配置决定正文与推理块的新内容。
 *
 * @param {{mes?: string, reasoning?: string, config?: object}} input
 * @returns {{
 *   mes: string, reasoning: string, changed: boolean,
 *   cot: string, body: string, matchedTag: string | null, branch: string
 * }}
 */
export function extractFromReasoning({ mes = '', reasoning = '', config } = {}) {
    const cfg = normalizeConfig(config);
    const originalMes = String(mes ?? '');
    const originalReasoning = String(reasoning ?? '');

    const result = {
        mes: originalMes,
        reasoning: originalReasoning,
        changed: false,
        cot: '',
        body: '',
        matchedTag: null,
        branch: 'unchanged',
    };

    if (!originalReasoning.trim()) {
        result.branch = 'no-reasoning';
        return result;
    }

    const match = findBodyTag(originalReasoning, cfg.bodyTags);
    const hasBodyTag = match !== null;
    result.matchedTag = match?.tag ?? null;

    if (hasBodyTag && !cfg.bodyExtract) {
        result.branch = 'body-extract-off';
        return result;
    }

    if (!hasBodyTag && !cfg.cotPrepend) {
        result.branch = 'no-body-tag';
        return result;
    }

    const cotRaw = hasBodyTag ? originalReasoning.slice(0, match.index) : originalReasoning;
    const bodyRaw = hasBodyTag ? originalReasoning.slice(match.index + (match.remove ? match.tag.length : 0)) : '';

    const cotText = cotRaw.trim();
    const bodyText = (match?.remove ? stripDerivedCloseTag(bodyRaw.trim(), match.tag) : bodyRaw.trim());
    result.body = bodyText;

    // 推理块内没有正文标签时，整段推理就是思维链，一律打包
    const keepCot = hasBodyTag ? cfg.cotExtract : true;
    const cotBlock = keepCot && cotText ? wrapCot(cotText, cfg) : '';
    result.cot = cotBlock;

    let newMes = originalMes;

    if (hasBodyTag) {
        if (bodyText) {
            newMes = cotBlock ? `${cotBlock}${JOIN}${bodyText}` : bodyText;
            result.branch = cotBlock ? 'cot+body' : 'body-only';
        } else if (cotBlock) {
            newMes = joinTop(cotBlock, originalMes);
            result.branch = 'cot-prepend';
        } else {
            result.branch = 'unchanged';
        }
    } else if (cotBlock) {
        // 正文里已经有一整套思考标签就不再前置；行内随口提到的不算
        const alreadyTagged = hasCompleteTagBlock(originalMes, getActiveThinkingTag(cfg));

        if (alreadyTagged) {
            result.branch = 'already-tagged';
        } else {
            newMes = joinTop(cotBlock, originalMes);
            result.branch = 'cot-only-prepend';
        }
    } else {
        result.branch = 'unchanged';
    }

    if (newMes === originalMes) {
        return result;
    }

    result.mes = newMes;
    result.changed = true;

    if (cfg.clearReasoning) {
        result.reasoning = '';
    }

    return result;
}