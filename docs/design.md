# 产品与技术设计：个人文章网站首版

本文档是首版（site-v1）的设计依据，以后改版时从这里出发。视觉系统的锁定版本在根目录 `DESIGN.md`，两处冲突时以 `DESIGN.md` 和 `src/styles/tokens.css` 为准。

## 1. 背景

- 站点主人就是仓库所有者（GitHub 用户 AimerAndme）。核心用户是主人自己：文章由主人借助 AI agent 整理，集中放到这个站，之后自己回看；同行也会看，但不是核心。
- 纯前端：运行时没有自建后端、没有账号、没有数据库。文章就是仓库里的 Markdown 文件，GitHub Actions 构建后部署到 GitHub Pages。
- 风格已选定并由主人看过示意图确认：A 极简文字风（单栏、大留白、只为阅读）。
- 首版范围：首页、文章页、主题页、404，加一个发布 skill。明确不做：搜索、评论、访问统计、深色模式、封面图、RSS、非公开文章、后端。
- 上线地址：https://aimerandme.github.io/my-website/ ，路径前缀 `/my-website/`。仓库名就是 my-website。

## 2. 技术选型

- Astro 7.x（npm 稳定版，锁进 package-lock.json），静态输出，无前端框架，构建产物 JavaScript 为 0 字节。
- Node 24（`.nvmrc`），npm。
- 不加载任何 webfont（中文用系统字体栈），不引用任何站外资源（字体、脚本、样式、统计都不行）；唯一的出站链接指向 GitHub。
- 图片只做构建期格式转换（Astro/sharp），不做其他处理，以不出错为先。
- 部署链路：GitHub Actions 构建并部署到 GitHub Pages，Source 由主人之后设为 GitHub Actions。

## 3. 内容模型

文章：`src/content/posts/<slug>.md`。slug 即文件名，正则 `^[a-z0-9]+(?:-[a-z0-9]+)*$`，长度 3–64。地址 `{base}/posts/<slug>/`。

frontmatter 只允许这些字段，未知字段报错（Astro 内容集合 schema，`.strict()`）：

| 字段 | 类型 | 必填 | 规则 |
| --- | --- | --- | --- |
| title | 字符串 | 是 | 1 到 60 个字符 |
| date | 字符串 | 是 | YYYY-MM-DD，发布日期，必须是真实存在的日历日期（闰年按规则算），不带时刻。必须带引号：不带引号时 YAML 解析成日期对象。发布 skill 会拦下这种写法；站点 schema 对解析出来正好是 UTC 零点的日期对象（纯日期）也认，转回字符串后走同样的校验，不让整站构建失败；带时刻的写法站点报错 |
| updated | 字符串 | 否 | YYYY-MM-DD，必须不早于 date，其余规则同 date，同样必须带引号 |
| summary | 字符串 | 是 | 10 到 120 个字符；用在首页最新文章简介和 meta description |
| topics | 字符串数组 | 是 | 1 到 3 项，不重复，每项都必须在 topics.json 里 |
| draft | 布尔 | 否 | 默认 false；true 时生产构建不输出 |

正文是 Markdown（GFM），至少一段非空内容。首版没有自由标签，只有主题。

主题清单：`src/data/topics.json`，数组，每项 `{slug, name, description}`。首版 5 个占位主题（agent、rag、product-method、reading-notes、retrospectives），主人要按自己的领域改。网站和发布 skill 读同一份文件。

站点信息：`src/data/site.json`（name、tagline、author、github）。tagline 留空时页面上不显示这一行。

站点域名和路径前缀只在 `skills/publish-post/config.json` 定义一次，`astro.config.mjs` 和 `robots.txt` 读它；代码和文章里不许出现写死的 `/my-website`。

## 4. 页面

全站：页头左站名、右导航（文章、主题、GitHub），不吸顶、无汉堡菜单，窄屏导航换行。页脚一行：简介（有才显示）、GitHub 链接、版权年份。有“跳到正文”跳链。

- 首页 `/`：一句话简介（可选）；最新一篇文章（大标题、日期、主题、阅读时长、24×2px 强调色短线、简介）；全部文章按年份分组（年份标题拖细线，每行标题+月-日，日期列固定宽度等宽数字，日期倒序，不分页；最新那篇也出现在它所在年份的列表里）。空状态只有一句“还没有文章。”。
- 文章页 `/posts/<slug>/`：一级标题、日期、更新日期（有才显示）、主题（链到主题页）、阅读时长（汉字数÷400，最少 1 分钟）；短线；正文；上一篇/下一篇（按日期相邻）和“在 GitHub 上查看这篇文章”。
- 主题索引 `/topics/`：只列有文章的主题，名称+篇数。
- 主题页 `/topics/<topic>/`：只为有非草稿文章的主题生成；主题名、一句描述、文章列表（倒序）。清单里没有或没有文章 → 404。
- 404：一句“页面不存在”+ 回首页链接。

