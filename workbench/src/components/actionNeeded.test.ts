import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildActionReplyMessage,
  collectAllPendingActions,
  collectAutoAckedActionIds,
  extractActionNeededFromMessage,
  findPendingActionForMessages,
  isNegatedActionBody,
  makeActionItemId,
  pruneAckedActionIds,
  splitMarkdownActionBlocks,
  type MinimalChatMessage,
} from './actionNeeded.ts';

describe('actionNeeded parser & anti-false-positive rules', () => {
  it('recognizes explicit bracket tags on single line and standalone lines', () => {
    const md1 = '结论：已完成。\n\n[需用户确认] 请确认是否立即推送 PR #5466。';
    const alerts1 = extractActionNeededFromMessage(md1);
    assert.equal(alerts1.length, 1);
    assert.equal(alerts1[0].label, '需用户确认');
    assert.equal(alerts1[0].source, 'explicit');
    assert.match(alerts1[0].body, /PR #5466/);

    const md2 = '[需用户操作]\n请在测试环境端重新扫码授权店铺 Token。\n完成后回复「已授权」。\n\n其他说明。';
    const alerts2 = extractActionNeededFromMessage(md2);
    assert.equal(alerts2.length, 1);
    assert.equal(alerts2[0].label, '需用户操作');
    assert.match(alerts2[0].body, /扫码授权/);
    assert.match(alerts2[0].body, /已授权/);

    const md3 = '- **[待用户拍板]** 选方案 A 还是方案 B？';
    const alerts3 = extractActionNeededFromMessage(md3);
    assert.equal(alerts3.length, 1);
    assert.equal(alerts3[0].label, '待用户拍板');
    assert.match(alerts3[0].body, /方案 A/);
  });

  it('recognizes Markdown callout blocks > [!ACTION] and > [需用户操作]', () => {
    const md = [
      '总结已完成。',
      '',
      '> [!ACTION]',
      '> 请用户核实 线上环境 线上主干 PR 编号后通知信息部合并。',
      '> 完成后在这里回一声。',
      '',
      '后续由白游跟进。',
    ].join('\n');

    const parts = splitMarkdownActionBlocks(md);
    const actionParts = parts.filter((p) => p.type === 'action');
    assert.equal(actionParts.length, 1);
    assert.equal(actionParts[0].label, '需用户操作');
    assert.match(actionParts[0].body, /通知信息部合并/);
    assert.match(actionParts[0].body, /回一声/);

    const md2 = '> [需用户决策] 是否今日上线新版本？';
    const alerts2 = extractActionNeededFromMessage(md2);
    assert.equal(alerts2.length, 1);
    assert.equal(alerts2[0].label, '需用户决策');
    assert.equal(alerts2[0].body, '是否今日上线新版本？');
  });

  it('recognizes natural semantic fallbacks accurately', () => {
    const md1 =
      '- 卡点：无技术阻碍（原因：缺少上游基线门禁；需用户决策：选落地时机）。\n- 下一步：请用户拍板——选项 A（推荐）：发完 PR 后补齐；选项 B：现在同步加。';
    const alerts1 = extractActionNeededFromMessage(md1);
    assert.equal(alerts1.length, 2);
    assert.equal(alerts1[0].label, '需用户决策');
    assert.equal(alerts1[0].body, '选落地时机');
    assert.equal(alerts1[1].label, '待用户拍板');
    assert.match(alerts1[1].body, /选项 A/);

    const md2 = '需用户操作：登录平台C后台完成二次短信校验';
    const alerts2 = extractActionNeededFromMessage(md2);
    assert.equal(alerts2.length, 1);
    assert.equal(alerts2[0].label, '需用户操作');
    assert.equal(alerts2[0].body, '登录平台C后台完成二次短信校验');

    const md3 = '请用户确认本次改动边界是否符合预期';
    const alerts3 = extractActionNeededFromMessage(md3);
    assert.equal(alerts3.length, 1);
    assert.equal(alerts3[0].label, '需用户确认');
  });

  it('strictly excludes negated phrases and avoids false positives', () => {
    const samples = [
      '卡点：无（无需用户操作）。',
      '卡点：2 项 P1 阻塞放行（原因：未重打包；需用户操作：无需用户操作）。',
      '需用户确认：无',
      '需用户操作：不需要用户操作',
      '需用户决策：暂无',
      '待用户拍板：不涉及',
      '[需用户操作] 无',
      '[需用户确认] 无需操作',
      '本次修改为纯前端变更，不需要用户确认，也不用用户操作。',
      '下一步：等 @无限 实跑输出报告后，再向用户请示「推 PR」。',
    ];

    for (const text of samples) {
      const alerts = extractActionNeededFromMessage(text);
      assert.equal(alerts.length, 0, `Expected 0 alerts for: ${text}`);
    }

    assert.equal(isNegatedActionBody('无需用户操作'), true);
    assert.equal(isNegatedActionBody('不需要用户确认'), true);
    assert.equal(isNegatedActionBody('无'), true);
    assert.equal(isNegatedActionBody('选落地时机'), false);
  });

  it('ignores tags inside inline code, fenced code blocks, and <details> sections', () => {
    const md = [
      '文档规范：使用 `[需用户确认]` 或 `需用户操作：xxx` 标记待办。',
      '',
      '```markdown',
      '[需用户操作] 这是代码块示例',
      '> [!ACTION]',
      '> 代码块内不应触发红框',
      '```',
      '',
      '<details><summary>展开详情</summary>',
      '[需用户确认] 折叠区内的历史引用不应触发顶部红点',
      '</details>',
    ].join('\n');

    const alerts = extractActionNeededFromMessage(md);
    assert.equal(alerts.length, 0);
  });

  it('does NOT auto-clear pending alerts on normal user messages; only explicit ack clears them', () => {
    const messages: MinimalChatMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        botName: '白游',
        content: '结论：已就绪。\n[需用户确认] 请确认是否立即推送 线上环境 PR。',
        createdAt: '2026-12-09T15:00:00.000Z',
      },
      {
        id: 'm2',
        role: 'user',
        content: '顺便问一下另一个需求进度怎么样了',
        createdAt: '2026-12-09T15:02:00.000Z',
      },
    ];

    // Normal message from Dongdong must NOT clear earlier pending action
    const pending1 = findPendingActionForMessages(messages, new Set(), 'bot:baiyou');
    assert.ok(pending1);
    assert.equal(pending1.messageId, 'm1');
    assert.equal(pending1.label, '需用户确认');

    // Fine-grained itemId ack clears it
    const itemId = makeActionItemId('bot:baiyou', 'm1', 0);
    const pending2 = findPendingActionForMessages(messages, new Set([itemId]), 'bot:baiyou');
    assert.equal(pending2, null);
  });

  it('aggregates multi-thread and multi-item alerts centrally for Baiyou with fine-grained single-item ack', () => {
    const history: Record<string, MinimalChatMessage[]> = {
      'bot:baiyou': [
        {
          id: 'b1',
          role: 'assistant',
          botName: '白游',
          content: [
            '[需用户确认] 是否立即合并 PR #5466？',
            '[待用户拍板] 测试环境端今晚还是明早发版？',
          ].join('\n'),
          createdAt: '2026-12-09T15:05:00.000Z',
        },
        {
          id: 'b2',
          role: 'user',
          content: '我先看下别的，等会回你',
          createdAt: '2026-12-09T15:06:00.000Z',
        },
      ],
      'bot:kari': [
        {
          id: 'k1',
          role: 'assistant',
          botName: '卡里',
          content: '需用户操作：补传最新保健食品资质扫描件',
          createdAt: '2026-12-09T15:10:00.000Z',
        },
      ],
      'channel:main': [
        {
          id: 'c1',
          role: 'assistant',
          botName: '鹿野',
          content: '[需用户决策] 是否允许降级跳过无库存 SKU 导出？',
          createdAt: '2026-12-09T15:08:00.000Z',
        },
      ],
    };

    const sourceLabels = {
      'bot:baiyou': '白游',
      'bot:kari': '卡里',
      'channel:main': '#多 Agent 协作群',
    };

    // 1. All 4 alerts across 3 threads coexist and are sorted newest-first
    const all = collectAllPendingActions(history, new Set(), { sourceLabels });
    assert.equal(all.length, 4);
    assert.equal(all[0].sourceLabel, '卡里');
    assert.equal(all[0].itemId, makeActionItemId('bot:kari', 'k1', 0));
    assert.equal(all[1].sourceLabel, '#多 Agent 协作群');
    assert.equal(all[1].itemId, makeActionItemId('channel:main', 'c1', 0));
    // Within b1, alertIndex 0 and 1 coexist in original order
    assert.equal(all[2].itemId, makeActionItemId('bot:baiyou', 'b1', 0));
    assert.equal(all[3].itemId, makeActionItemId('bot:baiyou', 'b1', 1));

    // 2. Replying/acking ONLY b1:0 clears ONLY b1:0; the other 3 remain intact
    const afterSingleReply = collectAllPendingActions(
      history,
      new Set([makeActionItemId('bot:baiyou', 'b1', 0)]),
      { sourceLabels }
    );
    assert.equal(afterSingleReply.length, 3);
    assert.ok(!afterSingleReply.some((x) => x.itemId === makeActionItemId('bot:baiyou', 'b1', 0)));
    assert.ok(afterSingleReply.some((x) => x.itemId === makeActionItemId('bot:baiyou', 'b1', 1)));
    assert.ok(afterSingleReply.some((x) => x.itemId === makeActionItemId('bot:kari', 'k1', 0)));
    assert.ok(afterSingleReply.some((x) => x.itemId === makeActionItemId('channel:main', 'c1', 0)));

    // 3. Stale acked IDs are pruned cleanly while valid IDs are preserved
    const validId = makeActionItemId('bot:baiyou', 'b1', 0);
    const pruned = pruneAckedActionIds([validId, 'bot:baiyou:deleted_msg:0'], history);
    assert.deepEqual(pruned, [validId]);
  });

  it('deduplicates dual-write mirrored alerts between channel and bot:baiyou while recording mirrorItemIds', () => {
    const history: Record<string, MinimalChatMessage[]> = {
      'channel:main': [
        {
          id: 'c_sync',
          role: 'assistant',
          botName: '白游',
          content: '[需用户确认] 请确认 线上环境 合并窗口。',
          createdAt: '2026-12-09T15:20:00.000Z',
        },
      ],
      'bot:baiyou': [
        {
          id: 'b_sync',
          role: 'assistant',
          botName: '白游',
          content: '[需用户确认] 请确认 线上环境 合并窗口。',
          createdAt: '2026-12-09T15:20:02.000Z',
        },
      ],
    };

    const items = collectAllPendingActions(history, new Set());
    assert.equal(items.length, 1);
    assert.equal(items[0].sourceThreadKey, 'bot:baiyou');
    assert.deepEqual(items[0].mirrorItemIds, [makeActionItemId('channel:main', 'c_sync', 0)]);

    // Acking itemId + mirrorItemIds clears both copies completely
    const ackSet = new Set([items[0].itemId, ...(items[0].mirrorItemIds || [])]);
    assert.equal(collectAllPendingActions(history, ackSet).length, 0);
  });

  it('builds structured contextual reply text for single-item reply to Baiyou', () => {
    const text = buildActionReplyMessage(
      {
        sourceLabel: '卡里',
        label: '需用户操作',
        summary: '补传最新保健食品资质扫描件',
      },
      '已补传到素材库，继续推进'
    );
    assert.equal(
      text,
      '> [回复确认项 · 卡里 · 需用户操作] 补传最新保健食品资质扫描件\n\n已补传到素材库，继续推进'
    );
  });

  it('auto-acknowledges items already answered via [回复确认项] in chat history across devices', () => {
    const history: Record<string, MinimalChatMessage[]> = {
      'bot:wuxian': [
        {
          id: 'wx1',
          role: 'assistant',
          botName: '无限',
          content: '待用户拍板：是否推送 线上环境 分支并直建 PR？',
          createdAt: '2026-12-09T06:43:19.000Z',
        },
      ],
      'bot:baiyou': [
        {
          id: 'by1',
          role: 'assistant',
          botName: '白游',
          content: '[需用户确认] 是否批准将 线上环境 本地分支推送到远端并创建 PR？',
          createdAt: '2026-12-09T08:06:33.000Z',
        },
        {
          id: 'u1',
          role: 'user',
          content: '> [回复确认项 · 无限 · 待用户拍板] 是否推送 线上环境 分支并直建 PR？\n\n推PR',
          createdAt: '2026-12-09T07:53:54.000Z',
        },
        {
          id: 'u2',
          role: 'user',
          content: '> [回复确认项 · 白游 · 需用户确认] 是否批准将 线上环境 本地分支推送到远端并创建 PR？\n\n确认批准',
          createdAt: '2026-12-09T08:07:38.000Z',
        },
        {
          id: 'by2',
          role: 'assistant',
          botName: '白游',
          content: '[需用户操作] 请核实 PR #5481 并通知信息部合入。',
          createdAt: '2026-12-09T08:12:53.000Z',
        },
      ],
    };

    const autoAcked = collectAutoAckedActionIds(history);
    assert.ok(autoAcked.has(makeActionItemId('bot:wuxian', 'wx1', 0)));
    assert.ok(autoAcked.has(makeActionItemId('bot:baiyou', 'by1', 0)));
    assert.ok(!autoAcked.has(makeActionItemId('bot:baiyou', 'by2', 0)));

    const pending = collectAllPendingActions(history, new Set());
    assert.equal(pending.length, 1);
    assert.equal(pending[0].itemId, makeActionItemId('bot:baiyou', 'by2', 0));
  });

  it('suppresses duplicate inline semantic echo when the same message has an explicit action card', () => {
    const history: Record<string, MinimalChatMessage[]> = {
      'bot:baiyou': [
        {
          id: 'by_dup',
          role: 'assistant',
          botName: '白游',
          content: [
            '- 卡点：无阻塞（待用户拍板：是否推送 线上环境 分支并直提 PR）。',
            '',
            '> [需用户确认] 请确认是否现在推送 线上环境 分支并由 @无限 直接创建 PR？',
          ].join('\n'),
          createdAt: '2026-12-09T07:40:19.000Z',
        },
      ],
    };

    // Only the explicit alert (alertIndex=1) is surfaced in pending list
    const pending1 = collectAllPendingActions(history, new Set());
    assert.equal(pending1.length, 1);
    assert.equal(pending1[0].itemId, makeActionItemId('bot:baiyou', 'by_dup', 1));
    assert.equal(pending1[0].label, '需用户确认');

    // Acking alertIndex=1 clears the message completely without leaving alertIndex=0 hanging
    const pending2 = collectAllPendingActions(
      history,
      new Set([makeActionItemId('bot:baiyou', 'by_dup', 1)])
    );
    assert.equal(pending2.length, 0);
  });
});
