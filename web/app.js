self.MonacoEnvironment = {
  getWorkerUrl: function () {
    return URL.createObjectURL(new Blob([
      'self.MonacoEnvironment={baseUrl:"' + location.origin + '/"};importScripts("' + location.origin + '/vs/base/worker/workerMain.js");'
    ], { type: 'text/javascript' }));
  }
};
require.config({ paths: { vs: 'vs' } });

const $ = id => document.getElementById(id);
async function rpc(method, params) {
  const r = await fetch('/rpc', { method: 'POST', body: JSON.stringify({ method, params: params || {} }) });
  if (!r.ok) throw new Error('RPC ' + method + ' → ' + r.status);
  return r.json();
}
function fire(method, params) { return rpc(method, params).catch(() => {}); }

// M7-3：前端错误回报宿主日志（不开 DevTools 也能在宿主控制台看到页面报错）
window.addEventListener('error', ev => {
  try { fire('page.错误', { 消息: String(ev.message || ev.error || ''), 源: String(ev.filename || ''), 行: ev.lineno || 0 }); } catch (e) { /* ignore */ }
});
window.addEventListener('unhandledrejection', ev => {
  try { fire('page.错误', { 消息: '未处理的 Promise 拒绝: ' + String(ev.reason) }); } catch (e) { /* ignore */ }
});

const S = {
  tabs: new Map(),
  active: null,
  tree: [],
  expanded: new Set(['']),
  settings: { 字体: 14, 运行超时: 30 },
  issues: [],
  panel: 'out',
  paletteMode: 'cmd',
  paletteItems: [],
  paletteSel: 0,
  lspOk: null,
  lspDown: new Set(),
  langList: [],
  plugins: [],
  changeChain: new Map(),
  changeBuf: new Map(),
  changeTimer: new Map(),
  工程根: '',
  版本: '',
  基石版本: '',
  示例们: [],
  dbg: { 在跑: false, 停着: false, 路径: null, 断点们: new Map(), 装饰们: [], 停装饰: [], 日志: [], 栈: [], 变量: [] },
  test: { 在跑: false, 行们: [], 结果: null },
  emb: { 构建行们: [], 构建中: false, 构建源: null, 构建定时: null, 串口开着: false, 串口口: null, 读偏: 0, 串口定时: null },
  ai: { 历史们: [], 流式: null, 设置: null }
};
let editor = null;

const COMMANDS = [
  { name: '保存当前文件', hint: 'Ctrl+S', run: () => save() },
  { name: '运行当前文件', hint: 'F5', run: () => run() },
  { name: '调试当前文件', hint: 'F6', run: () => startDebug() },
  { name: '停止调试', hint: 'Shift+F5', run: () => stopDebug() },
  { name: '单步跳过', hint: 'F10', run: () => fire('dap.单步跳过') },
  { name: '单步进入', hint: 'F11', run: () => fire('dap.单步进入') },
  { name: '单步跳出', hint: 'Shift+F11', run: () => fire('dap.单步跳出') },
  { name: '格式化当前文件', hint: 'Shift+Alt+F', run: () => formatActive() },
  { name: '转到符号（当前文件）', hint: '@', run: () => openPalette('symbol') },
  { name: '运行测试', hint: '', run: () => runTests() },
  { name: '刷新文件树', hint: '', run: () => loadTree() },
  { name: '搜索文件内容', hint: '', run: () => openPalette('search') },
  { name: '打开设置', hint: '', run: () => openSettings() },
  { name: '打开文档站', hint: '', run: () => openDocs() },
  { name: '退出 IDE', hint: '', run: () => fire('app.quit') }
];

// 文档站（M5-5）：宿主用「站点」模块把 docs/*.md 生成为静态站，挂在同一个服务端的 /文档/ 下
async function openDocs() {
  try {
    const r = await rpc('文档.重建', {});
    if (!r.ok) { out('err', '文档站生成失败: ' + (r.错 || '')); setPanel('out'); return; }
    const 地 = location.origin + '/文档/';
    const 窗 = window.open(地, '_blank');
    if (!窗) out('meta', '新窗口被拦了，手动打开：' + 地);
    out('ok', '文档站已生成 ' + r.页数 + ' 页 · 目录 ' + r.目录);
  } catch (e) {
    out('err', '文档站生成请求失败: ' + e.message);
    setPanel('out');
  }
}

// LSP 语义令牌图例（与 jishi lsp capabilities 一致，V2 实测）
const SEM_TOKEN_TYPES = ['keyword', 'function', 'variable', 'parameter', 'namespace', 'property'];
const SEM_TOKEN_MODS = ['declaration', 'defaultLibrary', 'readonly'];

// 多语言（M5-1）：文件后缀 → Monaco 语言 id / 宿主语言服务 id（两者同名）
const LSP_LANGS = ['jishi', 'rust', 'python', 'typescript', 'javascript', 'json', 'c', 'cpp', 'go'];
const LSP_EXT = { jsh: 'jishi', rs: 'rust', py: 'python', ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', json: 'json', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', go: 'go', md: 'markdown', css: 'css', html: 'html', txt: 'plaintext' };
function langOf(p) {
  const i = (p || '').lastIndexOf('.');
  const e = i >= 0 ? p.slice(i + 1).toLowerCase() : '';
  return LSP_EXT[e] || 'plaintext';
}
function lsp挡() { return S.lspDown.has(langOf(S.active || '')); }

// ── LSP 区间换算 ────────────────────────────────────────────────
function lspRangeToMonaco(r) {
  return new monaco.Range(
    r.start.line + 1, r.start.character + 1,
    r.end.line + 1, r.end.character + 1
  );
}
function monacoRangeToLsp(r) {
  return {
    start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
    end: { line: r.endLineNumber - 1, character: r.endColumn - 1 }
  };
}
// LSP WorkspaceEdit.changes（uri→编辑们）→ Monaco 可应用的编辑列表
function lspEditsForPath(edit, path) {
  const out = [];
  if (!edit || !edit.changes) return out;
  for (const [uri, edits] of Object.entries(edit.changes)) {
    const p = uriToRel(uri);
    if (p !== path) continue;
    for (const e of edits) out.push({ range: lspRangeToMonaco(e.range), text: e.newText });
  }
  return out;
}
function uriToRel(uri) {
  let p = uri.startsWith('file:///') ? uri.slice(8) : uri;
  try { p = decodeURIComponent(p); } catch (e) { /* 原样 */ }
  p = p.replace(/\\/g, '/');
  if (S.工程根 && p.toLowerCase().startsWith(S.工程根.toLowerCase() + '/')) {
    return p.slice(S.工程根.length + 1);
  }
  return p;
}

require(['vs/editor/editor.main'], function () {
  monaco.languages.register({ id: 'jishi', semanticHighlighting: true });
  monaco.languages.setMonarchTokensProvider('jishi', window.JISHI_MONARCH);
  monaco.languages.setLanguageConfiguration('jishi', {
    comments: { lineComment: '#' },
    brackets: [['(', ')'], ['[', ']'], ['{', '}']],
    autoClosingPairs: [{ open: '"', close: '"' }, { open: "'", close: "'" }, { open: '(', close: ')' }, { open: '{', close: '}' }, { open: '[', close: ']' }]
  });
  // ── LSP 能力接入（M2 → M5-1）：一套 provider 注册给所有接入语言 ──
  // 语言由文件后缀定（langOf，定义在文件顶部：模态框外的 openFile 也要用），
  // 宿主按后缀查 languages/语言服务.json 并分会话；页面不再写死 'jishi'。
  LSP_LANGS.forEach(语言 => {
    monaco.languages.registerHoverProvider(语言, {
      provideHover: async (model, pos) => {
        if (lsp挡() || !S.active) return null;
        try {
          const r = await rpc('lsp.hover', { path: S.active, line: pos.lineNumber, col: pos.column });
          const h = r.悬停;
          if (!h) return null;
          const c = h.contents;
          let value = '';
          if (typeof c === 'string') value = c;
          else if (Array.isArray(c)) value = c.map(x => (typeof x === 'string' ? x : x.value || '')).join('\n\n');
          else value = c.value || '';
          if (!value) return null;
          return { contents: [{ value }], range: h.range ? lspRangeToMonaco(h.range) : undefined };
        } catch (e) { return null; }
      }
    });
    monaco.languages.registerCompletionItemProvider(语言, {
      triggerCharacters: ['.', ':', '<'],
      provideCompletionItem: async (model, pos) => {
        if (lsp挡() || !S.active) return null;
        try {
          const r = await rpc('lsp.补全', { path: S.active, line: pos.lineNumber, col: pos.column });
          const K = monaco.languages.CompletionKind;
          const kindMap = { 1: K.Text, 2: K.Method, 3: K.Function, 4: K.Constructor, 5: K.Field, 6: K.Variable, 7: K.Class, 8: K.Interface, 9: K.Module, 10: K.Property, 14: K.Keyword, 15: K.Snippet };
          return {
            suggestions: (r.项们 || []).map(it => ({
              label: it.label,
              kind: kindMap[it.kind] || K.Text,
              insertText: it.insertText || it.label,
              detail: it.detail || ''
            }))
          };
        } catch (e) { return null; }
      }
    });
    monaco.languages.registerDefinitionProvider(语言, {
      provideDefinition: async (model, pos) => {
        if (lsp挡() || !S.active) return null;
        try {
          const r = await rpc('lsp.定义', { path: S.active, line: pos.lineNumber, col: pos.column });
          const out = [];
          for (const loc of r.位置们 || []) {
            await openFile(loc.路径);
            const tab = S.tabs.get(loc.路径);
            if (tab) out.push({ uri: tab.model.uri, range: new monaco.Range(loc.行, loc.列, loc.行, loc.列) });
          }
          return out;
        } catch (e) { return null; }
      }
    });
    monaco.languages.registerSignatureHelpProvider(语言, {
      signatureHelpTriggerCharacters: ['(', ','],
      provideSignatureHelp: async (model, pos) => {
        if (lsp挡() || !S.active) return null;
        try {
          const r = await rpc('lsp.签名', { path: S.active, line: pos.lineNumber, col: pos.column });
          if (!r.签名 || !r.签名.signatures) return null;
          return {
            value: {
              activeSignature: r.签名.activeSignature || 0,
              activeParameter: r.签名.activeParameter || 0,
              signatures: r.签名.signatures.map(sg => ({
                label: sg.label,
                parameters: (sg.parameters || []).map(p => ({ label: p.label, documentation: typeof p.documentation === 'string' ? p.documentation : undefined }))
              }))
            },
            dispose() {}
          };
        } catch (e) { return null; }
      }
    });
    monaco.languages.registerCodeActionProvider(语言, {
      provideCodeActions: async (model, range) => {
        if (lsp挡() || !S.active) return { actions: [], dispose() {} };
        try {
          const r = await rpc('lsp.修复', { path: S.active, line: range.startLineNumber, col: range.startColumn });
          const actions = (r.动作们 || []).map(a => ({
            title: a.title,
            kind: a.kind || 'quickfix',
            isPreferred: !!a.isPreferred,
            edit: a.edit ? { edits: toMonacoWorkspaceEdits(a.edit) } : undefined
          }));
          return { actions, dispose() {} };
        } catch (e) { return { actions: [], dispose() {} }; }
      }
    });
    monaco.languages.registerRenameProvider(语言, {
      provideRenameEdits: async (model, pos, newName) => {
        if (lsp挡() || !S.active) return null;
        try {
          const r = await rpc('lsp.重命名', { path: S.active, line: pos.lineNumber, col: pos.column, 新名: newName });
          if (!r.编辑 || !r.编辑.changes) return null;
          const all = [];
          for (const [uri, edits] of Object.entries(r.编辑.changes)) {
            const p = uriToRel(uri);
            await openFile(p);
            const tab = S.tabs.get(p);
            if (!tab) continue;
            for (const e of edits) {
              all.push({ resource: tab.model.uri, version: tab.version, textEdit: { range: lspRangeToMonaco(e.range), text: e.newText } });
            }
          }
          return { edits: all, rejectReason: all.length ? undefined : '没有可改名之处' };
        } catch (e) { return null; }
      }
    });
  });
  // 语义高亮只给基石：各家 semanticTokens 图例不同，硬套 SEM_TOKEN_TYPES 会串色（M5 诚实边界）
  monaco.languages.registerDocumentSemanticTokensProvider('jishi', {
    getLegend() { return { tokenTypes: SEM_TOKEN_TYPES, tokenModifiers: SEM_TOKEN_MODS }; },
    provideDocumentSemanticTokens: async (model) => {
      if (lsp挡() || !S.active) return { data: new Uint32Array(0) };
      try {
        const path = S.active;
        const tab = S.tabs.get(path);
        const r = await rpc('lsp.语义令牌', { path });
        if (!tab || S.active !== path || tab.model.getVersionId() !== model.getVersionId()) {
          return { data: new Uint32Array(0) }; // 过期结果丢弃，等下一次
        }
        return { data: new Uint32Array(r.数据 || []) };
      } catch (e) { return { data: new Uint32Array(0) }; }
    },
    onDidChangeSemanticTokens: (listener) => ({ dispose() {} })
  });
  monaco.editor.defineTheme('panshi', {
    base: 'vs-dark', inherit: true,
    rules: [
      { token: 'keyword', foreground: '569cd6', fontStyle: 'bold' },
      { token: 'comment', foreground: '6a9955' },
      { token: 'string', foreground: 'ce9178' },
      { token: 'string.escape', foreground: 'd7ba7d' },
      { token: 'number', foreground: 'b5cea8' },
      { token: 'number.float', foreground: 'b5cea8' },
      { token: 'function', foreground: 'dcdcaa' },
      { token: 'variable', foreground: '9cdcdb' },
      { token: 'parameter', foreground: '9cdcdb' },
      { token: 'namespace', foreground: '4ec9b0' },
      { token: 'property', foreground: '9cdcfe' }
    ],
    colors: { 'editor.background': '#1e1e1e' }
  });
  editor = monaco.editor.create($('editor'), {
    model: null, theme: 'panshi', fontSize: S.settings.字体,
    fontFamily: 'Consolas, "Courier New", monospace',
    minimap: { enabled: false }, automaticLayout: true, scrollBeyondLastLine: false,
    renderWhitespace: 'boundary', unicodeHighlight: { ambiguousCharacters: false },
    glyphMargin: true
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save());
  editor.addCommand(monaco.KeyCode.F5, () => run());
  editor.addCommand(monaco.KeyCode.F6, () => startDebug());
  editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F5, () => stopDebug());
  editor.addCommand(monaco.KeyCode.F10, () => fire('dap.单步跳过'));
  editor.addCommand(monaco.KeyCode.F11, () => fire('dap.单步进入'));
  editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F11, () => fire('dap.单步跳出'));
  editor.addCommand(monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () => formatActive());
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyP, () => openPalette('cmd'));
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP, () => openPalette('file'));
  // 断点槽：点击行号左侧的 glyph 边距切换断点
  editor.onMouseDown(e => {
    if (e.target.type !== monaco.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
    const line = e.target.position ? e.target.position.lineNumber : null;
    if (line && S.active) toggleBreakpoint(S.active, line);
  });
  editor.onDidChangeCursorPosition(e => {
    $('st-pos').textContent = '行 ' + e.position.lineNumber + ', 列 ' + e.position.column;
  });
  boot();
});