每页都有：`<html lang="zh-CN">`、`<title>`（文章页“标题 · 站名”、主题页“主题名 · 站名”、首页站名）、meta description、带前缀的 canonical、Open Graph（title/description/type/url，无图片）、`color-scheme: light`。全站 sitemap（@astrojs/sitemap，自动排除 404）和 robots.txt。无统计、无 RSS。

草稿：`draft: true` 生产构建不输出，它的图片也不会进生产产物（构建后 `scripts/prune-assets.mjs` 清掉 `_astro` 里未被引用的文件，CI 用 `--check` 复核）；`SHOW_DRAFTS=true` 构建或 `astro dev` 时输出，供本地预览和截图。

## 5. 视觉（锁定：A 极简文字风）

完整 token 清单见 `DESIGN.md` 和 `src/styles/tokens.css`。要点：

- 纸白 `#FBFAF7`、次底 `#F2F0E9`、墨 `#1F1E1B`、次要 `#6B665C`、分隔线 `#E4E0D5`、强调绿 `#2F5D50`（只用于链接、当前导航项、标题短线）。
- 一套正文字体（系统字体栈），标题同款；等宽只用于代码和日期数字；字重只有 400/600。
- 正文 17px/1.9（手机 16px/1.8），版心 36em；首页 40rem；留白桌面 24px、手机 20px。
- 标志性细节：标题下短线、年份拖线、日期列固定宽+等宽数字、“#主题”纯文本。
- 中文排版：左对齐、不两端对齐、`line-break: strict`、长串 `overflow-wrap: anywhere`、标题字距 0。
- 无卡片/阴影/渐变/圆角容器（行内代码 3px 除外）、无动画。
- 代码块不做语法高亮（避免行内色值破坏“颜色只定义一次”，也符合极简系统）。

设计质量门：交付前 `sloplint --render` 0 FAIL。本站的 Hallmark 豁免（78/59/79/49b/77，阅读站节律，非营销页）记录在 tokens.css 顶部的 stamp 里，理由见各豁免行。

## 6. 发布 skill（skills/publish-post/）

给其他 AI agent 用：主人说“发布”时把整理好的 Markdown 发到这个仓库。零 npm 依赖，Node 20+。

