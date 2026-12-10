// publish 的完整流程。CLI（scripts/publish.mjs）只是壳，逻辑都在这里，方便测试。
import { readFileSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { validateArticle, assertSafeRepoPath, loadConfig, findSiteAbsoluteRefs } from './validate.js';
import { GitHubClient, ApiError, redact } from './github.js';
import { waitForLive, waitForDeployRun } from './verify.js';

export const EXIT = {
  OK: 0,
  VALIDATION: 2,
  NO_AUTH: 3,
  NEEDS_UPDATE: 4,
  UPLOAD_FAILED: 5,
  DEPLOY_FAILED: 6,
};

function ts() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * @param {object} input
 * @param {string} input.filePath 文章本地路径
 * @param {boolean} [input.update]
 * @param {boolean} [input.dryRun]
 * @param {string} [input.branch]
 * @param {number} [input.timeoutSec] 默认 600
 * @param {boolean} [input.noVerify]
 * @param {GitHubClient} [input.client] 注入的客户端（测试用）
 * @param {object} [input.cfg] 注入的配置（测试用）
 * @param {Function} [input.fetchImpl]
 * @param {Function} [input.sleep]
 * @param {(line:string)=>void} [input.log]
 */
export async function runPublish(input) {
  const {
    filePath, update = false, dryRun = false, branch, timeoutSec = 600, noVerify = false,
    client: clientIn, cfg: cfgIn, fetchImpl, sleep, log = (s) => console.log(s),
  } = input;

  const cfg = cfgIn || loadConfig();
  const startedAt = Date.now();
  const absFile = resolve(filePath);
  let text;
  try {
    text = readFileSync(absFile, 'utf8');
  } catch (e) {
    return { exitCode: EXIT.VALIDATION, report: `读不了文章文件：${absFile}（${e.message}）` };
  }
  const slug = basename(absFile).replace(/\.[^.]+$/, '');
  const postUrl = `${cfg.site.domain}${cfg.site.basePath}/posts/${slug}/`;
  const commitUrlBase = `https://github.com/${cfg.repo.owner}/${cfg.repo.repo}/commit/`;

  // 0. 认证
  let client = clientIn;
  if (!client) {
    try {
      client = await GitHubClient.detect({ owner: cfg.repo.owner, repo: cfg.repo.repo, fetchImpl });
    } catch {
      return {
        exitCode: EXIT.NO_AUTH,
        report: [
          '没有可用的 GitHub 认证。两种办法任选其一：',
          '1. 在环境变量里放令牌：export GH_TOKEN=ghp_xxx（或 GITHUB_TOKEN）。',
          '2. 本机安装并登录 gh CLI：gh auth login。',
          '',
          '建令牌时用细粒度令牌（Fine-grained）：Repository access 只勾 '
            + `${cfg.repo.owner}/${cfg.repo.repo}，`,
          'Permissions 里给 Contents: Read and write。令牌不要写进文章、日志或提交信息。',
        ].join('\n'),
      };
    }
  }

  // 1. 预检：仓库存在、默认分支、写权限
  let defaultBranch;
  try {
    defaultBranch = await client.getDefaultBranch();
    await client.checkWritePermission();
  } catch (e) {
    return {
      exitCode: EXIT.UPLOAD_FAILED,
      report: `预检失败：${redact(e.message)}\n下一步：确认仓库 ${cfg.repo.owner}/${cfg.repo.repo} 存在，且当前认证有 Contents 读写权限。`,
    };
  }
  const targetBranch = branch || defaultBranch;
  const isDefaultBranch = targetBranch === defaultBranch;

  // 2. 主题清单：优先从目标分支读（那次构建真正用的就是它），没有再读默认分支。
  //    validate 子命令固定读默认分支，见 runValidate。
  let topicSlugs;
  try {
    let topicsFile = await client.getContent(cfg.paths.topicsFile, targetBranch);
    if (!topicsFile.exists) topicsFile = await client.getContent(cfg.paths.topicsFile, defaultBranch);
    if (!topicsFile.exists) {
      return {
        exitCode: EXIT.UPLOAD_FAILED,
        report: `主题清单 ${cfg.paths.topicsFile} 在 ${targetBranch} 和 ${defaultBranch} 分支上都不存在，没法校验主题。\n下一步：先把这个文件提交上去（这个分支合并后它就有了）。`,
      };
    }
    topicSlugs = JSON.parse(topicsFile.content).map((t) => t.slug);
  } catch (e) {
    if (e instanceof SyntaxError) {
      return { exitCode: EXIT.UPLOAD_FAILED, report: `主题清单不是合法 JSON：${redact(e.message)}` };
    }
    return { exitCode: EXIT.UPLOAD_FAILED, report: `读主题清单失败：${redact(e.message)}` };
  }

  // 3. 校验文章
  const { errors, data, images } = validateArticle({ filePath: absFile, text, topicSlugs });
  if (errors.length > 0) {
    const lines = errors.map((e) => `  - ${e.line ? `第 ${e.line} 行：` : ''}${e.message}\n    改法：${e.fix}`);
    return { exitCode: EXIT.VALIDATION, report: `校验失败（${errors.length} 处）：\n${lines.join('\n')}` };
  }

  // 4. 计算目标路径并改写图片引用
  const repoPostPath = `${cfg.paths.postsDir}/${slug}.md`;
  // 文章里引用图片用「文章目录 → 图片目录」的仓库内相对路径，和站点自己的示例一致
  const fromSegs = cfg.paths.postsDir.split('/');
  const toSegs = cfg.paths.assetsDir.split('/');
  let common = 0;
  while (common < fromSegs.length && common < toSegs.length && fromSegs[common] === toSegs[common]) common++;
  const relToAssets = '../'.repeat(fromSegs.length - common) + toSegs.slice(common).join('/');
  let uploadText = text;
  const imagePlans = [];
  for (const img of images) {
    const repoImgPath = `${cfg.paths.assetsDir}/${slug}/${img.name}`;
    assertSafeRepoPath(repoImgPath, cfg);
    const refInRepo = `${relToAssets}/${slug}/${img.name}`;
    uploadText = uploadText.split(img.ref).join(refInRepo);
    imagePlans.push({ ...img, repoImgPath, refInRepo, bytes: readFileSync(img.local) });
  }
  assertSafeRepoPath(repoPostPath, cfg);

  // 改写后仍只拦真正的站内绝对地址（链接目标里带域名+前缀或根相对前缀的），
  // 仓库地址、别的项目、正文文字都放行。
  const badRefs = findSiteAbsoluteRefs(uploadText, cfg);
  if (badRefs.length > 0) {
    return {
      exitCode: EXIT.VALIDATION,
      report: `改写后的文章里仍有站内绝对地址：${badRefs.join('、')}\n  改法：站内地址用相对路径，最终地址由站点构建时生成。`,
    };
  }

  // 5. 查目标文章：不存在 / 无变化 / 需更新
  let existing = null;
  try {
    existing = await client.getContent(repoPostPath, targetBranch);
  } catch (e) {
    return { exitCode: EXIT.UPLOAD_FAILED, report: `读取现有文章失败：${redact(e.message)}` };
  }
  let mode;
  const isDraft = data && data.draft === true;
  const draftNote = isDraft ? '\n  注意：这篇是草稿（draft: true），生产构建不输出，线上看不到；去掉 draft 再发布就会上线。' : '';
  if (!existing.exists) {
    mode = 'add';
  } else if (existing.content === uploadText) {
    return {
      exitCode: EXIT.OK,
      report: `已发布，无变化。\n  文章：${postUrl}\n  文件：https://github.com/${cfg.repo.owner}/${cfg.repo.repo}/blob/${targetBranch}/${repoPostPath}${draftNote}`,
    };
  } else if (!update) {
    return {
      exitCode: EXIT.NEEDS_UPDATE,
      report: `仓库里已有 ${repoPostPath} 且内容不同，默认不覆盖。\n  下一步：确认要覆盖就加 --update 重新执行。`,
    };
  } else {
    mode = 'update';
  }

  // 6. dry-run：打印将要发出的每个请求
  if (dryRun) {
    const plan = [];
    for (const img of imagePlans) {
      const imgExisting = await client.getContent(img.repoImgPath, targetBranch).catch(() => ({ exists: false }));
      plan.push(`PUT ${img.repoImgPath}（${(img.bytes.length / 1024).toFixed(1)}KB，${imgExisting.exists ? '更新' : '新建'}）`);
    }
    plan.push(`PUT ${repoPostPath}（${Buffer.byteLength(uploadText)}B，${mode === 'add' ? '新建' : '更新，带当前 blob sha'}）`);
    log('dry-run：以下请求将被发出（现在什么都没做）');
    for (const p of plan) log(`  ${p}`);
    return { exitCode: EXIT.OK, report: `dry-run 完成，未发出任何请求。` };
  }

  // 7. 上传：先图片，再文章
  const done = [];
  try {
    for (const img of imagePlans) {
      const imgExisting = await client.getContent(img.repoImgPath, targetBranch);
      if (imgExisting.exists) {
        const remoteBytes = Buffer.from((await client.request('GET', `/repos/${cfg.repo.owner}/${cfg.repo.repo}/contents/${img.repoImgPath}?ref=${encodeURIComponent(targetBranch)}`)).content.replace(/\n/g, ''), 'base64');
        if (remoteBytes.equals(img.bytes)) {
          done.push({ what: `图片 ${img.name}（已存在且相同，跳过）` });
          continue;
        }
      }
      const r = await client.putBinary(img.repoImgPath, {
        bytes: img.bytes,
        message: `post: ${mode} ${slug} images`,
        branch: targetBranch,
        sha: imgExisting.exists ? imgExisting.sha : undefined,
      });
      done.push({ what: `图片 ${img.name}`, commitSha: r.commitSha });
    }
    const r = await client.putContent(repoPostPath, {
      content: uploadText,
      message: `post: ${mode} ${slug}`,
      branch: targetBranch,
      sha: mode === 'update' ? existing.sha : undefined,
    });
    if (!r.commitSha) throw new Error('GitHub 没有返回 commit sha');
    done.push({ what: mode === 'add' ? '文章（新建）' : '文章（更新）', commitSha: r.commitSha });
  } catch (e) {
    const doneText = done.length ? done.map((d) => d.what).join('、') : '什么都没上传';
    return {
      exitCode: EXIT.UPLOAD_FAILED,
      report: `上传失败：${redact(e.message)}\n  已完成：${doneText}。\n  下一步：看看上面的报错；图片已上传的不会丢，重新执行会跳过相同内容。`,
    };
  }

  const articleCommit = done[done.length - 1].commitSha;

  // 8. 上线确认：只有提交到默认分支才上线
  if (!isDefaultBranch) {
    return {
      exitCode: EXIT.OK,
      report: `已提交到分支 ${targetBranch}，未上线。\n  文件：https://github.com/${cfg.repo.owner}/${cfg.repo.repo}/blob/${targetBranch}/${repoPostPath}\n  提交：${commitUrlBase}${articleCommit}`,
    };
  }
  if (noVerify) {
    return {
      exitCode: EXIT.OK,
      report: `已提交，未确认上线（--no-verify）。\n  文章（构建完成后）：${postUrl}\n  提交：${commitUrlBase}${articleCommit}${draftNote}`,
    };
  }

  // 草稿：生产构建不输出这篇文章，轮询文章页必然等满超时。
  // 改为等这次提交的部署工作流结束：成功就报已提交，失败报退出码 6。
  if (isDraft) {
    log(`已提交 ${articleCommit.slice(0, 7)}（草稿），等待部署工作流结束（每 15 秒查询一次，最多 ${timeoutSec} 秒）……`);
    const r = await waitForDeployRun({
      client,
      commitSha: articleCommit,
      timeoutMs: timeoutSec * 1000,
      sleep,
    });
    if (r.kind === 'failure') {
      return {
        exitCode: EXIT.DEPLOY_FAILED,
        report: `构建失败：${r.reason}。\n  运行记录：${r.failedRun?.htmlUrl || '（见仓库 Actions 页）'}\n  提交：${commitUrlBase}${articleCommit}\n  下一步：看运行日志修掉构建错误，重新发布。`,
      };
    }
    if (r.kind === 'unknown') {
      const why = r.reason === 'no-actions-permission'
        ? '令牌没有 Actions 读权限，查不到工作流（可选：给细粒度令牌加 Actions: Read）'
        : '等待期间没有查到已结束的部署工作流';
      return {
        exitCode: EXIT.OK,
        report: `草稿已提交，未确认构建（${why}）。\n  草稿线上看不到；去掉 draft 再发布就会上线。\n  提交：${commitUrlBase}${articleCommit}`,
      };
    }
    const note = r.superseded ? '\n  （这次部署被更新的提交取代，内容会随下一次部署进入仓库状态。）' : '';
    return {
      exitCode: EXIT.OK,
      report: `草稿已提交，线上看不到；去掉 draft 再发布就会上线。\n  文件：https://github.com/${cfg.repo.owner}/${cfg.repo.repo}/blob/${targetBranch}/${repoPostPath}\n  提交：${commitUrlBase}${articleCommit}${note}`,
    };
  }

  log(`已提交 ${articleCommit.slice(0, 7)}，开始确认上线（每 15 秒查询一次，最多 ${timeoutSec} 秒）……`);
  const result = await waitForLive({
    url: postUrl,
    title: extractTitle(uploadText),
    homeUrl: `${cfg.site.domain}${cfg.site.basePath}/`,
    commitSha: articleCommit,
    client,
    fetchImpl,
    timeoutMs: timeoutSec * 1000,
    sleep,
  });
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(0);

  if (result.ok) {
    return {
      exitCode: EXIT.OK,
      report: `已上线。\n  文章：${postUrl}\n  提交：${commitUrlBase}${articleCommit}\n  用时：${elapsed} 秒`,
    };
  }
  if (result.kind === 'build') {
    return {
      exitCode: EXIT.DEPLOY_FAILED,
      report: `构建失败：${result.reason}。\n  运行记录：${result.failedRun?.htmlUrl || '（见仓库 Actions 页）'}\n  提交：${commitUrlBase}${articleCommit}\n  下一步：看运行日志修掉构建错误，重新发布。`,
    };
  }
  const hint = result.pagesHint ? '\n  提示：整站首页也是 404，GitHub Pages 可能还没启用（仓库 Settings 里把 Pages 的 Source 设为 GitHub Actions）。' : '';
  return {
    exitCode: EXIT.DEPLOY_FAILED,
    report: `${result.reason}。${hint}\n  提交：${commitUrlBase}${articleCommit}\n  下一步：去仓库 Actions 看部署是否还在跑；跑完没上线就查构建日志。也可以加 --no-verify 跳过等待。`,
  };
}

function extractTitle(text) {
  const m = /^title:\s*(.+)$/m.exec(text);
  if (!m) return '';
  let v = m[1].trim();
  if (v.startsWith('"')) {
    try { v = JSON.parse(v); } catch { /* 原样 */ }
  }
  return v;
}

export async function runValidate({ filePath, client, fetchImpl }) {
  const cfg = loadConfig();
  const absFile = resolve(filePath);
  let text;
  try {
    text = readFileSync(absFile, 'utf8');
  } catch (e) {
    return { exitCode: EXIT.VALIDATION, report: `读不了文章文件：${absFile}（${e.message}）` };
  }
  let topicSlugs = null;
  let topicNote = '';
  try {
    const c = client || await GitHubClient.detect({ owner: cfg.repo.owner, repo: cfg.repo.repo, fetchImpl });
    const topicsFile = await c.getContent(cfg.paths.topicsFile);
    if (topicsFile.exists) {
      topicSlugs = JSON.parse(topicsFile.content).map((t) => t.slug);
    } else {
      topicNote = `\n（仓库默认分支上还没有 ${cfg.paths.topicsFile}，主题只按本地规则校验了格式，没对清单。）`;
    }
  } catch (e) {
    if (e && e.code === 'NO_AUTH') {
      topicNote = '\n（没有可用的 GitHub 认证，主题只按本地规则校验了格式，没对清单。要认证见 publish 的退出码 3 说明。）';
    } else {
      topicNote = `\n（连 GitHub 读主题清单失败：${redact(e.message)}。主题只按本地规则校验了格式，没对清单。）`;
    }
  }
  const { errors } = validateArticle({ filePath: absFile, text, topicSlugs });
  if (errors.length > 0) {
    const lines = errors.map((e) => `  - ${e.line ? `第 ${e.line} 行：` : ''}${e.message}\n    改法：${e.fix}`);
    return { exitCode: EXIT.VALIDATION, report: `校验失败（${errors.length} 处）：\n${lines.join('\n')}` };
  }
  return { exitCode: EXIT.OK, report: `校验通过。${topicNote}` };
}
