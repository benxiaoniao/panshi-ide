// AI diff 审阅的「面板装配」测试：用假 DOM 跑 web/app.js 里的真实 aiRenderDiff / aiAddApplyIfCode
// （node tests/前端_diff_面板_test.js）——纯函数测过不等于面板不报错，arguments.callee 那类坑只有跑装配才露头。
const fs = require('fs');
const path = require('path');
const 源 = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
const 起 = 源.indexOf('const AI_DIFF_上下');
const 止 = 源.indexOf('async function aiSend');
if (起 < 0 || 止 < 0) { console.error('没找到 diff 段'); process.exit(1); }
const 片 = 源.slice(起, 止);

// ── 极简假 DOM ──
function 造元素(tag) {
  const el = {
    tag, children: [], 类: new Set(), textContent: '', disabled: false,
    _html: '',
    appendChild(c) { 这个.children.push(c); return c; },
    append(...cs) { cs.forEach((c) => 这个.children.push(c)); },
    classList: null
  };
  const 这个 = el;
  const 类 = el.类;   // 类: new Set() 只是对象属性，方法里得有个真正的变量接着
  const 找 = (根, cls) => {
    const 收 = [];
    const 走 = (n) => (n.children || []).forEach((c) => {
      if (!c) return;
      if (c.类 && c.类.has(cls)) 收.push(c);
      走(c);
    });
    走(根);
    return 收;
  };
  el.querySelectorAll = (sel) => 找(这个, sel.replace(/^\./, ''));
  el.querySelector = (sel) => 找(这个, sel.replace(/^\./, ''))[0] || { textContent: '' };
  el.classList = {
    add(c) { 类.add(c); }, remove(c) { 类.delete(c); },
    toggle(c, on) { if (on === undefined) { 类.has(c) ? 类.delete(c) : 类.add(c); } else if (on) 类.add(c); else 类.delete(c); }
  };
  Object.defineProperty(el, 'className', { get() { return [...类].join(' '); }, set(v) { 类.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => 类.add(x)); } });
  Object.defineProperty(el, 'innerHTML', { get() { return 这个._html; }, set(v) { 这个._html = v; 这个.children = []; } });
  return el;
}
const document = { createElement: (t) => 造元素(t) };

// ── 假 monaco / 假标签页 ──
const monaco = { Range: function (a, b, c, d) { this.a = a; this.b = b; this.c = c; this.d = d; } };
const 写过的 = [];
function 造标签(文) {
  return {
    model: {
      getValue: () => 文,
      getLineCount: () => 文.split('\n').length,
      getLineMaxColumn: (n) => 文.split('\n')[n - 1].length + 1,
      pushEditOperations: (a, edits) => { 写过的.push(edits[0].text); }
    }
  };
}
const 日志 = [];
const out = (类, 文) => 日志.push(类 + ':' + 文);

let 过 = 0, 失 = 0;
const 断言 = (名, 条件, 细节) => { if (条件) { 过++; console.log('  ✓ ' + 名); } else { 失++; console.log('  ✗ ' + 名 + ' ' + (细节 || '')); } };

function 跑一遍(旧文, ai回复, 动作) {
  const S = { active: 'x.jsh', tabs: new Map([['x.jsh', 造标签(旧文)]]) };
  const 工厂 = new Function('document', 'monaco', 'S', 'out', 'aiExtractCode', 片 + '\nreturn { aiAddApplyIfCode };');
  // 与 web/app.js 的 aiExtractCode 保持一致（含「剪掉围栏带来的末尾换行」）
  const 抽码 = (文) => {
    const m = [...文.matchAll(/```(?:jishi|jsh|砾)?\n([\s\S]*?)```/g)];
    return m.length ? m[m.length - 1][1].replace(/\n$/, '') : null;
  };
  const { aiAddApplyIfCode } = 工厂(document, monaco, S, out, 抽码);
  const msg = 造元素('div');
  aiAddApplyIfCode(msg, ai回复);
  const 链 = msg.children.find((c) => c && c.类 && c.类.has('ai-apply'));
  if (!链) return { 没链接: true };
  链.onclick();                       // 展开审阅
  const 挂 = msg.children.find((c) => c && c !== 链 && c !== msg.children[0]);
  const 按钮们 = 挂.children[0] ? 挂.children[0].children : [];
  const 应用 = 按钮们.find((b) => b && b.textContent === '应用接受的块');
  const 块盒 = 挂.children.filter((c) => c && c.类 && c.类.has('ai-hunk'));
  if (动作) 动作({ 链, 挂, 按钮们, 应用, 块盒 });
  return { 链, 挂, 按钮们, 应用, 块盒 };
}

