import type { EmploymentType, RawCollectedJobV1 } from "../../contracts/index.ts";
import type {
  CareerCollectOptions,
  CareerCollectResult,
  CareerSourceAdapter,
  CareerSourceDefinition,
} from "../index.ts";
import {
  AccessBlockedError,
  ConfigError,
  EmptyResultError,
  ParseFailedError,
  RequestTimeoutError,
  SchemaChangedError,
} from "../fetch/errors.ts";
import { createPageRequest } from "../fetch/transport.ts";
import type { FetchTransport, PageRequest } from "../fetch/transport.ts";

/**
 * 飞书招聘（Feishu Hire / ATS-X）公开门户适配器。
 *
 * 站点为 SPA，职位列表走公开 JSON：
 * `POST https://<tenant>.jobs.feishu.cn/api/v1/search/job/posts`
 * 需要使用匿名 CSRF 令牌：先 `POST /api/v1/csrf/token` 取得 `data.token` 与
 * `Set-Cookie: atsx-csrf-token=<encoded>`，后续请求同时带 Cookie 与 `x-csrf-token` 头。
 * 无需登录、无验证码、无签名逆向。
 *
 * 列表分页参数在请求体（`{ limit, offset }`），查询串中的 `offset` 会被忽略；
 * `data.count` 是当前门户在招总数，`data.job_post_list` 当页条目已含职责与要求。
 * 门户未提供稳定的单条职位 URL，`official_url` 统一使用门户入口。
 */
export const FEISHU_COLLECTOR_VERSION = "collector/0.1.0";

export const FEISHU_CSRF_PATH = "/api/v1/csrf/token";
export const FEISHU_LIST_PATH = "/api/v1/search/job/posts";

const PAGE_SIZE = 20;
const MAX_PAGE_LIMIT = 20;
const PAGE_TIMEOUT_MS = 20_000;
const MIN_INTERVAL_MS = 1_000;
const CSRF_COOKIE_NAME = "atsx-csrf-token";

function sparseNote(spec: FeishuSourceSpec): string {
  return `在招岗位极少（${spec.sparseJobCount} 条）。`;
}

function feishuSourceNotes(spec: FeishuSourceSpec): string {
  const base = `飞书招聘公开门户 JSON（POST ${FEISHU_LIST_PATH}，匿名 CSRF：先 POST ${FEISHU_CSRF_PATH} 取 data.token 与 atsx-csrf-token Cookie，再同时带 Cookie 与 x-csrf-token 头；分页参数在请求体 {limit, offset}，查询串 offset 会被忽略；data.count 为在招总数），列表条目已含职责与要求；门户未提供稳定单条职位 URL，official_url 统一为门户入口 ${feishuPortalUrl(spec.tenant)}，岗位级唯一性由 source_job_id 保证。`;
  const withSparse =
    spec.sparseJobCount === undefined ? base : `${base}${sparseNote(spec)}`;
  return spec.extra_notes === undefined ? withSparse : `${withSparse}${spec.extra_notes}`;
}

export interface FeishuSourceSpec {
  readonly sourceKey: string;
  readonly tenant: string;
  readonly companyName: string;
  readonly label: string;
  /** 在招岗位条数（实测 data.count）；仅 sparseJobCount < 5 的源声明，notes 据此标注。 */
  readonly sparseJobCount?: number;
  /** 站点主体证据等补充说明，追加在 notes 末尾；无则省略。 */
  readonly extra_notes?: string;
}

/**
 * 飞书招聘源的 `(sourceKey, tenant, companyName)` 唯一事实来源：
 * `registry.ts` 与 `FEISHU_SOURCES` 均从此取值，不得各自硬编码。
 * 企业名一律取自各自招聘门户标题。
 */
