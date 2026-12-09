import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULT_CONFIG,
    normalizeConfig,
    extractFromReasoning,
    findBodyTag,
    getActiveThinkingTag,
    wrapCot,
    stripDerivedCloseTag,
    hashText,
    shouldSkipExtract,
    stripLeadingCot,
    isLineStart,
    hasCompleteTagBlock,
} from '../extract.js';

/** 构造一份“正文标签 + 思维链标签都开启”的常用配置 */
function config(overrides = {}) {
    return {
        bodyExtract: true,
        cotExtract: true,
        cotPrepend: false,
        clearReasoning: false,
        bodyTags: [{ id: 'b1', tag: '<main_Story>', remove: true, enabled: true }],
        thinkingTags: [{ id: 't1', open: '<thinking>', close: '</thinking>', enabled: true }],
        openMode: 'start',
        openPhrase: '',
        closeMode: 'bodyTag',
        closePhrase: '',
        ...overrides,
    };
}

describe('branch: no-reasoning', () => {
    it('推理块为空串时原样返回 mes 与 reasoning', () => {
        const r = extractFromReasoning({ mes: '原有正文', reasoning: '', config: config() });

        assert.equal(r.branch, 'no-reasoning');
        assert.equal(r.changed, false, 'changed 必须为 false');
        assert.equal(r.mes, '原有正文');
        assert.equal(r.reasoning, '');
        assert.equal(r.cot, '');
        assert.equal(r.body, '');
        assert.equal(r.matchedTag, null);
    });

    it('推理块只有空白字符时判定为 no-reasoning，且空白原样保留', () => {
        const blank = '  \n\t  \n';
        const r = extractFromReasoning({ mes: '原有正文', reasoning: blank, config: config() });

        assert.equal(r.branch, 'no-reasoning');
        assert.equal(r.changed, false);
        assert.equal(r.reasoning, blank, '空白推理块不应被裁剪');
        assert.equal(r.mes, '原有正文');
    });

    it('不传任何参数也不报错', () => {
        const r = extractFromReasoning();

        assert.equal(r.branch, 'no-reasoning');
        assert.equal(r.changed, false);
        assert.equal(r.mes, '');
        assert.equal(r.reasoning, '');
    });
});

describe('branch: body-extract-off', () => {
    it('正文提取关闭时不改动消息（即使思维链提取也关闭）', () => {
        const reasoning = '上半思维链\n<main_Story>\n正文内容';
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning,
            config: config({ bodyExtract: false, cotExtract: false }),
        });

        assert.equal(r.branch, 'body-extract-off');
        assert.equal(r.changed, false);
        assert.equal(r.mes, '原有正文');
        assert.equal(r.reasoning, reasoning);
        assert.equal(r.matchedTag, '<main_Story>', '仍然要报告命中的正文标签');
        assert.equal(r.cot, '');
    });

    it('正文提取关闭但思维链提取开启时不改动消息', () => {
        const reasoning = '上半思维链\n<main_Story>\n正文内容';
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning,
            config: config({ bodyExtract: false, cotExtract: true }),
        });

        assert.equal(r.branch, 'body-extract-off');
        assert.equal(r.changed, false);
        assert.equal(r.reasoning, reasoning);
    });
});

describe('branch: cot+body', () => {
    it('双开关开启、正文标签在推理块中间时覆盖原正文', () => {
        const r = extractFromReasoning({
            mes: '原有正文（应被覆盖）',
            reasoning: '上半思维链\n<main_Story>\n正文内容',
            config: config(),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.changed, true);
        assert.equal(r.mes, '<thinking>\n上半思维链\n</thinking>\n\n正文内容');
        assert.notEqual(r.mes, '原有正文（应被覆盖）', '原正文必须被覆盖');
        assert.equal(r.cot, '<thinking>\n上半思维链\n</thinking>');
        assert.equal(r.body, '正文内容');
        assert.equal(r.matchedTag, '<main_Story>');
    });

    it('两块之间固定用两个换行拼接', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '思维链\n<main_Story>\n正文',
            config: config(),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.mes, '<thinking>\n思维链\n</thinking>\n\n正文');
        assert.ok(r.mes.includes('</thinking>\n\n正文'), '间隙应为两个换行');
    });

    it('思维链首尾空白被裁剪，正文首尾空白也被裁剪', () => {
        const r = extractFromReasoning({
            mes: 'x',
            reasoning: '   \n上半思维链\n\n<main_Story>\n\n正文内容\n  ',
            config: config(),
        });

        assert.equal(r.mes, '<thinking>\n上半思维链\n</thinking>\n\n正文内容');
    });
});

