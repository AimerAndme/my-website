// 站点这一侧 date、updated 字段的单元测试（skill 那一侧的在 skills/publish-post/tests/）。
// 直接导入 src/utils/dates.ts（Node 24 自带类型擦除），要用到 node_modules 里的 astro/zod，
// 所以不进 npm test（那是零依赖的），单独跑：npm run test:site
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'astro/zod';
import { dateField, calendarDateProblem } from '../src/utils/dates.ts';
import { dateErrors, calendarDateProblem as skillCalendarDateProblem } from '../skills/publish-post/lib/validate.js';

// 站点这一侧对值的判定：通过时给出转成字符串的日期，不通过时给出全部报错
function siteSays(name, value) {
  const r = dateField(name).safeParse(value);
  return r.success ? { ok: true, data: r.data } : { ok: false, messages: r.error.issues.map((i) => i.message) };
}
// skill 的 validate 对同一个值的判定（当作源文件里带双引号）
function skillSays(name, value) {
  return dateErrors({ [name]: value }, { [name]: { line: 3, quoted: true } }).map((e) => e.message);
}
const midnight = (y, m, d) => new Date(Date.UTC(y, m - 1, d));

test('站点：带引号的 YYYY-MM-DD 字符串原样通过', () => {
  assert.deepEqual(siteSays('date', '2026-12-10'), { ok: true, data: '2026-12-10' });
  assert.deepEqual(siteSays('date', '2024-02-29'), { ok: true, data: '2024-02-29' });
});

test('站点：不带引号的纯日期解析成 UTC 零点的 Date，转回 YYYY-MM-DD', () => {
  // date: 2026-12-10 这种写法手写时漏了引号，不应该让整站构建失败
  assert.deepEqual(siteSays('date', midnight(2026, 12, 10)), { ok: true, data: '2026-12-10' });
  // 换算后正好是 UTC 零点的带时区写法（2026-12-10T08:00:00+08:00）转成同一天
  assert.deepEqual(siteSays('date', new Date('2026-12-10T08:00:00+08:00')), { ok: true, data: '2026-12-10' });
  assert.deepEqual(siteSays('updated', midnight(2024, 2, 29)), { ok: true, data: '2024-02-29' });
});

test('站点：带时刻的写法被拒绝，提示不要带时刻', () => {
  // 2026-12-10T00:30:00+08:00 是 UTC 的 2026-12-09 16:30。以前会被悄悄显示成 2026-12-09，和写的差了一天。
  for (const v of [
    new Date('2026-12-10T00:30:00+08:00'),
    new Date('2026-12-10T23:30:00Z'),
    new Date('2026-12-09T16:30:00.000Z'),
    new Date(midnight(2026, 12, 10).getTime() + 1),
  ]) {
    assert.deepEqual(siteSays('date', v), { ok: false, messages: ['date 只能写 YYYY-MM-DD，不要带时刻'] }, v.toISOString());
  }
  assert.deepEqual(
    siteSays('updated', new Date('2026-12-10T23:30:00Z')),
    { ok: false, messages: ['updated 只能写 YYYY-MM-DD，不要带时刻'] },
  );
});

test('站点：格式不对、类型不对的值被拒绝', () => {
  // 带引号的字符串照旧按 YYYY-MM-DD 校验，带时刻的写法过不了
  for (const v of ['2026-12-10T00:30:00+08:00', '2026-1-5', '2026-12', '2026/12/10', '', 20261210, null, true, {}]) {
    assert.deepEqual(
      siteSays('date', v),
      { ok: false, messages: ['date 必须是 YYYY-MM-DD 格式的字符串（加引号）'] },
      String(v),
    );
  }
  assert.deepEqual(siteSays('updated', 20261210), { ok: false, messages: ['updated 必须是 YYYY-MM-DD 格式的字符串（加引号）'] });
});