async function boot() {
  try { S.settings = await rpc('config.get'); } catch (e) { /* 默认 */ }
  editor.updateOptions({ fontSize: S.settings.字体 });
  // M7-2：就绪前的 4 个 RPC 并行发（原来串行：lsp.语言们 1.2s 排最前，拖住首屏与树）
  const infoP = rpc('project.info').then(info => {
    S.工程根 = (info.根 || '').replace(/\\/g, '/').replace(/\/$/, '');
    S.版本 = info.版本 || '';
    S.基石版本 = info.基石版本 || '';
    $('proj').textContent = info.类型 + '工程 · ' + info.根;
  }).catch(() => { /* ignore */ });
  await Promise.all([infoP, loadLangs(), loadPlugins(), loadTree()]);
  await 载入示例();
  await 载入环境摘要();
  bindUI();
  renderWelcome();
  rpc('page.就绪', { 推送: true, 版本: S.版本, 窗开: Math.round(performance.now()) }).catch(() => { });
}

// 语言注册表：可用性由宿主真跑一次 --version 判定；不可用的语言直接挡掉，别让每个请求都等超时
async function loadLangs() {
  try {
    const r = await rpc('lsp.语言们');
    S.langList = r.语言们 || [];
    for (const it of S.langList) {
      if (!it.可用) S.lspDown.add(it.id);
    }
    const 缺 = S.langList.filter(it => !it.可用).map(it => it.名);
    if (缺.length) out('meta', '语言服务：可用 ' + (S.langList.length - 缺.length) + ' 种；未装 ' + 缺.join('、'));
  } catch (e) { /* 语言表读不到不影响编辑 */ }
}

// 插件（M5-2）：清单里的每条命令进命令面板；调用走「子进程 + 一个 JSON 回执」
async function loadPlugins() {
  try {
    const r = await rpc('插件.列表');
    S.plugins = r.插件们 || [];
    for (const p of S.plugins) {
      if (!p.可用) continue;
      for (const c of p.命令 || []) {
        COMMANDS.push({
          name: '插件：' + p.名 + ' · ' + (c.标题 || c.名),
          hint: 'plugin',
          run: () => runPlugin(p.名, c.名)
        });
      }
    }
    if (S.plugins.length) out('meta', '插件：' + S.plugins.map(p => p.名 + (p.可用 ? '' : '（入口缺失）')).join('、'));
  } catch (e) { /* 插件不影响编辑 */ }
}

async function runPlugin(插件, 命令) {
  setPanel('out');
  out('meta', '▶ 插件 ' + 插件 + ' · ' + 命令);
  try {
    const r = await rpc('插件.调用', { 插件, 命令, 参数: { path: S.active || '', 根: S.工程根 } });
    if (!r.ok) { out('err', '✗ ' + (r.错误 || '插件失败')); return; }
    const 结果 = r.结果 || {};
    if (结果.文本) out('out', 结果.文本);
    if (结果.打开) openFile(结果.打开);
    if (结果.通知) $('st-run').textContent = 结果.通知;
  } catch (e) { out('err', '✗ 插件调用异常：' + e.message); }
}

// ── 宿主→页面推送（L-2/M218）：事件队列 + 300ms 轮询 ──
// 0.3.9 的 窗口.调用页面 只认页面里 窗口.当 登记的处理器，纯 JS 页面登记不了 ⇒ 推送会被静默丢弃。
// 宿主改为排队（带序号），这里轮询取空；按序号去重，将来推送通道恢复也不会重复处理。
let 末序号 = 0;
function 分发事件(单) {
  if (!单 || 单.序 <= 末序号) return;
  末序号 = 单.序;
  if (单.函数 === '树已变') loadTree();
  else if (单.函数 === '打开文件') openFile(单.载荷.路径);
  else if (单.函数 === '诊断') applyPushedDiag(单.载荷);
  else if (单.函数 === '调试停') dbgStopped(单.载荷);
  else if (单.函数 === '调试输出') dbgOut(单.载荷);
  else if (单.函数 === '调试结束') dbgEnded(单.载荷);
  else if (单.函数 === '测试行') testLine(单.载荷);
  else if (单.函数 === '测试完成') testDone(单.载荷);
  else if (单.函数 === '构建行') buildLine(单.载荷);
  else if (单.函数 === '构建完成') buildDone(单.载荷);
}
let 拉取中 = false;
let 拉取再跑 = false;
async function 拉事件() {
  if (拉取中) { 拉取再跑 = true; return; }
  拉取中 = true;
  try {
    const r = await rpc('events.take', {});
    for (const 单 of r.事件们 || []) 分发事件(单);
  } catch (e) { /* 宿主忙/未就绪：下一拍再取 */ }
  finally {
    拉取中 = false;
    if (拉取再跑) { 拉取再跑 = false; 拉事件(); }
  }
}
// 推送两条路：
//  ① 0.1.1-A（基石 0.4.1 契约）宿主在 推() 后经 窗口.调用页面(窗号, "推送", 序号) 即时唤醒：
//     页面 __jishiWin("调用", '{"函数":"推送","载荷":"序号"}') 收到立刻拉，延迟降到「一拍」；
//     首次收到回执 events.唤醒确认{时:Date.now()}，宿主据此确认通道真的通并记唤醒耗时；
//  ② 兜底轮询：确认即时通道前 120ms 一拍；确认后放宽到 ~2.4s 一拍（约 0.42 次/秒，省空闲请求）；
//     同一序号只分发一次（末序号去重）。
let 轮询计数 = 0;
setInterval(() => {
  if (window.__推送确认过) {
    轮询计数 += 1;
    if (轮询计数 % 20 !== 0) return;
  }
  拉事件();
}, 120);
// 0.4.0 实测（M7-3 排障）/ 0.4.1 契约（0.1.1-A）：window.__jishiWin 的占位定义在 index.html 头部内联脚本里，
// 占位已负责拆「调用」信封并把 0.4.1 的「宿主事件就绪」报给宿主；这里只挂真正的分发器。
window.__jishiWinReady = function (ev, payload) {
  if (ev === '调用' && typeof payload === 'string') {
    try { const 封 = JSON.parse(payload); ev = 封.函数; payload = 封.载荷; } catch (e) { /* 非信封原样处理 */ }
  }
  if (ev === '推送') {
    if (!window.__推送确认过) {
      window.__推送确认过 = true;
      rpc('events.唤醒确认', { 时: Date.now() }).catch(() => {});
    }
    拉事件(); return;
  }
  // 宿主 调用页面(窗号, 事件名, 文本) 拆开信封后：能 JSON 解析出 {函数, 载荷} 就当事件直接分发
  let 单;
  try { 单 = JSON.parse(payload); } catch (e) { return; }
  if (单 && 单.函数) 分发事件({ 序: 1e12 + Date.now(), 函数: 单.函数, 载荷: 单.载荷 });
};
// 0.1.1-A 联调（2026-12-26 真窗实测）：头部内联脚本报的「宿主事件就绪」页面自报收到了（报过=真），
// 但宿主那边像是没登记上（调用页面返回真、页面 __jishiWin 不触发）。补报两次：脚本跑完一次、window.load 一次。
window.__jishiWinReady && (function () {
  try { window.__报宿主就绪 && window.__报宿主就绪(); } catch (e) {}
  window.addEventListener('load', function () { try { window.__报宿主就绪 && window.__报宿主就绪(); } catch (e) {} });
})();

async function loadTree() {
  const r = await rpc('fs.tree');
  S.tree = r.条目;
  renderTree();
}

function renderTree() {
  const root = { dirs: new Map(), files: [] };
  for (const e of S.tree) {
    const parts = e.路径.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push(e);
  }
  const box = $('tree');
  box.innerHTML = '';
  const walk = (node, prefix, depth) => {
    const dirs = [...node.dirs.keys()].sort();
    for (const d of dirs) {
      const full = prefix ? prefix + '/' + d : d;
      const open = S.expanded.has(full);
      const el = document.createElement('div');
      el.className = 'tnode dir';
      el.style.paddingLeft = (6 + depth * 14) + 'px';
      el.innerHTML = '<span class="ico">' + (open ? '▾' : '▸') + '</span>' + esc(d);
      el.onclick = () => { open ? S.expanded.delete(full) : S.expanded.add(full); renderTree(); };
      box.appendChild(el);
      if (open) walk(node.dirs.get(d), full, depth + 1);
    }
    for (const f of node.files.sort((a, b) => a.名.localeCompare(b.名))) {
      const el = document.createElement('div');
      el.className = 'tnode file' + (S.active === f.路径 ? ' sel' : '');
      el.style.paddingLeft = (6 + depth * 14 + 16) + 'px';
      el.innerHTML = '<span class="ico">•</span>' + esc(f.名);
      el.title = f.路径;
      el.onclick = () => openFile(f.路径);
      box.appendChild(el);
    }
  };
  walk(root, '', 0);
}