export const FEISHU_SOURCE_SPECS: readonly FeishuSourceSpec[] = [
  {
    tenant: "nio",
    sourceKey: "nio-feishu-careers",
    label: "蔚来官方招聘（飞书）",
    companyName: "蔚来",
  },
  {
    tenant: "li",
    sourceKey: "li-feishu-careers",
    label: "理想汽车官方招聘（飞书）",
    companyName: "理想汽车",
  },
  {
    tenant: "xiaopeng",
    sourceKey: "xiaopeng-feishu-careers",
    label: "小鹏集团官方招聘（飞书）",
    companyName: "小鹏集团",
  },
  {
    tenant: "a9ihi0un9c",
    sourceKey: "a9ihi0un9c-feishu-careers",
    label: "VAST官方招聘（飞书）",
    companyName: "VAST",
  },
  {
    tenant: "zcnma1sv5kma",
    sourceKey: "zcnma1sv5kma-feishu-careers",
    label: "简智新创官方招聘（飞书）",
    companyName: "简智新创",
  },
  {
    tenant: "cwtus1pn64",
    sourceKey: "cwtus1pn64-feishu-careers",
    label: "AtlasV官方招聘（飞书）",
    companyName: "AtlasV",
  },
  {
    tenant: "tranxmart",
    sourceKey: "tranxmart-feishu-careers",
    label: "千曙科技官方招聘（飞书）",
    companyName: "千曙科技",
    sparseJobCount: 3,
  },
  {
    tenant: "nicebuild",
    sourceKey: "nicebuild-feishu-careers",
    label: "Plaud官方招聘（飞书）",
    companyName: "Plaud",
  },
  {
    tenant: "varp4lp3dbc",
    sourceKey: "varp4lp3dbc-feishu-careers",
    label: "记忆科技（深圳）有限公司官方招聘（飞书）",
    companyName: "记忆科技（深圳）有限公司",
  },
  {
    tenant: "haidilao",
    sourceKey: "haidilao-feishu-careers",
    label: "海底捞官方招聘（飞书）",
    companyName: "海底捞",
  },
  {
    tenant: "jtexpress",
    sourceKey: "jtexpress-feishu-careers",
    label: "极兔速递官方招聘（飞书）",
    companyName: "极兔速递",
  },
  {
    tenant: "xtool",
    sourceKey: "xtool-feishu-careers",
    label: "xTool官方招聘（飞书）",
    companyName: "xTool",
  },
  {
    tenant: "itc-auto",
    sourceKey: "itc-auto-feishu-careers",
    label: "深圳市鑫信腾科技股份有限公司官方招聘（飞书）",
    companyName: "深圳市鑫信腾科技股份有限公司",
  },
  {
    tenant: "shengshu",
    sourceKey: "shengshu-feishu-careers",
    label: "生数科技官方招聘（飞书）",
    companyName: "生数科技",
  },
  {
    tenant: "varinno-tech",
    sourceKey: "varinno-tech-feishu-careers",
    label: "望汭（上海）自动化技术有限公司官方招聘（飞书）",
    companyName: "望汭（上海）自动化技术有限公司",
    sparseJobCount: 3,
  },
  {
    tenant: "everrising",
    sourceKey: "everrising-feishu-careers",
    label: "永卓控股官方招聘（飞书）",
    companyName: "永卓控股",
  },
  {
    tenant: "primebot",
    sourceKey: "primebot-feishu-careers",
    label: "启元机器人官方招聘（飞书）",
    companyName: "启元机器人",
  },
  {
    tenant: "leadrive",
    sourceKey: "leadrive-feishu-careers",
    label: "臻驱科技（上海）股份有限公司官方招聘（飞书）",
    companyName: "臻驱科技（上海）股份有限公司",
  },
  {
    tenant: "heygears",
    sourceKey: "heygears-feishu-careers",
    label: "黑格官方招聘（飞书）",
    companyName: "黑格",
  },
  {
    tenant: "modelbest",
    sourceKey: "modelbest-feishu-careers",
    label: "面壁智能官方招聘（飞书）",
    companyName: "面壁智能",
  },
  {
    tenant: "f0exxg5fp6u",
    sourceKey: "f0exxg5fp6u-feishu-careers",
    label: "桥介数物（深圳）科技有限公司官方招聘（飞书）",
    companyName: "桥介数物（深圳）科技有限公司",
  },
  {
    tenant: "booster",
    sourceKey: "booster-feishu-careers",
    label: "Booster Robotics官方招聘（飞书）",
    companyName: "Booster Robotics",
  },
  {
    tenant: "agirobot",
    sourceKey: "agirobot-feishu-careers",
    label: "智元AGIBOT官方招聘（飞书）",
    companyName: "智元AGIBOT",
  },
  {
    tenant: "dexmal-inc",
    sourceKey: "dexmal-inc-feishu-careers",
    label: "原力灵机官方招聘（飞书）",
    companyName: "原力灵机",
  },
  {
    tenant: "fapcghl372j",
    sourceKey: "fapcghl372j-feishu-careers",
    label: "蓝芯算力官方招聘（飞书）",
    companyName: "蓝芯算力",
  },
  {
    tenant: "nsingtech",
    sourceKey: "nsingtech-feishu-careers",
    label: "国民技术股份有限公司官方招聘（飞书）",
    companyName: "国民技术股份有限公司",
  },
  {
    tenant: "houmo",
    sourceKey: "houmo-feishu-careers",
    label: "后摩智能官方招聘（飞书）",
    companyName: "后摩智能",
  },
  {
    tenant: "bambulab",
    sourceKey: "bambulab-feishu-careers",
    label: "拓竹科技官方招聘（飞书）",
    companyName: "拓竹科技",
  },
  {
    tenant: "tarsrobot",
    sourceKey: "tarsrobot-feishu-careers",
    label: "它石智航官方招聘（飞书）",
    companyName: "它石智航",
  },
  {
    tenant: "jm196x6sv7",
    sourceKey: "jm196x6sv7-feishu-careers",
    label: "动势科技官方招聘（飞书）",
    companyName: "动势科技",
  },
  {
    tenant: "kiem9mgc6h",
    sourceKey: "kiem9mgc6h-feishu-careers",
    label: "深圳市合元科技有限公司官方招聘（飞书）",
    companyName: "深圳市合元科技有限公司",
  },
  {
    tenant: "k11pnjpvz1",
    sourceKey: "k11pnjpvz1-feishu-careers",
    label: "元气森林官方招聘（飞书）",
    companyName: "元气森林",
  },
  {
    tenant: "awaken-intelligence",
    sourceKey: "awaken-intelligence-feishu-careers",
    label: "Awaken Intelligence官方招聘（飞书）",
    companyName: "Awaken Intelligence",
  },
  {
    tenant: "asiainfo",
    sourceKey: "asiainfo-feishu-careers",
    label: "亚信安全官方招聘（飞书）",
    companyName: "亚信安全",
  },
  {
    tenant: "vivix-ai",
    sourceKey: "vivix-ai-feishu-careers",
    label: "Vivix AI官方招聘（飞书）",
    companyName: "Vivix AI",
  },
  {
    tenant: "alphaess",
    sourceKey: "alphaess-feishu-careers",
    label: "沃太能源股份有限公司官方招聘（飞书）",
    companyName: "沃太能源股份有限公司",
  },
  {
    tenant: "517tastien",
    sourceKey: "517tastien-feishu-careers",
    label: "塔斯汀官方招聘（飞书）",
    companyName: "塔斯汀",
  },
  {
    tenant: "bigone",
    sourceKey: "bigone-feishu-careers",
    label: "百观科技官方招聘（飞书）",
    companyName: "百观科技",
  },
  {
    tenant: "hf7l9aiqzx",
    sourceKey: "hf7l9aiqzx-feishu-careers",
    label: "去哪儿旅行官方招聘（飞书）",
    companyName: "去哪儿旅行",
  },
  {
    tenant: "cornerstone",
    sourceKey: "cornerstone-feishu-careers",
    label: "康诺思腾官方招聘（飞书）",
    companyName: "康诺思腾",
  },
  {
    tenant: "z1zgmci7a8s",
    sourceKey: "z1zgmci7a8s-feishu-careers",
    label: "桂林啄木鸟医疗官方招聘（飞书）",
    companyName: "桂林啄木鸟医疗",
  },
  {
    tenant: "doctor-glasses",
    sourceKey: "doctor-glasses-feishu-careers",
    label: "博士眼镜连锁股份有限公司官方招聘（飞书）",
    companyName: "博士眼镜连锁股份有限公司",
  },
  {
    tenant: "zeron",
    sourceKey: "zeron-feishu-careers",
    label: "零一汽车官方招聘（飞书）",
    companyName: "零一汽车",
  },
  {
    tenant: "wdh",
    sourceKey: "wdh-feishu-careers",
    label: "水滴公司官方招聘（飞书）",
    companyName: "水滴公司",
  },
  {
    tenant: "caz6yhvgk5z",
    sourceKey: "caz6yhvgk5z-feishu-careers",
    label: "北京电子数智科技有限责任公司官方招聘（飞书）",
    companyName: "北京电子数智科技有限责任公司",
  },
  {
    tenant: "dcar",
    sourceKey: "dcar-feishu-careers",
    label: "懂车帝官方招聘（飞书）",
    companyName: "懂车帝",
  },
  {
    tenant: "yonghui",
    sourceKey: "yonghui-feishu-careers",
    label: "永辉超市官方招聘（飞书）",
    companyName: "永辉超市",
  },
  {
    tenant: "poizon",
    sourceKey: "poizon-feishu-careers",
    label: "得物官方招聘（飞书）",
    companyName: "得物",
  },
  {
    tenant: "j1szxceol43",
    sourceKey: "j1szxceol43-feishu-careers",
    label: "iMile官方招聘（飞书）",
    companyName: "iMile",
  },
  {
    tenant: "gigaai0118",
    sourceKey: "gigaai0118-feishu-careers",
    label: "极佳科技官方招聘（飞书）",
    companyName: "极佳科技",
  },
  {
    tenant: "xd-legacy",
    sourceKey: "xd-legacy-feishu-careers",
    label: "XD Inc.官方招聘（飞书）",
    companyName: "XD Inc.",
  },
  {
    tenant: "ldkj",
    sourceKey: "ldkj-feishu-careers",
    label: "深圳市轮动科技有限公司官方招聘（飞书）",
    companyName: "深圳市轮动科技有限公司",
  },
  {
    tenant: "orinko-ht",
    sourceKey: "orinko-ht-feishu-careers",
    label: "会通新材料股份有限公司官方招聘（飞书）",
    companyName: "会通新材料股份有限公司",
  },
  {
    tenant: "wcn7iq2vq1am",
    sourceKey: "wcn7iq2vq1am-feishu-careers",
    label: "Sudo官方招聘（飞书）",
    companyName: "Sudo",
  },
  {
    tenant: "seer-group",
    sourceKey: "seer-group-feishu-careers",
    label: "仙工智能官方招聘（飞书）",
    companyName: "仙工智能",
  },
  {
    tenant: "lfd4p99lg4",
    sourceKey: "lfd4p99lg4-feishu-careers",
    label: "千象资产官方招聘（飞书）",
    companyName: "千象资产",
  },
  {
    tenant: "ai2robotics",
    sourceKey: "ai2robotics-feishu-careers",
    label: "智平方官方招聘（飞书）",
    companyName: "智平方",
  },
  {
    tenant: "lilithgames",
    sourceKey: "lilithgames-feishu-careers",
    label: "莉莉丝官方招聘（飞书）",
    companyName: "莉莉丝",
  },
  {
    tenant: "sanzhiyang",
    sourceKey: "sanzhiyang-feishu-careers",
    label: "三只羊集团官方招聘（飞书）",
    companyName: "三只羊集团",
    sparseJobCount: 2,
  },
  {
    tenant: "ocn860ugrb9t",
    sourceKey: "ocn860ugrb9t-feishu-careers",
    label: "乐享元游官方招聘（飞书）",
    companyName: "乐享元游",
  },
  {
    tenant: "weworkchina",
    sourceKey: "weworkchina-feishu-careers",
    label: "WeWork中国官方招聘（飞书）",
    companyName: "WeWork中国",
  },
  {
    tenant: "ideaoptics",
    sourceKey: "ideaoptics-feishu-careers",
    label: "复享光学官方招聘（飞书）",
    companyName: "复享光学",
  },
  {
    tenant: "zj-innolight",
    sourceKey: "zj-innolight-feishu-careers",
    label: "苏州旭创科技有限公司官方招聘（飞书）",
    companyName: "苏州旭创科技有限公司",
  },
  {
    tenant: "govy",
    sourceKey: "govy-feishu-careers",
    label: "高域科技官方招聘（飞书）",
    companyName: "高域科技",
  },
  {
    tenant: "everfir",
    sourceKey: "everfir-feishu-careers",
    label: "清杉官方招聘（飞书）",
    companyName: "清杉",
  },
  {
    tenant: "pinfire",
    sourceKey: "pinfire-feishu-careers",
    label: "圈量科技官方招聘（飞书）",
    companyName: "圈量科技",
  },
  {
    tenant: "nwd4iy9rd2s",
    sourceKey: "nwd4iy9rd2s-feishu-careers",
    label: "千寻智能（杭州）科技有限公司官方招聘（飞书）",
    companyName: "千寻智能（杭州）科技有限公司",
  },
  {
    tenant: "lvbsk03ee00",
    sourceKey: "lvbsk03ee00-feishu-careers",
    label: "果下科技官方招聘（飞书）",
    companyName: "果下科技",
  },
  {
    tenant: "ucoyxk075n",
    sourceKey: "ucoyxk075n-feishu-careers",
    label: "AISI官方招聘（飞书）",
    companyName: "AISI",
  },
  {
    tenant: "rigolportal",
    sourceKey: "rigolportal-feishu-careers",
    label: "普源精电官方招聘（飞书）",
    companyName: "普源精电",
  },
  {
    tenant: "hailiang",
    sourceKey: "hailiang-feishu-careers",
    label: "海亮集团有限公司官方招聘（飞书）",
    companyName: "海亮集团有限公司",
  },
  {
    tenant: "duxiaoman",
    sourceKey: "duxiaoman-feishu-careers",
    label: "度小满官方招聘（飞书）",
    companyName: "度小满",
  },
  {
    tenant: "is35svcbne",
    sourceKey: "is35svcbne-feishu-careers",
    label: "中邮消费金融官方招聘（飞书）",
    companyName: "中邮消费金融",
  },
  {
    tenant: "boke",
    sourceKey: "boke-feishu-careers",
    label: "波克官方招聘（飞书）",
    companyName: "波克",
  },
  {
    tenant: "chindatagroup",
    sourceKey: "chindatagroup-feishu-careers",
    label: "秦淮数据集团官方招聘（飞书）",
    companyName: "秦淮数据集团",
  },
  {
    tenant: "ysi13ckdb9",
    sourceKey: "ysi13ckdb9-feishu-careers",
    label: "智书企飞官方招聘（飞书）",
    companyName: "智书企飞",
  },
  {
    tenant: "r3c0qt6yjw",
    sourceKey: "r3c0qt6yjw-feishu-careers",
    label: "新石器官方招聘（飞书）",
    companyName: "新石器",
  },
  {
    tenant: "micoworld",
    sourceKey: "micoworld-feishu-careers",
    label: "北京米可世界科技有限公司官方招聘（飞书）",
    companyName: "北京米可世界科技有限公司",
  },
  {
    tenant: "fastbase",
    sourceKey: "fastbase-feishu-careers",
    label: "Fastlane官方招聘（飞书）",
    companyName: "Fastlane",
  },
  {
    tenant: "lightwheel",
    sourceKey: "lightwheel-feishu-careers",
    label: "启数光轮科技（上海）有限公司官方招聘（飞书）",
    companyName: "启数光轮科技（上海）有限公司",
  },
  {
    tenant: "zitd5je6f7j",
    sourceKey: "zitd5je6f7j-feishu-careers",
    label: "北京人形机器人创新中心有限公司官方招聘（飞书）",
    companyName: "北京人形机器人创新中心有限公司",
  },
  {
    tenant: "weikezhijia",
    sourceKey: "weikezhijia-feishu-careers",
    label: "马上消费官方招聘（飞书）",
    companyName: "马上消费",
  },
  {
    tenant: "infinigence",
    sourceKey: "infinigence-feishu-careers",
    label: "无问芯穹官方招聘（飞书）",
    companyName: "无问芯穹",
  },
  {
    tenant: "lingxinai",
    sourceKey: "lingxinai-feishu-careers",
    label: "北京聆芯智语科技有限公司官方招聘（飞书）",
    companyName: "北京聆芯智语科技有限公司",
    sparseJobCount: 4,
  },
  {
    tenant: "vvbmjkfulag",
    sourceKey: "vvbmjkfulag-feishu-careers",
    label: "天津费曼动力科技有限公司官方招聘（飞书）",
    companyName: "天津费曼动力科技有限公司",
  },  {
    tenant: "xskydata",
    sourceKey: "xskydata-feishu-careers",
    label: "XSKY官方招聘（飞书）",
    companyName: "XSKY",
  },
  {
    tenant: "startorus",
    sourceKey: "startorus-feishu-careers",
    label: "陕西星环聚能科技有限公司官方招聘（飞书）",
    companyName: "陕西星环聚能科技有限公司",
  },
  {
    tenant: "sensetime",
    sourceKey: "sensetime-feishu-careers",
    label: "商汤科技官方招聘（飞书）",
    companyName: "商汤科技",
  },
  {
    tenant: "momenta",
    sourceKey: "momenta-feishu-careers",
    label: "Momenta官方招聘（飞书）",
    companyName: "Momenta",
  },
  {
    tenant: "xyzrobotics",
    sourceKey: "xyzrobotics-feishu-careers",
    label: "星猿哲科技官方招聘（飞书）",
    companyName: "星猿哲科技",
  },
  {
    tenant: "feichuangtech1",
    sourceKey: "feichuangtech1-feishu-careers",
    label: "飞创官方招聘（飞书）",
    companyName: "飞创",
  },
  {
    tenant: "sinder-tech",
    sourceKey: "sinder-tech-feishu-careers",
    label: "山东信得科技股份有限公司官方招聘（飞书）",
    companyName: "山东信得科技股份有限公司",
  },
  {
    tenant: "vitadynamics",
    sourceKey: "vitadynamics-feishu-careers",
    label: "VitaDynamics官方招聘（飞书）",
    companyName: "VitaDynamics",
  },
  {
    tenant: "wcnsp9ykkv13",
    sourceKey: "wcnsp9ykkv13-feishu-careers",
    label: "杭州锐健医疗集团股份有限公司官方招聘（飞书）",
    companyName: "杭州锐健医疗集团股份有限公司",
  },
  {
    tenant: "epropulsion",
    sourceKey: "epropulsion-feishu-careers",
    label: "广东逸动科技官方招聘（飞书）",
    companyName: "广东逸动科技",
  },
  {
    tenant: "arashivision",
    sourceKey: "arashivision-feishu-careers",
    label: "影石创新科技股份有限公司官方招聘（飞书）",
    companyName: "影石创新科技股份有限公司",
  },
  {
    tenant: "icnal2nuefj7",
    sourceKey: "icnal2nuefj7-feishu-careers",
    label: "超衍智能科技官方招聘（飞书）",
    companyName: "超衍智能科技",
  },
  {
    tenant: "vcnuqm4lv2uh",
    sourceKey: "vcnuqm4lv2uh-feishu-careers",
    label: "九方智投控股官方招聘（飞书）",
    companyName: "九方智投控股",
  },
  {
    tenant: "learnings",
    sourceKey: "learnings-feishu-careers",
    label: "乐信圣文官方招聘（飞书）",
    companyName: "乐信圣文",
  },
  {
    tenant: "flexivrobotics",
    sourceKey: "flexivrobotics-feishu-careers",
    label: "Flexiv官方招聘（飞书）",
    companyName: "Flexiv",
  },
  {
    tenant: "smartlogictech",
    sourceKey: "smartlogictech-feishu-careers",
    label: "思朗科技官方招聘（飞书）",
    companyName: "思朗科技",
  },
  {
    tenant: "quvideo",
    sourceKey: "quvideo-feishu-careers",
    label: "小影创新科技官方招聘（飞书）",
    companyName: "小影创新科技",
  },
  {
    tenant: "kurogame",
    sourceKey: "kurogame-feishu-careers",
    label: "库洛游戏官方招聘（飞书）",
    companyName: "库洛游戏",
  },
  {
    tenant: "lizhi2021",
    sourceKey: "lizhi2021-feishu-careers",
    label: "LIZHI官方招聘（飞书）",
    companyName: "LIZHI",
  },
  {
    tenant: "o4bl6lvhcp",
    sourceKey: "o4bl6lvhcp-feishu-careers",
    label: "深圳市艾丽斯卡文化创意有限公司官方招聘（飞书）",
    companyName: "深圳市艾丽斯卡文化创意有限公司",
  },
  {
    tenant: "zhuziplay",
    sourceKey: "zhuziplay-feishu-careers",
    label: "竹子互联网官方招聘（飞书）",
    companyName: "竹子互联网",
  },
  {
    tenant: "genscript",
    sourceKey: "genscript-feishu-careers",
    label: "GenScript Biotech官方招聘（飞书）",
    companyName: "GenScript Biotech",
  },
  {
    tenant: "aviagames",
    sourceKey: "aviagames-feishu-careers",
    label: "Avia官方招聘（飞书）",
    companyName: "Avia",
  },
  {
    tenant: "anbiping",
    sourceKey: "anbiping-feishu-careers",
    label: "安必平集团官方招聘（飞书）",
    companyName: "安必平集团",
    sparseJobCount: 3,
  },
  {
    tenant: "aidalan",
    sourceKey: "aidalan-feishu-careers",
    label: "大蓝游戏官方招聘（飞书）",
    companyName: "大蓝游戏",
    sparseJobCount: 4,
  },  {
    tenant: "leiniao-ibg",
    sourceKey: "leiniao-ibg-feishu-careers",
    label: "雷鸟创新官方招聘（飞书）",
    companyName: "雷鸟创新",
  },
  {
    tenant: "liangdao-intelligence",
    sourceKey: "liangdao-intelligence-feishu-careers",
    label: "亮道智能官方招聘（飞书）",
    companyName: "亮道智能",
  },
  {
    tenant: "utopilot",
    sourceKey: "utopilot-feishu-careers",
    label: "上海友道智途科技有限公司官方招聘（飞书）",
    companyName: "上海友道智途科技有限公司",
  },
  {
    tenant: "morus",
    sourceKey: "morus-feishu-careers",
    label: "Morus木卫官方招聘（飞书）",
    companyName: "Morus木卫",
    sparseJobCount: 4,
  },
  {
    tenant: "voolgacn",
    sourceKey: "voolgacn-feishu-careers",
    label: "敷尔佳官方招聘（飞书）",
    companyName: "敷尔佳",
  },
  {
    tenant: "lanhevip",
    sourceKey: "lanhevip-feishu-careers",
    label: "蓝禾官方招聘（飞书）",
    companyName: "蓝禾",
  },
  {
    tenant: "molbreeding",
    sourceKey: "molbreeding-feishu-careers",
    label: "博瑞迪生物技术有限公司官方招聘（飞书）",
    companyName: "博瑞迪生物技术有限公司",
    sparseJobCount: 2,
  },
  {
    tenant: "anker-in",
    sourceKey: "anker-in-feishu-careers",
    label: "安克创新官方招聘（飞书）",
    companyName: "安克创新",
  },
  {
    tenant: "j0eukrlohu",
    sourceKey: "j0eukrlohu-feishu-careers",
    label: "健康元药业集团股份有限公司官方招聘（飞书）",
    companyName: "健康元药业集团股份有限公司",
  },
  {
    tenant: "yesv-desaysv",
    sourceKey: "yesv-desaysv-feishu-careers",
    label: "德赛西威官方招聘（飞书）",
    companyName: "德赛西威",
  },
  {
    tenant: "schenley",
    sourceKey: "schenley-feishu-careers",
    label: "辛恩励官方招聘（飞书）",
    companyName: "辛恩励",
  },
  {
    tenant: "aunteajenny",
    sourceKey: "aunteajenny-feishu-careers",
    label: "沪上阿姨官方招聘（飞书）",
    companyName: "沪上阿姨",
  },
  {
    tenant: "syounggroup",
    sourceKey: "syounggroup-feishu-careers",
    label: "水羊官方招聘（飞书）",
    companyName: "水羊",
  },
  {
    tenant: "unileverprestige",
    sourceKey: "unileverprestige-feishu-careers",
    label: "Unilever Prestige China官方招聘（飞书）",
    companyName: "Unilever Prestige China",
  },
  {
    tenant: "moodytiger",
    sourceKey: "moodytiger-feishu-careers",
    label: "moodytiger官方招聘（飞书）",
    companyName: "moodytiger",
  },
  {
    tenant: "jijiapets",
    sourceKey: "jijiapets-feishu-careers",
    label: "吉家宠物集团官方招聘（飞书）",
    companyName: "吉家宠物集团",
  },
  {
    tenant: "leoao-inc",
    sourceKey: "leoao-inc-feishu-careers",
    label: "乐刻运动官方招聘（飞书）",
    companyName: "乐刻运动",
  },
  {
    tenant: "merach",
    sourceKey: "merach-feishu-careers",
    label: "麦瑞克官方招聘（飞书）",
    companyName: "麦瑞克",
  },
  {
    tenant: "guanghe",
    sourceKey: "guanghe-feishu-careers",
    label: "洋葱学园官方招聘（飞书）",
    companyName: "洋葱学园",
  },
  {
    tenant: "yeepay",
    sourceKey: "yeepay-feishu-careers",
    label: "易宝支付官方招聘（飞书）",
    companyName: "易宝支付",
  },
  {
    tenant: "toa7dmu9bq",
    sourceKey: "toa7dmu9bq-feishu-careers",
    label: "上海航天电子技术研究所官方招聘（飞书）",
    companyName: "上海航天电子技术研究所",
  },
  {
    tenant: "zaglobal",
    sourceKey: "zaglobal-feishu-careers",
    label: "ZA官方招聘（飞书）",
    companyName: "ZA",
  },
  {
    tenant: "uq1h428xyc",
    sourceKey: "uq1h428xyc-feishu-careers",
    label: "蓝箭航天官方招聘（飞书）",
    companyName: "蓝箭航天",
  },
  {
    tenant: "wjinfo",
    sourceKey: "wjinfo-feishu-careers",
    label: "旷世传声传媒科技有限责任公司官方招聘（飞书）",
    companyName: "旷世传声传媒科技有限责任公司",
  },
  {
    tenant: "bluefocus",
    sourceKey: "bluefocus-feishu-careers",
    label: "北京蓝色光标数据科技股份有限公司官方招聘（飞书）",
    companyName: "北京蓝色光标数据科技股份有限公司",
  },
  {
    tenant: "ta1c5luh9ld",
    sourceKey: "ta1c5luh9ld-feishu-careers",
    label: "广西山海星辰传媒集团有限公司官方招聘（飞书）",
    companyName: "广西山海星辰传媒集团有限公司",
  },
  {
    tenant: "x2-robot",
    sourceKey: "x2-robot-feishu-careers",
    label: "自变量机器人官方招聘（飞书）",
    companyName: "自变量机器人",
  },
  {
    tenant: "duodian",
    sourceKey: "duodian-feishu-careers",
    label: "多点Dmall官方招聘（飞书）",
    companyName: "多点Dmall",
  },
  {
    tenant: "mileseey",
    sourceKey: "mileseey-feishu-careers",
    label: "迈测官方招聘（飞书）",
    companyName: "迈测",
    sparseJobCount: 1,
  },
  {
    tenant: "kwh0jtf778",
    sourceKey: "kwh0jtf778-feishu-careers",
    label: "禾赛科技官方招聘（飞书）",
    companyName: "禾赛科技",
  },
  {
    tenant: "songmicshome",
    sourceKey: "songmicshome-feishu-careers",
    label: "致欧家居官方招聘（飞书）",
    companyName: "致欧家居",
  },
  {
    tenant: "i7drsi3tvf",
    sourceKey: "i7drsi3tvf-feishu-careers",
    label: "库迪咖啡官方招聘（飞书）",
    companyName: "库迪咖啡",
  },
  // 2026-12-07 新增批次：均为公开门户，实测社招在招条数见 sparseJobCount/notes 口径。
  {
    tenant: "moonton",
    sourceKey: "moonton-feishu-careers",
    label: "沐瞳科技官方招聘（飞书）",
    companyName: "沐瞳科技",
  },
  {
    tenant: "meta",
    sourceKey: "meta-feishu-careers",
    label: "MetaApp官方招聘（飞书）",
    companyName: "MetaApp",
  },
  {
    tenant: "otirprd79j",
    sourceKey: "otirprd79j-feishu-careers",
    label: "华林证券官方招聘（飞书）",
    companyName: "华林证券",
  },
  {
    tenant: "asiainfo-sec",
    sourceKey: "asiainfo-sec-feishu-careers",
    label: "亚信安全官方招聘（飞书）",
    companyName: "亚信安全",
  },
  {
    tenant: "h2t8ckbsk1",
    sourceKey: "h2t8ckbsk1-feishu-careers",
    label: "普冉半导体官方招聘（飞书）",
    companyName: "普冉半导体",
  },
  {
    tenant: "geg7eg8cyc",
    sourceKey: "geg7eg8cyc-feishu-careers",
    label: "芯耀辉官方招聘（飞书）",
    companyName: "芯耀辉",
  },
  {
    tenant: "global-intco",
    sourceKey: "global-intco-feishu-careers",
    label: "英科再生官方招聘（飞书）",
    companyName: "英科再生",
  },
  {
    tenant: "ecoflow",
    sourceKey: "ecoflow-feishu-careers",
    label: "正浩创新官方招聘（飞书）",
    companyName: "正浩创新",
  },
  {
    tenant: "kengic",
    sourceKey: "kengic-feishu-careers",
    label: "科捷智能官方招聘（飞书）",
    companyName: "科捷智能",
  },
  {
    tenant: "cpgkpm53xz",
    sourceKey: "cpgkpm53xz-feishu-careers",
    label: "图灵量子官方招聘（飞书）",
    companyName: "图灵量子",
  },
  {
    tenant: "fcn5hvc5qbfs",
    sourceKey: "fcn5hvc5qbfs-feishu-careers",
    label: "Sharpa Robotics官方招聘（飞书）",
    companyName: "Sharpa Robotics",
  },
  {
    tenant: "wepie",
    sourceKey: "wepie-feishu-careers",
    label: "微派网络官方招聘（飞书）",
    companyName: "微派网络",
  },
  {
    tenant: "thundersoft",
    sourceKey: "thundersoft-feishu-careers",
    label: "ThunderSoft|中科创达是领先的智能操作产品和技术提供商官方招聘（飞书）",
    companyName: "ThunderSoft|中科创达是领先的智能操作产品和技术提供商",
  },
  {
    tenant: "vrfi1sk8a0",
    sourceKey: "vrfi1sk8a0-feishu-careers",
    label: "MiniMax官方招聘（飞书）",
    companyName: "MiniMax",
  },
  {
    tenant: "zhyt-hrhg",
    sourceKey: "zhyt-hrhg-feishu-careers",
    label: "中和应泰官方招聘（飞书）",
    companyName: "中和应泰",
  },
  {
    tenant: "n8r2cr07gk",
    sourceKey: "n8r2cr07gk-feishu-careers",
    label: "OBSBOT寻影官方招聘（飞书）",
    companyName: "OBSBOT寻影",
  },
  {
    tenant: "bcn95a8dacj3",
    sourceKey: "bcn95a8dacj3-feishu-careers",
    label: "曦望Sunrise官方招聘（飞书）",
    companyName: "曦望Sunrise",
  },
  {
    tenant: "webeye",
    sourceKey: "webeye-feishu-careers",
    label: "WebEye官方招聘（飞书）",
    companyName: "WebEye",
  },
  {
    tenant: "c4298iusig",
    sourceKey: "c4298iusig-feishu-careers",
    label: "智驾新程neueHCT官方招聘（飞书）",
    companyName: "智驾新程neueHCT",
  },
  {
    tenant: "ai62vrthjus",
    sourceKey: "ai62vrthjus-feishu-careers",
    label: "柳州五菱新能源汽车有限公司官方招聘（飞书）",
    companyName: "柳州五菱新能源汽车有限公司",
  },
  {
    tenant: "smallrig",
    sourceKey: "smallrig-feishu-careers",
    label: "深圳市乐其创新股份有限公司官方招聘（飞书）",
    companyName: "深圳市乐其创新股份有限公司",
  },
  {
    tenant: "dx3a2bminsq",
    sourceKey: "dx3a2bminsq-feishu-careers",
    label: "深圳市众擎机器人科技有限公司官方招聘（飞书）",
    companyName: "深圳市众擎机器人科技有限公司",
  },
  {
    tenant: "huanle",
    sourceKey: "huanle-feishu-careers",
    label: "欢乐互娱官方招聘（飞书）",
    companyName: "欢乐互娱",
  },
  {
    tenant: "westwell",
    sourceKey: "westwell-feishu-careers",
    label: "westwell 西井科技官方招聘（飞书）",
    companyName: "westwell 西井科技",
  },
  {
    tenant: "knowinai",
    sourceKey: "knowinai-feishu-careers",
    label: "诺因智能官方招聘（飞书）",
    companyName: "诺因智能",
  },
  {
    tenant: "lmqyq1gos4",
    sourceKey: "lmqyq1gos4-feishu-careers",
    label: "厦门朗驰科技有限公司官方招聘（飞书）",
    companyName: "厦门朗驰科技有限公司",
  },
  {
    tenant: "rcnrrgo8je7j",
    sourceKey: "rcnrrgo8je7j-feishu-careers",
    label: "雷鸟科技官方招聘（飞书）",
    companyName: "雷鸟科技",
  },
  {
    tenant: "pqpx9g5df7x",
    sourceKey: "pqpx9g5df7x-feishu-careers",
    label: "行云集成电路官方招聘（飞书）",
    companyName: "行云集成电路",
  },
  {
    tenant: "acnizrso7ikb",
    sourceKey: "acnizrso7ikb-feishu-careers",
    label: "算力业务线官方招聘（飞书）",
    companyName: "算力业务线",
  },
  {
    tenant: "xcn5vbnquq58",
    sourceKey: "xcn5vbnquq58-feishu-careers",
    label: "阿维塔科技-社会官方招聘（飞书）",
    companyName: "阿维塔科技-社会",
  },
  {
    tenant: "lcnf8agrw8w8",
    sourceKey: "lcnf8agrw8w8-feishu-careers",
    label: "广州众山新材料股份有限公司官方招聘（飞书）",
    companyName: "广州众山新材料股份有限公司",
  },
  {
    tenant: "chitu-ai",
    sourceKey: "chitu-ai-feishu-careers",
    label: "清程极智官方招聘（飞书）",
    companyName: "清程极智",
  },
  {
    tenant: "xict9zy274v",
    sourceKey: "xict9zy274v-feishu-careers",
    label: "深圳奥维领芯科技有限公司官方招聘（飞书）",
    companyName: "深圳奥维领芯科技有限公司",
  },
  {
    tenant: "hwu746vby10",
    sourceKey: "hwu746vby10-feishu-careers",
    label: "源络科技官方招聘（飞书）",
    companyName: "源络科技",
  },
  {
    tenant: "tcnsu5riq2pr",
    sourceKey: "tcnsu5riq2pr-feishu-careers",
    label: "烨知心科技官方招聘（飞书）",
    companyName: "烨知心科技",
  },
  {
    tenant: "k0fqxcszc9",
    sourceKey: "k0fqxcszc9-feishu-careers",
    label: "星动纪元 Robot Era官方招聘（飞书）",
    companyName: "星动纪元 Robot Era",
  },
  {
    tenant: "yanfu",
    sourceKey: "yanfu-feishu-careers",
    label: "衍复投资管理有限公司官方招聘（飞书）",
    companyName: "衍复投资管理有限公司",
  },
  {
    tenant: "sofunny",
    sourceKey: "sofunny-feishu-careers",
    label: "真有趣官方招聘（飞书）",
    companyName: "真有趣",
  },
  {
    tenant: "zegocloud",
    sourceKey: "zegocloud-feishu-careers",
    label: "即构官方招聘（飞书）",
    companyName: "即构",
  },
  {
    tenant: "elex-work",
    sourceKey: "elex-work-feishu-careers",
    label: "欢迎加入北京智明星通科技股份有限公司官方招聘（飞书）",
    companyName: "欢迎加入北京智明星通科技股份有限公司",
  },
  {
    tenant: "dedao",
    sourceKey: "dedao-feishu-careers",
    label: "得到官方招聘（飞书）",
    companyName: "得到",
  },
  {
    tenant: "all-in-one-gwm",
    sourceKey: "all-in-one-gwm-feishu-careers",
    label: "魏牌新能源期待你的加入！官方招聘（飞书）",
    companyName: "魏牌新能源期待你的加入！",
  },
  {
    tenant: "e0cmewvq7v7",
    sourceKey: "e0cmewvq7v7-feishu-careers",
    label: "未来穿戴健康科技股份有限公司官方招聘（飞书）",
    companyName: "未来穿戴健康科技股份有限公司",
  },
  {
    tenant: "rivotek",
    sourceKey: "rivotek-feishu-careers",
    label: "润芯微科技官方招聘（飞书）",
    companyName: "润芯微科技",
  },
  {
    tenant: "weilongmeiwei",
    sourceKey: "weilongmeiwei-feishu-careers",
    label: "卫龙美味官方招聘（飞书）",
    companyName: "卫龙美味",
  },
  {
    tenant: "payermax",
    sourceKey: "payermax-feishu-careers",
    label: "PayerMax官方招聘（飞书）",
    companyName: "PayerMax",
  },
  {
    tenant: "dowellservice",
    sourceKey: "dowellservice-feishu-careers",
    label: "东原仁知服务集团社招官方招聘（飞书）",
    companyName: "东原仁知服务集团社招",
  },
  {
    tenant: "fehmg",
    sourceKey: "fehmg-feishu-careers",
    label: "宏信健康官方招聘（飞书）",
    companyName: "宏信健康",
  },
  {
    tenant: "pecivkvtit",
    sourceKey: "pecivkvtit-feishu-careers",
    label: "深圳市其域创新科技有限公司官方招聘（飞书）",
    companyName: "深圳市其域创新科技有限公司",
  },
  {
    tenant: "kargobot",
    sourceKey: "kargobot-feishu-careers",
    label: "KargoBot官方招聘（飞书）",
    companyName: "KargoBot",
  },
  {
    tenant: "r712him1th",
    sourceKey: "r712him1th-feishu-careers",
    label: "HX官方招聘（飞书）",
    companyName: "HX",
  },
  {
    tenant: "sen-asic",
    sourceKey: "sen-asic-feishu-careers",
    label: "南京英锐创电子科技有限公司官方招聘（飞书）",
    companyName: "南京英锐创电子科技有限公司",
  },
  {
    tenant: "jo0ikgajg1",
    sourceKey: "jo0ikgajg1-feishu-careers",
    label: "上海量派投资管理有限公司官方招聘（飞书）",
    companyName: "上海量派投资管理有限公司",
  },
  {
    tenant: "tsingtengms",
    sourceKey: "tsingtengms-feishu-careers",
    label: "紫光青藤官方招聘（飞书）",
    companyName: "紫光青藤",
  },
  {
    tenant: "rastargame",
    sourceKey: "rastargame-feishu-careers",
    label: "星辉游戏官方招聘（飞书）",
    companyName: "星辉游戏",
  },
  {
    tenant: "ehaitech",
    sourceKey: "ehaitech-feishu-careers",
    label: "易海创腾官方招聘（飞书）",
    companyName: "易海创腾",
  },
  {
    tenant: "jzyxgames",
    sourceKey: "jzyxgames-feishu-careers",
    label: "极致游戏社招官方招聘（飞书）",
    companyName: "极致游戏社招",
  },
  {
    tenant: "tianzhulingshan",
    sourceKey: "tianzhulingshan-feishu-careers",
    label: "舒客电商官方招聘（飞书）",
    companyName: "舒客电商",
  },
  {
    tenant: "gamealestudio",
    sourceKey: "gamealestudio-feishu-careers",
    label: "匠心酿制，精品游戏！官方招聘（飞书）",
    companyName: "匠心酿制，精品游戏！",
  },
  {
    tenant: "asterfusion",
    sourceKey: "asterfusion-feishu-careers",
    label: "Asterfusion官方招聘（飞书）",
    companyName: "Asterfusion",
  },
  {
    tenant: "yftech2012",
    sourceKey: "yftech2012-feishu-careers",
    label: "远峰科技股份有限公司官方招聘（飞书）",
    companyName: "远峰科技股份有限公司",
  },
  {
    tenant: "banyangcap",
    sourceKey: "banyangcap-feishu-careers",
    label: "半鞅私募基金官方招聘（飞书）",
    companyName: "半鞅私募基金",
  },
  {
    tenant: "osr-tech",
    sourceKey: "osr-tech-feishu-careers",
    label: "OSR，探索前沿技术，一起让信息安全技术变得易得，易用！官方招聘（飞书）",
    companyName: "OSR，探索前沿技术，一起让信息安全技术变得易得，易用！",
  },
  {
    tenant: "ninedragonspaper",
    sourceKey: "ninedragonspaper-feishu-careers",
    label: "玖龙纸业（控股）有限公司官方招聘（飞书）",
    companyName: "玖龙纸业（控股）有限公司",
  },
  {
    tenant: "echotech",
    sourceKey: "echotech-feishu-careers",
    label: "回响科技官方招聘（飞书）",
    companyName: "回响科技",
  },
  {
    tenant: "herogames",
    sourceKey: "herogames-feishu-careers",
    label: "英雄游戏官方招聘（飞书）",
    companyName: "英雄游戏",
  },
  {
    tenant: "e10s8ombcbw",
    sourceKey: "e10s8ombcbw-feishu-careers",
    label: "清闲智能创新（深圳）有限公司官方招聘（飞书）",
    companyName: "清闲智能创新（深圳）有限公司",
  },
  {
    tenant: "ciderglobal",
    sourceKey: "ciderglobal-feishu-careers",
    label: "我们正在，加入Cider！官方招聘（飞书）",
    companyName: "我们正在，加入Cider！",
  },
  {
    tenant: "kn50h9mzpl",
    sourceKey: "kn50h9mzpl-feishu-careers",
    label: "开开华彩官方招聘（飞书）",
    companyName: "开开华彩",
  },
  {
    tenant: "carizon",
    sourceKey: "carizon-feishu-careers",
    label: "酷睿程 (CARIZON)官方招聘（飞书）",
    companyName: "酷睿程 (CARIZON)",
  },
  {
    tenant: "ewbmxoqgfx",
    sourceKey: "ewbmxoqgfx-feishu-careers",
    label: "杭州如涵数字科技有限公司官方招聘（飞书）",
    companyName: "杭州如涵数字科技有限公司",
  },
  {
    tenant: "brightchip",
    sourceKey: "brightchip-feishu-careers",
    label: "欢迎加入新紫光前沿院官方招聘（飞书）",
    companyName: "欢迎加入新紫光前沿院",
  },
  {
    tenant: "wx5a691zs0",
    sourceKey: "wx5a691zs0-feishu-careers",
    label: "浙江伊芙丽实业有限公司官方招聘（飞书）",
    companyName: "浙江伊芙丽实业有限公司",
  },
  {
    tenant: "k13pqewe7i",
    sourceKey: "k13pqewe7i-feishu-careers",
    label: "歌尔丹拿官方招聘（飞书）",
    companyName: "歌尔丹拿",
  },
  {
    tenant: "baiyangai",
    sourceKey: "baiyangai-feishu-careers",
    label: "白杨时代官方招聘（飞书）",
    companyName: "白杨时代",
  },
  {
    tenant: "a4x-paas",
    sourceKey: "a4x-paas-feishu-careers",
    label: "积加科技官方招聘（飞书）",
    companyName: "积加科技",
  },
  {
    tenant: "mammotion",
    sourceKey: "mammotion-feishu-careers",
    label: "深圳库犸科技有限公司官方招聘（飞书）",
    companyName: "深圳库犸科技有限公司",
  },
  {
    tenant: "ealklohoih0",
    sourceKey: "ealklohoih0-feishu-careers",
    label: "湖北三宁化工股份有限公司官方招聘（飞书）",
    companyName: "湖北三宁化工股份有限公司",
  },
  {
    tenant: "k32rofd4qx",
    sourceKey: "k32rofd4qx-feishu-careers",
    label: "斯坦德机器人官方招聘（飞书）",
    companyName: "斯坦德机器人",
  },
  {
    tenant: "qcraft",
    sourceKey: "qcraft-feishu-careers",
    label: "轻舟智航QCraft官方招聘（飞书）",
    companyName: "轻舟智航QCraft",
  },
  {
    tenant: "ulanzichina",
    sourceKey: "ulanzichina-feishu-careers",
    label: "深圳市唯迹科技有限公司官方招聘（飞书）",
    companyName: "深圳市唯迹科技有限公司",
  },
  {
    tenant: "meiyijia",
    sourceKey: "meiyijia-feishu-careers",
    label: "美宜佳控股有限公司官方招聘（飞书）",
    companyName: "美宜佳控股有限公司",
  },
];