describe('正文标签的 remove 开关', () => {
    it('remove=true：去掉正文标签，并剥掉末尾配对的闭合标签', () => {
        const r = extractFromReasoning({
            reasoning: '思维链\n<main_Story>\n正文第一行\n正文第二行\n</main_Story>',
            mes: '',
            config: config(),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.body, '正文第一行\n正文第二行');
        assert.equal(r.mes, '<thinking>\n思维链\n</thinking>\n\n正文第一行\n正文第二行');
        assert.ok(!r.mes.includes('<main_Story>'), '开标签必须被清除');
        assert.ok(!r.mes.includes('</main_Story>'), '配对的闭合标签必须被清除');
    });

    it('remove=false：正文标签与闭合标签都原样保留在正文里', () => {
        const r = extractFromReasoning({
            reasoning: '思维链\n<main_Story>\n正文第一行\n正文第二行\n</main_Story>',
            mes: '',
            config: config({
                bodyTags: [{ id: 'b1', tag: '<main_Story>', remove: false, enabled: true }],
            }),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.body, '<main_Story>\n正文第一行\n正文第二行\n</main_Story>');
        assert.ok(r.mes.includes('<main_Story>'), '开标签应保留');
        assert.ok(r.mes.includes('</main_Story>'), '闭合标签应保留');
    });

    it('remove=true 但正文末尾没有闭合标签时不做多余裁剪', () => {
        const r = extractFromReasoning({
            reasoning: '思维链\n<main_Story>\n正文第一行\n正文第二行',
            mes: '',
            config: config(),
        });

        assert.equal(r.body, '正文第一行\n正文第二行');
    });

    it('stripDerivedCloseTag 直接调用：只在正文末尾成对闭合时剥离', () => {
        assert.equal(stripDerivedCloseTag('x</main_Story>', '<main_Story>'), 'x');
        assert.equal(stripDerivedCloseTag('x</main_Story>\n尾巴', '<main_Story>'), 'x</main_Story>\n尾巴');
        assert.equal(stripDerivedCloseTag('<main_Story>x</main_Story>', '<main_Story>'), '<main_Story>x', '只剥闭合标签，不动开标签');
        assert.equal(stripDerivedCloseTag('x', '### 正文'), 'x', '非 <name> 形状的开标签不推导闭合标签');
    });
});

describe('正文标签匹配规则', () => {
    it('多个正文标签时取最早出现的那个', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '思考\n### 正文\n正文A\n<main_Story>\n正文B',
            config: config({
                bodyTags: [
                    { id: 'b1', tag: '<main_Story>', remove: true, enabled: true },
                    { id: 'b2', tag: '### 正文', remove: true, enabled: true },
                ],
            }),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.matchedTag, '### 正文');
        assert.equal(r.cot, '<thinking>\n思考\n</thinking>');
        assert.equal(r.body, '正文A\n<main_Story>\n正文B', '只清除命中的那个标签');
        assert.ok(r.mes.includes('<main_Story>\n正文B'));
    });

    it('同一位置命中多个标签时取更长的那个', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '思考\n### 正文如下\n内容',
            config: config({
                bodyTags: [
                    { id: 'b1', tag: '### 正文', remove: true, enabled: true },
                    { id: 'b2', tag: '### 正文如下', remove: true, enabled: true },
                ],
            }),
        });

        assert.equal(r.matchedTag, '### 正文如下');
        assert.equal(r.body, '内容');
    });

    it('enabled=false 的标签不参与匹配', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '思考\n<main_Story>\n正文A\n### 正文\n正文B',
            config: config({
                bodyTags: [
                    { id: 'b1', tag: '<main_Story>', remove: true, enabled: false },
                    { id: 'b2', tag: '### 正文', remove: true, enabled: true },
                ],
            }),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.matchedTag, '### 正文');
        assert.equal(r.body, '正文B');
        assert.ok(r.cot.includes('思考\n<main_Story>\n正文A'), '被禁用的标签留在思维链里');
    });

    it('所有标签都被禁用时等同于没有正文标签', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '思考\n<main_Story>\n正文',
            config: config({
                cotPrepend: false,
                bodyTags: [{ id: 'b1', tag: '<main_Story>', remove: true, enabled: false }],
            }),
        });

        assert.equal(r.branch, 'no-body-tag');
        assert.equal(r.changed, false);
        assert.equal(r.matchedTag, null);
        assert.equal(r.mes, '原有正文');
    });

    it('空标签字符串被忽略，findBodyTag 无命中返回 null', () => {
        assert.equal(findBodyTag('abc', [{ tag: '', enabled: true, remove: true }]), null);
        assert.equal(findBodyTag('abc', []), null);
        assert.equal(findBodyTag('abc', [{ tag: '<main_Story>', enabled: true, remove: true }]), null);
        assert.equal(findBodyTag('abc', [{ tag: '<main_Story>', enabled: false, remove: true }]), null);
    });
});

describe('branch: cot-prepend', () => {
    it('正文标签在推理块末尾、其后无内容时，把思维链拼到原正文顶部', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '思维链内容\n<main_Story>',
            config: config(),
        });

        assert.equal(r.branch, 'cot-prepend');
        assert.equal(r.changed, true);
        assert.equal(r.body, '');
        assert.equal(r.mes, '<thinking>\n思维链内容\n</thinking>\n\n原有正文', '原正文保留并接在后面');
    });

    it('正文标签后只有空白时同样走 cot-prepend', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '思维链内容\n<main_Story>\n   \n\t',
            config: config(),
        });

        assert.equal(r.branch, 'cot-prepend');
        assert.equal(r.mes, '<thinking>\n思维链内容\n</thinking>\n\n原有正文');
    });

    it('原正文为空时直接等于思维链块', () => {
        const r = extractFromReasoning({
            mes: '   ',
            reasoning: '思维链内容\n<main_Story>',
            config: config(),
        });

        assert.equal(r.branch, 'cot-prepend');
        assert.equal(r.mes, '<thinking>\n思维链内容\n</thinking>');
    });

    it('思维链提取关闭时不做任何改动（branch=unchanged）', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '思维链内容\n<main_Story>',
            config: config({ cotExtract: false }),
        });

        assert.equal(r.branch, 'unchanged');
        assert.equal(r.changed, false);
        assert.equal(r.mes, '原有正文');
    });
});

describe('branch: body-only', () => {
    it('正文标签在最开头（上半部分为空）时只用正文覆盖', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '<main_Story>\n正文内容',
            config: config(),
        });

        assert.equal(r.branch, 'body-only');
        assert.equal(r.changed, true);
        assert.equal(r.cot, '');
        assert.equal(r.body, '正文内容');
        assert.equal(r.mes, '正文内容');
    });

    it('remove=false 时 body-only 仍然保留标签', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '<main_Story>\n正文内容',
            config: config({
                bodyTags: [{ id: 'b1', tag: '<main_Story>', remove: false, enabled: true }],
            }),
        });

        assert.equal(r.branch, 'body-only');
        assert.equal(r.mes, '<main_Story>\n正文内容');
    });

    it('思维链提取关闭时，有正文就只输出正文（body-only）', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '上半思维链\n<main_Story>\n正文内容',
            config: config({ cotExtract: false }),
        });

        assert.equal(r.branch, 'body-only');
        assert.equal(r.mes, '正文内容');
    });
});

describe('branch: cot-only-prepend', () => {
    it('无正文标签 + 纯思维链前置开启时，整段推理前置到正文顶部', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '整段思维链内容',
            config: config({ cotPrepend: true }),
        });

        assert.equal(r.branch, 'cot-only-prepend');
        assert.equal(r.changed, true);
        assert.equal(r.mes, '<thinking>\n整段思维链内容\n</thinking>\n\n原有正文');
        assert.equal(r.matchedTag, null);
        assert.equal(r.body, '');
    });

    it('无正文标签 + 纯思维链前置关闭时不改动（branch=no-body-tag）', () => {
        const reasoning = '整段思维链内容';
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning,
            config: config({ cotPrepend: false }),
        });

        assert.equal(r.branch, 'no-body-tag');
        assert.equal(r.changed, false);
        assert.equal(r.mes, '原有正文');
        assert.equal(r.reasoning, reasoning);
    });
});

describe('branch: already-tagged', () => {
    it('原正文已含 <thinking> 时不重复前置', () => {
        const mes = '<thinking>已存在的思考</thinking>\n\n正文';
        const r = extractFromReasoning({
            mes,
            reasoning: '整段思维链内容',
            config: config({ cotPrepend: true }),
        });

        assert.equal(r.branch, 'already-tagged');
        assert.equal(r.changed, false);
        assert.equal(r.mes, mes, '正文必须原样不动');
    });

    it('原正文只有行内的 </thinking> 时不算已标记（按缺块前置）', () => {
        // 行内标签只可能是顺口提到，不构成结构；开标签在行首才算完整块
        const mes = '正文</thinking>';
        const r = extractFromReasoning({
            mes,
            reasoning: '整段思维链内容',
            config: config({ cotPrepend: true }),
        });

        assert.equal(r.branch, 'cot-only-prepend');
        assert.ok(r.mes.startsWith('<thinking>'));
    });
});

