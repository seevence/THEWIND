// 固定全文页政策源：国家五年规划纲要、中共中央建议等权威文件没有稳定的列表页，
// 按登记 URL 直接抓全文。与配置驱动列表源分开，避免把单篇文件硬塞进列表模板。
// 纪律：只读公开静态 HTML，不绕过登录/验证码/签名。
export interface FixedPolicyDocument {
  /** 官方标题；已与门户页面 <title> / 正文标题核对。 */
  readonly title: string;
  readonly url: string;
  readonly issuer: string;
  /** 详情页没有可解析日期时的兜底发布日期（已在线核对）。 */
  readonly publishedAt: string;
  readonly bodySelector: string;
}

export interface FixedPolicySourceSpec {
  readonly sourceKey: string;
  readonly label: string;
  readonly documents: readonly FixedPolicyDocument[];
  readonly notes: string;
}

export const FIXED_POLICY_SPECS: readonly FixedPolicySourceSpec[] = [
  {
    sourceKey: "national-fiveyear-plan-policy",
    label: "国家“十五五”规划纲要与中共中央建议",
    documents: [
      {
        title: "中华人民共和国国民经济和社会发展第十五个五年规划纲要",
        url: "https://www.gov.cn/yaowen/liebiao/202603/content_7062633.htm",
        issuer: "全国人民代表大会",
        publishedAt: "2026-03-13",
        bodySelector: "#UCAP-CONTENT",
      },
      {
        title: "中共中央关于制定国民经济和社会发展第十五个五年规划的建议",
        url: "https://www.gov.cn/gongbao/2025/issue_12386/202511/content_7047415.html",
        issuer: "中共中央",
        publishedAt: "2025-11-10",
        bodySelector: "#UCAP-CONTENT",
      },
      {
        title: "关于《中共中央关于制定国民经济和社会发展第十五个五年规划的建议》的说明",
        url: "https://www.gov.cn/gongbao/2025/issue_12386/202511/content_7047414.html",
        issuer: "习近平",
        publishedAt: "2025-11-10",
        bodySelector: "#UCAP-CONTENT",
      },
    ],
    notes:
      "2026-12-07 实测：中国政府网受权发布的《中华人民共和国国民经济和社会发展第十五个五年规划纲要》全文页（https://www.gov.cn/yaowen/liebiao/202603/content_7062633.htm，正文 #UCAP-CONTENT，meta firstpublishedtime 2026-03-13）、国务院公报 2025 年第 31 号刊载的《中共中央关于制定国民经济和社会发展第十五个五年规划的建议》（https://www.gov.cn/gongbao/2025/issue_12386/202511/content_7047415.html）及习近平《关于〈建议〉的说明》（https://www.gov.cn/gongbao/2025/issue_12386/202511/content_7047414.html），后两篇正文同为 #UCAP-CONTENT、meta firstpublishedtime 2025-11-10。三篇均为固定全文页、无列表分页；公开静态 HTML，无 Cookie/Token/签名/验证码。",
  },
];