export const FEISHU_SOURCES: readonly CareerSourceDefinition[] = FEISHU_SOURCE_SPECS.map(
  (spec) => ({
    source_key: spec.sourceKey,
    label: spec.label,
    kind: "company_careers",
    entry_url: feishuPortalUrl(spec.tenant),
    access: "http",
    enabled: true,
    notes: feishuSourceNotes(spec),
  }),
);

export function feishuSiteUrl(tenant: string): string {
  return `https://${tenant}.jobs.feishu.cn`;
}

export function feishuPortalUrl(tenant: string): string {
  return `${feishuSiteUrl(tenant)}/`;
}

export function buildFeishuListQuery(limit = PAGE_SIZE): string {
  return [
    "keyword=",
    `limit=${limit}`,
    "offset=0",
    "job_category_id_list=",
    "tag_id_list=",
    "location_code_list=",
    "subject_id_list=",
    "recruitment_id_list=",
    "portal_type=6",
    "job_function_id_list=",
    "storefront_id_list=",
    "portal_entrance=1",
  ].join("&");
}

export function buildFeishuListBody(offset: number, limit = PAGE_SIZE): Record<string, unknown> {
  return { limit, offset };
}

export interface FeishuJobSummary {
  readonly id: string;
  readonly title: string;
  readonly locations: readonly string[];
  readonly description: string | null;
  readonly requirement: string | null;
  readonly employmentType: EmploymentType;
  readonly publishedAt: string | null;
  readonly raw: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeId(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function normalizeLocations(value: unknown, fallback: unknown): string[] {
  const seen = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (isRecord(entry)) {
        const name = text(entry["name"]);
        if (name !== null) {
          seen.add(name);
        }
      } else {
        const name = text(entry);
        if (name !== null) {
          seen.add(name);
        }
      }
    }
  }
  if (isRecord(fallback)) {
    const name = text(fallback["name"]);
    if (name !== null) {
      seen.add(name);
    }
  }
  return [...seen];
}