describe('四种补全位置：openMode / closeMode', () => {
    it('openMode=phrase 命中：丢弃短语之前的跑题内容，标签插在短语前', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '一些跑题内容。现在开始对用户输入进行分析\n<main_Story>\n正文',
            config: config({ openMode: 'phrase', openPhrase: '现在开始' }),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.cot, '<thinking>\n现在开始对用户输入进行分析\n</thinking>');
        assert.ok(!r.mes.includes('跑题内容'), '短语之前的内容应被丢弃');
        assert.ok(r.mes.includes('现在开始对用户输入进行分析'));
    });

    it('openMode=phrase 未命中：回退为加在最前面，不丢任何内容', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '一些跑题内容。现在开始对用户输入进行分析\n<main_Story>\n正文',
            config: config({ openMode: 'phrase', openPhrase: '这句不存在' }),
        });

        assert.equal(r.cot, '<thinking>\n一些跑题内容。现在开始对用户输入进行分析\n</thinking>');
        assert.ok(r.mes.includes('一些跑题内容'), '未命中时不得丢弃内容');
    });

    it('openMode=phrase 但短语为空：等价于加在最前面', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '一些跑题内容\n<main_Story>\n正文',
            config: config({ openMode: 'phrase', openPhrase: '' }),
        });

        assert.equal(r.cot, '<thinking>\n一些跑题内容\n</thinking>');
    });

    it('closeMode=phrase 命中：在最后一次出现处截断，其后内容丢弃', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '第一步\n第二步\n以上是思考\n多余的尾巴\n<main_Story>\n正文',
            config: config({ closeMode: 'phrase', closePhrase: '以上是思考' }),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.cot, '<thinking>\n第一步\n第二步\n以上是思考\n</thinking>');
        assert.ok(!r.mes.includes('多余的尾巴'), '短语之后的内容应被截断');
    });

    it('closeMode=phrase 未命中：回退为加在思维链末尾，不丢任何内容', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '第一步\n第二步\n多余的尾巴\n<main_Story>\n正文',
            config: config({ closeMode: 'phrase', closePhrase: '这句不存在' }),
        });

        assert.equal(r.cot, '<thinking>\n第一步\n第二步\n多余的尾巴\n</thinking>');
        assert.ok(r.mes.includes('多余的尾巴'));
    });

    it('closeMode=phrase 取最后一次出现', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '开头\n结尾标记\n中间\n结尾标记\n之后\n<main_Story>\n正文',
            config: config({ closeMode: 'phrase', closePhrase: '结尾标记' }),
        });

        assert.equal(r.cot, '<thinking>\n开头\n结尾标记\n中间\n结尾标记\n</thinking>');
        assert.ok(!r.mes.includes('之后'));
    });

    it('wrapCot 直接调用：默认把标签加在最前、最后', () => {
        assert.equal(wrapCot('思维链', normalizeConfig(config())), '<thinking>\n思维链\n</thinking>');
        assert.equal(wrapCot('思维链', normalizeConfig({ thinkingTags: [] })), '思维链', '没有可用思考标签时原样返回');
    });
});

describe('思考标签选择与缺失', () => {
    it('取第一个启用且 open/close 都非空的思考标签', () => {
        const cfg = normalizeConfig(
            config({
                thinkingTags: [
                    { id: 't1', open: '', close: '', enabled: true },
                    { id: 't2', open: '<reasoning>', close: '</reasoning>', enabled: false },
                    { id: 't3', open: '<analysis>', close: '</analysis>', enabled: true },
                    { id: 't4', open: '<other>', close: '</other>', enabled: true },
                ],
            }),
        );

        assert.deepEqual(getActiveThinkingTag(cfg), { open: '<analysis>', close: '</analysis>' });
    });

    it('全部思考标签被禁用时思维链原样前置、不加标签', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '思维链内容',
            config: config({
                cotPrepend: true,
                thinkingTags: [{ id: 't1', open: '<thinking>', close: '</thinking>', enabled: false }],
            }),
        });

        assert.equal(r.branch, 'cot-only-prepend');
        assert.equal(r.mes, '思维链内容\n\n原有正文');
        assert.ok(!r.mes.includes('<thinking>'), '不应加任何思考标签');
    });

    it('全部思考标签被禁用时 cot+body 仍然成立（只是没有标签包裹）', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '上半思维链\n<main_Story>\n正文内容',
            config: config({
                thinkingTags: [{ id: 't1', open: '<thinking>', close: '</thinking>', enabled: false }],
            }),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.mes, '上半思维链\n\n正文内容');
    });

    it('思考标签列表为空时 getActiveThinkingTag 返回 null', () => {
        assert.equal(getActiveThinkingTag(normalizeConfig({ thinkingTags: [] })), null);
    });
});

describe('clearReasoning 清除推理块', () => {
    it('changed=true 时 reasoning 被清空', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '上半思维链\n<main_Story>\n正文内容',
            config: config({ clearReasoning: true }),
        });

        assert.equal(r.changed, true);
        assert.equal(r.reasoning, '');
        assert.equal(r.mes, '<thinking>\n上半思维链\n</thinking>\n\n正文内容');
    });

    it('changed=false 时 reasoning 保持原值（no-reasoning）', () => {
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning: '   ',
            config: config({ clearReasoning: true }),
        });

        assert.equal(r.branch, 'no-reasoning');
        assert.equal(r.reasoning, '   ');
    });

    it('changed=false 时 reasoning 保持原值（body-extract-off）', () => {
        const reasoning = '上半思维链\n<main_Story>\n正文内容';
        const r = extractFromReasoning({
            mes: '原有正文',
            reasoning,
            config: config({ bodyExtract: false, cotExtract: false, clearReasoning: true }),
        });

        assert.equal(r.branch, 'body-extract-off');
        assert.equal(r.reasoning, reasoning);
    });

    it('changed=false 时 reasoning 保持原值（already-tagged）', () => {
        const reasoning = '整段思维链内容';
        const r = extractFromReasoning({
            mes: '<thinking>已有思考</thinking>正文',
            reasoning,
            config: config({ cotPrepend: true, clearReasoning: true }),
        });

        assert.equal(r.branch, 'already-tagged');
        assert.equal(r.reasoning, reasoning);
    });

    it('clearReasoning=false 时 reasoning 原样保留', () => {
        const reasoning = '上半思维链\n<main_Story>\n正文内容';
        const r = extractFromReasoning({
            mes: '',
            reasoning,
            config: config({ clearReasoning: false }),
        });

        assert.equal(r.changed, true);
        assert.equal(r.reasoning, reasoning);
    });
});

