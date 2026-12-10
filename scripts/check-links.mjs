#!/usr/bin/env node
// 站内链接检查：扫描 dist 里每个 HTML 文件的 href/src/srcset 和 sitemap，
// 确认每个站内链接都对应一个生成的文件，没有 404。
// 用法：node scripts/check-links.mjs [dist目录]
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.cwd();
const distDir = resolve(root, process.argv[2] || 'dist');
const skillConfig = JSON.parse(
  readFileSync(join(root, 'skills/publish-post/config.json'), 'utf8'),
);
const basePath = skillConfig.site.basePath.replace(/\/$/, ''); // /my-website
const siteOrigin = skillConfig.site.domain + basePath;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function toFilePath(urlPath) {
  // /my-website/foo/ -> dist/foo/index.html；/my-website/foo.png -> dist/foo.png
  let p = urlPath;
  if (p.startsWith(basePath + '/')) p = p.slice(basePath.length);
  else if (p === basePath) p = '/';
  if (p.endsWith('/')) {
    const withIndex = join(distDir, p, 'index.html');
    if (existsSync(withIndex)) return withIndex;
    const asHtml = join(distDir, p.slice(0, -1) + '.html'); // 404.html 这类
    if (existsSync(asHtml)) return asHtml;
    return null;
  }
  const file = join(distDir, p);
  return existsSync(file) ? file : null;
}

const files = walk(distDir).filter((f) => f.endsWith('.html') || f.endsWith('.xml') || f.endsWith('.txt'));
const broken = [];
const seen = new Set();

function checkLink(raw, file, where) {
  if (!raw) return;
  const url = raw.split('#')[0];
  const hash = raw.includes('#') ? raw.slice(raw.indexOf('#') + 1) : '';
  if (!url && hash) {
    // 页内锚点：必须在当前页面里存在
    const src = readFileSync(file, 'utf8');
    const ok = new RegExp(`\\bid="${hash}"`).test(src);
    if (!ok) broken.push(`${where}: 页内锚点 #${hash} 不存在`);
    return;
  }
  if (/^(https?:)?\/\//.test(url)) {
    const abs = url.startsWith('//') ? 'https:' + url : url;
    if (abs.startsWith(siteOrigin)) {
      const path = abs.slice(siteOrigin.length) || '/';
      const target = toFilePath(path);
      if (!target && !seen.has(path)) {
        seen.add(path);
        broken.push(`${where}: 站内绝对地址 ${url} 没有对应的产物`);
      }
    }
    // 其他外链（GitHub 等）不检查
    return;
  }
  if (/^(mailto:|data:|tel:)/.test(url)) return;
  if (url.startsWith('/')) {
    const target = toFilePath(url);
    if (!target) broken.push(`${where}: ${url} 没有对应的产物`);
    return;
  }
  // 相对路径
  const base = dirname(file).slice(distDir.length) || '/';
  const normalized = new URL(url, 'http://x' + (base.endsWith('/') ? base : base + '/')).pathname;
  const target = toFilePath(normalized);
  if (!target) broken.push(`${where}: ${url}（解析为 ${normalized}）没有对应的产物`);
}

let htmlCount = 0;
for (const file of files) {
  const rel = file.slice(distDir.length);
  if (file.endsWith('.html')) {
    htmlCount++;
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:href|src|action)\s*=\s*"([^"]*)"/g)) {
      checkLink(m[1], file, rel);
    }
    for (const m of src.matchAll(/(?:href|src|action)\s*=\s*'([^']*)'/g)) {
      checkLink(m[1], file, rel);
    }
    for (const m of src.matchAll(/<source[^>]*srcset="([^"]*)"/g)) {
      for (const part of m[1].split(',')) checkLink(part.trim().split(/\s+/)[0], file, rel);
    }
  } else if (file.endsWith('.xml')) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      checkLink(m[1], file, rel);
    }
  }
}

if (broken.length > 0) {
  console.error(`链接检查失败（${broken.length} 处）：`);
  for (const b of broken) console.error('  - ' + b);
  process.exit(1);
}
console.log(`链接检查通过：${htmlCount} 个页面，无站内死链。`);