/** 毫秒时间戳；零值、负数或明显未来时间都视为未设置。 */
export function parseFeishuPublishTime(value: unknown, nowMs = Date.now()): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  if (value > nowMs + 24 * 60 * 60 * 1000) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function recruitmentName(item: Record<string, unknown>): string | null {
  const recruitType = item["recruit_type"];
  if (!isRecord(recruitType)) {
    return text(recruitType);
  }
  const parent = recruitType["parent"];
  if (isRecord(parent)) {
    const parentName = text(parent["name"]);
    if (parentName !== null) {
      return parentName;
    }
  }
  return text(recruitType["name"]);
}

function mapEmploymentType(name: string | null): EmploymentType {
  if (name === null) {
    return "experienced";
  }
  if (name.includes("实习")) {
    return "internship";
  }
  if (name.includes("校招") || name.includes("校园")) {
    return "campus";
  }
  if (name.includes("社招") || name.includes("全职")) {
    return "experienced";
  }
  return "unknown";
}

function toSummary(item: Record<string, unknown>): FeishuJobSummary {
  const id = normalizeId(item["id"]);
  const title = text(item["title"]);
  if (id === null || title === null) {
    throw new ParseFailedError("飞书职位条目缺少 id / title");
  }
  return {
    id,
    title,
    locations: normalizeLocations(item["city_list"], item["city_info"]),
    description: text(item["description"]),
    requirement: text(item["requirement"]),
    employmentType: mapEmploymentType(recruitmentName(item)),
    publishedAt: parseFeishuPublishTime(item["publish_time"]),
    raw: item,
  };
}

