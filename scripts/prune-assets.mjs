#!/usr/bin/env node
// 构建后清理：删掉 dist/_astro 里没有被任何页面引用的文件。
// 背景：草稿文章（draft: true）不生成页面，但它的图片会被构建收集进 _astro，
// 结果不该公开的图片进了生产产物。清掉未引用文件后，草稿的任何文件都不会外泄。
// 用法：node scripts/prune-assets.mjs [--check]
//   默认：删除未引用文件并打印清单
//   --check：只检查，发现未引用文件时退出码 1（CI 用）
import { readFileSync, readdirSync, statSync, existsSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = process.cwd();
const dist = resolve(root, 'dist');
const astroDir = join(dist, '_astro');
const checkOnly = process.argv.includes('--check');

if (!existsSync(astroDir)) {
  console.log('prune-assets: dist/_astro 不存在，无需清理。');
  process.exit(0);
}

function walkHtml(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkHtml(p, out);
    else if (p.endsWith('.html')) out.push(p);
  }
  return out;
}

// 收集所有 HTML（含内联 <style>）里引用到的 _astro 路径
const referenced = new Set();
for (const file of walkHtml(dist)) {
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/g)) {
    const v = m[1];
    if (v.includes('/_astro/')) referenced.add(v.split('/_astro/')[1].split(/[?#]/)[0]);
  }
  for (const m of src.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
    const v = m[1];
    if (v.includes('/_astro/')) referenced.add(v.split('/_astro/')[1].split(/[?#]/)[0]);
  }
}

const present = readdirSync(astroDir);
const orphans = present.filter((f) => !referenced.has(f));

if (orphans.length === 0) {
  console.log(`prune-assets: _astro 下 ${present.length} 个文件全部被引用，无需清理。`);
  process.exit(0);
}

if (checkOnly) {
  console.error(`prune-assets --check 失败：_astro 下有 ${orphans.length} 个未被引用的文件：`);
  for (const f of orphans) console.error(`  - _astro/${f}`);
  process.exit(1);
}

for (const f of orphans) {
  unlinkSync(join(astroDir, f));
  console.log(`prune-assets: 已删除未引用文件 _astro/${f}`);
}
console.log(`prune-assets: 清理完成，删除 ${orphans.length} 个，保留 ${present.length - orphans.length} 个。`);