describe('格式保真', () => {
    it('Markdown 列表、XML 子标签、连续空行都被逐字保留', () => {
        const body = [
            '第一段',
            '',
            '',
            '第三段（上方有两个空行）',
            '',
            '- 列表项 A',
            '- 列表项 B',
            '',
            '<section>',
            '  <item id="1">子标签</item>',
            '</section>',
            '',
            '',
            '结尾段落',
        ].join('\n');

        const r = extractFromReasoning({
            mes: '',
            reasoning: ['思维链', '<main_Story>', body, '</main_Story>'].join('\n'),
            config: config(),
        });

        assert.equal(r.branch, 'cot+body');
        assert.ok(r.mes.includes('第一段\n\n\n第三段（上方有两个空行）'), '连续空行必须保留');
        assert.ok(r.mes.includes('- 列表项 A\n- 列表项 B'), 'Markdown 列表必须保留');
        assert.ok(r.mes.includes('<section>\n  <item id="1">子标签</item>\n</section>'), 'XML 子标签及缩进必须保留');
        assert.ok(r.mes.includes('</section>\n\n\n结尾段落'), '段尾空行必须保留');
        assert.ok(r.mes.endsWith('结尾段落'));
    });

    it('正文里的换行不会被压成一行', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '思维链\n<main_Story>\nA\nB\nC',
            config: config(),
        });

        assert.equal(r.body, 'A\nB\nC');
        assert.equal(r.mes, '<thinking>\n思维链\n</thinking>\n\nA\nB\nC');
    });
});

describe('normalizeConfig 配置归一化', () => {
    it('对多种输入都幂等：normalizeConfig(normalizeConfig(x)) 深等于 normalizeConfig(x)', () => {
        const inputs = [
            undefined,
            null,
            {},
            'not-an-object',
            42,
            { bodyExtract: true },
            { bodyExtract: 'yes', cotExtract: 1, cotPrepend: 'true', clearReasoning: 0 },
            {
                bodyExtract: true,
                bodyTags: [{ tag: '<main_Story>', remove: true }, '坏数据', null, { tag: '### 正文' }],
                cotExtract: true,
                thinkingTags: [{ open: '<thinking>' }, { open: '<a>', close: '</a>', enabled: false }],
                openMode: 'phrase',
                openPhrase: '开始',
                closeMode: 'phrase',
                closePhrase: '结束',
                clearReasoning: true,
            },
            { bodyTags: 'oops', thinkingTags: 42 },
            DEFAULT_CONFIG,
        ];

        for (const input of inputs) {
            const once = normalizeConfig(input);
            const twice = normalizeConfig(once);
            assert.deepEqual(twice, once, '幂等失败：' + JSON.stringify(input));
        }
    });

    it('缺字段回落到默认值', () => {
        const cfg = normalizeConfig({});

        assert.equal(cfg.bodyExtract, false);
        assert.equal(cfg.cotExtract, false);
        assert.equal(cfg.cotPrepend, false);
        assert.equal(cfg.clearReasoning, false);
        assert.equal(cfg.openMode, 'start');
        assert.equal(cfg.openPhrase, '');
        assert.equal(cfg.closeMode, 'bodyTag');
        assert.equal(cfg.closePhrase, '');
        assert.deepEqual(cfg.bodyTags, DEFAULT_CONFIG.bodyProfiles[0].tags);
        assert.deepEqual(cfg.thinkingTags, DEFAULT_CONFIG.thinkingProfiles[0].tags);
        assert.equal(cfg.bodyProfileId, DEFAULT_CONFIG.bodyProfileId, 'bodyProfileId 应回落到默认选中组');
        assert.equal(cfg.thinkingProfileId, DEFAULT_CONFIG.thinkingProfileId);
        assert.equal(cfg.fabPos, null, 'fabPos 缺省应为 null');
    });

    it('非数组的列表字段回落到默认列表', () => {
        assert.deepEqual(normalizeConfig({ bodyTags: 'oops' }).bodyTags, DEFAULT_CONFIG.bodyProfiles[0].tags);
        assert.deepEqual(normalizeConfig({ thinkingTags: {} }).thinkingTags, DEFAULT_CONFIG.thinkingProfiles[0].tags);
        assert.deepEqual(normalizeConfig({ bodyProfiles: 'oops' }).bodyTags, DEFAULT_CONFIG.bodyProfiles[0].tags);
        assert.deepEqual(normalizeConfig({ thinkingProfiles: 42 }).thinkingTags, DEFAULT_CONFIG.thinkingProfiles[0].tags);
    });

    it('布尔字段只有严格 true 才为 true', () => {
        const cfg = normalizeConfig({
            bodyExtract: 'yes',
            cotExtract: 1,
            cotPrepend: 'true',
            clearReasoning: 0,
        });

        assert.equal(cfg.bodyExtract, false);
        assert.equal(cfg.cotExtract, false);
        assert.equal(cfg.cotPrepend, false);
        assert.equal(cfg.clearReasoning, false);
    });

    it('列表条目补齐 id 与布尔字段，并滤掉非对象条目', () => {
        const cfg = normalizeConfig({
            bodyTags: [{ tag: '<main_Story>' }, '坏数据', null],
            thinkingTags: [{ open: '<thinking>', close: '</thinking>' }],
        });

        assert.equal(cfg.bodyTags.length, 1, '非对象条目应被过滤');
        assert.deepEqual(cfg.bodyTags[0], {
            id: 'body-tag-1',
            tag: '<main_Story>',
            remove: false,
            enabled: true,
        });
        assert.deepEqual(cfg.thinkingTags[0], {
            id: 'think-tag-1',
            open: '<thinking>',
            close: '</thinking>',
            enabled: true,
        });
    });

    it('返回新对象，不共享入参引用', () => {
        const input = { bodyTags: [{ id: 'b1', tag: '<main_Story>', remove: true, enabled: true }] };
        const cfg = normalizeConfig(input);

        assert.notEqual(cfg, input);
        assert.notEqual(cfg.bodyTags, input.bodyTags);
        assert.notEqual(cfg.bodyTags[0], input.bodyTags[0]);
    });

    it('未知的 openMode/closeMode 回落为 start / bodyTag', () => {
        const cfg = normalizeConfig({ openMode: 'whatever', closeMode: 'sideways' });

        assert.equal(cfg.openMode, 'start');
        assert.equal(cfg.closeMode, 'bodyTag');
    });
});

/** 统计 needle 在 text 里出现的次数，用于“只出现一次”的断言 */
function countOf(text, needle) {
    return text.split(needle).length - 1;
}

