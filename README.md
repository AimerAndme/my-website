# my-website

这是我的个人文章网站：一个纯静态 Astro 站，文章就是仓库里的 Markdown 文件，由 GitHub Actions 构建后部署到 GitHub Pages。没有后端、没有账号、没有数据库。地址：https://aimerandme.github.io/my-website/

## 这是什么

- **首页**：最新一篇文章 + 按年份分组的全部文章。
- **文章页**：`src/content/posts/<slug>.md` 对应 `/posts/<slug>/`。
- **主题页**：文章按 `topics` 字段自动归类，只为有文章的主题生成。
- **发布 skill**（`skills/publish-post/`）：让 AI agent（Claude Code、Codex、Cursor 等）替我发布文章。
- 设计系统锁定在 `DESIGN.md`，产品与技术设计见 `docs/design.md`。

## 本地怎么跑

需要 Node 24（仓库里有 `.nvmrc`，用 nvm 的话 `nvm use` 自动切）：

```bash
npm ci
npm run dev          # 开发服务器，自动显示草稿
npm run build        # 生产构建（不含草稿），产物在 dist/
SHOW_DRAFTS=true npm run build   # 带草稿构建，用于预览和截图
npm run preview      # 本地预览 dist/（路径带 /my-website/ 前缀）
npm test             # 发布 skill 的测试（零依赖）
npm run test:site    # 站点内容 schema 里日期规则的单元测试（要用到 Astro）
npm run test:contract   # 契约测试：发布 skill 放行的 frontmatter，网站构建必须认（要用到 Astro）
node scripts/check-links.mjs      # 站内链接检查（对 dist/）
```

文章写法见 `skills/publish-post/SKILL.md`：frontmatter 只允许 title / date / updated / summary / topics / draft 六个字段，写错构建会失败。其中 **date、updated 必须带双引号**（`date: "2026-01-31"`）：不带引号时 YAML 会把它当成日期对象而不是文本。日期只能是 `YYYY-MM-DD`，要是真实存在的日期，不带时刻。用发布 skill 的 `frontmatter` 子命令生成会自动加引号；手写漏了引号，发布 skill 的 `validate` 会拦下，站点构建对不带引号的纯日期也会兜底（带时刻的写法、不存在的日期两边都会报错）。

## 怎么用 skill 发布文章

1. 安装 skill（见下面一节）。
2. 对 agent 说“把某某文章发布到我的网站”。agent 会：
   - 用 `frontmatter` 子命令生成合法的 frontmatter；
   - 用 `validate` 校验（含主题清单、图片）；
   - 用 `publish` 提交到仓库并确认上线。
3. 手动跑也一样：

```bash
node skills/publish-post/scripts/publish.mjs validate --file my-post.md
node skills/publish-post/scripts/publish.mjs publish --file my-post.md
```

命令细节、退出码含义、失败后怎么办，都在 `skills/publish-post/SKILL.md`。

## 安装 skill 到各个 agent

skill 目录是 `skills/publish-post/`，配置随目录走（`config.json` 里是仓库、站点域名、路径前缀、文章/图片目录、主题清单路径）。

**Claude Code**（个人技能目录是 `~/.claude/skills/`）：

```bash
ln -s "$PWD/skills/publish-post" ~/.claude/skills/publish-post
```

（项目级则放到本仓库 `.claude/skills/publish-post`，或用 `--add-dir`。）

**Codex**（skills 目录以 [当前文档](https://developers.openai.com/codex/) 为准，一般是 `~/.codex/skills/`）：

```bash
mkdir -p ~/.codex/skills && ln -s "$PWD/skills/publish-post" ~/.codex/skills/publish-post
```

**Cursor**（同样是项目内目录，以 [当前文档](https://cursor.com/docs) 为准，一般是项目里的 `.cursor/skills/`）：

```bash
mkdir -p .cursor/skills && ln -s "$PWD/skills/publish-post" .cursor/skills/publish-post
```

**其他支持 SKILL.md 的 agent**：把这个目录复制或链接到它读 skills 的地方即可，脚本零依赖（Node 20+）。

也可以用脚本一键链接：`bash skills/publish-post/install.sh claude`（支持 `claude`、`codex`、`cursor`，默认复制而非链接，`--link` 改为符号链接）。

## 怎么改主题清单和站点信息

- **主题**：编辑 `src/data/topics.json`。数组每项 `{slug, name, description}`；slug 用小写中划线。改完之后文章的 `topics` 必须来自这份清单，否则构建失败。
- **站名、简介、作者、GitHub 地址**：编辑 `src/data/site.json`。`tagline` 留空时页脚和首页不显示这一行。
- **注意**：现在的 5 个主题（agent、rag、product-method、reading-notes、retrospectives）是占位，按自己的领域改。

## 怎么启用 GitHub Pages

合并后做一次（Pages 目前还没启用）：

```bash
gh api -X POST repos/AimerAndme/my-website/pages -f build_type=workflow
```

或到仓库 Settings → Pages，把 Source 设为 **GitHub Actions**。之后推送到 main 会自动部署。

## 令牌安全注意事项

- 发布 skill 用 `GH_TOKEN` / `GITHUB_TOKEN` 环境变量，或已登录的 `gh`。
- 建令牌时用**细粒度令牌**（Fine-grained）：Repository access 只勾 `AimerAndme/my-website`，Permissions 只给 Contents: Read and write。
- 可选：再加 **Actions: Read**。加了它，发布时一旦构建失败会立刻报出来（带运行链接）；不加也能发布，只是构建失败要等到上线确认超时才发现。
- 令牌永远不进文章、不进日志、不进提交信息，也不要提交到仓库。

## 提交身份

仓库是公开的，提交历史会永久可见。在这台机器上提交前，把仓库级身份设成 GitHub 的 noreply 地址（不要用工作邮箱；只设仓库级，不动全局配置）：

```bash
git config user.name "AimerAndme"
git config user.email "125620764+AimerAndme@users.noreply.github.com"
```