export interface FeishuListPage {
  readonly summaries: readonly FeishuJobSummary[];
  readonly skipped: readonly string[];
  readonly total: number | null;
}

/** 信封层结构问题整页抛出；单条脏数据只跳过并记录原因。 */
export function parseFeishuListLenient(body: Buffer | string): FeishuListPage {
  let parsed: unknown;
  try {
    parsed = typeof body === "string" ? JSON.parse(body) : JSON.parse(body.toString("utf8"));
  } catch {
    throw new SchemaChangedError("飞书列表响应不是合法 JSON");
  }
  if (!isRecord(parsed)) {
    throw new SchemaChangedError("飞书列表响应不是对象");
  }
  const code = parsed["code"];
  if (Number(code) !== 0) {
    throw new SchemaChangedError(
      `飞书列表响应状态异常：code=${code === undefined ? "null" : String(code)}`,
    );
  }
  const data = parsed["data"];
  if (!isRecord(data)) {
    throw new SchemaChangedError("飞书列表响应缺少 data 对象");
  }
  const list = data["job_post_list"] ?? data["job_list"];
  if (!Array.isArray(list)) {
    throw new SchemaChangedError("飞书列表响应缺少 data.job_post_list 数组");
  }
  const total = typeof data["count"] === "number" ? data["count"] : null;
  if (list.length === 0 && total !== 0) {
    throw new EmptyResultError("飞书列表响应 job_post_list 为空数组");
  }
  const summaries: FeishuJobSummary[] = [];
  const skipped: string[] = [];
  for (const item of list) {
    if (!isRecord(item)) {
      skipped.push("飞书列表条目不是对象");
      continue;
    }
    try {
      summaries.push(toSummary(item));
    } catch (error) {
      if (!(error instanceof ParseFailedError)) {
        throw error;
      }
      skipped.push(error.message);
    }
  }
  return { summaries, skipped, total };
}

