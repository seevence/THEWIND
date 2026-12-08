// 2026-12 新增的 30 个政府政策源：全部在线校验过列表页、详情正文与发布时间，
// 只用公开静态 HTML，不绕过登录/验证码/签名。模板差异全部收敛到 policy-generic.ts 的 spec。
import type { GenericPolicySpec } from "./policy-generic.ts";

function indexedPage(base: string, suffix: string, page: number): string {
  if (page <= 1) return base;
  return new URL(`index_${page - 1}${suffix}`, base).toString();
}

export const GENERIC_POLICY_SPECS: readonly GenericPolicySpec[] = [
  {
    sourceKey: "mof-policy",
    label: "财政部政策发布",
    issuer: "财政部",
    listUrl: "https://www.mof.gov.cn/zhengwuxinxi/zhengcefabu/",
    itemSelector: "ul.xwfb_listbox > li",
    bodySelector: "div.TRS_Editor",
    notes:
      "2026-12-07 实测：财政部政策发布栏目公开静态 HTML，列表 ul.xwfb_listbox > li 含标题与发布日期，详情正文 div.TRS_Editor，发布时间取列表日期；无 Cookie/Token/签名/验证码。",
  },
  {
    sourceKey: "gd-hrss-policy",
    label: "广东省人力资源和社会保障厅规范性文件",
    issuer: "广东省人力资源和社会保障厅",
    listUrl: "https://hrss.gd.gov.cn/zwgk/xxgkml/bmwj/gfxwj/index.html",
    itemSelector: "ul.list > li",
    bodySelector: ".article",
    notes:
      "2026-12-07 实测：广东省人社厅规范性文件栏目，列表 ul.list > li 含发布日期，详情 .article；meta PubDate 可解析；公开静态 HTML，无签名/验证码。",
  },
  {
    sourceKey: "sd-hrss-policy",
    label: "山东省人力资源和社会保障厅最新文件",
    issuer: "山东省人力资源和社会保障厅",
    listUrl: "https://hrss.shandong.gov.cn/channels/ch00342/",
    itemSelector: "ul.news-list > li",
    bodySelector: "div.show",
    notes:
      "2026-12-07 实测：山东省人社厅最新文件，列表 ul.news-list > li，详情正文 div.show；公开静态 HTML。列表单页约 9 条，未发现可用的 index_N 分页。",
  },
  {
    sourceKey: "bj-hrss-policy",
    label: "北京市人力资源和社会保障局政策文件",
    issuer: "北京市人力资源和社会保障局",
    listUrl: "https://rsj.beijing.gov.cn/xxgk/2024zcwj/",
    itemSelector: "ul.list > li",
    bodySelector: "#mainTextZoom",
    pageUrl: (page) => indexedPage("https://rsj.beijing.gov.cn/xxgk/2024zcwj/", ".html", page),
    notes:
      "2026-12-07 实测：北京市人社局政策文件，列表 ul.list > li 含发布日期；详情正文 #mainTextZoom（页面另含 #mainText 元信息块，正文取前者）；index_1.html 起可翻页。",
  },
  {
    sourceKey: "wh-hrss-policy",
    label: "武汉市人力资源和社会保障局政策法规",
    issuer: "武汉市人力资源和社会保障局",
    listUrl: "https://rsj.wuhan.gov.cn/zwgk_17/zc/qtzdgkwj/zcfg/",
    itemSelector: "div.tab_content#tabContent li",
    bodySelector: "div.contentMain",
    notes:
      "2026-12-07 实测：武汉市人社局政策法规，列表 div.tab_content#tabContent li，详情正文 div.contentMain；详情页发布时间优先于列表日期。",
  },
  {
    sourceKey: "xa-hrss-policy",
    label: "西安市人力资源和社会保障局政策文件",
    issuer: "西安市人力资源和社会保障局",
    listUrl: "https://xahrss.xa.gov.cn/xxgk/zcwj/1.html",
    itemSelector: "div.u-1.u-md-4-5 li",
    bodySelector: "#article",
    notes:
      "2026-12-07 实测：西安市人社局政策文件，列表 div.u-1.u-md-4-5 li，详情正文 #article；公开静态 HTML。",
  },
  {
    sourceKey: "zj-hrss-policy",
    label: "浙江省人力资源和社会保障厅政策法规",
    issuer: "浙江省人力资源和社会保障厅",
    listUrl: "https://rlsbt.zj.gov.cn/col/col1389535/index.html",
    itemSelector: "ul.tablist li",
    bodySelector: "div.flfg",
    notes:
      "2026-12-07 实测：浙江省人社厅政策法规栏目，列表 ul.tablist li 含发布日期，详情正文 div.flfg；公开静态 HTML。",
  },
  {
    sourceKey: "sc-hrss-policy",
    label: "四川省人力资源和社会保障厅政策法规",
    issuer: "四川省人力资源和社会保障厅",
    listUrl: "https://rst.sc.gov.cn/rst/zcfagui/zcfagui2023.shtml",
    itemSelector: "div.zfxxgk_container dd",
    bodySelector: "div.mainBody",
    sameHostOnly: true,
    notes:
      "2026-12-07 实测：四川省人社厅政策法规栏目，列表 div.zfxxgk_container dd（混排国家法律法规与地方政策），详情正文 div.mainBody；只保留本域条目，跳过外链法律库。",
  },
  {
    sourceKey: "js-jyt-policy",
    label: "江苏省教育厅政策文件",
    issuer: "江苏省教育厅",
    listUrl: "https://jyt.jiangsu.gov.cn/col/col77615/index.html",
    itemSelector: "div.main-content-right.fdzdgknr-content li",
    bodySelector: "#zoom",
    notes:
      "2026-12-07 实测：江苏省教育厅政策文件，列表首屏 30 条且含发布日期，详情正文 #zoom；公开静态 HTML。",
  },
  {
    sourceKey: "fj-hrss-policy",
    label: "福建省人力资源和社会保障厅最新文件",
    issuer: "福建省人力资源和社会保障厅",
    listUrl: "https://rst.fujian.gov.cn/zw/zxwj/",
    itemSelector: "div.w_1300_2021 li",
    bodySelector: "div.content",
    notes:
      "2026-12-07 实测：福建省人社厅最新文件，列表 div.w_1300_2021 li 含发布日期，详情正文 div.content；公开静态 HTML。",
  },
  {
    sourceKey: "sx-hrss-policy",
    label: "山西省人力资源和社会保障厅部门文件",
    issuer: "山西省人力资源和社会保障厅",
    listUrl: "https://rst.shanxi.gov.cn/zwyw/zcfg/bmwj/",
    itemSelector: "ul.second_right_ul > li",
    bodySelector: ".TRS_UEDITOR",
    notes:
      "2026-12-07 实测：山西省人社厅部门文件，列表 ul.second_right_ul > li 含发布日期，详情正文 .TRS_UEDITOR；公开静态 HTML。",
  },
  {
    sourceKey: "hi-hrss-policy",
    label: "海南省人力资源和社会保障厅政策文件",
    issuer: "海南省人力资源和社会保障厅",
    listUrl: "https://hrss.hainan.gov.cn/hrss/0500/zcwj.shtml",
    itemSelector: "ul.nzclis > li",
    bodySelector: "div.hcontent",
    notes:
      "2026-12-07 实测：海南省人社厅政策文件，列表 ul.nzclis > li 含发布日期，详情正文 div.hcontent；公开静态 HTML。",
  },
  {
    sourceKey: "cq-hrss-policy",
    label: "重庆市人力资源和社会保障局行政规范性文件",
    issuer: "重庆市人力资源和社会保障局",
    listUrl: "https://rlsbj.cq.gov.cn/zwgk_182/zfxxgkml/zcwj_145360/jfxzgfxwj/",
    itemSelector: "div.zcwjk-main tr",
    bodySelector: ".TRS_UEDITOR",
    pageUrl: (page) =>
      indexedPage(
        "https://rlsbj.cq.gov.cn/zwgk_182/zfxxgkml/zcwj_145360/jfxzgfxwj/",
        ".html",
        page,
      ),
    notes:
      "2026-12-07 实测：重庆市人社局行政规范性文件，列表 table 内 div.zcwjk-main tr 含发布日期，详情正文 .TRS_UEDITOR；index_1.html 起可翻页。",
  },
  {
    sourceKey: "tj-hrss-policy",
    label: "天津市人力资源和社会保障局最新文件",
    issuer: "天津市人力资源和社会保障局",
    listUrl: "https://hrss.tj.gov.cn/zhengwugongkai/zhengcezhinan/zxwjnew/",
    itemSelector: "div.fmultimedia-y.fl li",
    bodySelector: ".article_content",
    notes:
      "2026-12-07 实测：天津市人社局最新文件，列表 div.fmultimedia-y.fl li 含发布日期，详情正文 .article_content；公开静态 HTML。",
  },
  {
    sourceKey: "gy-hrss-policy",
    label: "贵阳市人力资源和社会保障局部门文件",
    issuer: "贵阳市人力资源和社会保障局",
    listUrl: "https://rsj.guiyang.gov.cn/zfxxgk/fdzdgklm/zfxxgkfggw/fggwbmwj/",
    itemSelector: "div.zwxxgk_bd li",
    bodySelector: ".TRS_UEDITOR",
    notes:
      "2026-12-07 实测：贵阳市人社局部门文件，列表 div.zwxxgk_bd li 含发布日期，详情正文 .TRS_UEDITOR；公开静态 HTML。",
  },
  {
    sourceKey: "ln-jyt-policy",
    label: "辽宁省教育厅教育厅文件",
    issuer: "辽宁省教育厅",
    listUrl: "https://jyt.ln.gov.cn/jyt/gk/jywj/jytwj/index.shtml",
    itemSelector: "div.sconed li",
    bodySelector: "#content",
    linkPattern: /\/\d{10,}\/index\.shtml$/,
    notes:
      "2026-12-07 实测：辽宁省教育厅教育厅文件，列表 div.sconed li 含发布日期；栏目混排子栏目导航，只保留 /<数字时间戳>/index.shtml 的正文页；详情正文 #content。",
  },
  {
    sourceKey: "fj-jyt-policy",
    label: "福建省教育厅重要文件",
    issuer: "福建省教育厅",
    listUrl: "https://jyt.fujian.gov.cn/xxgk/zywj/",
    itemSelector: "div.warp li",
    bodySelector: "div.content",
    pageUrl: (page) => indexedPage("https://jyt.fujian.gov.cn/xxgk/zywj/", ".html", page),
    notes:
      "2026-12-07 实测：福建省教育厅重要文件，列表 div.warp li 含发布日期，详情正文 div.content；index_1.html 起可翻页。",
  },
  {
    sourceKey: "ha-jyt-policy",
    label: "河南省教育厅文件通知",
    issuer: "河南省教育厅",
    listUrl: "https://jyt.henan.gov.cn/xxgk/wjtz/",
    itemSelector: "div.main li",
    bodySelector: ".article",
    pageUrl: (page) => indexedPage("https://jyt.henan.gov.cn/xxgk/wjtz/", ".html", page),
    notes:
      "2026-12-07 实测：河南省教育厅文件通知，列表 div.main li 含发布日期，详情正文 .article；index_1.html 起可翻页。",
  },
  {
    sourceKey: "hb-jyt-policy",
    label: "湖北省教育厅规范性文件",
    issuer: "湖北省教育厅",
    listUrl: "https://jyt.hubei.gov.cn/zfxxgk/zc_GK2020/gfxwj_GK2020/",
    itemSelector: "ul.info-list > li",
    bodySelector: "div.content",
    notes:
      "2026-12-07 实测：湖北省教育厅规范性文件，列表 ul.info-list > li 含发布日期，详情正文 div.content；公开静态 HTML。",
  },
  {
    sourceKey: "sc-jyt-policy",
    label: "四川省教育厅行政规范性文件",
    issuer: "四川省教育厅",
    listUrl: "https://edu.sc.gov.cn/scedu/xzgfxwj/gfxwj_list.shtml",
    itemSelector: "div.zfxxgk_right#zfxxgk_gknr li",
    bodySelector: ".detail",
    notes:
      "2026-12-07 实测：四川省教育厅行政规范性文件，列表 div.zfxxgk_right#zfxxgk_gknr li 含发布日期，详情正文 .detail；公开静态 HTML。",
  },
  {
    sourceKey: "sn-jyt-policy",
    label: "陕西省教育厅行政规范性文件",
    issuer: "陕西省教育厅",
    listUrl: "https://jyt.shaanxi.gov.cn/gk/zc/gfxwj/",
    itemSelector: "ul.cm-news-list > li",
    bodySelector: ".TRS_UEDITOR",
    pageUrl: (page) => indexedPage("https://jyt.shaanxi.gov.cn/gk/zc/gfxwj/", ".html", page),
    notes:
      "2026-12-07 实测：陕西省教育厅行政规范性文件，列表 ul.cm-news-list > li 含发布日期，详情正文 .TRS_UEDITOR；index_1.html 起可翻页。",
  },
  {
    sourceKey: "hi-jyt-policy",
    label: "海南省教育厅政策文件",
    issuer: "海南省教育厅",
    listUrl: "https://edu.hainan.gov.cn/edu/0500/tylist.shtml?ddtab=true",
    itemSelector: "ul.flfg_038-01 li",
    bodySelector: "div.zx-xxxqy-nr",
    notes:
      "2026-12-07 实测：海南省教育厅政策文件，列表 ul.flfg_038-01 li 含发布日期，详情正文 div.zx-xxxqy-nr；公开静态 HTML。",
  },
  {
    sourceKey: "nc-hrss-policy",
    label: "南昌市人力资源和社会保障局政策法规",
    issuer: "南昌市人力资源和社会保障局",
    listUrl: "https://rsj.nc.gov.cn/ncsrsj/zcfg/nav_list.shtml",
    itemSelector: "ul.item.lh > li",
    bodySelector: ".article-content",
    notes:
      "2026-12-07 实测：南昌市人社局政策法规，列表 ul.item.lh > li 含发布日期，详情正文 .article-content；公开静态 HTML。",
  },
  {
    sourceKey: "yc-hrss-policy",
    label: "银川市人力资源和社会保障局部门文件",
    issuer: "银川市人力资源和社会保障局",
    listUrl: "https://rsj.yinchuan.gov.cn/xxgk/zdgk/bmwj/",
    itemSelector: "div.zwxxgk_bd li",
    bodySelector: "div.xxgk-xl-text",
    notes:
      "2026-12-07 实测：银川市人社局部门文件，列表 div.zwxxgk_bd li 含发布日期，详情页在 www.yinchuan.gov.cn、正文 div.xxgk-xl-text；公开静态 HTML。",
  },
  {
    sourceKey: "sasac-policy",
    label: "国务院国资委政策",
    issuer: "国务院国有资产监督管理委员会",
    listUrl: "http://www.sasac.gov.cn/n2588035/n2588320/index.html",
    itemSelector: "div.fl li",
    bodySelector: "div.zsy_comain",
    notes:
      "2026-12-07 实测：国务院国资委政策栏目，列表 div.fl li 无列表日期，改用详情页发布时间；正文 div.zsy_comain；公开静态 HTML。",
  },
  {
    sourceKey: "ty-hrss-policy",
    label: "太原市人力资源和社会保障局政策法规",
    issuer: "太原市人力资源和社会保障局",
    listUrl: "https://rsj.taiyuan.gov.cn/fgwj.html",
    itemSelector: "ul.pd20.clearfix > li",
    bodySelector: "div.content",
    sameHostOnly: true,
    notes:
      "2026-12-07 实测：太原市人社局政策法规，列表 ul.pd20.clearfix > li 含发布日期；栏目会混排山西省级文件，只保留本域条目；详情正文 div.content。",
  },
  {
    sourceKey: "xj-hrss-policy",
    label: "新疆维吾尔自治区人力资源和社会保障厅政策文件",
    issuer: "新疆维吾尔自治区人力资源和社会保障厅",
    listUrl: "https://rst.xinjiang.gov.cn/xjrst/zcwj/zfxxgk_gknrz.shtml",
    itemSelector: "div.zfxxgk_container dd",
    bodySelector: "div.gknbxq_detail",
    notes:
      "2026-12-07 实测：新疆人社厅政策文件，列表 div.zfxxgk_container dd 含发布日期，详情正文 div.gknbxq_detail；公开静态 HTML。",
  },
  {
    sourceKey: "gz-hrss-policy",
    label: "贵州省人力资源和社会保障厅政策文件",
    issuer: "贵州省人力资源和社会保障厅",
    listUrl: "https://rst.guizhou.gov.cn/zwgk/jdhy/zcwj/",
    itemSelector: "div.main li",
    bodySelector: "div.Article_zw",
    pageUrl: (page) => indexedPage("https://rst.guizhou.gov.cn/zwgk/jdhy/zcwj/", ".html", page),
    notes:
      "2026-12-07 实测：贵州省人社厅政策文件，列表 div.main li 含发布日期（列表项内嵌 script，采集前剔除），详情正文 div.Article_zw；index_1.html 起可翻页。",
  },
  {
    sourceKey: "yt-hrss-policy",
    label: "烟台市人力资源和社会保障局政策文件",
    issuer: "烟台市人力资源和社会保障局",
    listUrl: "https://rshj.yantai.gov.cn/col/col23255/index.html",
    itemSelector: "ul.common-news-lists > li",
    bodySelector: "div.content-box",
    pageUrl: (page) => indexedPage("https://rshj.yantai.gov.cn/col/col23255/", ".html", page),
    notes:
      "2026-12-07 实测：烟台市人社局政策文件，列表 ul.common-news-lists > li 首屏 30 条含发布日期，详情正文 div.content-box；公开静态 HTML。",
  },
  {
    sourceKey: "qz-hrss-policy",
    label: "泉州市人力资源和社会保障局政策法规",
    issuer: "泉州市人力资源和社会保障局",
    listUrl: "https://rsj.quanzhou.gov.cn/zwgk/zcfg/",
    itemSelector: "div.warp li",
    bodySelector: "div.word_con",
    pageUrl: (page) => indexedPage("https://rsj.quanzhou.gov.cn/zwgk/zcfg/", ".htm", page),
    notes:
      "2026-12-07 实测：泉州市人社局政策法规，列表 div.warp li 含发布日期，详情正文 div.word_con；index_1.htm 起可翻页。",
  },
  {
    sourceKey: "ndrc-ghs-policy",
    label: "国家发展改革委规划司重要工作",
    issuer: "国家发展和改革委员会",
    listUrl: "https://www.ndrc.gov.cn/fzggw/jgsj/ghs/sjdt/",
    itemSelector: "ul.u-list li",
    bodySelector: "div.article",
    notes:
      "2026-12-07 实测：发改委规划司「重要工作」栏目，列表 ul.u-list li 含发布日期（含国家“十五五”规划公众建言等），详情正文 div.article；公开静态 HTML，用于补充规划类政策线索。",
  },
  {
    sourceKey: "ndrc-national-plan-policy",
    label: "国家发展改革委国家级专项规划",
    issuer: "国家发展和改革委员会",
    listUrl: "https://www.ndrc.gov.cn/fggz/fzzlgh/",
    itemSelector: "ul.u-list li",
    bodySelector: "div.article_con",
    linkPattern: /\/gjjzxgh\/\d{6}\/t\d{8}_\d+\.html$/,
    notes:
      "2026-12-07 实测：发改委「发展战略和规划」国家级专项规划栏目，列表 ul.u-list li 首屏 25 条含发布日期，其中 13 条为规划全文（覆盖实施就业优先战略、教育发展、国民健康、中医药振兴发展等“十五五”规划），12 条为「一图读懂」图解；按 /gjjzxgh/ 路径只保留规划全文，详情正文 div.article_con（与 div.TRS_Editor 同源）；公开静态 HTML，无 Cookie/Token/签名/验证码。",
  },
  {
    sourceKey: "gd-gov-plan-policy",
    label: "广东省人民政府文件（粤府）",
    issuer: "广东省人民政府",
    listUrl: "https://www.gd.gov.cn/zwgk/wjk/qbwj/yf/index.html",
    itemSelector: "div.viewList li",
    bodySelector: "div.con",
    notes:
      "2026-12-07 实测：广东省政府「粤府」文件库首屏 20 条含发布日期，覆盖《广东省卫生健康事业发展“十五五”规划》等规划文件；详情正文 div.con；公开静态 HTML。",
  },
  {
    sourceKey: "bj-gov-plan-policy",
    label: "北京市人民政府文件",
    issuer: "北京市人民政府",
    listUrl: "https://www.beijing.gov.cn/zhengce/zfwj/",
    itemSelector: "ul.default_news li",
    bodySelector: "div.leftbox.clearfix",
    notes:
      "2026-12-07 实测：北京市政府文件栏目列表 ul.default_news li 含发布日期，覆盖《北京市“十五五”时期城市更新规划》等；详情正文 div.leftbox.clearfix；公开静态 HTML。",
  },
];
