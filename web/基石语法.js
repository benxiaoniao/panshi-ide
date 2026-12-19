window.JISHI_MONARCH = {
  keywords: [
    '令', '如果', '否则', '否则如果', '遍历', '循环', '当', '中断', '继续', '函数', '返回',
    '导入', '在', '从', '为', '真', '假', '空', '与', '或', '非', '是', '不是', '不在',
    '次', '类', '继承', '新建', '尝试', '捕获', '最终', '抛出', '用', '匹配', '情形', '枚举'
  ],
  brackets: [
    { open: '(', close: ')', token: 'delimiter.parenthesis' },
    { open: '[', close: ']', token: 'delimiter.square' },
    { open: '{', close: '}', token: 'delimiter.curly' }
  ],
  tokenizer: {
    root: [
      [/[ \t\r\n]+/, 'white'],
      [/#.*$/, 'comment'],
      [/"""/, 'string', '@triple'],
      [/"/, 'string', '@dstring'],
      [/'/, 'string', '@sstring'],
      [/\d+\.\d+/, 'number.float'],
      [/\d+/, 'number'],
      [/[A-Za-z_一-鿿][A-Za-z0-9_一-鿿]*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
      [/[{}()\[\]]/, '@brackets'],
      [/[，：；（）【】]/, 'delimiter'],
      [/[,:;.]/, 'delimiter'],
      [/[+\-*\/%=<>!&|]+/, 'operator']
    ],
    dstring: [
      [/[^"\\]+/, 'string'],
      [/\\./, 'string.escape'],
      [/"/, 'string', '@pop']
    ],
    sstring: [
      [/[^'\\]+/, 'string'],
      [/\\./, 'string.escape'],
      [/'/, 'string', '@pop']
    ],
    triple: [
      [/[^"]+/, 'string'],
      [/"""/, 'string', '@pop'],
      [/"/, 'string']
    ]
  }
};