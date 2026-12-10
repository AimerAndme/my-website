// 严格的 frontmatter YAML 子集：解析与生成。
// 只支持「键: 值」；字符串可以是纯文本或 JSON 风格双引号串；
// 数组支持块列表（- 项）或行内列表（[a, b]）；布尔值 true / false。
// 值后面可以带 # 注释（井号前要有空白），整行注释也支持。
// 子集之外的写法一律报错并给出改法，不做猜测。
//
// 纯文本的限制：不含「冒号+空格」、不以 # 开头、不含任何位置的 # 时仍是纯文本，
// 但只要出现冒号、井号、引号或首尾空格，就必须用双引号。

const KEY_RE = /^([A-Za-z][A-Za-z0-9_-]*):\s?(.*)$/;
const ITEM_RE = /^-\s+(.*)$/;

// 去掉行内注释：双引号串外面的「空白+#」到行尾。未闭合的引号不在此处报错，交给 parseScalar。
export function stripComment(line) {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (!inStr && ch === '#' && (i === 0 || /[ \t]/.test(line[i - 1]))) {
      return line.slice(0, i).replace(/[ \t]+$/, '');
    }
  }
  return line;
}

export function parseFrontmatter(text) {
  const errors = [];
  const lines = text.split(/\r?\n/);

  if (lines[0] === '') lines.shift();
  if (lines[0] !== '---') {
    return { data: null, errors: [{ line: 1, message: '文件必须以 --- 开头', fix: '第一行写 ---，然后是 frontmatter，再一行 --- 结束。' }] };
  }
  const end = lines.indexOf('---', 1);
  if (end === -1) {
    return { data: null, errors: [{ line: 1, message: 'frontmatter 没有结束标记', fix: '在 frontmatter 末尾加一行 ---。' }] };
  }

  const data = {};
  let currentKey = null; // 正在收集块列表的键
  for (let i = 1; i < end; i++) {
    const lineNo = i + 1;
    const raw = stripComment(lines[i]);
    if (raw.trim() === '') { currentKey = null; continue; }

    const item = ITEM_RE.exec(raw.replace(/^[ \t]+/, ''));
    if (item) {
      if (!currentKey) {
        errors.push({ line: lineNo, message: `列表项「${raw.trim()}」前面没有待填列表的键`, fix: '块列表要紧跟在某个键的下一行，例如：\ntopics:\n  - agent\n（本 skill 约定缩进可以省略，写成「- agent」即可）' });
        continue;
      }
      const { value, error } = parseScalar(item[1], lineNo, `topics 列表项`);
      if (error) { errors.push(error); continue; }
      if (typeof value !== 'string') {
        errors.push({ line: lineNo, message: '列表项必须是字符串', fix: '写成 - agent 或 - "带冒号: 的值" 这样的字符串。' });
        continue;
      }
      data[currentKey].push(value);
      continue;
    }

    const m = KEY_RE.exec(raw);
    if (!m) {
      errors.push({ line: lineNo, message: `无法解析这一行：「${raw.trim()}」`, fix: '只支持「键: 值」这一种写法，不支持嵌套、多行字符串等。' });
      currentKey = null;
      continue;
    }
    const key = m[1];
    let rest = m[2];
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      errors.push({ line: lineNo, message: `键 ${key} 出现了两次`, fix: `删掉其中一个 ${key}。` });
      continue;
    }
    if (rest === '') {
      // 值为空：必须是块列表
      const nextNonEmpty = lines.slice(i + 1, end).find((l) => l.trim() !== '');
      if (!nextNonEmpty || !ITEM_RE.test(nextNonEmpty.replace(/^[ \t]+/, ''))) {
        errors.push({ line: lineNo, message: `键 ${key} 没有值`, fix: `写成「${key}: 值」，或用块列表：\n${key}:\n  - 项` });
        currentKey = null;
        continue;
      }
      data[key] = [];
      currentKey = key;
      continue;
    }
    if (rest.startsWith('[')) {
      const { value, error } = parseInlineList(rest, lineNo);
      if (error) { errors.push(error); currentKey = null; continue; }
      data[key] = value;
      currentKey = null;
      continue;
    }
    if (rest === 'true' || rest === 'false') {
      data[key] = rest === 'true';
      currentKey = null;
      continue;
    }
    const { value, error } = parseScalar(rest, lineNo, key);
    if (error) { errors.push(error); currentKey = null; continue; }
    data[key] = value;
    currentKey = null;
  }

  return { data: errors.length ? null : data, errors };
}