export function parseFeishuList(body: Buffer | string): FeishuJobSummary[] {
  return [...parseFeishuListLenient(body).summaries];
}

export interface FeishuCsrf {
  readonly token: string;
  readonly cookie: string;
  readonly fetchedAt: string;
}

export function parseFeishuCsrf(body: Buffer | string, headers: Readonly<Record<string, string>>): FeishuCsrf {
  let parsed: unknown;
  try {
    parsed = typeof body === "string" ? JSON.parse(body) : JSON.parse(body.toString("utf8"));
  } catch {
    throw new SchemaChangedError("飞书 CSRF 响应不是合法 JSON");
  }
  if (!isRecord(parsed) || !isRecord(parsed["data"])) {
    throw new SchemaChangedError("飞书 CSRF 响应缺少 data 对象");
  }
  const token = text(parsed["data"]["token"]);
  const setCookie = headers["set-cookie"] ?? "";
  const cookie = setCookie.split(";")[0]?.trim() ?? "";
  if (token === null || !cookie.startsWith(`${CSRF_COOKIE_NAME}=`)) {
    throw new SchemaChangedError("飞书 CSRF 响应缺少 token 或 atsx-csrf-token Cookie");
  }
  return { token, cookie, fetchedAt: new Date().toISOString() };
}