function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

async function openFile(path) {
  const 语言 = langOf(path);
  if (!S.tabs.has(path)) {
    const r = await rpc('fs.read', { path });
    const model = monaco.editor.createModel(r.文本, 语言, monaco.Uri.parse('file:///' + path));
    const tab = { model, dirty: false, view: null, issues: [], version: 1 };
    model.onDidChangeContent(e => {
      if (!tab.dirty) { tab.dirty = true; renderTabs(); syncTitle(); }
      sendChange(path, e.changes);
    });
    S.tabs.set(path, tab);
  }
  switchTo(path);
  if (!S.lspDown.has(语言)) {
    try {
      const r = await rpc('lsp.open', { path });
      if (r.ok === false) {
        S.lspDown.add(语言);
        out('err', '语言服务不可用（' + 语言 + '）：' + (r.错误 || ''));
      }
    } catch (e) { S.lspDown.add(语言); }
  }
  // CLI 静态检查只认基石；其他语言没有对应 CLI，不硬凑
  if (S.lspDown.has(语言) && 语言 === 'jishi') diagnose(path);
  refreshBpDecor(path);
  记住最近(path);
}

// ── 增量同步（LSP didChange）：防抖 150ms 合批，promise 链保序；保存时全量重同步兜底 ──
function sendChange(path, changes) {
  const tab = S.tabs.get(path);
  if (!tab || S.lspDown.has(langOf(path)) || !changes.length) return;
  const ls = changes.map(monacoChangeToLsp);
  const pend = S.changeBuf.get(path) || [];
  pend.push(...ls);
  S.changeBuf.set(path, pend);
  clearTimeout(S.changeTimer.get(path));
  S.changeTimer.set(path, setTimeout(() => flushChange(path), 150));
}
function monacoChangeToLsp(c) {
  return {
    range: {
      start: { line: c.range.startLineNumber - 1, character: c.range.startColumn - 1 },
      end: { line: c.range.endLineNumber - 1, character: c.range.endColumn - 1 }
    },
    text: c.text
  };
}
function flushChange(path) {
  const pend = S.changeBuf.get(path);
  if (!pend || !pend.length) return;
  S.changeBuf.delete(path);
  const tab = S.tabs.get(path);
  if (!tab || S.lspDown.has(langOf(path))) return;
  tab.version += 1;
  const prev = S.changeChain.get(path) || Promise.resolve();
  S.changeChain.set(path, prev.then(() =>
    fire('lsp.change', { path, changes: pend, version: tab.version })
  ));
}
function resyncFull(path) {
  const tab = S.tabs.get(path);
  if (!tab || S.lspDown.has(langOf(path))) return;
  const m = tab.model;
  const last = m.getLineCount();
  const full = [{
    range: { start: { line: 0, character: 0 }, end: { line: last - 1, character: m.getLineMaxColumn(last) - 1 } },
    text: m.getValue()
  }];
  tab.version += 1;
  const prev = S.changeChain.get(path) || Promise.resolve();
  S.changeChain.set(path, prev.then(() =>
    fire('lsp.change', { path, changes: full, version: tab.version })
  ));
}

function switchTo(path) {
  if (S.active && S.tabs.has(S.active)) S.tabs.get(S.active).view = editor.saveViewState();
  S.active = path;
  const tab = S.tabs.get(path);
  editor.setModel(tab.model);
  if (tab.view) editor.restoreViewState(tab.view);
  editor.focus();
  renderTabs();
  renderTree();
  $('st-path').textContent = path;
  {
    const 语言 = langOf(path);
    const 条目 = (S.langList || []).find(x => x.id === 语言);
    $('st-lang').textContent = (条目 ? 条目.名 : 语言) + (S.lspDown.has(语言) ? ' · 无语言服务' : '');
    $('st-lang').title = 条目 ? ((条目.版本 || '') + '\n' + (条目.提示 || '')) : '';
  }
  S.issues = tab.issues;
  renderProblems();
  syncTitle();
  refreshBpDecor(path);
}

function closeTab(path) {
  const tab = S.tabs.get(path);
  if (!tab) return;
  fire('lsp.close', { path });
  tab.model.dispose();
  S.tabs.delete(path);
  S.changeChain.delete(path);
  S.changeBuf.delete(path);
  clearTimeout(S.changeTimer.get(path));
  if (S.active === path) {
    S.active = null;
    const next = [...S.tabs.keys()][0];
    if (next) switchTo(next);
    else { editor.setModel(null); $('st-path').textContent = '未打开文件'; S.issues = []; renderProblems(); }
  }
  renderTabs();
  renderTree();
}

function renderTabs() {
  const box = $('tabs');
  box.innerHTML = '';
  for (const [path, tab] of S.tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (path === S.active ? ' on' : '');
    const name = path.split('/').pop();
    el.innerHTML = (tab.dirty ? '<span class="dot">●</span>' : '') + '<span>' + esc(name) + '</span><span class="x">×</span>';
    el.onclick = ev => {
      if (ev.target.classList.contains('x')) closeTab(path);
      else switchTo(path);
    };
    box.appendChild(el);
  }
  renderWelcome();
}

function syncTitle() {
  if (!S.active) return;
  const tab = S.tabs.get(S.active);
  document.title = (tab && tab.dirty ? '● ' : '') + S.active + ' — 磐石 IDE';
}

async function save() {
  if (!S.active) return;
  const tab = S.tabs.get(S.active);
  await rpc('fs.write', { path: S.active, text: tab.model.getValue() });
  tab.dirty = false;
  renderTabs();
  syncTitle();
  if (!S.lspDown.has(langOf(S.active))) { resyncFull(S.active); fire('lsp.saved', { path: S.active }); }
  else await diagnose(S.active); // LSP 不可用时回退 CLI 静态检查
  out('meta', '已保存 ' + S.active);
}

function markersFrom(issues) {
  return issues.map(i => ({
    severity: i.level === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
    message: i.message + (i.hint ? '\n提示：' + i.hint : ''),
    startLineNumber: i.line, startColumn: i.col,
    endLineNumber: i.line, endColumn: i.col + (i.name ? i.name.length : 1)
  }));
}

// LSP publishDiagnostics 推送到达（宿主 lsp每拍 收到 → 推("诊断") → 这里）
function applyPushedDiag(条) {
  const tab = S.tabs.get(条.路径);
  if (!tab) return;
  tab.issues = 条.问题们 || [];
  monaco.editor.setModelMarkers(tab.model, 'jishi', markersFrom(tab.issues));
  if (S.active === 条.路径) { S.issues = tab.issues; renderProblems(); }
}

async function diagnose(path) {
  try {
    const r = await rpc('diag.check', { path });
    const tab = S.tabs.get(path);
    if (!tab) return;
    tab.issues = r.issues || [];
    monaco.editor.setModelMarkers(tab.model, 'jishi', markersFrom(tab.issues));
    if (S.active === path) { S.issues = tab.issues; renderProblems(); }
  } catch (e) { /* 诊断失败不阻塞编辑 */ }
}

async function run() {
  if (!S.active) return;
  const tab = S.tabs.get(S.active);
  if (tab.dirty) await save();
  setPanel('out');
  out('meta', '── 运行 ' + S.active + ' ──');
  const t0 = performance.now();
  try {
    const r = await rpc('run.file', { path: S.active });
    const ms = Math.round(performance.now() - t0);
    if (r.输出) out('', r.输出.replace(/\n$/, ''));
    if (r.错误) out('err', r.错误.replace(/\n$/, ''));
    out(r.退出码 === 0 ? 'ok' : 'err', '退出码 ' + r.退出码 + ' · ' + ms + ' ms');
    $('st-run').textContent = '上次运行: 退出码 ' + r.退出码;
  } catch (e) {
    out('err', '运行请求失败: ' + e.message);
  }
}

// ── 调试（DAP）───────────────────────────────────────────────────
async function startDebug() {
  if (!S.active) return;
  if (S.dbg.在跑) { out('err', '调试已在进行'); return; }
  const tab = S.tabs.get(S.active);
  if (tab.dirty) await save();
  S.dbg.路径 = S.active;
  S.dbg.日志 = [];
  S.dbg.栈 = [];
  S.dbg.变量 = [];
  setPanel('dbg');
  dbgLog('── 调试 ' + S.active + ' ──');
  try {
    // 断点必须先于启动到达宿主（否则 launch 带空断点集，程序直接跑完）
    const 行们 = [...(S.dbg.断点们.get(S.active) || [])];
    await fire('dap.断点', { path: S.active, 行们 });
    const r = await rpc('dap.启动', { path: S.active, 停在入口: false });
    if (r.ok === false) {
      dbgLog('✗ 起不来：' + (r.错误 || '未知'));
      S.dbg.路径 = null;
      return;
    }
    S.dbg.在跑 = true;
    renderDbgBar();
    dbgPollStart();
  } catch (e) {
    dbgLog('✗ ' + e.message);
  }
}

// 状态轮询兜底：推送（窗口.调用页面）偶发丢失时也能恢复（500ms 一拍，状态无变化时零开销）
let dbgPollTimer = null;
function dbgPollStart() {
  clearInterval(dbgPollTimer);
  dbgPollTimer = setInterval(async () => {
    if (!S.dbg.在跑 && !S.dbg.停着) { clearInterval(dbgPollTimer); return; }
    try {
      const cur = await rpc('dap.当前');
      if (cur.停着) {
        // 首次停，或停点前进了（单步连续停之间轮询可能错过恢复窗口）——都应用
        const 旧行 = S.dbg.栈[0] ? S.dbg.栈[0].行 : null;
        const 新行 = cur.栈[0] ? cur.栈[0].行 : null;
        if (!S.dbg.停着 || 新行 !== 旧行 || cur.栈.length !== S.dbg.栈.length) {
          dbgStopped({ 原因: 'breakpoint', 描述: '', 栈: cur.栈, 变量: cur.变量 });
        }
      } else if (!cur.在跑 && (S.dbg.停着 || S.dbg.在跑)) dbgEnded({ 退出码: cur.退出码 });
      else if (!cur.停着 && S.dbg.停着) dbgResumed();
    } catch (e) { /* 宿主忙，下一拍再看 */ }
  }, 500);
}

async function stopDebug() {
  if (!S.dbg.在跑) return;
  try { await rpc('dap.停止'); } catch (e) { /* 推送会给调试结束 */ }
}

function toggleBreakpoint(path, line) {
  const set = S.dbg.断点们.get(path) || new Set();
  if (set.has(line)) set.delete(line); else set.add(line);
  if (set.size) S.dbg.断点们.set(path, set); else S.dbg.断点们.delete(path);
  refreshBpDecor(path);
  fire('dap.断点', { path, 行们: [...set] });
}

function refreshBpDecor(path) {
  if (S.active !== path || !editor.getModel()) return;
  const set = S.dbg.断点们.get(path) || new Set();
  const olds = S.dbg.装饰们;
  S.dbg.装饰们 = editor.deltaDecorations(olds, [...set].map(line => ({
    range: new monaco.Range(line, 1, line, 1),
    options: { glyphMarginClassName: 'bp-glyph', glyphMarginHoverMessage: { value: '断点（点击行号左侧可取消）' }, isWholeLine: false }
  })));
}

function dbgStopped(p) {
  S.dbg.在跑 = true;
  S.dbg.停着 = true;
  S.dbg.栈 = p.栈 || [];
  S.dbg.变量 = p.变量 || [];
  renderDbgBar();
  // 停止行高亮（跳回被调试文件）
  if (S.dbg.栈.length) {
    const line = S.dbg.栈[0].行;
    const go = async () => {
      if (S.active !== S.dbg.路径) await openFile(S.dbg.路径);
      S.dbg.停装饰 = editor.deltaDecorations(S.dbg.停装饰, [{
        range: new monaco.Range(line, 1, line, 1),
        options: { isWholeLine: true, className: 'dbg-line' }
      }]);
      editor.revealLineInCenter(line);
      editor.setPosition({ lineNumber: line, column: 1 });
    };
    go();
  }
  renderDbgViews();
}