describe('配置组 · 1 旧配置迁移', () => {
    it('只给旧版 bodyTags 时自动包成名为「默认」的配置组并选中，标签内容不变', () => {
        const legacy = { bodyTags: [{ id: 'b1', tag: '<main_Story>', remove: true, enabled: true }] };
        const cfg = normalizeConfig(legacy);

        assert.equal(cfg.bodyProfiles.length, 1, '旧配置只能迁移出一个配置组');
        assert.equal(cfg.bodyProfiles[0].id, 'body-default');
        assert.equal(cfg.bodyProfiles[0].name, '默认');
        assert.equal(cfg.bodyProfileId, 'body-default', '迁移出的配置组必须被选中');
        assert.deepEqual(
            cfg.bodyTags,
            [{ id: 'b1', tag: '<main_Story>', remove: true, enabled: true }],
            '迁移后的 bodyTags 必须与旧配置逐字一致',
        );
        assert.deepEqual(cfg.bodyTags, cfg.bodyProfiles[0].tags, 'bodyTags 必须是选中组的解析结果');
    });

    it('只给旧版 thinkingTags 时同样迁移成「默认」配置组并选中', () => {
        const cfg = normalizeConfig({ thinkingTags: [{ open: '<cot>', close: '</cot>' }] });

        assert.equal(cfg.thinkingProfiles.length, 1);
        assert.equal(cfg.thinkingProfiles[0].id, 'think-default');
        assert.equal(cfg.thinkingProfiles[0].name, '默认');
        assert.equal(cfg.thinkingProfileId, 'think-default', '迁移出的配置组必须被选中');
        assert.deepEqual(cfg.thinkingTags, [{ id: 'think-tag-1', open: '<cot>', close: '</cot>', enabled: true }]);
    });

    it('旧配置迁移后仍能驱动提取（迁移不改变语义）', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '思维链\n<main_Story>\n正文',
            config: { bodyExtract: true, cotExtract: true, bodyTags: [{ tag: '<main_Story>', remove: true }] },
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(r.mes, '<thinking>\n思维链\n</thinking>\n\n正文', '思考标签应回落到默认组 <thinking>');
    });

    it('迁移不回写入参，也不与入参共享标签对象', () => {
        const legacy = { bodyTags: [{ tag: '<main_Story>' }] };
        const cfg = normalizeConfig(legacy);

        assert.equal(legacy.bodyTags[0].remove, undefined, '入参不得被改写');
        assert.equal(legacy.bodyTags[0].id, undefined, '入参不得被补上 id');
        assert.notEqual(cfg.bodyProfiles[0].tags[0], legacy.bodyTags[0], '标签必须是新对象');
    });
});

describe('配置组 · 2 配置组解析', () => {
    const bodyProfiles = [
        { id: 'a', name: 'A 组', tags: [{ id: 'a1', tag: '<tag_a>', remove: false, enabled: true }] },
        { id: 'b', name: 'B 组', tags: [{ id: 'b1', tag: '<tag_b>', remove: true, enabled: true }] },
    ];
    const thinkingProfiles = [
        { id: 'ta', name: 'TA 组', tags: [{ id: 'ta1', open: '<cot_a>', close: '</cot_a>', enabled: true }] },
        { id: 'tb', name: 'TB 组', tags: [{ id: 'tb1', open: '<cot_b>', close: '</cot_b>', enabled: true }] },
    ];

    it('bodyProfileId 指向 B 时 bodyTags 是 B 组的解析结果，其余组仍保留', () => {
        const cfg = normalizeConfig({ bodyProfiles, bodyProfileId: 'b' });

        assert.equal(cfg.bodyProfileId, 'b');
        assert.deepEqual(cfg.bodyTags.map(t => t.tag), ['<tag_b>'], '必须解析出 B 组的标签');
        assert.equal(cfg.bodyTags[0].remove, true, 'B 组的 remove 设置也要带出来');
        assert.equal(cfg.bodyProfiles.length, 2, '未选中的组也要保留在配置里');
        assert.deepEqual(cfg.bodyProfiles.map(p => p.name), ['A 组', 'B 组'], '组顺序不得打乱');
    });

    it('bodyProfileId 指向不存在的组时回落到第一个组', () => {
        const cfg = normalizeConfig({ bodyProfiles, bodyProfileId: 'ghost' });

        assert.equal(cfg.bodyProfileId, 'a', 'bodyProfileId 必须被纠正为第一个组的 id');
        assert.deepEqual(cfg.bodyTags.map(t => t.tag), ['<tag_a>']);
    });

    it('thinkingProfileId 指向 B 时 thinkingTags 是 B 组的解析结果', () => {
        const cfg = normalizeConfig({ thinkingProfiles, thinkingProfileId: 'tb' });

        assert.equal(cfg.thinkingProfileId, 'tb');
        assert.deepEqual(cfg.thinkingTags.map(t => t.open), ['<cot_b>']);
        assert.deepEqual(getActiveThinkingTag(cfg), { open: '<cot_b>', close: '</cot_b>' });
    });

    it('thinkingProfileId 指向不存在的组时回落到第一个组', () => {
        const cfg = normalizeConfig({ thinkingProfiles, thinkingProfileId: 'ghost' });

        assert.equal(cfg.thinkingProfileId, 'ta');
        assert.deepEqual(getActiveThinkingTag(cfg), { open: '<cot_a>', close: '</cot_a>' });
    });

    it('引擎按选中组的标签切分正文', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '思考\n<tag_b>\n正文',
            config: config({ bodyProfiles, bodyProfileId: 'b' }),
        });

        assert.equal(r.matchedTag, '<tag_b>', '命中的必须是 B 组的标签');
        assert.equal(r.body, '正文');
        assert.equal(r.branch, 'cot+body');
    });
});

describe('配置组 · 3 空组列表回落', () => {
    it('bodyProfiles 为空数组时回落到默认配置组（含 <main_Story>）', () => {
        const cfg = normalizeConfig({ bodyProfiles: [] });

        assert.equal(cfg.bodyProfiles.length, 1, '必须补上一个默认组');
        assert.equal(cfg.bodyProfiles[0].name, '默认');
        assert.deepEqual(cfg.bodyProfiles[0].tags.map(t => t.tag), ['<main_Story>']);
        assert.equal(cfg.bodyProfileId, cfg.bodyProfiles[0].id, '默认组必须被选中');
        assert.deepEqual(cfg.bodyTags, cfg.bodyProfiles[0].tags);
    });

    it('thinkingProfiles 为空数组时回落到默认 <thinking>', () => {
        const cfg = normalizeConfig({ thinkingProfiles: [] });

        assert.equal(cfg.thinkingProfiles.length, 1);
        assert.deepEqual(cfg.thinkingProfiles[0].tags.map(t => t.open), ['<thinking>']);
        assert.deepEqual(getActiveThinkingTag(cfg), { open: '<thinking>', close: '</thinking>' });
        assert.equal(cfg.thinkingProfileId, cfg.thinkingProfiles[0].id);
    });

    it('两边都为空时都回落默认，且不污染 DEFAULT_CONFIG', () => {
        const cfg = normalizeConfig({ bodyProfiles: [], thinkingProfiles: [] });

        assert.deepEqual(cfg.bodyTags, DEFAULT_CONFIG.bodyProfiles[0].tags);
        assert.deepEqual(cfg.thinkingTags, DEFAULT_CONFIG.thinkingProfiles[0].tags);
        cfg.bodyTags[0].tag = 'MUTATED';
        assert.equal(DEFAULT_CONFIG.bodyProfiles[0].tags[0].tag, '<main_Story>', '默认组必须克隆，不能共享引用');
    });
});

