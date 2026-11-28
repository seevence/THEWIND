import { THEME_KEYWORDS } from "./dictionaries.ts";

/**
 * 政策主题识别：标题是强证据，正文是弱证据。
 *
 * 只按标题判会漏掉《XX条例》这类“标题是法规名、主旨写在正文”的政策；只按正文包含匹配，
 * 又会把“顺带提一句”算成主题。因此正文命中必须达到最低证据量：
 * 同一主题命中 ≥2 个不同关键词，或同一关键词出现 ≥3 次，才计入主题。
 * 标题命中不受此限制，标题本身就是官方对主旨的概括。
 *
 * 规则完全确定性，采集适配器与导入接口共用本函数，避免多套口径。
 */
export const POLICY_THEME_BODY_MIN_DISTINCT_KEYWORDS = 2;
export const POLICY_THEME_BODY_MIN_OCCURRENCES = 3;

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(needle, index)) !== -1) {
    count += 1;
    index += needle.length;
  }
  return count;
}

/**
 * @param maxThemes 采集适配器按既有契约最多保留 3 个主题；导入接口默认不截断。
 */
export function detectPolicyThemes(
  title: string,
  body: string,
  maxThemes: number = Number.POSITIVE_INFINITY,
): string[] {
  const titleText = title.toLowerCase();
  const bodyText = body.toLowerCase();
  const themes: string[] = [];
  for (const [themeId, keywords] of Object.entries(THEME_KEYWORDS)) {
    if (themes.length >= maxThemes) break;
    const normalized = keywords
      .map((keyword) => keyword.toLowerCase())
      .filter((keyword) => keyword.length > 0);
    if (normalized.some((keyword) => titleText.includes(keyword))) {
      themes.push(themeId);
      continue;
    }
    let distinct = 0;
    let total = 0;
    for (const keyword of normalized) {
      const hits = countOccurrences(bodyText, keyword);
      if (hits > 0) {
        distinct += 1;
        total += hits;
      }
    }
    if (
      distinct >= POLICY_THEME_BODY_MIN_DISTINCT_KEYWORDS ||
      total >= POLICY_THEME_BODY_MIN_OCCURRENCES
    ) {
      themes.push(themeId);
    }
  }
  return themes;
}