function dbgResumed() {
  S.dbg.停着 = false;
  S.dbg.栈 = [];
  S.dbg.变量 = [];
  S.dbg.停装饰 = editor.deltaDecorations(S.dbg.停装饰, []);
  renderDbgBar();
}

function dbgEnded(p) {
  S.dbg.在跑 = false;
  S.dbg.停着 = false;
  S.dbg.栈 = [];
  S.dbg.变量 = [];
  S.dbg.停装饰 = editor.deltaDecorations(S.dbg.停装饰, []);
  renderDbgBar();
  const 码 = p.退出码 === null || p.退出码 === undefined ? '（中止）' : p.退出码;
  dbgLog('── 调试结束 退出码 ' + 码 + ' ──');
  renderDbgViews();
  $('st-run').textContent = '调试结束: 退出码 ' + 码;
}

function dbgOut(p) {
  const t = (p.文本 || '').replace(/\n$/, '');
  if (!t) return;
  for (const line of t.split('\n')) dbgLog((p.类别 === 'stderr' ? '[err] ' : '') + line);
}

function dbgLog(text) {
  S.dbg.日志.push(text);
  if (S.dbg.日志.length > 500) S.dbg.日志.splice(0, S.dbg.日志.length - 500);
  if (S.panel === 'dbg') {
    const c = $('dbg-console');
    const div = document.createElement('div');
    div.textContent = text;
    c.appendChild(div);
    c.scrollTop = c.scrollHeight;
  }
}

function renderDbgBar() {
  $('debug-bar').classList.toggle('hidden', !S.dbg.在跑);
  const pos = S.dbg.停着 && S.dbg.栈.length ? ('停于 ' + S.dbg.栈[0].名 + ' 第 ' + S.dbg.栈[0].行 + ' 行') : (S.dbg.在跑 ? '运行中…' : '');
  $('dbg-pos').textContent = pos;
  for (const id of ['btn-dbg-continue', 'btn-dbg-step', 'btn-dbg-stepin', 'btn-dbg-stepout']) {
    $(id).disabled = !S.dbg.停着;
  }
}

function renderDbgViews() {
  if (S.panel !== 'dbg') return;
  const stack = $('dbg-stack');
  stack.innerHTML = '';
  if (!S.dbg.栈.length) stack.textContent = S.dbg.在跑 ? '（运行中）' : '（没在调试）';
  for (const f of S.dbg.栈) {
    const div = document.createElement('div');
    div.className = 'prob';
    div.textContent = f.名 + ' · 第 ' + f.行 + ' 行';
    div.onclick = () => {
      editor.revealLineInCenter(f.行);
      editor.setPosition({ lineNumber: f.行, column: f.列 || 1 });
      editor.focus();
    };
    stack.appendChild(div);
  }
  const vars = $('dbg-vars');
  vars.innerHTML = '';
  if (!S.dbg.变量.length) vars.textContent = S.dbg.停着 ? '（没有变量）' : '';
  for (const scope of S.dbg.变量) {
    const t = document.createElement('div');
    t.className = 'sec-sub';
    t.textContent = scope.域;
    vars.appendChild(t);
    for (const it of scope.项们) {
      const d = document.createElement('div');
      d.className = 'var-item';
      d.innerHTML = '<span class="vname">' + esc(it.名) + '</span> = <span class="vval">' + esc(it.值) + '</span>';
      vars.appendChild(d);
    }
  }
}

// ── 测试面板 ─────────────────────────────────────────────────────
async function runTests() {
  if (S.test.在跑) { dbgLogErr('已有测试在跑'); return; }
  S.test.行们 = [];
  S.test.结果 = null;
  S.test.在跑 = true;
  setPanel('test');
  $('test-sum').textContent = '运行中…';
  $('test-tree').innerHTML = '';
  $('test-lines').innerHTML = '';
  testPollStart();
  try {
    const r = await rpc('test.启动', { 目录: '' });
    if (r.ok === false) {
      testPollStop();
      S.test.在跑 = false;
      $('test-sum').textContent = '';
      $('test-lines').textContent = '✗ ' + (r.错误 || '起不来');
    }
  } catch (e) {
    testPollStop();
    S.test.在跑 = false;
    $('test-sum').textContent = '';
    $('test-lines').textContent = '✗ ' + e.message;
  }
}

// 完成状态轮询兜底（推送偶发丢失时也能收尾）
let testPollTimer = null;
function testPollStart() {
  clearInterval(testPollTimer);
  testPollTimer = setInterval(async () => {
    if (!S.test.在跑) { clearInterval(testPollTimer); return; }
    try {
      const st = await rpc('test.状态');
      if (st.状态 === '完成' && st.结果) testDone(st.结果);
    } catch (e) { /* 宿主忙，下一拍再看 */ }
  }, 500);
}
function testPollStop() { clearInterval(testPollTimer); }

function testLine(p) {
  S.test.行们.push({ 文本: p.文本, 错: p.错 });
  if (S.test.行们.length > 800) S.test.行们.splice(0, S.test.行们.length - 800);
  if (S.panel === 'test') {
    const box = $('test-lines');
    const div = document.createElement('div');
    if (p.错) div.className = 'err';
    div.textContent = p.文本;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
}

function testDone(结果) {
  testPollStop();
  S.test.在跑 = false;
  S.test.结果 = 结果;
  if (S.panel === 'test') renderTestTree(结果);
}

function renderTestTree(结果) {
  $('test-sum').textContent = '文件 ' + 结果.过文件 + '/' + 结果.总文件 + ' 通过';
  const tree = $('test-tree');
  tree.innerHTML = '';
  for (const f of 结果.文件们) {
    const head = document.createElement('div');
    head.className = 'tf' + (f.过 ? ' ok' : ' bad');
    head.innerHTML = '<span class="ico">' + (f.过 ? '✅' : '❌') + '</span>' + esc(f.路径) +
      '<span class="hint">' + esc(f.总结 || '') + '</span>' +
      '<span class="rerun" data-path="' + esc(f.路径) + '">重跑</span>';
    tree.appendChild(head);
    for (const fail of f.失败们) {
      const d = document.createElement('div');
      d.className = 'prob';
      d.innerHTML = '<span class="lv-e">✗</span> ' + esc(fail.用例) +
        ' <span class="meta">' + esc(fail.说明) + '：' + esc(fail.详) + '</span>';
      d.onclick = () => jumpToCase(f.路径, fail.用例);
      tree.appendChild(d);
    }
    for (const skip of f.跳过们) {
      const d = document.createElement('div');
      d.className = 'prob';
      d.innerHTML = '<span class="lv-w">⏭</span> ' + esc(skip);
      tree.appendChild(d);
    }
  }
  for (const r of tree.querySelectorAll('.rerun')) {
    r.onclick = ev => { ev.stopPropagation(); rerunTestFile(r.dataset.path); };
  }
}

async function jumpToCase(path, caseName) {
  await openFile(path);
  try {
    const r = await rpc('fs.read', { path });
    const lines = r.文本.split('\n');
    let line = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes('"' + caseName + '"')) { line = i + 1; break; }
    }
    if (line) {
      editor.revealLineInCenter(line);
      editor.setPosition({ lineNumber: line, column: 1 });
      editor.focus();
    }
  } catch (e) { /* 找不到行就算了 */ }
}

async function rerunTestFile(path) {
  setPanel('out');
  out('meta', '── 重跑 ' + path + ' ──');
  try {
    const r = await rpc('run.file', { path });
    if (r.输出) out('', r.输出.replace(/\n$/, ''));
    if (r.错误) out('err', r.错误.replace(/\n$/, ''));
    out(r.退出码 === 0 ? 'ok' : 'err', '退出码 ' + r.退出码);
  } catch (e) { out('err', e.message); }
}

// ── 格式化（LSP textDocument/formatting）────────────────────────
async function formatActive() {
  if (!S.active) return;
  if (S.lspDown.has(langOf(S.active || ''))) { out('err', 'LSP 不可用，格式化需要语言服务'); return; }
  const tab = S.tabs.get(S.active);
  try {
    const r = await rpc('lsp.格式化', { path: S.active });
    const edits = (r.编辑们 || []).map(e => ({ range: lspRangeToMonaco(e.range), text: e.newText }));
    if (!edits.length) { out('meta', '已经是格式化的'); return; }
    edits.sort((a, b) => a.range.startLineNumber - b.range.startLineNumber || a.range.startColumn - b.range.startColumn);
    tab.model.pushEditOperations([], edits, () => null);
    out('meta', '已格式化 ' + S.active + '（' + edits.length + ' 处编辑）');
  } catch (e) { out('err', '格式化失败: ' + e.message); }
}

function toMonacoWorkspaceEdits(edit) {
  const out = [];
  if (!edit || !edit.changes) return out;
  for (const [uri, edits] of Object.entries(edit.changes)) {
    const p = uriToRel(uri);
    const tab = S.tabs.get(p);
    if (!tab) continue;
    for (const e of edits) {
      out.push({ resource: tab.model.uri, version: tab.version, textEdit: { range: lspRangeToMonaco(e.range), text: e.newText } });
    }
  }
  return out;
}

function out(cls, text) {
  const body = $('panel-body');
  if (S.panel !== 'out') setPanel('out');
  const div = document.createElement('div');
  if (cls) div.className = cls;
  div.textContent = text;
  body.appendChild(div);
  body.scrollTop = body.scrollHeight;
}

function dbgLogErr(text) { out('err', text); }

function setPanel(which) {
  S.panel = which;
  for (const b of document.querySelectorAll('#panel-tabs button')) b.classList.toggle('on', b.dataset.panel === which);
  $('panel-body').classList.toggle('hidden', which === 'dbg' || which === 'test' || which === 'emb');
  $('dbg-view').classList.toggle('hidden', which !== 'dbg');
  $('test-view').classList.toggle('hidden', which !== 'test');
  $('emb-view').classList.toggle('hidden', which !== 'emb');
  if (which === 'prob') renderProblems();
  if (which === 'dbg') { renderDbgViews(); rebuildDbgConsole(); }
  if (which === 'test') rebuildTestLines();
  if (which === 'emb') { embBoard(); }
}

function rebuildDbgConsole() {
  const c = $('dbg-console');
  c.innerHTML = '';
  for (const line of S.dbg.日志) {
    const div = document.createElement('div');
    div.textContent = line;
    c.appendChild(div);
  }
  c.scrollTop = c.scrollHeight;
}

function rebuildTestLines() {
  const box = $('test-lines');
  box.innerHTML = '';
  for (const l of S.test.行们) {
    const div = document.createElement('div');
    if (l.错) div.className = 'err';
    div.textContent = l.文本;
    box.appendChild(div);
  }
  box.scrollTop = box.scrollHeight;
  if (S.test.结果) renderTestTree(S.test.结果);
}

function renderProblems() {
  $('panel-title').textContent = S.panel === 'prob' ? (S.issues.length + ' 个问题') : '';
  if (S.panel !== 'prob') return;
  const body = $('panel-body');
  body.innerHTML = '';
  if (!S.issues.length) { body.textContent = '没有诊断问题。'; return; }
  for (const i of S.issues) {
    const div = document.createElement('div');
    div.className = 'prob';
    div.innerHTML = '<span class="' + (i.level === 'error' ? 'lv-e' : 'lv-w') + '">[' + esc(i.level) + ']</span> ' +
      esc(i.message) + ' <span class="meta">行 ' + i.line + ' · ' + esc(i.code) + '</span>';
    div.onclick = () => {
      editor.revealLineInCenter(i.line);
      editor.setPosition({ lineNumber: i.line, column: i.col });
      editor.focus();
    };
    body.appendChild(div);
  }
}