- 子命令：`validate --file`（只校验）、`publish --file [--update] [--dry-run] [--branch] [--timeout] [--no-verify]`、`frontmatter`（stdin JSON → frontmatter 文本）。
- frontmatter 是严格 YAML 子集（键值、纯文本/双引号串、块列表/行内列表、布尔），子集外报错并给改法，不猜。
- 和站点构建保持一致（2026-12-10 的事故：生成器输出不带引号的 `date: 2026-12-10`，validate 放行，网站构建时 YAML 把它当成日期对象，整站构建失败）。网站构建用 Astro 的 frontmatter 解析器（yaml 包，core schema 加 timestamp 标签），skill 这边按实测结果照抄它的类型判断：不带引号的纯文本如果是数字、布尔、空值、日期时间，或者以 YAML 的结构符号开头，解析器一律拦下并给出加双引号的改法；生成器用同一个判断决定要不要加引号，date、updated 一律加。validate 另有一道：date、updated 只认源文件里带双引号的。date、updated 还必须是真实存在的日历日期，`"2026-13-40"`、`"2026-02-30"` 会报错；站点 schema 里有同一份判断、同样的措辞（`src/utils/dates.ts`）。
- 契约测试 `npm run test:contract`（`scripts/contract-test.mjs`）：拿 Astro 真正的解析器逐条对账（固定写法加固定种子的随机写法），再用生产构建验证“skill 生成并放行的文章能构建、页面能生成”、站点对不带引号纯日期的兜底（UTC+14、UTC-11 两个时区下日期不差一天），以及三个反例确实会让构建失败（不带引号的数字标题、带时刻的 date、不存在的日期）。站点 schema 的日期规则另有单元测试 `npm run test:site`（`tests/site-dates.test.js`），其中一条拿两边的报错措辞做对比。
- 图片：相对/绝对路径的本地图片必须存在，格式 png/jpg/jpeg/gif/webp/svg，单张 ≤5MB，每篇 ≤20 张；上传到 `src/assets/posts/<slug>/`，文章里的引用改写成仓库内相对路径（如 `../../assets/posts/<slug>/x.png`），站点构建时生成带前缀的最终地址——文章文件里不出现站点前缀或域名。远程图片原样保留。
- 认证顺序：`GH_TOKEN`/`GITHUB_TOKEN` → 已登录的 `gh`（`gh api`，自己跟 307 重定向）→ 都没有退出码 3 并给出细粒度令牌的建法。令牌不进文章、日志、提交信息。
- publish 流程：校验 → 预检（仓库、默认分支、写权限）→ 读主题清单（优先目标分支，回退默认分支；validate 固定读默认分支）→ 查重（不存在→新建；相同→“已发布，无变化”，草稿会注明；不同且无 --update→退出码 4）→ 先传图片再传文章（Contents API，base64，`post: add|update <slug>`）→ 只有提交到默认分支才做上线确认 → 中文报告。
- 上线确认分两种：正式文章轮询线上地址（15 秒一次，默认 600 秒，标题按原文和 HTML 转义两种形式比对）；草稿不轮询（生产构建不输出它），改为等这次提交的部署工作流结束，成功报“草稿已提交”，查不到工作流（令牌没有 Actions 读权限）报“未确认构建”。
- 构建失败的判定：只有部署工作流（Deploy to GitHub Pages）的 failure / timed_out 才算；它被新一次部署取消（cancelled，并发部署的 cancel-in-progress）不算失败，内容会随新一次部署上线；CI 工作流失败不影响已上线的文章。
- 站内绝对地址红线：只拦链接和图片目标里以 `{域名}{前缀}` 开头的网址、或以前缀开头的根相对地址；仓库地址、同域名下别的项目、正文文字都放行。
- 退出码：0 成功/无变化；2 校验失败；3 无认证；4 已存在需 --update 或冲突；5 上传失败；6 构建/部署失败或超时。
- 安全：提交路径必须在文章/图片目录内，拒绝 `..`、绝对路径、`.github/`、`.git/`；slug 正则校验；不覆盖 committer/author；同内容不重复提交；绝不 force push。
- 测试：`node --test`（`npm test`），覆盖 frontmatter 解析/生成、schema/slug/图片校验、打桩 fetch 的 GitHub 客户端（新建/更新/已存在被拒/无变化/冲突/认证失败）、上线轮询（404→200、构建失败、超时、Pages 提示）。另有对工作分支的真实接口联调脚本 `scripts/e2e-fixtures.mjs`。

## 7. 构建与部署

- `.github/workflows/ci.yml`：PR 和推送时跑，Node 24，`npm ci` → `npm test` → `npm run test:site`（站点 schema 的日期规则）→ `npm run test:contract`（发布 skill 和 Astro 的契约测试）→ 生产构建 → 无未引用产物资源检查 → 链接检查 → `SHOW_DRAFTS=true` 构建 → 再链接检查（`scripts/check-links.mjs` 扫 dist，站内链接必须对应产物）。
- `.github/workflows/deploy.yml`：推 main 和手动触发；`withastro/action@v6` 构建（它内部执行 `actions/upload-pages-artifact@v5`），`actions/deploy-pages@v5` 部署；权限 `contents: read, pages: write, id-token: write`；并发组 `pages` 取消旧部署。
- 内容校验靠 Astro schema：缺字段、类型错、未知字段、主题不在清单，构建失败。date、updated 的规则在 `src/utils/dates.ts`：只接受 YYYY-MM-DD 的真实日期；不带引号的纯日期解析成 UTC 零点的日期对象，转回 YYYY-MM-DD 后走同样的校验，日期写法解析出来就是 UTC 零点，所以取到的一天就是写的那一天，和构建机器的时区无关；带时刻的写法（解析出来不是 UTC 零点）和不存在的日期报错。

## 主人接下来要做的事

1. 合并 PR 后启用 GitHub Pages（Source 选 GitHub Actions）：`gh api -X POST repos/AimerAndme/my-website/pages -f build_type=workflow`，或到 Settings → Pages 页面手动设置。
2. 改主题清单 `src/data/topics.json` 和站点信息 `src/data/site.json`（5 个主题是占位）。
3. 按仓库 README 安装发布 skill、准备细粒度令牌。
4. 合并后、第一篇真实文章发布前，线上是空状态（示例文章全是草稿），这是预期行为。