describe('配置组 · 4 幂等（覆盖带配置组的输入）', () => {
    it('normalizeConfig(normalizeConfig(x)) 深等于 normalizeConfig(x)', () => {
        const inputs = [
            {
                bodyProfiles: [
                    { id: 'a', name: 'A', tags: [{ id: 'a1', tag: '<tag_a>', remove: true, enabled: true }] },
                    { id: 'b', name: 'B', tags: [] },
                ],
                bodyProfileId: 'b',
                thinkingProfiles: [
                    { id: 't', name: 'T', tags: [{ id: 't1', open: '<cot>', close: '</cot>', enabled: false }] },
                ],
                thinkingProfileId: 't',
                fabPos: { x: 12.4, y: 8.6 },
            },
            { bodyProfiles: [], bodyProfileId: 'ghost', thinkingProfiles: [], thinkingProfileId: 'ghost', fabPos: null },
            { bodyProfiles: [{ name: '无 id 的组', tags: [{ tag: '<x>' }] }], bodyProfileId: undefined },
            { bodyTags: [{ tag: '<main_Story>' }], thinkingTags: [] },
        ];

        for (const input of inputs) {
            const once = normalizeConfig(input);
            const twice = normalizeConfig(once);
            assert.deepEqual(twice, once, '幂等失败：' + JSON.stringify(input));
        }
    });
});

describe('配置组 · 5 不共享引用', () => {
    it('深改 normalizeConfig 结果不影响入参', () => {
        const input = {
            bodyProfiles: [{ id: 'a', name: 'A', tags: [{ id: 'a1', tag: '<tag_a>', remove: false, enabled: true }] }],
            thinkingProfiles: [{ id: 't', name: 'T', tags: [{ id: 't1', open: '<cot>', close: '</cot>', enabled: true }] }],
        };
        const cfg = normalizeConfig(input);

        cfg.bodyProfiles[0].name = 'MUTATED';
        cfg.bodyProfiles[0].tags[0].tag = 'MUTATED';
        cfg.bodyProfiles.push({ id: 'new', name: 'NEW', tags: [] });
        cfg.thinkingProfiles[0].tags[0].open = 'MUTATED';

        assert.equal(input.bodyProfiles.length, 1, '不得向入参数组追加元素');
        assert.equal(input.bodyProfiles[0].name, 'A');
        assert.equal(input.bodyProfiles[0].tags[0].tag, '<tag_a>', '不得改动入参的标签对象');
        assert.equal(input.thinkingProfiles[0].tags[0].open, '<cot>');
    });

    it('同一份输入的两次 normalize 结果互不影响', () => {
        const input = {
            bodyProfiles: [{ id: 'a', name: 'A', tags: [{ id: 'a1', tag: '<tag_a>', remove: true, enabled: true }] }],
        };
        const first = normalizeConfig(input);
        const second = normalizeConfig(input);

        first.bodyProfiles[0].tags[0].tag = 'MUTATED';
        first.bodyTags[0].remove = false;

        assert.equal(second.bodyProfiles[0].tags[0].tag, '<tag_a>');
        assert.equal(second.bodyTags[0].remove, true);
    });

    it('回落到默认组时同样拿到独立副本', () => {
        const first = normalizeConfig({});
        const second = normalizeConfig({});

        first.bodyProfiles[0].tags[0].tag = 'MUTATED';
        first.thinkingProfiles[0].tags[0].open = 'MUTATED';

        assert.equal(second.bodyTags[0].tag, '<main_Story>');
        assert.equal(second.thinkingTags[0].open, '<thinking>');
        assert.equal(DEFAULT_CONFIG.bodyProfiles[0].tags[0].tag, '<main_Story>', 'DEFAULT_CONFIG 不得被改动');
        assert.equal(DEFAULT_CONFIG.thinkingProfiles[0].tags[0].open, '<thinking>');
    });
});

describe('配置组 · 6 fabPos 校验', () => {
    it('取整后保存合法坐标', () => {
        assert.deepEqual(normalizeConfig({ fabPos: { x: 1.6, y: -2 } }).fabPos, { x: 2, y: -2 });
        assert.deepEqual(normalizeConfig({ fabPos: { x: 0, y: 0 } }).fabPos, { x: 0, y: 0 }, '0 是合法坐标');
        assert.deepEqual(normalizeConfig({ fabPos: { x: 100.5, y: 20 } }).fabPos, { x: 101, y: 20 });
    });

    it('null / 缺失 / 非数字都回落为 null', () => {
        assert.equal(normalizeConfig({}).fabPos, null, '缺失应为 null');
        assert.equal(normalizeConfig({ fabPos: null }).fabPos, null);
        assert.equal(normalizeConfig({ fabPos: 'right-bottom' }).fabPos, null, '字符串不是坐标');
        assert.equal(normalizeConfig({ fabPos: {} }).fabPos, null, '缺 x / y 应为 null');
        assert.equal(normalizeConfig({ fabPos: { x: 'abc', y: 1 } }).fabPos, null, 'x 非数字应为 null');
        assert.equal(normalizeConfig({ fabPos: { x: 1, y: 'abc' } }).fabPos, null, 'y 非数字应为 null');
        assert.equal(normalizeConfig({ fabPos: { x: NaN, y: 0 } }).fabPos, null);
        assert.equal(normalizeConfig({ fabPos: { x: Infinity, y: 0 } }).fabPos, null);
    });
});