// ── 嵌入式工作台（M3）────────────────────────────────────────────
async function embCheck() {
  $('emb-checkout').textContent = '体检中…';
  try {
    const r = await rpc('体检.跑');
    const box = $('emb-checkout');
    box.innerHTML = '';
    for (const it of r.清单) {
      const d = document.createElement('div');
      d.className = 'prob';
      d.innerHTML = '<span class="' + (it.在 ? 'lv-ok' : 'lv-e') + '">[' + (it.在 ? '✓' : '✗') + ']</span> ' + esc(it.名) + ' <span class="meta">' + esc(it.细节) + '</span>';
      box.appendChild(d);
    }
    // 顺带刷新串口下拉
    const ports = (r.清单.find(x => x.名 === '串口') || { 细节: '' }).细节;
    fillSerialPorts(ports ? ports.split(',') : []);
  } catch (e) { $('emb-checkout').textContent = '✗ ' + e.message; }
}

async function embProbe() {
  $('emb-checkout').textContent = '探测中…（SWD 连接约 2 秒）';
  try {
    const r = await rpc('flash.探测');
    if (r.在) $('emb-checkout').textContent = '✓ 板子在线：' + r.芯片 + '（SWD）';
    else $('emb-checkout').textContent = '✗ 探测失败：' + (r.错误 || 'ST-Link 没连上');
  } catch (e) { $('emb-checkout').textContent = '✗ ' + e.message; }
}

function fillSerialPorts(ports) {
  const sel = $('serial-port');
  sel.innerHTML = '';
  for (const p of ports) {
    const o = document.createElement('option');
    o.textContent = p;
    sel.appendChild(o);
  }
}