export interface FeishuRawJobContext {
  readonly sourceKey: string;
  readonly companyName: string;
  readonly portalUrl: string;
  readonly fetchedAt: string;
}

export function toFeishuRawJob(item: FeishuJobSummary, ctx: FeishuRawJobContext): RawCollectedJobV1 {
  const sections = [item.description, item.requirement].filter(
    (section): section is string => section !== null,
  );
  if (sections.length === 0) {
    throw new ParseFailedError(`飞书职位 ${item.id} 缺少职责与要求正文`, ctx.sourceKey);
  }
  return {
    schema_version: "1.0",
    source_key: ctx.sourceKey,
    source_job_id: item.id,
    company_name: ctx.companyName,
    title: item.title,
    official_url: ctx.portalUrl,
    raw_text: sections.join("\n\n"),
    raw_payload: item.raw,
    published_at: item.publishedAt,
    fetched_at: ctx.fetchedAt,
    collector_version: FEISHU_COLLECTOR_VERSION,
    hints: {
      role_family: "unknown",
      locations: [...item.locations],
      degree_raw: null,
      experience_raw: null,
      employment_type: item.employmentType,
      skill_terms: [],
    },
  };
}

export interface FeishuAdapterOptions {
  readonly tenant: string;
  readonly sourceKey: string;
  readonly companyName: string;
  readonly pageLimit?: number;
  readonly definition?: CareerSourceDefinition;
  readonly sleep?: (ms: number) => Promise<void>;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function classifyHttpStatus(status: number, sourceKey: string): void {
  if (status === 429) {
    throw new AccessBlockedError("rate_limit", "飞书列表响应 HTTP 429（触发限流）", sourceKey);
  }
  if (status === 401 || status === 403) {
    throw new AccessBlockedError("forbidden", `飞书列表响应 HTTP ${status}（禁止访问）`, sourceKey);
  }
  if (status === 405) {
    throw new AccessBlockedError("csrf_required", "飞书列表响应 HTTP 405（CSRF 令牌失效）", sourceKey);
  }
  if (status >= 500 && status <= 599) {
    throw new RequestTimeoutError(`飞书列表响应 HTTP ${status}（服务端错误，瞬态）`, sourceKey);
  }
}

function buildCsrfRequest(
  url: string,
  sourceKey: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return createPageRequest({
    url,
    sourceKey,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    method: "POST",
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
}

function buildListRequest(
  url: string,
  csrf: FeishuCsrf,
  offset: number,
  sourceKey: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return createPageRequest({
    url,
    sourceKey,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      cookie: csrf.cookie,
      "x-csrf-token": csrf.token,
    },
    body: JSON.stringify(buildFeishuListBody(offset)),
    ...(signal === undefined ? {} : { signal }),
  });
}

function attachSourceKey(error: unknown, sourceKey: string): unknown {
  if (
    !(error instanceof SchemaChangedError) &&
    !(error instanceof ParseFailedError) &&
    !(error instanceof EmptyResultError)
  ) {
    return error;
  }
  if (error.sourceKey !== undefined) {
    return error;
  }
  if (error instanceof SchemaChangedError) {
    return new SchemaChangedError(error.message, sourceKey);
  }
  if (error instanceof ParseFailedError) {
    return new ParseFailedError(error.message, sourceKey);
  }
  return new EmptyResultError(error.message, sourceKey);
}

export function createFeishuOfficialCareersAdapter(
  transport: FetchTransport,
  options: FeishuAdapterOptions,
): CareerSourceAdapter {
  const definition =
    options.definition ?? FEISHU_SOURCES.find((item) => item.source_key === options.sourceKey);
  if (definition === undefined) {
    throw new ConfigError(`来源 ${options.sourceKey} 未在 FEISHU_SOURCES 中登记`);
  }
  const defaultPageLimit = Math.max(1, Math.min(options.pageLimit ?? 1, MAX_PAGE_LIMIT));
  const csrfUrl = `${feishuSiteUrl(options.tenant)}${FEISHU_CSRF_PATH}`;
  const listUrl = `${feishuSiteUrl(options.tenant)}${FEISHU_LIST_PATH}?${buildFeishuListQuery()}`;
  const portalUrl = feishuPortalUrl(options.tenant);
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return {
    definition,
    async collect(
      signal?: AbortSignal,
      callOptions?: CareerCollectOptions,
    ): Promise<CareerCollectResult> {
      const pageLimit = Math.max(
        1,
        Math.min(callOptions?.pageLimit ?? defaultPageLimit, MAX_PAGE_LIMIT),
      );
      if (isAborted(signal)) {
        throw new DOMException("采集被取消", "AbortError");
      }
      const csrfResponse = await transport.fetchPage(
        buildCsrfRequest(csrfUrl, definition.source_key, signal),
      );
      classifyHttpStatus(csrfResponse.status, definition.source_key);
      let csrf: FeishuCsrf;
      try {
        csrf = parseFeishuCsrf(csrfResponse.body, csrfResponse.headers);
      } catch (error) {
        throw attachSourceKey(error, definition.source_key);
      }

      const jobs: RawCollectedJobV1[] = [];
      const skipped: string[] = [];
      const seenJobIds = new Set<string>();
      let coveredPages = 0;
      let totalJobs: number | null = null;
      for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
        if (isAborted(signal)) {
          throw new DOMException("采集被取消", "AbortError");
        }
        if (pageIndex > 0) {
          await sleep(MIN_INTERVAL_MS);
        }
        const response = await transport.fetchPage(
          buildListRequest(
            listUrl,
            csrf,
            pageIndex * PAGE_SIZE,
            definition.source_key,
            signal,
          ),
        );
        classifyHttpStatus(response.status, definition.source_key);
        let page: FeishuListPage;
        try {
          page = parseFeishuListLenient(response.body);
        } catch (error) {
          if (pageIndex > 0 && error instanceof EmptyResultError) {
            coveredPages = pageIndex + 1;
            break;
          }
          throw attachSourceKey(error, definition.source_key);
        }
        coveredPages = pageIndex + 1;
        if (page.total !== null) {
          totalJobs = page.total;
        }
        skipped.push(...page.skipped);
        for (const summary of page.summaries) {
          if (isAborted(signal)) {
            throw new DOMException("采集被取消", "AbortError");
          }
          if (seenJobIds.has(summary.id)) {
            continue;
          }
          try {
            const job = toFeishuRawJob(summary, {
              sourceKey: definition.source_key,
              companyName: options.companyName,
              portalUrl,
              fetchedAt: response.fetchedAt,
            });
            seenJobIds.add(summary.id);
            jobs.push(job);
          } catch (error) {
            if (!(error instanceof ParseFailedError)) {
              throw error;
            }
            skipped.push(error.message);
          }
        }
        if (totalJobs !== null && coveredPages * PAGE_SIZE >= totalJobs) {
          break;
        }
      }
      if (jobs.length === 0 && skipped.length > 0) {
        throw new ParseFailedError(
          `飞书采集 0 条产出，跳过 ${skipped.length} 条脏数据，拒绝静默丢弃：${skipped.slice(0, 3).join("; ")}`,
          definition.source_key,
        );
      }
      const totalPages = totalJobs === null ? null : Math.ceil(totalJobs / PAGE_SIZE);
      return {
        jobs,
        coverage: {
          covered_pages: coveredPages,
          total_pages: totalPages,
          covered_jobs: jobs.length,
          total_jobs: totalJobs,
          complete:
            skipped.length > 0
              ? false
              : totalPages === null
                ? null
                : coveredPages >= totalPages && jobs.length === totalJobs,
        },
      };
    },
  };
}
