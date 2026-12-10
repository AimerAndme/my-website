#!/usr/bin/env node
// 发布文章到个人网站的 CLI。运行只要 Node 20+，零 npm 依赖。
//
// 用法：
//   node skills/publish-post/scripts/publish.mjs validate --file <文章.md>
//   node skills/publish-post/scripts/publish.mjs publish --file <文章.md> [--update] [--dry-run] [--branch <分支>] [--timeout <秒>] [--no-verify]
//   echo '{"title":...}' | node skills/publish-post/scripts/publish.mjs frontmatter
//
// 退出码：0 成功或无变化；2 校验失败；3 没有可用的认证；
//        4 目标已存在需要 --update，或并发冲突；5 上传失败；6 构建或部署失败、超时。
import { readFileSync } from 'node:fs';
import { runPublish, runValidate, EXIT } from '../lib/publish.js';
import { generateFrontmatter, parseFrontmatter } from '../lib/frontmatter.js';
import { redact } from '../lib/github.js';

function usage() {
  console.log(`用法：
  publish.mjs validate --file <文章.md>          只校验，不上传
  publish.mjs publish --file <文章.md> [选项]    完整发布
    选项：--update     覆盖仓库里内容不同的已有文章
          --dry-run    只校验并打印将要发出的每个请求
          --branch X   提交到分支 X（默认仓库默认分支；别的分支不做上线确认）
          --timeout N  上线确认最长等 N 秒（默认 600）
          --no-verify  提交后不等待上线
  publish.mjs frontmatter                          从 stdin 读 JSON，输出 frontmatter 文本`);
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--file') opts.file = rest[++i];
    else if (a === '--branch') opts.branch = rest[++i];
    else if (a === '--timeout') opts.timeout = Number(rest[++i]);
    else if (a === '--update') opts.update = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--no-verify') opts.noVerify = true;
    else if (a === '--help' || a === '-h') { opts.help = true; }
    else opts._.push(a);
  }
  return { cmd, opts };
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  if (!cmd || opts.help) { usage(); process.exit(cmd ? 0 : 2); }

  if (cmd === 'frontmatter') {
    const json = JSON.parse(readFileSync(0, 'utf8'));
    const text = generateFrontmatter(json);
    const { errors } = parseFrontmatter(text);
    if (errors.length) {
      console.error('生成的 frontmatter 没通过自己的解析器，这是 bug：');
      for (const e of errors) console.error(`  第 ${e.line} 行：${e.message}`);
      process.exit(2);
    }
    process.stdout.write(text);
    return;
  }

  if (cmd === 'validate') {
    if (!opts.file) { console.error('validate 需要 --file <文章.md>'); usage(); process.exit(2); }
    const { exitCode, report } = await runValidate({ filePath: opts.file });
    console.log(report);
    process.exit(exitCode);
  }

  if (cmd === 'publish') {
    if (!opts.file) { console.error('publish 需要 --file <文章.md>'); usage(); process.exit(2); }
    if (opts.timeout !== undefined && (!Number.isFinite(opts.timeout) || opts.timeout <= 0)) {
      console.error('--timeout 要是正整数秒'); process.exit(2);
    }
    const { exitCode, report } = await runPublish({
      filePath: opts.file,
      update: opts.update,
      dryRun: opts.dryRun,
      branch: opts.branch,
      timeoutSec: opts.timeout,
      noVerify: opts.noVerify,
    });
    console.log(report);
    process.exit(exitCode);
  }

  console.error(`未知子命令：${cmd}`);
  usage();
  process.exit(2);
}

main().catch((e) => {
  console.error(redact(e && e.stack ? e.stack : String(e)));
  process.exit(EXIT.UPLOAD_FAILED);
});
