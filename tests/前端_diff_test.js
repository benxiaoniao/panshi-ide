// AI diff 逐块审阅的纯函数测试（node tests/前端_diff_test.js）
// 直接读 web/app.js 里的真实实现来跑，不复制一份——避免「测的是副本」。
const fs = require('fs');
const path = require('path');
const 源 = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
const 起 = 源.indexOf('const AI_DIFF_上下');
const 止 = 源.indexOf('function aiDiff行');
if (起 < 0 || 止 < 0) { console.error('没找到 diff 实现段'); process.exit(1); }
const 片 = 源.slice(起, 止);
const 工厂 = new Function(片 + '\nreturn { aiDiffHunks, aiDiff重建, AI_DIFF_上下 };');
const { aiDiffHunks, aiDiff重建, AI_DIFF_上下 } = 工厂();

let 过 = 0, 失 = 0;
function 断言(名, 条件, 细节) {
  if (条件) { 过++; console.log('  ✓ ' + 名); }
  else { 失++; console.log('  ✗ ' + 名 + '  ' + (细节 || '')); }
}
const 拆 = (t) => t.split('\n');

// 1. 完全一致 → 没有块
{
  const a = 拆('令 a = 1\n令 b = 2\n打印(a)');
  const 块 = aiDiffHunks(a, a);
  断言('无差异时 0 块', 块.length === 0, '实际 ' + 块.length);
}

// 2. 只改一行 → 恰好 1 块，且只圈住那一行
{
  const 旧 = 拆('令 a = 1\n令 b = 2\n令 c = 3\n令 d = 4\n令 e = 5');
  const 新 = 拆('令 a = 1\n令 b = 2\n令 c = 33\n令 d = 4\n令 e = 5');
  const 块 = aiDiffHunks(旧, 新);
  断言('改一行 → 1 块', 块.length === 1, '实际 ' + 块.length);
  断言('块起点是第 3 行（0 基 2）', 块[0] && 块[0].旧起 === 2, '实际 ' + (块[0] && 块[0].旧起));
  断言('旧 1 行 → 新 1 行', 块[0] && 块[0].旧行们.length === 1 && 块[0].新行们.length === 1);
  断言('新行内容对', 块[0] && 块[0].新行们[0] === '令 c = 33', 块[0] && 块[0].新行们[0]);
}

// 3. 两处相隔很远的改动 → 2 块；相邻（上下文内）→ 合成 1 块
{
  const 行们 = [];
  for (let i = 0; i < 30; i++) 行们.push('行' + i);
  const 远 = 行们.slice(); 远[2] = 'X'; 远[27] = 'Y';
  断言('相隔 25 行 → 2 块', aiDiffHunks(行们, 远).length === 2, '实际 ' + aiDiffHunks(行们, 远).length);
  const 近 = 行们.slice(); 近[2] = 'X'; 近[4] = 'Y';
  const 近块 = aiDiffHunks(行们, 近);
  断言('相隔 ' + (4 - 2 - 1) + ' 行（≤' + AI_DIFF_上下 * 2 + '）→ 合 1 块', 近块.length === 1, '实际 ' + 近块.length);
}

// 4. 只接受第一块 → 重建结果 = 新文的第一处 + 旧文的第二处
{
  const 旧 = 拆('A\nB\nC\nD\nE\nF\nG\nH\nI\nJ');
  const 新 = 拆('A\nB2\nC\nD\nE\nF\nG\nH2\nI\nJ');
  const 块 = aiDiffHunks(旧, 新);
  断言('两处改动 → 2 块', 块.length === 2);
  const 全收 = aiDiff重建(旧, 块, new Set(块.keys()));
  断言('全接受 = 新文', 全收 === 新.join('\n'));
  const 只一 = aiDiff重建(旧, 块, new Set([0]));
  断言('只收第 1 块', 只一 === 'A\nB2\nC\nD\nE\nF\nG\nH\nI\nJ', JSON.stringify(只一));
  const 都不 = aiDiff重建(旧, 块, new Set());
  断言('全跳过 = 旧文', 都不 === 旧.join('\n'));
}

// 5. 纯插入 / 纯删除
{
  const 旧 = 拆('甲\n乙\n丙');
  const 加行 = 拆('甲\n乙\n新行\n丙');
  const 块1 = aiDiffHunks(旧, 加行);
  断言('中间插一行 → 1 块、旧 0 行', 块1.length === 1 && 块1[0].旧行们.length === 0 && 块1[0].新行们.length === 1);
  断言('插入重建正确', aiDiff重建(旧, 块1, new Set([0])) === 加行.join('\n'));
  const 删行 = 拆('甲\n丙');
  const 块2 = aiDiffHunks(旧, 删行);
  断言('删一行 → 旧 1 行、新 0 行', 块2.length === 1 && 块2[0].旧行们.length === 1 && 块2[0].新行们.length === 0);
  断言('删除重建正确', aiDiff重建(旧, 块2, new Set([0])) === '甲\n丙');
}

// 6. 末行有无换行（split 出来的空串）不该造出假 diff
{
  const 旧 = 拆('甲\n乙\n');
  const 新 = 拆('甲\n乙\n');
  断言('末尾换行不造假 diff', aiDiffHunks(旧, 新).length === 0);
  const 新2 = 拆('甲\n乙');
  断言('去掉末尾换行 = 1 块（真实差异）', aiDiffHunks(旧, 新2).length === 1);
}

// 7. 超大文件走退化路径（不卡页面）
{
  const 旧 = 拆(Array.from({ length: 2100 }, (_, i) => '行' + i).join('\n'));
  const 新 = 拆(Array.from({ length: 2100 }, (_, i) => (i === 5 ? '改' : '行' + i)).join('\n'));
  const 起时 = Date.now();
  const 块 = aiDiffHunks(旧, 新);
  const 耗时 = Date.now() - 起时;
  断言('2100×2100 行 → 退化 1 块', 块.length === 1, '实际 ' + 块.length);
  断言('退化路径耗时 < 200ms（实际 ' + 耗时 + 'ms）', 耗时 < 200);
}

// 8. 2000 行以内仍走精细 LCS 且够快
{
  const 旧 = 拆(Array.from({ length: 1500 }, (_, i) => '行' + i).join('\n'));
  const 新 = 拆(Array.from({ length: 1500 }, (_, i) => (i === 700 ? '改' : '行' + i)).join('\n'));
  const 起时 = Date.now();
  const 块 = aiDiffHunks(旧, 新);
  const 耗时 = Date.now() - 起时;
  断言('1500 行 → 1 块仅 1 行', 块.length === 1 && 块[0].旧行们.length === 1, '实际块 ' + 块.length);
  console.log('    （1500 行 LCS 耗时 ' + 耗时 + 'ms）');
}

console.log('\n小结：' + 过 + ' 通过 / ' + 失 + ' 失败');
process.exit(失 ? 1 : 0);
