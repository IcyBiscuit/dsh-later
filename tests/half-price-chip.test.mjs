/**
 * 「半价时间」芯片的**真实渲染**回归（不是读源码正则）。
 *
 * 纯函数侧由 `tests/smart-window.test.ts` 钉住窗口规则；本文件补的是另一端：
 * `SchedPanel` 真的把 `nextHalfPriceAt` 接上快捷芯片，点选后确认按钮真的指向
 * 算出来的那个目标。漏接/写错 key/label 时，纯函数测试全绿而用户看不到按钮——
 * 这正是本仓在设置面踩过的「测试绿、界面照样不对」一类问题，所以两边都测。
 *
 * 时间固定成 2026-08-19 15:00（Asia/Shanghai）：默认时段下它落在下午工作时段，
 * 下一半价窗口是当天 18:00，与智能芯片的同一时刻目标相同——这里同时确认新芯片
 * 没有把旧芯片挤掉。标签一律从字典取值，中英文案改名时测试不需要跟着改硬编码。
 *
 * @module tests/half-price-chip
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTranspiledTree } from '../scripts/transpile-module.mjs';
import { compileClientModule, findNode, makeHostRequire } from './helpers/settings-render-harness.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const skip = existsSync(join(repoRoot, 'node_modules/esbuild'))
  ? false
  : 'node_modules/esbuild 不在（本测需要在内存里打客户端 bundle）';

/** 递归取出一棵渲染树里的文本（mini React 的 children 可能是字符串或元素）。 */
function textOf(node) {
  if (typeof node === 'string') return node;
  if (node === null || typeof node !== 'object') return '';
  return (node.children ?? []).map(textOf).join('');
}

/** 按渲染顺序收集快捷芯片。 */
function collectChips(tree) {
  const out = [];
  const walk = (node) => {
    if (node === null || typeof node !== 'object' || !('type' in node)) return;
    if (node.props?.className?.includes?.('ss-quick-chip')) out.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return out;
}

/** 按文案找一枚快捷芯片。 */
function chipByLabel(tree, label) {
  return findNode(tree, (node) => node.props?.className?.includes?.('ss-quick-chip') && textOf(node) === label);
}

/** 渲染一次面板；now 固定，interval 换成空实现（本测不需要秒级跳动）。 */
async function renderPanelAt(epoch) {
  const realNow = Date.now;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  Date.now = () => epoch;
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => undefined;
  try {
    const hostRequire = makeHostRequire();
    const panelMod = await compileClientModule('client/components/SchedPanel.tsx', hostRequire);
    const react = hostRequire('react');
    const { dictFor } = await loadTranspiledTree('src/client/locales/ui.ts');
    const dict = dictFor('zh');
    const view = react.__mount(
      react.createElement(panelMod.SchedPanel, {
        defaultPrompt: '半价测试',
        schedules: [],
        timeZone: 'Asia/Shanghai',
        busy: false,
        t: dict,
        lang: 'zh',
        onClose: () => {},
        onCreate: async () => {},
        onDelete: () => {},
        bottom: 40,
        anchorRef: { current: null },
        panelRef: { current: null },
        smartWindow: undefined,
        promptLimits: undefined,
      }),
    );
    // 首次展开必须发生在桩仍生效时：`useNow` 的 effect 在这一帧注册 interval，
    // 若等 `finally` 恢复真 `setInterval` 后再读 `view.tree`，测试进程会被一条
    // 真实的秒级定时器挂住。后续展开 deps 不变，不会再注册。
    void view.tree;
    return { view, dict };
  } finally {
    Date.now = realNow;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  }
}

test('15:00 的面板渲染出「半价时间」芯片，点选后确认按钮指向 18:00', { skip }, async () => {
  const { view, dict } = await renderPanelAt(Date.parse('2026-08-19T07:00:00.000Z')); // 15:00 +08
  const chip = chipByLabel(view.tree, dict.quickHalfPrice);
  assert.ok(chip !== null, '面板里应有一枚「半价时间」芯片（label 由 quickHalfPrice 提供）');
  assert.equal(chip.props['aria-pressed'], false, '默认选中的是「10分钟后」，半价芯片不应预先按下');

  chip.props.onClick();
  const selected = chipByLabel(view.tree, dict.quickHalfPrice);
  assert.equal(selected.props['aria-pressed'], true, '点击后半价芯片应进入按下态');

  const confirm = findNode(view.tree, (node) => node.props?.className === 'ss-confirm');
  assert.ok(confirm !== null, '面板应有确认按钮');
  assert.match(textOf(confirm), /18:00/, `确认按钮应显示半价目标 18:00，实际：${textOf(confirm)}`);
});

test('同一时刻智能芯片仍然存在（新增不替换）', { skip }, async () => {
  const { view, dict } = await renderPanelAt(Date.parse('2026-08-19T07:00:00.000Z'));
  const smart = chipByLabel(view.tree, dict.quickSmart);
  assert.ok(smart !== null, '原有智能芯片必须保留');
});

test('芯片顺序：智能 + 半价收尾，且智能那枚从新行开始', { skip }, async () => {
  const { view, dict } = await renderPanelAt(Date.parse('2026-08-19T07:00:00.000Z'));
  const chips = collectChips(view.tree);
  const labels = chips.map(textOf);
  assert.deepEqual(
    labels.slice(-2),
    [dict.quickSmart, dict.quickHalfPrice],
    `最后两枚应是智能 / 半价，实际：${JSON.stringify(labels)}`,
  );
  assert.ok(
    labels.indexOf(dict.quickCustom) < labels.indexOf(dict.quickSmart),
    '「自定义」应排在智能芯片之前，否则后两枚无法收尾',
  );
  const [smart, half] = chips.slice(-2);
  assert.match(smart.props.className, /ss-quick-row-start/, '智能芯片应强制从新行第一列开始');
  assert.doesNotMatch(half.props.className, /ss-quick-row-start/, '半价芯片应紧跟在智能芯片后面占第二列');
});
