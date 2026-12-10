# Design: my-website

The locked system. Every Hallmark run reads this first and pages share it. Change it on purpose; the file is the rule.

## System
- Genre: editorial
- Shape of the first page: Long Document（首页即目录：最新文章 + 年份分组的档案列表）
- Theme: custom (vibe: "安静、留白、只为阅读的私人刊物")
- Axes: 暖纸白 paper / 系统无衬线正文 / 一个安静的绿作强调 · posture: restrained

## Tokens
`src/styles/tokens.css` is the source of truth. 颜色和字体只在 `:root` 定义一次，其他文件只用变量。The roles:

```css
:root {
  --color-paper: #FBFAF7;      --color-paper-2: #F2F0E9;   /* 代码块、表头、悬停 */
  --color-ink: #1F1E1B;        --color-muted: #6B665C;     /* 次要文字、元信息 */
  --color-rule: #E4E0D5;       --color-accent: #2F5D50;    /* 链接、当前导航项、标题短线 */
  --color-accent-ink: #FBFAF7; --color-focus: #2F5D50;     /* 焦点环 */
  --font-body: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB",
               "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif;
  --font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; /* 仅代码和日期数字 */
}
```

字号：正文 17px / 行高 1.9（手机 16px / 1.8）；h1 30px（手机 26px）、h2 22px、h3 19px；首页最新文章标题 21px；列表标题 17px/400；元信息 13px。字重只用 400 和 600。间距走 `--space-1…8`（4px 基）。版心：正文 36em，首页/列表 40rem，左右留白桌面 24px、手机 20px。

## 标志性细节（缺了就像默认主题）
- 标题元信息下 24×2px 的强调色短线（`.mark-rule`）。
- 年份标题后拖一条细线占满这一行（`.year-head::after`）。
- 日期列固定宽度（`--date-col: 4.5em`）+ 等宽数字，多年标题左边缘对齐。
- 主题是纯文本“#主题”、次要色，不做胶囊；元信息不连成一串。

## 中文排版
正文左对齐不两端对齐；`line-break: strict`；长网址和行内代码 `overflow-wrap: anywhere`；标题字距 0；全角标点，中英文之间不加空格。没有卡片、阴影、渐变、圆角容器（行内代码 3px 除外）；没有动画。

## Controls
- 全站只有文字链接一种控件：默认强调色，悬停转墨色，`:active` 墨色，`:focus-visible` 2px 强调色焦点环（瞬间出现）。
- 键盘用户有“跳到正文”跳链，聚焦时滑入。

## Motion
- Character: still。零动画，零客户端 JavaScript（构建产物 JS 为 0 字节），不依赖 `prefers-reduced-motion` 因为没有任何会动的东西。

## Exports
`src/styles/tokens.css` in this project. Hallmark waivers are recorded in that file's stamp（78、59、79、49b、77：阅读站的 house style，非营销页的节律）。
