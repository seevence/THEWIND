/**
 * 跨端一致的文本比较。
 *
 * `localeCompare` 的默认语言环境取自运行时：容器里的 Node 是 en-US（中文按码点排），
 * 浏览器是 zh-CN（中文按拼音排）。同一份城市候选在两端会排出不同顺序，SSR 的 HTML 与
 * hydration 后的文本因此对不上——React 报 #418，实测 `/career-insights/jobs` 每次加载必现
 * （SSR 是「杭州, 重庆」，浏览器渲染成「重庆, 杭州」）。
 *
 * 把排序规则固定到中文，服务端与浏览器得到同一个顺序；`sensitivity: variant` 保持大小写/变音符
 * 有区分，不改变原有排序语义。
 */
const collator = new Intl.Collator("zh-Hans-CN", { sensitivity: "variant" });

export function compareText(left: string, right: string): number {
  return collator.compare(left, right);
}