function buildLine(p) {
  S.emb.构建行们.push(p.文本);
  if (S.emb.构建行们.length > 600) S.emb.构建行们.splice(0, S.emb.构建行们.length - 600);
  if (S.panel === 'emb') {
    const box = $('emb-checkout');
    const div = document.createElement('div');
    div.className = 'meta';
    div.textContent = p.文本;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
}

function buildDone(p) {
  S.emb.构建中 = false;
  if (S.panel === 'emb') {
    const box = $('emb-checkout');
    const div = document.createElement('div');
    div.className = p.退出码 === 0 ? 'ok' : 'err';
    div.textContent = p.退出码 === 0
      ? ('构建完成 ' + p.产物 + (p.体积 ? ' · Flash ' + p.体积.闪存B + 'B / RAM ' + p.体积.内存B + 'B' : ''))
      : ('✗ 构建失败 退出码 ' + p.退出码);
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
  // micc 编译错误 → 编辑器标记 + 问题面板（行号映射回源文件）
  if (p.错误们 && p.错误们.length && S.emb.构建源) {
    const tab = S.tabs.get(S.emb.构建源);
    if (tab) {
      tab.issues = p.错误们;
      monaco.editor.setModelMarkers(tab.model, 'jishi', markersFrom(p.错误们));
      if (S.active === S.emb.构建源) { S.issues = p.错误们; setPanel('prob'); renderProblems(); }
    }
    out('err', '构建有 ' + p.错误们.length + ' 处编译错误（问题面板可点击跳转）');
  }
}

async function embBuild() {
  if (!S.active || !S.active.endsWith('.jsh')) { out('err', '先打开要构建的 .jsh（作为固件主文件）'); return; }
  const tab = S.tabs.get(S.active);
  if (tab.dirty) await save();
  S.emb.构建行们 = [];
  S.emb.构建中 = true;
  S.emb.构建源 = S.active;
  setPanel('emb');
  $('emb-checkout').innerHTML = '';
  const div = document.createElement('div');
  div.className = 'meta';
  div.textContent = '── 构建 ' + S.active + '（首次含 cargo 构建 micc，可能要几分钟）──';
  $('emb-checkout').appendChild(div);
  const r = await rpc('build.固件', { 路径: S.active });
  if (r.ok === false) {
    S.emb.构建中 = false;
    const e2 = document.createElement('div');
    e2.className = 'err';
    e2.textContent = '✗ ' + (r.错误 || '构建起不来');
    $('emb-checkout').appendChild(e2);
    return;
  }
  // 完成状态轮询兜底（无窗口模式/推送丢失时也能收尾）
  clearInterval(S.emb.构建定时);
  S.emb.构建定时 = setInterval(async () => {
    if (!S.emb.构建中) { clearInterval(S.emb.构建定时); return; }
    try {
      const st = await rpc('build.状态', {});
      if (st.在跑 === false && st.结果) buildDone(st.结果);
    } catch (e) { /* 宿主忙，下一拍再看 */ }
  }, 500);
}

async function embFlash() {
  if (S.emb.构建中) { out('err', '构建还在跑'); return; }
  if (!confirm('烧录会覆盖板上的现有固件（已自动备份在 C:\\panshi\\backup\\？此处只提示），继续？')) return;
  setPanel('emb');
  const div = document.createElement('div');
  div.className = 'meta';
  div.textContent = '── 烧录中（SWD 写入+校验+复位）──';
  $('emb-checkout').appendChild(div);
  try {
    const r = await rpc('flash.固件', {});
    const d2 = document.createElement('div');
    d2.className = r.ok ? 'ok' : 'err';
    d2.textContent = r.ok ? '✓ 烧录+校验成功，板子已复位（串口监视器看输出）' : '✗ 烧录失败：' + (r.错误 || '细节见输出面板');
    $('emb-checkout').appendChild(d2);
    if (!r.ok && r.细节) out('meta', r.细节);
  } catch (e) {
    const d3 = document.createElement('div');
    d3.className = 'err';
    d3.textContent = '✗ ' + e.message;
    $('emb-checkout').appendChild(d3);
  }
}

async function embBoard() {
  try {
    const r = await rpc('板卡.注册表');
    $('emb-board').innerHTML = '<span class="meta">' + esc(r.名 || r.板卡) + ' · ' + esc(r.芯片 || '') +
      ' · Flash ' + esc(r.闪存 || '') + ' / RAM ' + esc(r.内存 || '') +
      ' · ' + esc(String((r.串口 || {}).默认波特率 || '')) + 'bps · ' + esc((r.串口 || {}).调试口 || '') +
      '</span><br><span class="meta">烧录：' + esc((r.烧录 || {}).工具 || '') + ' · 观测：' + esc(r.观测 || '') + '</span>';
    // 板卡选择（多板就绪时零改动接入）
    const bl = await rpc('板卡.列表', {});
    const sel = $('emb-board-sel');
    sel.innerHTML = '';
    for (const b of bl.板卡们) {
      const o = document.createElement('option');
      o.value = b.板卡;
      o.textContent = b.名;
      if (b.当前) o.selected = true;
      sel.appendChild(o);
    }
    // 示例工程（board/ 优先展示）
    const 示例 = (r.仓库示例 || []).filter(x => x !== 'IDE构建.jsh');
    const 板级 = 示例.filter(x => ['点灯.jsh', 'PWM呼吸灯.jsh', 'ADC采样.jsh', 'OLED文字.jsh', 'PA0边沿.jsh'].includes(x));
    const 其他 = 示例.filter(x => !板级.includes(x));
    const box = $('emb-examples');
    box.innerHTML = '';
    const 加 = (名字, 类) => {
      const d = document.createElement('div');
      d.className = 'ex-item ' + (类 || '');
      d.textContent = 名字;
      d.title = '点击打开到工作区（不覆盖已有文件）';
      d.onclick = () => openExample(名字);
      box.appendChild(d);
    };
    for (const x of 板级) 加(x, 'hot');
    const t = document.createElement('div');
    t.className = 'meta';
    t.textContent = '── 语言特性示例 ' + 其他.length + ' 个 ──';
    box.appendChild(t);
    for (const x of 其他) 加(x);
    // 驱动状态
    const dr = await rpc('驱动.状态', {});
    const dv = $('emb-drivers');
    dv.innerHTML = '';
    const 行 = (好, 名, 细节, 页) => {
      const d = document.createElement('div');
      d.className = 'prob';
      d.innerHTML = '<span class="' + (好 ? 'lv-ok' : 'lv-e') + '">[' + (好 ? '✓' : '✗') + ']</span> ' + esc(名) +
        (细节 ? ' <span class="meta">' + esc(细节) + '</span>' : '') +
        (页 ? ' <span class="drv-link">获取驱动 →</span>' : '');
      if (页) d.querySelector('.drv-link').onclick = () => fire('app.打开', { 网址: 页 });
      dv.appendChild(d);
    };
    行(dr.stlink, 'ST-Link（SWD 烧录）', dr.st细节, dr.stlink ? '' : 'https://www.st.com/en/development-tools/stsw-link009.html');
    行(dr.ch340 || dr.cp210, 'CH340/CP210x（串口监视）', dr.ch细节 || (dr.cp210 ? 'CP210x 在位' : ''), (dr.ch340 || dr.cp210) ? '' : 'https://www.wch.cn/downloads/CH341SER_ZIP.html');
  } catch (e) { $('emb-board').textContent = '板卡注册表读取失败：' + e.message; }
}

async function openExample(名) {
  try {
    const r = await rpc('示例.打开', { 名 });
    if (r.ok === false) { out('err', r.错误); return; }
    await loadTree();
    await openFile(r.文件);
    out('meta', '示例 ' + 名 + (r.已存在 ? ' 已在工作区（未覆盖）' : ' 已打开') + ' —— 可直接「构建固件」');
    if (!r.已存在) loadTree();
  } catch (e) { out('err', e.message); }
}

async function embExport() {
  try {
    const r = await rpc('体检.导出', {});
    await loadTree();
    await openFile(r.路径.replace(/\\/g, '/').split('/').slice(-2).join('/'));
    out('meta', '体检报告已导出 ' + r.路径);
  } catch (e) { out('err', e.message); }
}

// 串口监视器：轮询读（推送频次太高，监视器用 250ms 拉取）
function serialOpen() {
  const 口 = $('serial-port').value;
  const 波特 = parseInt($('serial-baud').value, 10) || 115200;
  if (!口) { out('err', '没有串口（先环境体检刷新）'); return; }
  rpc('serial.打开', { 口, 波特率: 波特 }).then(r => {
    if (r.ok === false) { $('serial-state').textContent = '✗ ' + (r.错误 || '打开失败'); return; }
    S.emb.串口开着 = true;
    S.emb.串口口 = 口;
    S.emb.读偏 = 0;
    $('serial-out').innerHTML = '';
    $('serial-state').textContent = '✓ ' + 口 + ' @ ' + 波特;
    startSerialPoll();
  }).catch(e => { $('serial-state').textContent = '✗ ' + e.message; });
}

function startSerialPoll() {
  clearInterval(S.emb.串口定时);
  S.emb.串口定时 = setInterval(async () => {
    if (!S.emb.串口开着) { clearInterval(S.emb.串口定时); return; }
    try {
      const r = await rpc('serial.读', {});
      if (r.新) serialAppend(r.新);
      if (r.开着 === false) {
        S.emb.串口开着 = false;
        $('serial-state').textContent = '✗ 串口助手退出';
        clearInterval(S.emb.串口定时);
      }
    } catch (e) { /* 宿主忙 */ }
  }, 250);
}

function serialAppend(text) {
  const box = $('serial-out');
  const div = document.createElement('div');
  div.textContent = text;
  box.appendChild(div);
  while (box.children.length > 400) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

function serialSend() {
  const inp = $('serial-tx');
  const t = inp.value;
  if (!t) return;
  inp.value = '';
  rpc('serial.写行', { 文本: t }).then(r => {
    if (r.ok === false) out('err', r.错误);
  }).catch(() => {});
}

function serialClose() {
  S.emb.串口开着 = false;
  clearInterval(S.emb.串口定时);
  rpc('serial.关闭', {}).catch(() => {});
  $('serial-state').textContent = '';
}

// ── M4：AI 助手（页面直连端点，fetch + ReadableStream 流式）────────
async function aiEnsureSettings() {
  if (S.ai.设置) return S.ai.设置;
  S.ai.设置 = await rpc('ai.设置取', {});
  return S.ai.设置;
}

function aiToggle() {
  $('ai-drawer').classList.toggle('hidden');
  if (!$('ai-drawer').classList.contains('hidden')) aiInit();
}

async function aiInit() {
  const s = await aiEnsureSettings();
  $('ai-model-tag').textContent = s.模型;
  $('set-ai-url').value = s.端点;
  $('set-ai-model').value = s.模型;
  $('set-ai-key').value = s.密钥;
}

function aiAddMsg(类, 文) {
  const d = document.createElement('div');
  d.className = 'ai-msg ' + 类;
  d.textContent = 文;
  $('ai-msgs').appendChild(d);
  $('ai-msgs').scrollTop = $('ai-msgs').scrollHeight;
  return d;
}

// 提取 AI 回复里的最后一个 ```jshi 代码块（供“应用到当前文件”）
function aiExtractCode(文) {
  const re = new RegExp('```(?:jishi|jsh|砾)?\n([\s\S]*?)```', 'g');
  let m, last = null;
  while ((m = re.exec(文)) !== null) last = m[1];
  // 围栏前的那个换行是 Markdown 语法，不是文件内容——剪掉，否则每次应用都往文件末尾多塞一个空行
  if (last !== null) last = last.replace(/\n$/, '');
  return last;
}

// ── AI diff 逐块审阅（M5-8）──────────────────────────────────────
// 以前是「整文件替换」：AI 只改一行，也要把整份文件重写一遍，评审人看不出改在哪、也没法只收一半。
// 现在：行级 LCS → 变更块 → 每块单独接受/跳过 → 重建全文一次性写入（一个 Ctrl+Z 能整体撤销）。
const AI_DIFF_上下 = 2;

function aiDiffHunks(旧行们, 新行们) {
  const n = 旧行们.length, m = 新行们.length;
  // 超过 400 万格（约 2000×2000 行）就不做 LCS，退化成一块整替换——宁可粗，也不能把页面卡死
  if (n * m > 4000000) return [{ 旧起: 0, 旧行们, 新起: 0, 新行们 }];
  const dp = [];
  for (let i = 0; i <= n; i++) dp.push(new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const 本 = dp[i], 下 = dp[i + 1];
    for (let j = m - 1; j >= 0; j--) {
      本[j] = 旧行们[i] === 新行们[j] ? 下[j + 1] + 1 : Math.max(下[j], 本[j + 1]);
    }
  }
  // 走表得到「同/删/增」序列（带两边行号）
  const 步们 = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (旧行们[i] === 新行们[j]) { 步们.push({ t: '=' }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { 步们.push({ t: '-' }); i++; }
    else { 步们.push({ t: '+' }); j++; }
  }
  while (i < n) { 步们.push({ t: '-' }); i++; }
  while (j < m) { 步们.push({ t: '+' }); j++; }
  // 游标扫一遍：连续的非「同」步合成一段变更（记录两边的起止行号）
  const 段们 = [];
  let 旧走 = 0, 新走 = 0, 开 = null;
  for (const 步 of 步们) {
    if (步.t === '=') {
      if (开) { 段们.push(开); 开 = null; }
      旧走++; 新走++;
    } else {
      if (!开) 开 = { 旧起: 旧走, 新起: 新走, 旧数: 0, 新数: 0 };
      if (步.t === '-') { 开.旧数++; 旧走++; } else { 开.新数++; 新走++; }
    }
  }
  if (开) 段们.push(开);
  // 两段之间只隔几行不变的：并成一块，免得审阅时碎成一片
  const 并们 = [];
  for (const 段 of 段们) {
    const 末 = 并们[并们.length - 1];
    if (末 && 段.旧起 - (末.旧起 + 末.旧数) <= AI_DIFF_上下 * 2) {
      末.旧数 = 段.旧起 + 段.旧数 - 末.旧起;
      末.新数 = 段.新起 + 段.新数 - 末.新起;
    } else {
      并们.push(段);
    }
  }
  return 并们.map((段) => ({
    旧起: 段.旧起, 旧行们: 旧行们.slice(段.旧起, 段.旧起 + 段.旧数),
    新起: 段.新起, 新行们: 新行们.slice(段.新起, 段.新起 + 段.新数)
  }));
}

// 按「接受集合」把旧文重建成本文：接受块换成新行，跳过块保留旧行
function aiDiff重建(旧行们, 块们, 接受集) {
  const 出 = [];
  let p = 0;
  块们.forEach((块, k) => {
    while (p < 块.旧起) 出.push(旧行们[p++]);
    if (接受集.has(k)) {
      出.push(...块.新行们);
      p += 块.旧行们.length;
    } else {
      while (p < 块.旧起 + 块.旧行们.length) 出.push(旧行们[p++]);
    }
  });
  while (p < 旧行们.length) 出.push(旧行们[p++]);
  return 出.join('\n');
}

function aiDiff行(类, 符, 文) {
  const d = document.createElement('div');
  d.className = '行 ' + 类;
  d.textContent = 符 + ' ' + 文;
  return d;
}

function aiRenderDiff(挂, 旧行们, 块们, 接受集, tab) {
  挂.innerHTML = '';
  挂.className = 'ai-diff-wrap';
  const 条 = document.createElement('div');
  条.className = 'ai-diff-bar';
  const 计 = document.createElement('span');
  条.appendChild(计);
  const 全收 = document.createElement('button');
  全收.className = 'ai-diff-btn 次'; 全收.textContent = '全部接受';
  const 全跳 = document.createElement('button');
  全跳.className = 'ai-diff-btn 次'; 全跳.textContent = '全部跳过';
  const 应用 = document.createElement('button');
  应用.className = 'ai-diff-btn'; 应用.textContent = '应用接受的块';
  条.append(全收, 全跳, 应用);
  挂.appendChild(条);
  const 刷新 = () => {
    计.textContent = '共 ' + 块们.length + ' 块，接受 ' + 接受集.size + ' 块';
    挂.querySelectorAll('.ai-hunk').forEach((el, k) => {
      el.classList.toggle('跳过', !接受集.has(k));
      el.querySelector('.ai-hunk-切').textContent = 接受集.has(k) ? '跳过这块' : '接受这块';
    });
  };
  全收.onclick = () => { 块们.forEach((_, k) => 接受集.add(k)); 刷新(); };
  全跳.onclick = () => { 接受集.clear(); 刷新(); };
  应用.onclick = () => {
    if (!接受集.size) { out('err', '一块都没接受，没东西可应用'); return; }
    const 新文 = aiDiff重建(旧行们, 块们, 接受集);
    const 总行 = tab.model.getLineCount();
    const edits = [{ range: new monaco.Range(1, 1, 总行, tab.model.getLineMaxColumn(总行)), text: 新文 }];
    tab.model.pushEditOperations([], edits, () => null);
    out('meta', '已应用 ' + 接受集.size + '/' + 块们.length + ' 块（Ctrl+Z 可整体撤销；保存前不落盘）');
    应用.textContent = '已应用 ✓'; 应用.disabled = true;
  };
  // 每块：头（位置 + 切换）+ 带上下文的前后文
  块们.forEach((块, k) => {
    const 盒 = document.createElement('div');
    盒.className = 'ai-hunk';
    const 头 = document.createElement('div');
    头.className = 'ai-hunk-head';
    const 标 = document.createElement('span');
    标.textContent = '第 ' + (k + 1) + ' 块 · 第 ' + (块.旧起 + 1) + ' 行起 · 旧 ' + 块.旧行们.length + ' 行 → 新 ' + 块.新行们.length + ' 行';
    const 切 = document.createElement('button');
    切.className = 'ai-diff-btn 次 ai-hunk-切';
    切.onclick = () => { if (接受集.has(k)) 接受集.delete(k); else 接受集.add(k); 刷新(); };
    头.append(标, 切);
    const 前 = document.createElement('pre');
    前.className = 'ai-hunk-pre';
    const 上界 = k > 0 ? 块们[k - 1].旧起 + 块们[k - 1].旧行们.length : 0;
    for (let x = Math.max(上界, 块.旧起 - AI_DIFF_上下); x < 块.旧起; x++) 前.appendChild(aiDiff行('同上', ' ', 旧行们[x]));
    for (const l of 块.旧行们) 前.appendChild(aiDiff行('减', '-', l));
    for (const l of 块.新行们) 前.appendChild(aiDiff行('加', '+', l));
    const 下界 = k + 1 < 块们.length ? 块们[k + 1].旧起 : 旧行们.length;
    for (let x = 块.旧起 + 块.旧行们.length; x < Math.min(下界, 块.旧起 + 块.旧行们.length + AI_DIFF_上下); x++) 前.appendChild(aiDiff行('同上', ' ', 旧行们[x]));
    盒.append(头, 前);
    挂.appendChild(盒);
  });
  刷新();
}

function aiAddApplyIfCode(msgEl, 文) {
  const code = aiExtractCode(文);
  if (!code) return;
  const 挂 = document.createElement('div');
  const 链 = document.createElement('span');
  链.className = 'ai-apply';
  链.textContent = '审阅并应用代码块（逐块 diff）';
  const 收起 = () => {
    挂.innerHTML = '';
    链.textContent = '审阅并应用代码块（逐块 diff）';
    链.onclick = 展开;
  };
  const 展开 = () => {
    if (!S.active) { out('err', '先打开目标文件'); return; }
    const tab = S.tabs.get(S.active);
    const 旧行们 = tab.model.getValue().split('\n');
    const 新行们 = code.replace(/\r\n/g, '\n').split('\n');
    const 块们 = aiDiffHunks(旧行们, 新行们);
    if (!块们.length) {
      out('meta', 'AI 代码与当前文件完全一致，不用应用');
      链.textContent = '无差异';
      链.onclick = null;
      return;
    }
    const 接受集 = new Set(块们.keys());
    aiRenderDiff(挂, 旧行们, 块们, 接受集, tab);
    链.textContent = '收起审阅';
    链.onclick = 收起;
  };
  链.onclick = 展开;
  msgEl.appendChild(document.createElement('br'));
  msgEl.appendChild(链);
  msgEl.appendChild(挂);
}

async function aiSend() {
  const inp = $('ai-input');
  const 问 = inp.value.trim();
  if (!问 || S.ai.流式) return;
  inp.value = '';
  let 设置;
  try { 设置 = await aiEnsureSettings(); } catch (e) { aiAddMsg('err', '设置读取失败: ' + e.message); return; }
  if (!设置.密钥) { aiAddMsg('err', '还没配 API 密钥——设置 → AI 端点 里填好后保存'); return; }
  S.ai.历史们.push({ role: 'user', content: 问 });
  aiAddMsg('user', 问);
  // 上下文：当前文件（可选）
  const 消息们 = [];
  const 卡r = await rpc('ai.语言卡', {});
  const 换 = String.fromCharCode(10);
  消息们.push({ role: 'system', content: '你是磐石 IDE 的 AI 助手，精通' + 卡r.类 + '语言（中文关键字，缩进块，.jsh 文件）。回答用中文，给出的代码用三个反引号 jshi 代码块包住且必须是完整的可运行文件。' + 换 + 换 + 卡r.卡 });
  if ($('ai-ctx').checked && S.active) {
    const tab = S.tabs.get(S.active);
    if (tab) {
      消息们.push({ role: 'system', content: '当前打开的文件 ' + S.active + '：' + 换 + tab.model.getValue().slice(0, 20000) });
    }
  }
  for (const h of S.ai.历史们) 消息们.push(h);
  // 流式 UI
  const 思考El = aiAddMsg('reasoning', '');
  const 答El = aiAddMsg('assistant', '');
  S.ai.流式 = true;
  $('btn-ai-send').classList.add('hidden');
  $('btn-ai-stop').classList.remove('hidden');
  const 控制 = new AbortController();
  S.ai.流式控制 = 控制;
  let 全文 = '';
  let 思考 = '';
  try {
    const resp = await fetch(设置.端点.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + 设置.密钥 },
      body: JSON.stringify({ model: 设置.模型, messages: 消息们, stream: true }),
      signal: 控制.signal
    });
    if (!resp.ok) {
      const 体 = await resp.text();
      let 提 = 'HTTP ' + resp.status;
      if (resp.status === 401) 提 = 'API 密钥不对（401）——设置里检查密钥';
      else if (resp.status === 429) 提 = '请求太频繁（429）——稍后再试';
      try { 提 += '：' + JSON.parse(体).error.message; } catch (e) { /* 保留状态码提示 */ }
      throw new Error(提);
    }
    const reader = resp.body.getReader();
    const dec = new TextDecoder('utf-8');
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const 段 = buf.split(换 + 换);
      buf = 段.pop();
      for (const 段文 of 段) {
        const 行 = 段文.trim();
        if (!行.startsWith('data:')) continue;
        const 数据 = 行.slice(5).trim();
        if (数据 === '[DONE]') continue;
        try {
          const j = JSON.parse(数据);
          const delta = j.choices && j.choices[0] && j.choices[0].delta || {};
          if (delta.reasoning_content) { 思考 += delta.reasoning_content; 思考El.textContent = 思考; $('ai-msgs').scrollTop = $('ai-msgs').scrollHeight; }
          if (delta.content) { 全文 += delta.content; 答El.textContent = 全文; $('ai-msgs').scrollTop = $('ai-msgs').scrollHeight; }
        } catch (e) { /* 半包忽略 */ }
      }
    }
    if (思考) 答El.insertAdjacentHTML('afterbegin', '');
    aiAddApplyIfCode(答El, 全文);
    S.ai.历史们.push({ role: 'assistant', content: 全文 });
    if (S.ai.历史们.length > 20) S.ai.历史们.splice(0, S.ai.历史们.length - 20);
  } catch (e) {
    if (e.name === 'AbortError') aiAddMsg('assistant', '（已停止）');
    else aiAddMsg('err', 'AI 请求失败：' + e.message + '（断网/超时/密钥/端点都查一下）');
  }
  S.ai.流式 = false;
  $('btn-ai-send').classList.remove('hidden');
  $('btn-ai-stop').classList.add('hidden');
  $('ai-msgs').scrollTop = $('ai-msgs').scrollHeight;
}

function aiStop() {
  if (S.ai.流式控制) S.ai.流式控制.abort();
}

function openPalette(mode) {
  inp.value = '';
  $('palette').classList.remove('hidden');
  inp.focus();
  if (mode === 'symbol') fillPaletteSymbol(''); else fillPalette('');
}
function closePalette() { $('palette').classList.add('hidden'); editor.focus(); }

async function fillPaletteSymbol(q) {
  const list = $('palette-list');
  list.innerHTML = '';
  S.paletteItems = [];
  if (!S.active || S.lspDown.has(langOf(S.active))) return;
  try {
    const r = await rpc('lsp.符号', { path: S.active });
    const kind名 = { 5: '类', 6: '方法', 12: '函数', 13: '变量', 14: '常量', 10: '枚举' };
    const ql = q.toLowerCase();
    for (const s of r.符号们 || []) {
      if (!q || s.名.toLowerCase().includes(ql)) {
        S.paletteItems.push({
          label: s.名, hint: (kind名[s.类] || '符号') + ' · 行 ' + s.行,
          run: () => { editor.revealLineInCenter(s.行); editor.setPosition({ lineNumber: s.行, column: s.列 }); editor.focus(); }
        });
      }
    }
  } catch (e) { /* LSP 没就绪 */ }
  S.paletteItems.slice(0, 50).forEach((it, idx) => {
    const el = document.createElement('div');
    el.className = 'item' + (idx === S.paletteSel ? ' sel' : '');
    el.innerHTML = esc(it.label) + '<span class="hint">' + esc(it.hint || '') + '</span>';
    el.onclick = () => { closePalette(); it.run(); };
    list.appendChild(el);
  });
}

function fillPalette(q) {
  const list = $('palette-list');
  list.innerHTML = '';
  S.paletteItems = [];
  const ql = q.toLowerCase();
  if (S.paletteMode === 'cmd') {
    for (const c of COMMANDS) {
      if (!q || c.name.toLowerCase().includes(ql)) S.paletteItems.push({ label: c.name, hint: c.hint, run: c.run });
    }
  }
  if (S.paletteMode === 'file' || (S.paletteMode === 'cmd' && q)) {
    for (const e of S.tree) {
      if (!e.目录 && (!q || e.路径.toLowerCase().includes(ql))) {
        S.paletteItems.push({ label: e.路径, hint: '打开', run: () => openFile(e.路径) });
      }
    }
  }
  if (S.paletteMode === 'search' && q) {
    S.paletteItems.push({ label: '搜索 "' + q + '" …', hint: '回车执行', run: () => doSearch(q) });
  }
  S.paletteItems.slice(0, 50).forEach((it, idx) => {
    const el = document.createElement('div');
    el.className = 'item' + (idx === S.paletteSel ? ' sel' : '');
    el.innerHTML = esc(it.label) + '<span class="hint">' + esc(it.hint || '') + '</span>';
    el.onclick = () => { closePalette(); it.run(); };
    list.appendChild(el);
  });
}

async function doSearch(q) {
  const r = await rpc('fs.search', { query: q });
  setPanel('prob');
  const body = $('panel-body');
  body.innerHTML = '';
  $('panel-title').textContent = r.hits.length + ' 处匹配 "' + q + '"';
  for (const h of r.hits) {
    const div = document.createElement('div');
    div.className = 'prob';
    div.innerHTML = '<span class="lv-w">' + esc(h.path) + ':' + h.line + '</span> ' + esc(h.text);
    div.onclick = async () => {
      await openFile(h.path);
      editor.revealLineInCenter(h.line);
      editor.setPosition({ lineNumber: h.line, column: 1 });
    };
    body.appendChild(div);
  }
  if (!r.hits.length) body.textContent = '没有匹配。';
}

function openSettings() {
  $('set-font').value = S.settings.字体;
  $('set-timeout').value = S.settings.运行超时;
  $('set-update-src').value = S.settings.更新源 || '';
  $('set-ver').textContent = '当前版本 ' + (S.版本 || '?');
  $('set-update-res').textContent = '';
  $('set-update-res').className = 'set-note';
  $('set-ai-test-res').textContent = '';
  $('set-ai-test-res').className = 'set-note';
  $('set-assoc-state').textContent = '';
  $('settings').classList.remove('hidden');
  刷新语言状态();
  刷新关联状态();
}

// ── 0.1.1-C 环境自检：欢迎页摘要条（数据来自宿主 环境.摘要）────────
let 环境摘要 = null;
async function 载入环境摘要() {
  try { 环境摘要 = await rpc('环境.摘要'); } catch (e) { 环境摘要 = null; }
  render欢迎环境();
}

function render欢迎环境() {
  const 盒 = $('wel-env');
  if (!盒) return;
  const e = 环境摘要;
  if (!e) { 盒.innerHTML = ''; return; }
  盒.innerHTML = '';
  const 基 = e.基石 || {};
  const 加 = (文, 类, 题) => {
    const d = document.createElement('span');
    d.className = 'chip ' + 类;
    d.textContent = 文;
    if (题) d.title = 题;
    if (类 === 'ok') d.onclick = () => { setPanel('emb'); embCheck(); };
    盒.appendChild(d);
  };
  加((基.够 ? '✓ ' : '✗ ') + (基.说明 || '基石未检测到'), 基.够 ? 'ok' : 'bad', '基石路径：' + (基.路径 || ''));
  const wv = e.WebView2 || {};
  if (wv.在) 加('✓ WebView2 ' + (wv.版本 || ''), 'ok', 'WebView2 Runtime 目录：' + (wv.目录 || ''));
  else 加('✗ 缺 WebView2 Runtime', 'bad', '装 Microsoft Edge WebView2 Runtime 后才能打开窗口');
  const 语 = e.语言 || {};
  if (语.总 > 0) {
    const 未装 = 语.没装们 || [];
    const 失败 = 语.失败们 || [];
    let 文 = '✓ 语言服务 ' + 语.可用 + '/' + 语.总 + ' 可用';
    if (语.就绪 > 0) 文 += ' · ' + 语.就绪 + ' 已就绪';
    加(文, 失败.length ? 'bad' : (未装.length ? 'warn' : 'ok'), 未装.length ? '未装：' + 未装.join('、') + '（设置里看每门安装提示）' : '全部语言服务可用');
    for (const f of 失败) 加('✗ ' + f.语言 + ' 启动失败', 'bad', f.错误 || '');
  }
  if (e.板卡) 加('板卡 ' + e.板卡, 'ok', '点击打开嵌入式面板做完整环境体检');
  const 导 = [];
  if (基.够 === false) 导.push('基石语言：' + (基.说明 || '') + ' → 装好新版基石后重新启动 IDE。');
  if (wv.在 === false) 导.push('缺 WebView2 Runtime：装 Microsoft Edge WebView2 Runtime（Evergreen）后重新启动 IDE，否则窗口打不开。');
  if (语.失败们 && 语.失败们.length) 导.push('语言服务启动失败：' + 语.失败们.map(f => f.语言 + '（' + f.错误 + '）').join('；'));
  if (语.没装们 && 语.没装们.length) 导.push('未安装的语言服务（不影响编写基石）：' + 语.没装们.join('、') + '，设置页「语言服务」有每门的安装提示。');
  if (导.length) {
    const g = document.createElement('div');
    g.className = 'guide';
    g.textContent = '环境提示：' + 导.join(' ');
    盒.appendChild(g);
  }
}

async function 刷新语言状态() {
  const 盒 = $('set-lsp');
  if (!盒) return;
  盒.textContent = '探测中…';
  try {
    const r = await rpc('lsp.状态');
    const 列 = r.语言们 || [];
    盒.innerHTML = '';
    for (const it of 列) {
      const row = document.createElement('div');
      row.className = 'row';
      const 类 = (it.状态 === '已就绪' || it.状态 === '可用') ? 'st-ok' : (it.状态 === '没装' ? 'st-dim' : 'st-bad');
      let 文 = it.名 + ' · ' + it.状态;
      if (类 === 'st-ok') 文 += ' · ' + (it.版本 || '');
      if (it.状态 === '没装') 文 += '（' + (it.提示 || '') + '）';
      if (it.错误) 文 += '：' + it.错误;
      row.title = 文 + (it.根 ? '\n根：' + it.根 : '');
      const sp = document.createElement('span');
      sp.className = 类;
      sp.textContent = 文;
      row.appendChild(sp);
      盒.appendChild(row);
    }
  } catch (e) { 盒.textContent = '语言状态取不到：' + e.message; }
}

async function 刷新关联状态() {
  try {
    const r = await rpc('关联.状态');
    $('set-assoc-state').textContent = r.已关联 ? '已关联 .jsh（当前用户）' : '未关联 .jsh';
  } catch (e) { $('set-assoc-state').textContent = ''; }
}

// ── M6-2 欢迎页：没有打开任何标签时占住编辑区 ──────────────────────
// 原则：每个按钮都必须真有后端支撑（不摆样子）。最近打开存 localStorage，按工作区键区分。
const WEL_KEY = 'panshi.最近';

function 最近列表() {
  try {
    const 全 = JSON.parse(localStorage.getItem(WEL_KEY) || '{}');
    return 全[S.工程根] || [];
  } catch (e) { return []; }
}

function 记住最近(path) {
  try {
    const 全 = JSON.parse(localStorage.getItem(WEL_KEY) || '{}');
    const 列 = (全[S.工程根] || []).filter(p => p !== path);
    列.unshift(path);
    全[S.工程根] = 列.slice(0, 8);
    localStorage.setItem(WEL_KEY, JSON.stringify(全));
  } catch (e) { /* 隐私模式禁写就当没有最近 */ }
}

function 清一条最近(path) {
  try {
    const 全 = JSON.parse(localStorage.getItem(WEL_KEY) || '{}');
    全[S.工程根] = (全[S.工程根] || []).filter(p => p !== path);
    localStorage.setItem(WEL_KEY, JSON.stringify(全));
  } catch (e) { /* ignore */ }
}

function renderWelcome() {
  const 显示 = S.tabs.size === 0;
  $('welcome').classList.toggle('hidden', !显示);
  // 欢迎页和 #editor 都是 #main 里 flex:1 的兄弟：不藏编辑器就会各占一半，
  // 欢迎页被挤到下半屏、示例列表还被输出面板切掉。显示欢迎页时把编辑器收起，
  // 重新编辑时再恢复并让 Monaco 重新量尺寸。
  const edEl = $('editor');
  const 原藏 = edEl.style.display === 'none';
  edEl.style.display = 显示 ? 'none' : '';
  // 没有标签时 tabs 栏是条空黑带，一并收起，欢迎页从内容区顶端开始
  $('tabs').style.display = 显示 ? 'none' : '';
  if (原藏 && !显示) { try { editor.layout(); } catch (e) { /* ignore */ } }
  if (!显示) return;
  $('wel-ver').textContent = (S.版本 ? '版本 ' + S.版本 : '') +
    (S.基石版本 ? ' · 基石语言 ' + S.基石版本 : '') +
    (S.工程根 ? ' · ' + S.工程根 : '');
  render欢迎环境();

  const 近 = $('wel-recent');
  近.innerHTML = '';
  const 列 = 最近列表();
  if (!列.length) {
    const d = document.createElement('div');
    d.className = 'wel-empty';
    d.textContent = '还没有打开过文件';
    近.appendChild(d);
  }
  for (const p of 列) {
    const el = document.createElement('div');
    el.className = 'wel-item';
    el.title = p;
    el.innerHTML = esc(p.split('/').pop()) + '<span class="dim">' + esc(p) + '</span>';
    el.onclick = () => openFile(p).catch(e => { 清一条最近(p); renderWelcome(); out('err', '打不开 ' + p + '：' + e.message); setPanel('out'); });
    近.appendChild(el);
  }
  render欢迎示例();
}

function render欢迎示例() {
  const 盒 = $('wel-examples');
  盒.innerHTML = '';
  if (!S.示例们.length) {
    const d = document.createElement('div');
    d.className = 'wel-empty';
    d.textContent = '示例库为空（examples/ 下没有 .jsh）';
    盒.appendChild(d);
    return;
  }
  for (const it of S.示例们) {
    const el = document.createElement('div');
    el.className = 'wel-item';
    el.title = it.组 + ' / ' + it.名 + (it.说明 ? ' — ' + it.说明 : '');
    el.innerHTML = esc(it.名) + '<span class="dim">' + esc(it.说明 || it.组) + '</span>';
    el.onclick = () => 开示例(it.名);
    盒.appendChild(el);
  }
}

async function 载入示例() {
  if (S.示例们.length) return;
  try {
    const r = await rpc('示例.列表');
    S.示例们 = r.示例们 || [];
  } catch (e) { S.示例们 = []; }
}

async function 开示例(名) {
  try {
    const r = await rpc('示例.打开', { 名 });
    if (!r.ok) { out('err', '示例打不开：' + (r.错误 || '')); setPanel('out'); return; }
    await loadTree();
    await openFile(r.文件);
    out('meta', r.已存在 ? '示例 ' + r.文件 + ' 已在工作区，直接打开' : '示例 ' + r.文件 + ' 已复制到工作区');
  } catch (e) { out('err', '示例打开失败：' + e.message); setPanel('out'); }
}

async function 新建文件() {
  // 不用 prompt()：WebView2 里模态框行为不统一，直接用欢迎页自己的输入框
  const 框 = $('wel-new-name');
  const 名 = (框.value || '').trim();
  if (!名) { 框.focus(); return; }
  if (名.includes('/') || 名.includes('\\')) { out('err', '新建只支持工作区根目录，别带路径分隔符：' + 名); setPanel('out'); return; }
  const 模板 = 名.endsWith('.jsh') ? '# ' + 名 + '\n打印("你好，基石")\n' : '';
  try {
    await rpc('fs.write', { path: 名, text: 模板 });
    框.value = '';
    await loadTree();
    await openFile(名);
  } catch (e) { out('err', '新建失败：' + e.message); setPanel('out'); }
}


function bindUI() {
  $('btn-run').onclick = () => run();
  $('btn-save').onclick = () => save();
  $('btn-palette').onclick = () => openPalette('cmd');
  $('btn-settings').onclick = () => openSettings();
  $('btn-refresh').onclick = () => loadTree();
  $('btn-wel-new').onclick = () => 新建文件();
  $('wel-new-name').onkeydown = ev => { if (ev.key === 'Enter') 新建文件(); };
  $('btn-wel-docs').onclick = () => openDocs();
  $('btn-wel-palette').onclick = () => openPalette('cmd');
  $('btn-quit').onclick = () => fire('app.quit');
  $('btn-debug').onclick = () => startDebug();
  $('btn-dbg-continue').onclick = () => fire('dap.继续');
  $('btn-dbg-step').onclick = () => fire('dap.单步跳过');
  $('btn-dbg-stepin').onclick = () => fire('dap.单步进入');
  $('btn-dbg-stepout').onclick = () => fire('dap.单步跳出');
  $('btn-dbg-stop').onclick = () => stopDebug();
  $('btn-test-run').onclick = () => runTests();
  $('btn-emb-check').onclick = () => embCheck();
  $('btn-emb-probe').onclick = () => embProbe();
  $('btn-emb-export').onclick = () => embExport();
  $('btn-emb-build').onclick = () => embBuild();
  $('btn-emb-flash').onclick = () => embFlash();
  $('emb-board-sel').onchange = async () => {
    const r = await rpc('板卡.选', { 板卡: $('emb-board-sel').value });
    if (r.ok) { out('meta', '已选板卡：' + r.板卡信息.名); embBoard(); }
  };
  $('btn-serial-open').onclick = () => serialOpen();
  $('btn-serial-close').onclick = () => serialClose();
  $('btn-serial-send').onclick = () => serialSend();
  $('serial-tx').onkeydown = ev => { if (ev.key === 'Enter') serialSend(); };
  for (const b of document.querySelectorAll('#panel-tabs button')) b.onclick = () => setPanel(b.dataset.panel);
  const inp = $('palette-input');
  inp.oninput = () => { S.paletteSel = 0; if (S.paletteMode === 'symbol') fillPaletteSymbol(inp.value); else fillPalette(inp.value); };
  inp.onkeydown = ev => {
    if (ev.key === 'Escape') closePalette();
    else if (ev.key === 'ArrowDown') { S.paletteSel = Math.min(S.paletteSel + 1, S.paletteItems.length - 1); S.paletteMode === 'symbol' ? fillPaletteSymbol(inp.value) : fillPalette(inp.value); ev.preventDefault(); }
    else if (ev.key === 'ArrowUp') { S.paletteSel = Math.max(S.paletteSel - 1, 0); S.paletteMode === 'symbol' ? fillPaletteSymbol(inp.value) : fillPalette(inp.value); ev.preventDefault(); }
    else if (ev.key === 'Enter') {
      const it = S.paletteItems[S.paletteSel];
      closePalette();
      if (it) it.run();
    }
  };
  $('palette').onclick = ev => { if (ev.target === $('palette')) closePalette(); };
  $('set-close').onclick = () => { $('settings').classList.add('hidden'); editor.focus(); };
  $('set-save').onclick = async () => {
    const p = {
      字体: parseInt($('set-font').value, 10) || 14,
      运行超时: parseInt($('set-timeout').value, 10) || 30,
      更新源: ($('set-update-src').value || '').trim()
    };
    S.settings = await rpc('config.set', p);
    editor.updateOptions({ fontSize: S.settings.字体 });
    $('settings').classList.add('hidden');
    editor.focus();
  };
  const evInp = $('dbg-eval');
  evInp.onkeydown = async ev => {
    if (ev.key !== 'Enter') return;
    const expr = evInp.value.trim();
    if (!expr) return;
    dbgLog('› ' + expr);
    evInp.value = '';
    try {
      const r = await rpc('dap.求值', { 表达式: expr });
      if (r.求值) dbgLog('= ' + r.求值.结果 + '  （' + (r.求值.类型 || '') + '）');
      else dbgLog('✗ ' + (r.错误 || '求值失败'));
    } catch (e) { dbgLog('✗ ' + e.message); }
  };
  $('btn-ai-toggle').onclick = () => aiToggle();
  $('btn-ai-close').onclick = () => $('ai-drawer').classList.add('hidden');
  $('btn-ai-clear').onclick = () => { S.ai.历史们 = []; $('ai-msgs').innerHTML = ''; };
  $('btn-ai-send').onclick = () => aiSend();
  $('btn-ai-stop').onclick = () => aiStop();
  $('ai-input').onkeydown = ev => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); aiSend(); } };
  $('set-save').addEventListener('click', async () => {
    try {
      await rpc('ai.设置存', { 端点: $('set-ai-url').value, 模型: $('set-ai-model').value, 密钥: $('set-ai-key').value });
      S.ai.设置 = null;
      aiInit();
    } catch (e) { /* 设置保存失败静默 */ }
  });
  // ── 0.1.1-F2 AI 测试连接 / B2 文件关联 / B3 应用内更新 ──
  $('set-ai-test').onclick = async () => {
    const 显 = $('set-ai-test-res');
    显.className = 'set-note';
    显.textContent = '保存并探测中…';
    try {
      await rpc('ai.设置存', { 端点: $('set-ai-url').value, 模型: $('set-ai-model').value, 密钥: $('set-ai-key').value });
      S.ai.设置 = null;
      const r = await rpc('ai.测试', {});
      显.textContent = r.说明 || (r.ok ? '连通' : '失败');
      显.className = 'set-note ' + (r.ok ? 'ok' : 'bad');
    } catch (e) { 显.textContent = '测试失败：' + e.message; 显.className = 'set-note bad'; }
  };
  const 关联 = async 开 => {
    const 显 = $('set-assoc-state');
    显.textContent = '处理中…';
    try {
      const r = await rpc('关联.设置', { 开 });
      显.textContent = r.说明 || (r.ok ? '完成' : '失败');
      await 刷新关联状态();
    } catch (e) { 显.textContent = '失败：' + e.message; }
  };
  $('set-assoc').onclick = () => 关联(true);
  $('set-unassoc').onclick = () => 关联(false);
  const 显示更新 = (文, 好) => {
    const d = $('set-update-res');
    d.textContent = 文;
    d.className = 'set-note ' + (好 === true ? 'ok' : (好 === false ? 'bad' : ''));
  };
  $('set-update-check').onclick = async () => {
    try {
      const 源 = $('set-update-src').value.trim();
      if (源 !== (S.settings.更新源 || '')) S.settings = await rpc('config.set', { 更新源: 源 });
    } catch (e) { /* 存更新源失败不拦检查 */ }
    显示更新('检查中…', null);
    try {
      const r = await rpc('更新.检查', {});
      if (!r.ok) { 显示更新(r.说明 || '检查失败', false); return; }
      if (r.有新) 显示更新('发现新版本 ' + r.最新 + '（当前 ' + r.当前 + '）' + (r.说明 ? '：' + r.说明 : ''), true);
      else 显示更新('已是最新（' + r.当前 + '）', true);
    } catch (e) { 显示更新('检查失败：' + e.message, false); }
  };
  $('set-update-dl').onclick = async () => {
    const 按 = $('set-update-dl');
    按.disabled = true;
    显示更新('下载、校验、解压中（约 26MB）…', null);
    try {
      const r = await rpc('更新.应用', {});
      显示更新((r.ok ? '✓ ' : '✗ ') + (r.说明 || '完成'), r.ok === true);
    } catch (e) { 显示更新('更新失败：' + e.message, false); }
    按.disabled = false;
  };
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { $('settings').classList.add('hidden'); }
  });
}