describe('思考标签去重 · 7 推理块已带标签', () => {
    it('推理块已有完整 <thinking>…</thinking> 时不重复补，且仍切分正文标签', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '<thinking>\n已有思考\n</thinking>\n<main_Story>\n正文',
            config: config(),
        });

        assert.equal(r.branch, 'cot+body');
        assert.equal(countOf(r.mes, '<thinking>'), 1, '开标签只能出现一次：' + JSON.stringify(r.mes));
        assert.equal(countOf(r.mes, '</thinking>'), 1, '闭标签只能出现一次：' + JSON.stringify(r.mes));
        assert.equal(r.cot, '<thinking>\n已有思考\n</thinking>', '思维链块应原样保留');
        assert.equal(r.matchedTag, '<main_Story>');
        assert.equal(r.body, '正文', '仍要按正文标签切分');
        assert.equal(r.mes, '<thinking>\n已有思考\n</thinking>\n\n正文');
    });

    it('只有 <thinking> 没有 </thinking> 时只在末尾补闭标签', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '<thinking>\n只有开头\n<main_Story>\n正文',
            config: config(),
        });

        assert.equal(r.cot, '<thinking>\n只有开头\n</thinking>', '不得重复开头，只补结尾');
        assert.equal(countOf(r.mes, '<thinking>'), 1, '开标签只能出现一次：' + JSON.stringify(r.mes));
        assert.equal(countOf(r.mes, '</thinking>'), 1, '闭标签必须被补上：' + JSON.stringify(r.mes));
        assert.equal(r.body, '正文');
    });

    it('只有 </thinking> 没有开头时只在最前面补开标签', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '只有结尾\n</thinking>\n<main_Story>\n正文',
            config: config(),
        });

        assert.equal(r.cot, '<thinking>\n只有结尾\n</thinking>', '不得重复结尾，只在最前面补开头');
        assert.equal(countOf(r.mes, '</thinking>'), 1, '闭标签只能出现一次：' + JSON.stringify(r.mes));
        assert.equal(countOf(r.mes, '<thinking>'), 1, '开标签必须被补上：' + JSON.stringify(r.mes));
        assert.ok(r.mes.startsWith('<thinking>\n'), '开标签必须在最前面：' + JSON.stringify(r.mes));
    });

    it('一个标签都没有时仍按 openMode / closeMode 正常补全', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '一些跑题内容。现在开始对用户输入进行分析\n<main_Story>\n正文',
            config: config({ openMode: 'phrase', openPhrase: '现在开始' }),
        });

        assert.equal(r.cot, '<thinking>\n现在开始对用户输入进行分析\n</thinking>');
        assert.ok(!r.cot.includes('跑题内容'), 'openMode=phrase 的丢弃行为必须保留');
    });

    it('自定义 <cot> 标签已有完整标签对时同样不重复补', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '<cot>\n思考\n</cot>\n<main_Story>\n正文',
            config: config({ thinkingTags: [{ id: 't1', open: '<cot>', close: '</cot>', enabled: true }] }),
        });

        assert.equal(r.cot, '<cot>\n思考\n</cot>');
        assert.equal(countOf(r.mes, '<cot>'), 1, '开标签只能出现一次：' + JSON.stringify(r.mes));
        assert.equal(countOf(r.mes, '</cot>'), 1, '闭标签只能出现一次：' + JSON.stringify(r.mes));
        assert.equal(r.body, '正文');
    });

    it('自定义 <cot> 标签只缺结尾时只补 </cot>', () => {
        const r = extractFromReasoning({
            mes: '',
            reasoning: '<cot>\n思考\n<main_Story>\n正文',
            config: config({ thinkingTags: [{ id: 't1', open: '<cot>', close: '</cot>', enabled: true }] }),
        });

        assert.equal(r.cot, '<cot>\n思考\n</cot>');
        assert.equal(countOf(r.mes, '<cot>'), 1, '开标签只能出现一次：' + JSON.stringify(r.mes));
        assert.equal(countOf(r.mes, '</cot>'), 1);
    });

    it('wrapCot 直接调用：三种已带标签情形都不重复补', () => {
        const cfg = normalizeConfig(config());

        assert.equal(wrapCot('<thinking>a</thinking>', cfg), '<thinking>a</thinking>', '完整标签原样返回');
        assert.equal(wrapCot('<thinking>\na', cfg), '<thinking>\na\n</thinking>', '缺结尾只补结尾');
        assert.equal(wrapCot('a\n</thinking>', cfg), '<thinking>\na\n</thinking>', '缺开头只补开头');
        assert.equal(wrapCot('a', cfg), '<thinking>\na\n</thinking>', '都没有时正常补全');
    });
});