test('站点：不是真实存在的日期被拒绝，报错说明原因', () => {
  const cases = [
    ['2026-13-40', '2026-13-40 的月份不在 1 到 12 之间'],
    ['2026-00-10', '2026-00-10 的月份不在 1 到 12 之间'],
    ['2026-02-30', '2026 年 2 月只有 28 天'],
    ['2026-04-31', '2026 年 4 月只有 30 天'],
    ['2026-11-31', '2026 年 11 月只有 30 天'],
    ['2026-05-00', '2026 年 5 月只有 31 天'],
  ];
  for (const [value, reason] of cases) {
    assert.equal(calendarDateProblem(value), reason, value);
    assert.deepEqual(siteSays('date', value), { ok: false, messages: [`date 必须是真实存在的日期：${reason}`] }, value);
    assert.deepEqual(siteSays('updated', value), { ok: false, messages: [`updated 必须是真实存在的日期：${reason}`] }, value);
  }
  for (const ok of ['2026-02-28', '2026-04-30', '2026-12-31', '2026-01-01']) assert.equal(calendarDateProblem(ok), null, ok);
});

test('站点：闰年按规则算', () => {
  // 能被 4 整除且不能被 100 整除，或者能被 400 整除
  for (const leap of ['2024-02-29', '1996-02-29', '2000-02-29', '2400-02-29']) {
    assert.equal(calendarDateProblem(leap), null, leap);
    assert.deepEqual(siteSays('date', leap), { ok: true, data: leap });
  }
  for (const notLeap of ['2023-02-29', '1900-02-29', '2100-02-29', '2026-02-29']) {
    const year = notLeap.slice(0, 4);
    assert.equal(calendarDateProblem(notLeap), `${year} 年 2 月只有 28 天`, notLeap);
    assert.deepEqual(
      siteSays('date', notLeap),
      { ok: false, messages: [`date 必须是真实存在的日期：${year} 年 2 月只有 28 天`] },
      notLeap,
    );
  }
  assert.equal(calendarDateProblem('2000-02-30'), '2000 年 2 月只有 29 天');
});

test('站点：组进文章 schema 之后的报错位置和条数', () => {
  // 和 src/content.config.ts 里一样的拼法（那里用的是 astro:content 导出的 z，和 astro/zod 是同一份）
  const schema = z
    .object({ title: z.string(), date: dateField('date'), updated: dateField('updated').optional() })
    .strict()
    .superRefine((val, ctx) => {
      if (val.updated && val.updated < val.date) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'updated 必须不早于 date', path: ['updated'] });
      }
    });
  const issues = (input) => {
    const r = schema.safeParse(input);
    return r.success ? [] : r.error.issues.map((i) => [i.path.join('.'), i.message]);
  };
  // updated 可以不写；不带引号的纯日期（Date）也能过
  assert.deepEqual(issues({ title: 't', date: '2026-12-10' }), []);
  assert.deepEqual(issues({ title: 't', date: midnight(2026, 12, 10), updated: midnight(2026, 12, 11) }), []);
  // 日期不合法时只报日期本身这一条，不会再多报一条先后关系
  assert.deepEqual(issues({ title: 't', date: '2026-13-40', updated: '2026-02-30' }), [
    ['date', 'date 必须是真实存在的日期：2026-13-40 的月份不在 1 到 12 之间'],
    ['updated', 'updated 必须是真实存在的日期：2026 年 2 月只有 28 天'],
  ]);
  assert.deepEqual(issues({ title: 't', date: new Date('2026-12-10T00:30:00+08:00') }), [
    ['date', 'date 只能写 YYYY-MM-DD，不要带时刻'],
  ]);
  // 两个日期都合法时，先后关系的检查照常生效
  assert.deepEqual(issues({ title: 't', date: '2026-12-10', updated: '2026-12-09' }), [['updated', 'updated 必须不早于 date']]);
  // 转换之后 data 里的值是字符串
  assert.deepEqual(schema.parse({ title: 't', date: midnight(2026, 12, 10) }), { title: 't', date: '2026-12-10' });
});

test('站点和 skill：对同一个日期的判定和报错措辞一致', () => {
  const values = [
    '2026-12-10', '2024-02-29', '2000-02-29', '2026-13-40', '2026-02-30', '2026-04-31',
    '2023-02-29', '1900-02-29', '2100-02-29', '2026-11-31',
  ];
  for (const name of ['date', 'updated']) {
    for (const v of values) {
      const site = siteSays(name, v);
      const skill = skillSays(name, v);
      assert.equal(site.ok, skill.length === 0, `${name}: ${v}`);
      if (!site.ok) assert.deepEqual(site.messages, skill, `${name}: ${v}`);
    }
  }
  for (const v of values) assert.equal(calendarDateProblem(v), skillCalendarDateProblem(v), v);
});