function parseScalar(raw, lineNo, what) {
  const s = raw;
  if (s.startsWith('"')) {
    try {
      const value = JSON.parse(s);
      if (typeof value !== 'string') return { error: { line: lineNo, message: `${what}：双引号串里必须是字符串`, fix: '写成 "文本" 的形式。' } };
      return { value };
    } catch {
      return { error: { line: lineNo, message: `${what}：双引号串没有正确闭合或包含非法转义`, fix: '用 JSON 风格的双引号串，内部的引号写成 \\"。' } };
    }
  }
  if (s.startsWith("'")) {
    return { error: { line: lineNo, message: `${what}：本 skill 不支持单引号字符串`, fix: '改用双引号："文本"。' } };
  }
  if (/^#/.test(s)) {
    return { error: { line: lineNo, message: `${what}：以 # 开头会被当成注释，本 skill 不支持注释`, fix: '删掉 #，或整体用双引号包起来。' } };
  }
  if (/:\s/.test(s) || /:\s*$/.test(s)) {
    return { error: { line: lineNo, message: `${what}：纯文本值里含「冒号+空格」或以冒号结尾`, fix: '含冒号的值必须用双引号："标题: 副标题"。' } };
  }
  if (s.includes('#')) {
    return { error: { line: lineNo, message: `${what}：纯文本值里含 #`, fix: '含 # 的值必须用双引号。' } };
  }
  if (s.includes('"')) {
    return { error: { line: lineNo, message: `${what}：纯文本值里含引号`, fix: '含引号的值必须用双引号串，内部引号写成 \\"。' } };
  }
  if (s !== s.trim()) {
    return { error: { line: lineNo, message: `${what}：首尾有空格`, fix: '去掉首尾空格，或用双引号包起来保留它们。' } };
  }
  if (s === '') {
    return { error: { line: lineNo, message: `${what}：值为空`, fix: '填上值，或这一行删掉。' } };
  }
  return { value: s };
}

function parseInlineList(raw, lineNo) {
  if (!raw.endsWith(']')) {
    return { error: { line: lineNo, message: '行内列表没有以 ] 结尾', fix: '写成 [a, b] 的形式。' } };
  }
  const inner = raw.slice(1, -1).trim();
  if (inner === '') return { value: [] };
  // 顶层逗号切分（双引号串里的逗号不算）
  const parts = [];
  let depth = 0;
  let inStr = false;
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inStr) {
      cur += ch;
      if (ch === '\\') { cur += inner[++i] ?? ''; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; cur += ch; continue; }
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  const value = [];
  for (const part of parts) {
    const p = part.trim();
    if (p === '') {
      return { error: { line: lineNo, message: '行内列表里有空项', fix: '写成 [a, b]，不要有多余的逗号。' } };
    }
    const { value: v, error } = parseScalar(p, lineNo, '行内列表项');
    if (error) return { error };
    if (typeof v !== 'string') {
      return { error: { line: lineNo, message: '行内列表项必须是字符串', fix: '写成 [a, b]，项里不要写 true/false。' } };
    }
    value.push(v);
  }
  return { value };
}

// 值是否必须加双引号：含冒号、井号、引号或首尾空格
export function needsQuote(s) {
  if (typeof s !== 'string') return false;
  return /:\s/.test(s) || /:\s*$/.test(s) || s.includes('#') || s.includes('"') || s !== s.trim();
}

export function formatScalar(s) {
  return needsQuote(s) ? JSON.stringify(s) : s;
}

// 从一个 JSON 对象生成合法的 frontmatter 文本
export function generateFrontmatter(obj) {
  const order = ['title', 'date', 'updated', 'summary', 'topics', 'draft'];
  const keys = Object.keys(obj).sort((a, b) => {
    const ia = order.indexOf(a); const ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const lines = ['---'];
  for (const key of keys) {
    const v = obj[key];
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      if (v.length === 0) { lines.push(`${key}: []`); continue; }
      lines.push(`${key}:`);
      for (const item of v) lines.push(`  - ${formatScalar(String(item))}`);
      continue;
    }
    if (typeof v === 'boolean') { lines.push(`${key}: ${v}`); continue; }
    lines.push(`${key}: ${formatScalar(String(v))}`);
  }
  lines.push('---');
  return lines.join('\n') + '\n';
}