describe('结果对象形状', () => {
    it('始终返回 mes/reasoning/changed/cot/body/matchedTag/branch 七个字段', () => {
        const r = extractFromReasoning({ mes: 'a', reasoning: 'b', config: config() });

        assert.deepEqual(Object.keys(r).sort(), [
            'body',
            'branch',
            'changed',
            'cot',
            'matchedTag',
            'mes',
            'reasoning',
        ]);
    });
});
describe('重复提取守卫 · shouldSkipExtract', () => {
    const marker = { at: 1, reasoningSig: hashText('原推理'), mesSig: hashText('提取后的正文') };

    it('没有记号时不跳过', () => {
        assert.equal(shouldSkipExtract(undefined, { reasoning: '原推理', mes: '提取后的正文' }), false);
        assert.equal(shouldSkipExtract(null, { reasoning: '', mes: '' }), false);
    });

    it('推理块与正文都没变时跳过', () => {
        assert.equal(shouldSkipExtract(marker, { reasoning: '原推理', mes: '提取后的正文' }), true);
    });

    it('用户改过正文就重新提取（不跳过）', () => {
        assert.equal(shouldSkipExtract(marker, { reasoning: '原推理', mes: '提取后的正文被我改坏了' }), false);
    });

    it('推理块变化后不跳过', () => {
        assert.equal(shouldSkipExtract(marker, { reasoning: '换了一段推理', mes: '提取后的正文' }), false);
    });

    it('旧版只有 len 的记号一律视为无效，允许重新提取', () => {
        assert.equal(shouldSkipExtract({ at: 1, len: 0 }, { reasoning: '', mes: '' }), false);
    });

    it('默认参数不会误判', () => {
        assert.equal(shouldSkipExtract(marker), false);
    });

    it('hashText 稳定且区分内容', () => {
        assert.equal(hashText('abc'), hashText('abc'));
        assert.notEqual(hashText('abc'), hashText('abd'));
        assert.equal(hashText(null), hashText(''));
    });
});
describe('重新提取 · stripLeadingCot 去重', () => {
    const cfg = { ...DEFAULT_CONFIG, bodyExtract: true, cotExtract: true, cotPrepend: true };

    it('纯思维链前置后改正文，再提取不会出现两份思维链', () => {
        const reasoning = '思考过程';
        const first = extractFromReasoning({ mes: '正文旧', reasoning, config: cfg });
        assert.equal(first.mes, '<thinking>\n思考过程\n</thinking>\n\n正文旧');

        const edited = '<thinking>\n思考过程\n</thinking>\n\n正文改坏了';
        assert.equal(stripLeadingCot(edited, reasoning, cfg), '正文改坏了');

        const again = extractFromReasoning({ mes: stripLeadingCot(edited, reasoning, cfg), reasoning, config: cfg });
        assert.equal(again.mes, '<thinking>\n思考过程\n</thinking>\n\n正文改坏了');
        assert.equal((again.mes.match(/<thinking>/g) || []).length, 1);
    });

    it('推理块里有正文标签时，改写后的正文再提取仍只有一份思维链', () => {
        const reasoning = '分析\n<main_Story>\n正文\n</main_Story>';
        const edited = '<thinking>\n分析\n</thinking>\n\n<main_Story>\n正文改坏了\n</main_Story>';
        const again = extractFromReasoning({ mes: stripLeadingCot(edited, reasoning, cfg), reasoning, config: cfg });
        assert.equal((again.mes.match(/<thinking>/g) || []).length, 1);
        assert.ok(again.mes.includes('正文\n</main_Story>'));
    });

    it('正文开头没有思维链块时原样返回', () => {
        assert.equal(stripLeadingCot('普通正文', '思考', cfg), '普通正文');
        assert.equal(stripLeadingCot('', '思考', cfg), '');
    });

    it('没有可用思考标签时不误删正文', () => {
        // 注意：配置里同时存在 profiles 时以 profiles 为准，旧的扁平 thinkingTags 会被忽略
        const off = { ...cfg, thinkingProfiles: [{ id: 'p-off', name: '空', tags: [] }], thinkingProfileId: 'p-off' };
        assert.equal(stripLeadingCot('<thinking>\n思考\n</thinking>\n\n正文', '思考', off), '<thinking>\n思考\n</thinking>\n\n正文');
    });
});
describe('补全设置跟随思考标签配置组', () => {
    const two = {
        ...DEFAULT_CONFIG,
        thinkingProfiles: [
            { id: 'p1', name: '开头固定', tags: [{ id: 't1', open: '<thinking>', close: '</thinking>' }], openMode: 'phrase', openPhrase: '开始分析', closeMode: 'bodyTag', closePhrase: '' },
            { id: 'p2', name: '结尾固定', tags: [{ id: 't2', open: '<cot>', close: '</cot>' }], openMode: 'start', openPhrase: '', closeMode: 'phrase', closePhrase: '分析结束' },
        ],
        thinkingProfileId: 'p1',
    };

    it('解析的是当前选中组的补全设置', () => {
        const a = normalizeConfig(two);
        assert.equal(a.openMode, 'phrase');
        assert.equal(a.openPhrase, '开始分析');
        assert.equal(a.closeMode, 'bodyTag');
        assert.equal(a.thinkingTags[0].open, '<thinking>');

        const b = normalizeConfig({ ...two, thinkingProfileId: 'p2' });
        assert.equal(b.openMode, 'start');
        assert.equal(b.closeMode, 'phrase');
        assert.equal(b.closePhrase, '分析结束');
        assert.equal(b.thinkingTags[0].open, '<cot>');
    });

    it('切换配置组后补全设置立刻变化（引擎行为跟着变）', () => {
        const reasoning = '跑题\n开始分析\n内容\n分析结束\n多余\n<main_Story>\n正文\n</main_Story>';
        const a = extractFromReasoning({ mes: '', reasoning, config: { ...two, bodyExtract: true, cotExtract: true } });
        assert.ok(a.mes.startsWith('<thinking>\n开始分析'), 'p1 以短语开头裁剪');

        const b = extractFromReasoning({ mes: '', reasoning, config: { ...two, bodyExtract: true, cotExtract: true, thinkingProfileId: 'p2' } });
        assert.ok(b.mes.startsWith('<cot>\n跑题'), 'p2 从最前面开始');
        assert.ok(b.mes.includes('分析结束\n</cot>') || b.mes.includes('分析结束\n多余\n</cot>'), 'p2 以短语结尾裁剪');
    });

    it('老配置的全局补全设置会作为缺省值迁进「默认」组', () => {
        const legacy = { bodyExtract: true, cotExtract: true, openMode: 'phrase', openPhrase: '甲', closeMode: 'phrase', closePhrase: '乙', thinkingTags: [{ open: '<t>', close: '</t>' }] };
        const n = normalizeConfig(legacy);
        assert.equal(n.thinkingProfiles.length, 1);
        assert.equal(n.thinkingProfiles[0].name, '默认');
        assert.equal(n.thinkingProfiles[0].openMode, 'phrase');
        assert.equal(n.thinkingProfiles[0].openPhrase, '甲');
        assert.equal(n.closePhrase, '乙');
    });

    it('新加的组缺省为“最前面 / 正文标签前面”', () => {
        const n = normalizeConfig({ ...two, thinkingProfiles: [...two.thinkingProfiles, { id: 'p3', name: '空', tags: [] }], thinkingProfileId: 'p3' });
        assert.equal(n.openMode, 'start');
        assert.equal(n.closeMode, 'bodyTag');
    });

    it('带补全设置的配置仍然幂等', () => {
        const once = normalizeConfig(two);
        assert.deepEqual(normalizeConfig(once), once);
    });
});

describe('标签只认行首', () => {
    const cfg = {
        ...DEFAULT_CONFIG,
        bodyExtract: true,
        cotExtract: true,
        bodyProfiles: [{
            id: 'b',
            name: '默认',
            tags: [
                { id: 't1', tag: '<time_point>', remove: false, enabled: true },
                { id: 't2', tag: '<main_Story>', remove: false, enabled: true },
            ],
        }],
        bodyProfileId: 'b',
    };

    it('行内提到的正文标签不触发提取', () => {
        const reasoning = '按照当前时间，<time_point>应更新为 11:30，然后继续写下去。';
        const r = extractFromReasoning({ mes: '原正文', reasoning, config: cfg });

        assert.equal(r.matchedTag, null);
        assert.equal(r.changed, false);
        assert.equal(r.branch, 'no-body-tag');
    });

    it('行首的正文标签照常匹配（含缩进与制表符）', () => {
        const reasoning = '思考…\n<time_point>\n11:30\n</time_point>\n正文在下面';
        const r = extractFromReasoning({ mes: '', reasoning, config: cfg });
        assert.equal(r.matchedTag, '<time_point>');

        const indented = extractFromReasoning({ mes: '', reasoning: '思考…\n\t  <time_point>\n11:30', config: cfg });
        assert.equal(indented.matchedTag, '<time_point>');
    });

    it('行内出现一次、行首出现一次时，取行首那次', () => {
        const reasoning = '先确认 <main_Story> 这个标签…\n后续闲聊\n<main_Story>\n真正的正文';
        const r = extractFromReasoning({ mes: '', reasoning, config: cfg });

        assert.equal(r.matchedTag, '<main_Story>');
        assert.equal(r.body, '<main_Story>\n真正的正文');
    });

    it('思考标签只在行内被提到时仍然补全', () => {
        const out = wrapCot('分析：按预设，<thinking> 标签应该放最前面', normalizeConfig({}));
        assert.ok(out.startsWith('<thinking>\n'), '行内 <thinking> 不该被当成已有标签');
        assert.ok(out.endsWith('</thinking>'));
    });

    it('思考标签在行首才算已有块', () => {
        assert.equal(hasCompleteTagBlock('<thinking>\n思考\n</thinking>', { open: '<thinking>', close: '</thinking>' }), true);
        assert.equal(hasCompleteTagBlock('这里提到 <thinking> 一下</thinking>', { open: '<thinking>', close: '</thinking>' }), false);
    });

    it('isLineStart 只放过空白', () => {
        const text = 'abc\n  <t>';
        assert.equal(isLineStart(text, text.indexOf('<t>')), true);
        assert.equal(isLineStart('abc<t>', 3), false);
        assert.equal(isLineStart('<t>', 0), true);
    });
});