// 1. 三处改动（相隔够远，不会被合并）：面板应给出 3 个块、默认全接受，应用后写回全文
{
  写过的.length = 0; 日志.length = 0;
  const 旧行 = [];
  for (let k = 1; k <= 20; k++) 旧行.push('令 v' + k + ' = ' + k);
  const 新行 = 旧行.slice();
  新行[1] = '令 v2 = 22'; 新行[10] = '令 v11 = 1111'; 新行[18] = '令 v19 = 1919';
  const 旧 = 旧行.join('\n'), 新 = 新行.join('\n');
  const r = 跑一遍(旧, '这是完整文件：\n```jishi\n' + 新 + '\n```\n完毕');
  断言('展开后 3 个块', r.块盒 && r.块盒.length === 3, '实际 ' + (r.块盒 && r.块盒.length));
  断言('找到「应用接受的块」按钮', !!r.应用);
  r.应用.onclick();
  断言('写回一次', 写过的.length === 1, '实际 ' + 写过的.length);
  断言('写回内容 = AI 全文', 写过的[0] === 新, JSON.stringify(写过的[0]));
  断言('提示里报了 3/3', 日志.some((s) => s.indexOf('3/3') >= 0), 日志.join(' | '));
  断言('按钮变已应用并禁用', r.应用.textContent.indexOf('已应用') >= 0 && r.应用.disabled === true);
}

// 2. 只接受第一块 → 写回的内容只带了第一处改动
{
  写过的.length = 0; 日志.length = 0;
  const 旧 = 'A\nB\nC\nD\nE\nF\nG\nH\nI\nJ';
  const 新 = 'A\nB2\nC\nD\nE\nF\nG\nH2\nI\nJ';
  const r = 跑一遍(旧, '```jishi\n' + 新 + '\n```', ({ 按钮们, 应用, 块盒 }) => {
    块盒[1].children[0].children[1].onclick();   // 第 2 块的「跳过这块」
    断言('跳过一块后按钮文案变「接受这块」', 块盒[1].children[0].children[1].textContent === '接受这块');
    断言('跳过状态生效', 块盒[1].类.has('跳过'));
  });
  r.应用.onclick();
  断言('只应用第 1 块', 写过的[0] === 'A\nB2\nC\nD\nE\nF\nG\nH\nI\nJ', JSON.stringify(写过的[0]));
  断言('提示 1/2', 日志.some((s) => s.indexOf('1/2') >= 0), 日志.join(' | '));
}

// 3. 全部跳过再点应用 → 拒绝，不写回
{
  写过的.length = 0; 日志.length = 0;
  const r = 跑一遍('甲\n乙', '```jishi\n甲\n乙2\n```', ({ 按钮们 }) => {
    按钮们.find((b) => b.textContent === '全部跳过').onclick();
  });
  r.应用.onclick();
  断言('全跳过不写回', 写过的.length === 0, '实际 ' + 写过的.length);
  断言('给出错误提示', 日志.some((s) => s.indexOf('没东西可应用') >= 0), 日志.join(' | '));
}

// 4. 与当前文件一致 → 不展开面板，提示无差异
{
  写过的.length = 0; 日志.length = 0;
  const 文 = '令 a = 1\n令 b = 2\n';   // 文件本身以换行结尾，代码块也是——这才叫真一致
  const r = 跑一遍(文, '```jishi\n' + 文 + '\n```');
  断言('一致时不建面板', (r.块盒 || []).length === 0 && !r.应用, '块 ' + (r.块盒 && r.块盒.length));
  断言('提示无差异', 日志.some((s) => s.indexOf('完全一致') >= 0), 日志.join(' | '));
}

// 5. 收起再审阅：链接可来回切换不炸
{
  日志.length = 0;
  const r = 跑一遍('A\nB', '```jishi\nA\nB2\n```');
  r.链.onclick();                       // 收起
  断言('收起后链接恢复文案', r.链.textContent.indexOf('逐块 diff') >= 0, r.链.textContent);
  r.链.onclick();                       // 再展开
  断言('再展开仍有 1 块', r.挂.children.filter((c) => c.类 && c.类.has('ai-hunk')).length === 1);
}

console.log('\n小结：' + 过 + ' 通过 / ' + 失 + ' 失败');
process.exit(失 ? 1 : 0);

