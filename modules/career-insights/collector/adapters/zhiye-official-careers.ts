import { beijingAt } from "@aihot/contracts/time";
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
 * 北森 zhiye 平台社招列表适配器。
 *
 * 86 家企业共用同一套公开 JSON 接口（匿名可用、无 Cookie / Token / 签名）：
 * `POST https://<tenant>.zhiye.com/api/Jobad/GetJobAdPageList`，社招 = `Category: ["1"]`。
 * 列表条目已含职责（`Duty`）、要求（`Require`）、城市（`LocNames`）、发布时间（`PostDate`），
 * 因此单页只发一次请求，不逐条取详情。平台未提供稳定的单条职位详情 URL，
 * `official_url` 统一使用官方社招列表页，岗位级唯一性由 `source_job_id` 保证。
 */
export const ZHIYE_COLLECTOR_VERSION = "collector/0.2.0";

export const ZHIYE_LIST_PATH = "/api/Jobad/GetJobAdPageList";

export const ZHIYE_DISPLAY_FIELDS: readonly string[] = [
  "Category", "Kind", "LocId", "PostDate", "ClassificationOne",
  "ClassificationTwo", "Org", "Salary", "Degree", "YearsOfWorking", "WorkTime",
];

const PAGE_SIZE = 20;
const MAX_PAGE_LIMIT = 20;
const PAGE_TIMEOUT_MS = 20_000;
const MIN_INTERVAL_MS = 1_000;
const POST_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})/;
const EMPTY_POST_DATE_PREFIX = "0001-01-01";
function sparseSourceNote(spec: ZhiyeSourceSpec, jobCount: number): string {
  const base = `在招岗位极少（${jobCount} 条）`;
  return spec.sparseEmptyPageSample ? `${base}，样本中空页属真实响应。` : `${base}。`;
}

function zhiyeSourceNotes(spec: ZhiyeSourceSpec): string {
  const base = `北森 zhiye 门户公开社招 JSON（POST /api/Jobad/GetJobAdPageList，匿名可用，无 Cookie/Token/签名），列表条目即含职责与要求；平台未提供稳定单条详情 URL，official_url 统一为官方社招列表页 ${zhiyeJobsPageUrl(spec.tenant)}，岗位级唯一性由 source_job_id 保证。校招 Category=["2"] 暂不采集。`;
  const withSparse =
    spec.sparseJobCount === undefined
      ? base
      : `${base}${sparseSourceNote(spec, spec.sparseJobCount)}`;
  return spec.extra_notes === undefined ? withSparse : `${withSparse}${spec.extra_notes}`;
}

export interface ZhiyeSourceSpec {
  readonly sourceKey: string;
  readonly tenant: string;
  readonly companyName: string;
  readonly label: string;
  /** 在招岗位条数（实测 Count）；仅稀疏源声明，notes 据此标注。 */
  readonly sparseJobCount?: number;
  /** 样本目录中确实落盘了 `Data=[]` 的空页响应；仅此类源在 notes 声明空页为真实响应。 */
  readonly sparseEmptyPageSample?: boolean;
  /** 站点主体证据等补充说明，追加在 notes 末尾；无则省略。 */
  readonly extra_notes?: string;
}

/**
 * zhiye 源的 `(sourceKey, tenant, companyName)` 三元组唯一事实来源：
 * `registry.ts` 与本模块的 `ZHIYE_SOURCES` 均从此取值，不得各自硬编码。
 * 顺序与 C-REGISTRY@1 固定清单一致。
 */
export const ZHIYE_SOURCE_SPECS: readonly ZhiyeSourceSpec[] = [
  {
    tenant: "iflytek",
    sourceKey: "iflytek-official-careers",
    label: "科大讯飞官方招聘",
    companyName: "科大讯飞",
  },
  {
    tenant: "dahua",
    sourceKey: "dahua-official-careers",
    label: "大华股份官方招聘",
    companyName: "浙江大华技术股份有限公司",
  },
  {
    tenant: "inovance",
    sourceKey: "inovance-official-careers",
    label: "汇川技术官方招聘",
    companyName: "汇川技术",
  },
  {
    tenant: "sunwoda",
    sourceKey: "sunwoda-official-careers",
    label: "欣旺达官方招聘",
    companyName: "欣旺达",
  },
  {
    tenant: "boe",
    sourceKey: "boe-official-careers",
    label: "京东方官方招聘",
    companyName: "京东方",
  },
  {
    tenant: "sugon",
    sourceKey: "sugon-official-careers",
    label: "中科曙光官方招聘",
    companyName: "中科曙光",
  },
  {
    tenant: "h3c",
    sourceKey: "h3c-official-careers",
    label: "新华三官方招聘",
    companyName: "新华三",
  },
  {
    tenant: "mindray",
    sourceKey: "mindray-official-careers",
    label: "迈瑞医疗官方招聘",
    companyName: "迈瑞医疗",
  },
  {
    tenant: "united-imaging",
    sourceKey: "united-imaging-official-careers",
    label: "联影医疗官方招聘",
    companyName: "联影医疗",
  },
  {
    tenant: "invt",
    sourceKey: "invt-official-careers",
    label: "英威腾官方招聘",
    companyName: "英威腾",
  },
  {
    tenant: "sany",
    sourceKey: "sany-official-careers",
    label: "三一重工官方招聘",
    companyName: "三一重工",
  },
  {
    tenant: "venustech",
    sourceKey: "venustech-official-careers",
    label: "启明星辰官方招聘",
    companyName: "启明星辰",
  },
  {
    tenant: "xinje",
    sourceKey: "xinje-official-careers",
    label: "信捷电气官方招聘",
    companyName: "信捷电气",
  },
  {
    tenant: "roborock",
    sourceKey: "roborock-official-careers",
    label: "石头科技官方招聘",
    companyName: "石头科技",
  },
  {
    tenant: "dreame",
    sourceKey: "dreame-official-careers",
    label: "追觅科技官方招聘",
    companyName: "追觅科技",
  },
  {
    tenant: "aac",
    sourceKey: "aac-official-careers",
    label: "瑞声科技官方招聘",
    companyName: "瑞声科技",
  },
  {
    tenant: "piotech",
    sourceKey: "piotech-official-careers",
    label: "拓荆科技官方招聘",
    companyName: "拓荆科技",
  },
  {
    tenant: "siasun",
    sourceKey: "siasun-official-careers",
    label: "新松机器人官方招聘",
    companyName: "新松机器人",
  },
  {
    tenant: "efort",
    sourceKey: "efort-official-careers",
    label: "埃夫特官方招聘",
    companyName: "埃夫特",
  },
  {
    tenant: "hopewind",
    sourceKey: "hopewind-official-careers",
    label: "禾望电气官方招聘",
    companyName: "禾望电气",
  },
  {
    tenant: "sofarsolar",
    sourceKey: "sofarsolar-official-careers",
    label: "首航新能源官方招聘",
    companyName: "首航新能源",
  },
  {
    tenant: "deye",
    sourceKey: "deye-official-careers",
    label: "德业股份官方招聘",
    companyName: "德业股份",
  },
  {
    tenant: "chipone",
    sourceKey: "chipone-official-careers",
    label: "集创北方官方招聘",
    companyName: "集创北方",
  },
  {
    tenant: "mornsun",
    sourceKey: "mornsun-official-careers",
    label: "金升阳官方招聘",
    companyName: "金升阳",
  },
  {
    tenant: "unitree",
    sourceKey: "unitree-official-careers",
    label: "宇树科技官方招聘",
    companyName: "宇树科技",
  },
  {
    tenant: "maxscend",
    sourceKey: "maxscend-official-careers",
    label: "卓胜微电子官方招聘",
    companyName: "卓胜微电子",
  },
  {
    tenant: "chipsea",
    sourceKey: "chipsea-official-careers",
    label: "芯海科技官方招聘",
    companyName: "芯海科技",
  },
  {
    tenant: "delixi",
    sourceKey: "delixi-official-careers",
    label: "德力西官方招聘",
    companyName: "德力西",
  },
  {
    tenant: "tengen",
    sourceKey: "tengen-official-careers",
    label: "天正电气官方招聘",
    companyName: "天正电气",
  },
  {
    tenant: "goldwind",
    sourceKey: "goldwind-official-careers",
    label: "金风科技官方招聘",
    companyName: "金风科技",
  },
  {
    tenant: "wetown",
    sourceKey: "wetown-official-careers",
    label: "威腾电气集团官方招聘",
    companyName: "威腾电气集团",
  },
  {
    tenant: "cicc",
    sourceKey: "cicc-official-careers",
    label: "中金公司官方招聘",
    companyName: "中金公司",
  },
  {
    tenant: "guosen",
    sourceKey: "guosen-official-careers",
    label: "国信证券官方招聘",
    companyName: "国信证券",
  },
  {
    tenant: "iqiyi",
    sourceKey: "iqiyi-official-careers",
    label: "爱奇艺线下业务官方招聘",
    companyName: "爱奇艺线下业务",
  },
  {
    tenant: "dptech",
    sourceKey: "dptech-official-careers",
    label: "迪普科技官方招聘",
    companyName: "杭州迪普科技股份有限公司",
  },
  {
    tenant: "topsec",
    sourceKey: "topsec-official-careers",
    label: "天融信官方招聘",
    companyName: "天融信科技集团",
  },
  {
    tenant: "zhonghuan",
    sourceKey: "zhonghuan-official-careers",
    label: "TCL中环官方招聘",
    companyName: "TCL中环",
  },
  {
    tenant: "edan",
    sourceKey: "edan-official-careers",
    label: "理邦仪器官方招聘",
    companyName: "理邦仪器",
  },
  {
    tenant: "jaka",
    sourceKey: "jaka-official-careers",
    label: "节卡机器人官方招聘",
    companyName: "节卡机器人",
  },
  {
    tenant: "eoptolink",
    sourceKey: "eoptolink-official-careers",
    label: "新易盛官方招聘",
    companyName: "成都新易盛通信技术股份有限公司",
  },
  {
    tenant: "medcaptain",
    sourceKey: "medcaptain-official-careers",
    label: "麦科田医疗官方招聘",
    companyName: "麦科田医疗",
  },
  {
    tenant: "siglent",
    sourceKey: "siglent-official-careers",
    label: "鼎阳科技官方招聘",
    companyName: "鼎阳科技",
  },
  {
    tenant: "mininglamp",
    sourceKey: "mininglamp-official-careers",
    label: "明略科技官方招聘",
    companyName: "明略科技",
  },
  {
    tenant: "rokid",
    sourceKey: "rokid-official-careers",
    label: "Rokid官方招聘",
    companyName: "Rokid",
    extra_notes: "站点 title 泛化为『招聘官网』，以页面正文（Rokid/杭州灵伴科技）与样本岗位二次确认。",
  },
  {
    tenant: "unisound",
    sourceKey: "unisound-official-careers",
    label: "云知声官方招聘",
    companyName: "云知声",
  },
  {
    tenant: "hellobike",
    sourceKey: "hellobike-official-careers",
    label: "哈啰官方招聘",
    companyName: "上海哈啰普惠科技有限公司",
  },
  {
    tenant: "nexchip",
    sourceKey: "nexchip-official-careers",
    label: "晶合集成官方招聘",
    companyName: "合肥晶合集成电路股份有限公司",
  },
  {
    tenant: "pylontech",
    sourceKey: "pylontech-official-careers",
    label: "中兴派能官方招聘",
    companyName: "中兴派能",
  },
  {
    tenant: "dobot",
    sourceKey: "dobot-official-careers",
    label: "越疆机器人官方招聘",
    companyName: "越疆机器人",
  },
  {
    tenant: "infypower",
    sourceKey: "infypower-official-careers",
    label: "英飞源官方招聘",
    companyName: "英飞源",
  },
  {
    tenant: "joulwatt",
    sourceKey: "joulwatt-official-careers",
    label: "杰华特官方招聘",
    companyName: "杰华特",
  },
  {
    tenant: "ucloud",
    sourceKey: "ucloud-official-careers",
    label: "UCloud官方招聘",
    companyName: "UCloud",
  },
  {
    tenant: "beisen",
    sourceKey: "beisen-official-careers",
    label: "北森官方招聘",
    companyName: "北森",
  },
  {
    tenant: "fxiaoke",
    sourceKey: "fxiaoke-official-careers",
    label: "纷享销客官方招聘",
    companyName: "纷享销客",
  },
  {
    tenant: "autochips",
    sourceKey: "autochips-official-careers",
    label: "杰发科技官方招聘",
    companyName: "杰发科技",
  },
  {
    tenant: "bestechnic",
    sourceKey: "bestechnic-official-careers",
    label: "恒玄科技官方招聘",
    companyName: "恒玄科技",
  },
  {
    tenant: "biwin",
    sourceKey: "biwin-official-careers",
    label: "佰维存储官方招聘",
    companyName: "佰维存储",
  },
  {
    tenant: "cxmt",
    sourceKey: "cxmt-official-careers",
    label: "长鑫存储官方招聘",
    companyName: "长鑫存储",
  },
  {
    tenant: "longsys",
    sourceKey: "longsys-official-careers",
    label: "江波龙官方招聘",
    companyName: "江波龙",
  },
  {
    tenant: "nanxin",
    sourceKey: "nanxin-official-careers",
    label: "南芯半导体官方招聘",
    companyName: "南芯半导体",
  },
  {
    tenant: "risen",
    sourceKey: "risen-official-careers",
    label: "东方日升官方招聘",
    companyName: "东方日升",
    sparseJobCount: 4,
    sparseEmptyPageSample: true,
  },
  {
    tenant: "tongwei",
    sourceKey: "tongwei-official-careers",
    label: "通威股份官方招聘",
    companyName: "通威股份",
  },
  {
    tenant: "ymtc",
    sourceKey: "ymtc-official-careers",
    label: "长江存储官方招聘",
    companyName: "长江存储",
  },
  {
    tenant: "aqara",
    sourceKey: "aqara-official-careers",
    label: "绿米联创官方招聘",
    companyName: "绿米联创",
  },
  {
    tenant: "awinic",
    sourceKey: "awinic-official-careers",
    label: "艾为电子官方招聘",
    companyName: "艾为电子",
  },
  {
    tenant: "digitalchina",
    sourceKey: "digitalchina-official-careers",
    label: "神州数码官方招聘",
    companyName: "神州数码",
  },
  {
    tenant: "snibe",
    sourceKey: "snibe-official-careers",
    label: "新产业生物官方招聘",
    companyName: "新产业生物",
  },
  {
    tenant: "yusys",
    sourceKey: "yusys-official-careers",
    label: "宇信科技官方招聘",
    companyName: "宇信科技",
  },
  {
    tenant: "leapmotor",
    sourceKey: "leapmotor-official-careers",
    label: "零跑汽车官方招聘",
    companyName: "零跑汽车",
  },
  {
    tenant: "sunlord",
    sourceKey: "sunlord-official-careers",
    label: "南京商络电子官方招聘",
    companyName: "南京商络电子股份有限公司",
  },
  {
    tenant: "winline",
    sourceKey: "winline-official-careers",
    label: "永联科技官方招聘",
    companyName: "深圳永联科技股份有限公司",
  },
  {
    tenant: "changan",
    sourceKey: "changan-official-careers",
    label: "长安汽车官方招聘",
    companyName: "长安汽车",
  },
  {
    tenant: "chery",
    sourceKey: "chery-official-careers",
    label: "奇瑞汽车官方招聘",
    companyName: "奇瑞汽车",
  },
  {
    tenant: "wondershare",
    sourceKey: "wondershare-official-careers",
    label: "万兴科技官方招聘",
    companyName: "万兴科技",
  },
  {
    tenant: "jmc",
    sourceKey: "jmc-official-careers",
    label: "江铃汽车官方招聘",
    companyName: "江铃汽车",
  },
  {
    tenant: "fibocom",
    sourceKey: "fibocom-official-careers",
    label: "广和通官方招聘",
    companyName: "广和通",
  },
  {
    tenant: "neoway",
    sourceKey: "neoway-official-careers",
    label: "有方科技官方招聘",
    companyName: "有方科技",
  },
  {
    tenant: "zhihuiya",
    sourceKey: "zhihuiya-official-careers",
    label: "智慧芽官方招聘",
    companyName: "智慧芽",
  },
  {
    tenant: "advantech",
    sourceKey: "advantech-official-careers",
    label: "研华科技官方招聘",
    companyName: "研华科技",
  },
  {
    tenant: "liteon2",
    sourceKey: "liteon2-official-careers",
    label: "光宝科技官方招聘",
    companyName: "光宝科技",
  },
  {
    tenant: "cosmx",
    sourceKey: "cosmx-official-careers",
    label: "珠海冠宇官方招聘",
    companyName: "珠海冠宇",
  },
  {
    tenant: "apsystems",
    sourceKey: "apsystems-official-careers",
    label: "领储宇能官方招聘",
    companyName: "领储宇能科技有限公司",
    sparseJobCount: 1,
    sparseEmptyPageSample: true,
  },
  {
    tenant: "benq",
    sourceKey: "benq-official-careers",
    label: "明基BenQ官方招聘",
    companyName: "明基BenQ",
    sparseJobCount: 3,
    sparseEmptyPageSample: true,
  },
  {
    tenant: "hwatsing",
    sourceKey: "hwatsing-official-careers",
    label: "华海清科官方招聘",
    companyName: "华海清科",
    sparseJobCount: 1,
  },
  {
    tenant: "amphenol",
    sourceKey: "amphenol-official-careers",
    label: "安费诺光纤官方招聘",
    companyName: "安费诺光纤技术(深圳)有限公司",
    sparseJobCount: 1,
  },
  {
    tenant: "sosen",
    sourceKey: "sosen-official-careers",
    label: "崧盛电子官方招聘",
    companyName: "深圳市崧盛电子股份有限公司",
    sparseJobCount: 1,
  },
  {
    tenant: "ginlong",
    sourceKey: "ginlong-official-careers",
    label: "锦浪科技官方招聘",
    companyName: "锦浪科技",
  },
  {
    tenant: "enpower",
    sourceKey: "enpower-official-careers",
    label: "英搏尔官方招聘",
    companyName: "英搏尔",
  },
  {
    tenant: "sciyon",
    sourceKey: "sciyon-official-careers",
    label: "科远智慧官方招聘",
    companyName: "科远智慧",
  },
  {
    tenant: "estun1",
    sourceKey: "estun1-official-careers",
    label: "埃斯顿官方招聘",
    companyName: "埃斯顿",
  },
  {
    tenant: "zdldoa1",
    sourceKey: "zdldoa1-official-careers",
    label: "中大力德官方招聘",
    companyName: "中大力德",
  },
  {
    tenant: "hyxipower",
    sourceKey: "hyxipower-official-careers",
    label: "华昱欣官方招聘",
    companyName: "华昱欣",
  },
  {
    tenant: "sigmastar",
    sourceKey: "sigmastar-official-careers",
    label: "星宸科技官方招聘",
    companyName: "星宸科技",
  },
  {
    tenant: "novastar",
    sourceKey: "novastar-official-careers",
    label: "诺瓦星云官方招聘",
    companyName: "诺瓦星云",
  },
  {
    tenant: "ikingtec",
    sourceKey: "ikingtec-official-careers",
    label: "云圣智能官方招聘",
    companyName: "云圣智能",
  },
  {
    tenant: "fscut",
    sourceKey: "fscut-official-careers",
    label: "柏楚电子官方招聘",
    companyName: "柏楚电子",
  },
  {
    tenant: "neusoft1",
    sourceKey: "neusoft1-official-careers",
    label: "东软云科技官方招聘",
    companyName: "东软云科技",
  },
  {
    tenant: "goke1",
    sourceKey: "goke1-official-careers",
    label: "国科微官方招聘",
    companyName: "国科微",
  },
  {
    tenant: "thunisoft",
    sourceKey: "thunisoft-official-careers",
    label: "华宇软件官方招聘",
    companyName: "华宇软件",
  },
  {
    tenant: "arcvideo",
    sourceKey: "arcvideo-official-careers",
    label: "当虹科技官方招聘",
    companyName: "当虹科技",
  },
  {
    tenant: "mthreads",
    sourceKey: "mthreads-official-careers",
    label: "摩尔线程官方招聘",
    companyName: "摩尔线程",
  },
  {
    tenant: "vastaitech",
    sourceKey: "vastaitech-official-careers",
    label: "瀚博半导体官方招聘",
    companyName: "瀚博半导体",
  },
  {
    tenant: "transsion",
    sourceKey: "transsion-official-careers",
    label: "传音控股官方招聘",
    companyName: "传音控股",
  },
  {
    tenant: "hisense1",
    sourceKey: "hisense1-official-careers",
    label: "海信集团官方招聘",
    companyName: "海信集团",
  },
  {
    tenant: "gotion",
    sourceKey: "gotion-official-careers",
    label: "国轩高科官方招聘",
    companyName: "国轩高科",
  },
  {
    tenant: "amlogicsh",
    sourceKey: "amlogicsh-official-careers",
    label: "晶晨半导体官方招聘",
    companyName: "晶晨半导体",
  },
  {
    tenant: "lcfc",
    sourceKey: "lcfc-official-careers",
    label: "联宝科技官方招聘",
    companyName: "联宝科技",
  },
  {
    tenant: "vmax",
    sourceKey: "vmax-official-careers",
    label: "威迈斯官方招聘",
    companyName: "威迈斯",
  },
  {
    tenant: "tgood",
    sourceKey: "tgood-official-careers",
    label: "特锐德官方招聘",
    companyName: "特锐德",
  },
  {
    tenant: "sf-auto1",
    sourceKey: "sf-auto1-official-careers",
    label: "四方继保官方招聘",
    companyName: "四方继保",
  },
  {
    tenant: "ubtrobot",
    sourceKey: "ubtrobot-official-careers",
    label: "优必选科技官方招聘",
    companyName: "优必选科技",
  },
  {
    tenant: "bozhon3",
    sourceKey: "bozhon3-official-careers",
    label: "博众精工官方招聘",
    companyName: "博众精工",
  },
  {
    tenant: "hairobotics",
    sourceKey: "hairobotics-official-careers",
    label: "海柔创新官方招聘",
    companyName: "海柔创新",
  },
  {
    tenant: "casco",
    sourceKey: "casco-official-careers",
    label: "卡斯柯官方招聘",
    companyName: "卡斯柯",
  },
  {
    tenant: "yealink",
    sourceKey: "yealink-official-careers",
    label: "亿联网络官方招聘",
    companyName: "亿联网络",
  },
  {
    tenant: "envicool",
    sourceKey: "envicool-official-careers",
    label: "英维克官方招聘",
    companyName: "英维克",
  },
  {
    tenant: "tica",
    sourceKey: "tica-official-careers",
    label: "天加环境官方招聘",
    companyName: "天加环境",
  },
  {
    tenant: "simic1",
    sourceKey: "simic1-official-careers",
    label: "新微半导体官方招聘",
    companyName: "新微半导体",
  },
  {
    tenant: "crystal-optech1",
    sourceKey: "crystal-optech1-official-careers",
    label: "水晶光电官方招聘",
    companyName: "水晶光电",
  },
  {
    tenant: "unilumin",
    sourceKey: "unilumin-official-careers",
    label: "洲明科技官方招聘",
    companyName: "洲明科技",
  },
  {
    tenant: "yeestor",
    sourceKey: "yeestor-official-careers",
    label: "得一微电子官方招聘",
    companyName: "得一微电子",
  },
  {
    tenant: "geehy",
    sourceKey: "geehy-official-careers",
    label: "极海微电子官方招聘",
    companyName: "极海微电子",
  },
  {
    tenant: "neway",
    sourceKey: "neway-official-careers",
    label: "纽威阀门官方招聘",
    companyName: "纽威阀门",
  },
  {
    tenant: "jsxiechang",
    sourceKey: "jsxiechang-official-careers",
    label: "协昌科技官方招聘",
    companyName: "协昌科技",
  },
  {
    tenant: "kotei",
    sourceKey: "kotei-official-careers",
    label: "光庭信息官方招聘",
    companyName: "光庭信息",
  },
  {
    tenant: "shukun",
    sourceKey: "shukun-official-careers",
    label: "数坤科技官方招聘",
    companyName: "数坤科技",
  },
  {
    tenant: "esign",
    sourceKey: "esign-official-careers",
    label: "杭州天谷信息科技有限公司官方招聘",
    companyName: "杭州天谷信息科技有限公司",
  },
  {
    tenant: "istarshine",
    sourceKey: "istarshine-official-careers",
    label: "智慧星光官方招聘",
    companyName: "智慧星光",
  },
  {
    tenant: "huifu",
    sourceKey: "huifu-official-careers",
    label: "汇付天下官方招聘",
    companyName: "汇付天下",
  },
  {
    tenant: "2345",
    sourceKey: "2345-official-careers",
    label: "二三四五官方招聘",
    companyName: "二三四五",
  },
  {
    tenant: "bosssoft",
    sourceKey: "bosssoft-official-careers",
    label: "博思软件官方招聘",
    companyName: "博思软件",
  },
  {
    tenant: "sunwayworld",
    sourceKey: "sunwayworld-official-careers",
    label: "三维天地官方招聘",
    companyName: "三维天地",
  },
  {
    tenant: "shouqianba",
    sourceKey: "shouqianba-official-careers",
    label: "收钱吧官方招聘",
    companyName: "收钱吧",
  },
  {
    tenant: "comlan",
    sourceKey: "comlan-official-careers",
    label: "昆仑联通官方招聘",
    companyName: "昆仑联通",
  },
  {
    tenant: "huicecom",
    sourceKey: "huicecom-official-careers",
    label: "掌上先机官方招聘",
    companyName: "掌上先机",
  },
  {
    tenant: "nstc",
    sourceKey: "nstc-official-careers",
    label: "九恒星官方招聘",
    companyName: "九恒星",
    sparseJobCount: 3,
  },
  {
    tenant: "bestlink",
    sourceKey: "bestlink-official-careers",
    label: "嘉环科技官方招聘",
    companyName: "嘉环科技",
    sparseJobCount: 3,
  },
  {
    tenant: "cudt",
    sourceKey: "cudt-official-careers",
    label: "联通数科官方招聘",
    companyName: "联通数科",
  },
  {
    tenant: "baicgroup",
    sourceKey: "baicgroup-official-careers",
    label: "北汽集团官方招聘",
    companyName: "北汽集团",
  },
  {
    tenant: "gacrnd",
    sourceKey: "gacrnd-official-careers",
    label: "广汽集团官方招聘",
    companyName: "广汽集团",
  },
  {
    tenant: "changhongit",
    sourceKey: "changhongit-official-careers",
    label: "长虹佳华官方招聘",
    companyName: "长虹佳华",
  },
  {
    tenant: "jinbei",
    sourceKey: "jinbei-official-careers",
    label: "金杯电工官方招聘",
    companyName: "金杯电工",
  },
  {
    tenant: "hyramon",
    sourceKey: "hyramon-official-careers",
    label: "衡阳镭目官方招聘",
    companyName: "衡阳镭目",
  },
  {
    tenant: "qingan",
    sourceKey: "qingan-official-careers",
    label: "庆安集团官方招聘",
    companyName: "庆安集团",
  },
  {
    tenant: "huace",
    sourceKey: "huace-official-careers",
    label: "华测导航官方招聘",
    companyName: "华测导航",
    sparseJobCount: 1,
  },
  {
    tenant: "nlscan",
    sourceKey: "nlscan-official-careers",
    label: "新大陆自动识别官方招聘",
    companyName: "新大陆自动识别",
  },
  {
    tenant: "milesight",
    sourceKey: "milesight-official-careers",
    label: "星纵物联官方招聘",
    companyName: "星纵物联",
  },
  {
    tenant: "yeastar",
    sourceKey: "yeastar-official-careers",
    label: "星纵数字官方招聘",
    companyName: "星纵数字",
  },
  {
    tenant: "xablt",
    sourceKey: "xablt-official-careers",
    label: "铂力特官方招聘",
    companyName: "铂力特",
  },
  {
    tenant: "minotech",
    sourceKey: "minotech-official-careers",
    label: "明珞官方招聘",
    companyName: "明珞",
  },
  {
    tenant: "etmade1",
    sourceKey: "etmade1-official-careers",
    label: "易天股份官方招聘",
    companyName: "易天股份",
  },
  {
    tenant: "peninsulalaser",
    sourceKey: "peninsulalaser-official-careers",
    label: "半岛医疗官方招聘",
    companyName: "半岛医疗",
  },
  {
    tenant: "highstar",
    sourceKey: "highstar-official-careers",
    label: "海四达电源官方招聘",
    companyName: "海四达电源",
  },
  {
    tenant: "aikosolar",
    sourceKey: "aikosolar-official-careers",
    label: "爱旭太阳能官方招聘",
    companyName: "爱旭太阳能",
  },
  {
    tenant: "himile1",
    sourceKey: "himile1-official-careers",
    label: "豪迈集团官方招聘",
    companyName: "豪迈集团",
  },
  {
    tenant: "chinacuc",
    sourceKey: "chinacuc-official-careers",
    label: "中国联合工程官方招聘",
    companyName: "中国联合工程",
  },
  {
    tenant: "gangyan",
    sourceKey: "gangyan-official-careers",
    label: "中国钢研官方招聘",
    companyName: "中国钢研",
  },
  {
    tenant: "cnnc",
    sourceKey: "cnnc-official-careers",
    label: "中核集团官方招聘",
    companyName: "中核集团",
  },
  {
    tenant: "pensun",
    sourceKey: "pensun-official-careers",
    label: "鹏新旭官方招聘",
    companyName: "鹏新旭",
  },
  {
    tenant: "infore",
    sourceKey: "infore-official-careers",
    label: "盈峰集团官方招聘",
    companyName: "盈峰集团",
  },
  {
    tenant: "td-tech",
    sourceKey: "td-tech-official-careers",
    label: "鼎桥技术官方招聘",
    companyName: "鼎桥技术",
  },
  {
    tenant: "imart360",
    sourceKey: "imart360-official-careers",
    label: "震坤行官方招聘",
    companyName: "震坤行",
  },
  {
    tenant: "swaysure",
    sourceKey: "swaysure-official-careers",
    label: "昇维旭官方招聘",
    companyName: "昇维旭",
  },
  {
    tenant: "ddmc",
    sourceKey: "ddmc-official-careers",
    label: "上海壹佰米网络科技有限公司官方招聘",
    companyName: "上海壹佰米网络科技有限公司",
  },
  {
    tenant: "shsus",
    sourceKey: "shsus-official-careers",
    label: "康恒环境官方招聘",
    companyName: "康恒环境",
  },
  {
    tenant: "huizhong",
    sourceKey: "huizhong-official-careers",
    label: "汇中仪表官方招聘",
    companyName: "汇中仪表",
  },
  {
    tenant: "jasic",
    sourceKey: "jasic-official-careers",
    label: "佳士科技官方招聘",
    companyName: "佳士科技",
  },
  {
    tenant: "genomics",
    sourceKey: "genomics-official-careers",
    label: "华大BGI官方招聘",
    companyName: "华大BGI",
  },
  {
    tenant: "utpower",
    sourceKey: "utpower-official-careers",
    label: "优特电力官方招聘",
    companyName: "优特电力",
    sparseJobCount: 1,
  },
  {
    tenant: "womcompany",
    sourceKey: "womcompany-official-careers",
    label: "皖能运检官方招聘",
    companyName: "皖能运检",
    sparseJobCount: 3,
  },
  {
    tenant: "zdwp",
    sourceKey: "zdwp-official-careers",
    label: "浙江省水利水电勘测设计院官方招聘",
    companyName: "浙江省水利水电勘测设计院",
    sparseJobCount: 2,
  },
  {
    tenant: "hzhg",
    sourceKey: "hzhg-official-careers",
    label: "杭港地铁官方招聘",
    companyName: "杭港地铁",
  },
  {
    tenant: "hdec",
    sourceKey: "hdec-official-careers",
    label: "华东勘测设计研究院官方招聘",
    companyName: "华东勘测设计研究院",
  },
  {
    tenant: "h618",
    sourceKey: "h618-official-careers",
    label: "航空工业自控所官方招聘",
    companyName: "航空工业自控所",
  },
  {
    tenant: "bomc1",
    sourceKey: "bomc1-official-careers",
    label: "上海电驱动官方招聘",
    companyName: "上海电驱动",
  },
  {
    tenant: "bomc8",
    sourceKey: "bomc8-official-careers",
    label: "浩燃科技官方招聘",
    companyName: "浩燃科技",
  },
  {
    tenant: "adaps-ph",
    sourceKey: "adaps-ph-official-careers",
    label: "灵明光子官方招聘",
    companyName: "灵明光子",
    sparseJobCount: 3,
  },
  {
    tenant: "bsthr",
    sourceKey: "bsthr-official-careers",
    label: "黑芝麻智能官方招聘",
    companyName: "黑芝麻智能",
    sparseJobCount: 2,
  },
  {
    tenant: "laiye",
    sourceKey: "laiye-official-careers",
    label: "来也科技官方招聘",
    companyName: "来也科技",
    sparseJobCount: 2,
  },
  {
    tenant: "truking",
    sourceKey: "truking-official-careers",
    label: "楚天科技官方招聘",
    companyName: "楚天科技",
    sparseJobCount: 1,
  },
  {
    tenant: "hsglaser",
    sourceKey: "hsglaser-official-careers",
    label: "宏山激光官方招聘",
    companyName: "宏山激光",
    sparseJobCount: 2,
  },
  {
    tenant: "sailner",
    sourceKey: "sailner-official-careers",
    label: "赛纳三维官方招聘",
    companyName: "赛纳三维",
  },
  {
    tenant: "polymaker",
    sourceKey: "polymaker-official-careers",
    label: "聚复科技官方招聘",
    companyName: "聚复科技",
  },
  {
    tenant: "kingfa",
    sourceKey: "kingfa-official-careers",
    label: "金发科技官方招聘",
    companyName: "金发科技",
  },
  {
    tenant: "meetfuture",
    sourceKey: "meetfuture-official-careers",
    label: "弥费科技官方招聘",
    companyName: "弥费科技",
  },
  {
    tenant: "yuhongzp",
    sourceKey: "yuhongzp-official-careers",
    label: "东方雨虹集团官方招聘",
    companyName: "东方雨虹集团",
  },
  {
    tenant: "cntp",
    sourceKey: "cntp-official-careers",
    label: "中国太平官方招聘",
    companyName: "中国太平",
  },
  {
    tenant: "innoventbio",
    sourceKey: "innoventbio-official-careers",
    label: "信达生物制药（苏州）有限公司官方招聘",
    companyName: "信达生物制药（苏州）有限公司",
  },
  {
    tenant: "dchhr",
    sourceKey: "dchhr-official-careers",
    label: "大昌行官方招聘",
    companyName: "大昌行",
  },
  {
    tenant: "polycareer",
    sourceKey: "polycareer-official-careers",
    label: "保利发展控股集团股份有限公司官方招聘",
    companyName: "保利发展控股集团股份有限公司",
  },
  {
    tenant: "wuxiapptec",
    sourceKey: "wuxiapptec-official-careers",
    label: "药明康德官方招聘",
    companyName: "药明康德",
  },
  {
    tenant: "znlh",
    sourceKey: "znlh-official-careers",
    label: "众能联合官方招聘",
    companyName: "众能联合",
  },
  {
    tenant: "haitian",
    sourceKey: "haitian-official-careers",
    label: "海天集团官方招聘",
    companyName: "海天集团",
  },
  {
    tenant: "zgyh",
    sourceKey: "zgyh-official-careers",
    label: "浙果壹号官方招聘",
    companyName: "浙果壹号",
  },
  {
    tenant: "picc",
    sourceKey: "picc-official-careers",
    label: "中国人民保险官方招聘",
    companyName: "中国人民保险",
  },
  {
    tenant: "yiling",
    sourceKey: "yiling-official-careers",
    label: "以岭药业官方招聘",
    companyName: "以岭药业",
  },
  {
    tenant: "zj",
    sourceKey: "zj-official-careers",
    label: "致景科技官方招聘",
    companyName: "致景科技",
  },
  {
    tenant: "zhende",
    sourceKey: "zhende-official-careers",
    label: "振德医疗官方招聘",
    companyName: "振德医疗",
  },
  {
    tenant: "chailease",
    sourceKey: "chailease-official-careers",
    label: "仲利国际租赁有限公司官方招聘",
    companyName: "仲利国际租赁有限公司",
  },
  {
    tenant: "hengdian",
    sourceKey: "hengdian-official-careers",
    label: "横店集团控股有限公司官方招聘",
    companyName: "横店集团控股有限公司",
  },
  {
    tenant: "ruiinsurance",
    sourceKey: "ruiinsurance-official-careers",
    label: "瑞众人寿保险有限责任公司官方招聘",
    companyName: "瑞众人寿保险有限责任公司",
  },
  {
    tenant: "bosc",
    sourceKey: "bosc-official-careers",
    label: "上海银行股份有限公司官方招聘",
    companyName: "上海银行股份有限公司",
  },
  {
    tenant: "gdhw",
    sourceKey: "gdhw-official-careers",
    label: "高德红外官方招聘",
    companyName: "高德红外",
  },
  {
    tenant: "distinctclinic",
    sourceKey: "distinctclinic-official-careers",
    label: "卓正医疗Distinct Healthcare官方招聘",
    companyName: "卓正医疗Distinct Healthcare",
  },
  {
    tenant: "bdochina",
    sourceKey: "bdochina-official-careers",
    label: "立信会计师事务所（特殊普通合伙）官方招聘",
    companyName: "立信会计师事务所（特殊普通合伙）",
  },
  {
    tenant: "xiangyu",
    sourceKey: "xiangyu-official-careers",
    label: "厦门象屿集团有限公司官方招聘",
    companyName: "厦门象屿集团有限公司",
  },
  {
    tenant: "baiyyy2",
    sourceKey: "baiyyy2-official-careers",
    label: "百洋医药官方招聘",
    companyName: "百洋医药",
  },
  {
    tenant: "guofanggroup1",
    sourceKey: "guofanggroup1-official-careers",
    label: "国芳官方招聘",
    companyName: "国芳",
  },
  {
    tenant: "hantele",
    sourceKey: "hantele-official-careers",
    label: "瀚信官方招聘",
    companyName: "瀚信",
  },
  {
    tenant: "sypm",
    sourceKey: "sypm-official-careers",
    label: "漱玉平民官方招聘",
    companyName: "漱玉平民",
  },
  {
    tenant: "nanxing",
    sourceKey: "nanxing-official-careers",
    label: "南兴装备官方招聘",
    companyName: "南兴装备",
  },
  {
    tenant: "yonghe",
    sourceKey: "yonghe-official-careers",
    label: "雍禾医疗集团官方招聘",
    companyName: "雍禾医疗集团",
  },
  {
    tenant: "jdbchina",
    sourceKey: "jdbchina-official-careers",
    label: "加多宝（中国）饮料有限公司官方招聘",
    companyName: "加多宝（中国）饮料有限公司",
  },
  {
    tenant: "laiyifen",
    sourceKey: "laiyifen-official-careers",
    label: "来伊份官方招聘",
    companyName: "来伊份",
  },
  {
    tenant: "chengtou",
    sourceKey: "chengtou-official-careers",
    label: "上海城投官方招聘",
    companyName: "上海城投",
  },
  {
    tenant: "kanghong",
    sourceKey: "kanghong-official-careers",
    label: "康弘官方招聘",
    companyName: "康弘",
  },
  {
    tenant: "yibai",
    sourceKey: "yibai-official-careers",
    label: "医百官方招聘",
    companyName: "医百",
  },
  {
    tenant: "zpec",
    sourceKey: "zpec-official-careers",
    label: "中曼石油官方招聘",
    companyName: "中曼石油",
  },
  {
    tenant: "dongfangfuli",
    sourceKey: "dongfangfuli-official-careers",
    label: "上海东福网络科技有限公司官方招聘",
    companyName: "上海东福网络科技有限公司",
  },
  {
    tenant: "junlebaoruye",
    sourceKey: "junlebaoruye-official-careers",
    label: "君乐宝乳业集团有限公司官方招聘",
    companyName: "君乐宝乳业集团有限公司",
  },
  {
    tenant: "innocare",
    sourceKey: "innocare-official-careers",
    label: "诺诚健华官方招聘",
    companyName: "诺诚健华",
  },
  {
    tenant: "shenma",
    sourceKey: "shenma-official-careers",
    label: "神马电力集团官方招聘",
    companyName: "神马电力集团",
  },
  {
    tenant: "weigao",
    sourceKey: "weigao-official-careers",
    label: "威高集团有限公司官方招聘",
    companyName: "威高集团有限公司",
  },
  {
    tenant: "bankofbeijing",
    sourceKey: "bankofbeijing-official-careers",
    label: "北京银行股份有限公司官方招聘",
    companyName: "北京银行股份有限公司",
  },
  {
    tenant: "zhcpa",
    sourceKey: "zhcpa-official-careers",
    label: "中汇会计师事务所（特殊普通合伙）官方招聘",
    companyName: "中汇会计师事务所（特殊普通合伙）",
  },
  {
    tenant: "tongji-ec",
    sourceKey: "tongji-ec-official-careers",
    label: "同济咨询官方招聘",
    companyName: "同济咨询",
  },
  {
    tenant: "zp",
    sourceKey: "zp-official-careers",
    label: "北京清华长庚医院官方招聘",
    companyName: "北京清华长庚医院",
  },
  {
    tenant: "changqing",
    sourceKey: "changqing-official-careers",
    label: "长轻营养食疗官方招聘",
    companyName: "长轻营养食疗",
  },
  {
    tenant: "stsm",
    sourceKey: "stsm-official-careers",
    label: "蓉戎超市官方招聘",
    companyName: "蓉戎超市",
  },
  {
    tenant: "tuopaishede",
    sourceKey: "tuopaishede-official-careers",
    label: "舍得酒业股份有限公司官方招聘",
    companyName: "舍得酒业股份有限公司",
  },
  {
    tenant: "amoytop",
    sourceKey: "amoytop-official-careers",
    label: "特宝生物官方招聘",
    companyName: "特宝生物",
  },
  {
    tenant: "hxhk",
    sourceKey: "hxhk-official-careers",
    label: "华夏航空股份有限公司官方招聘",
    companyName: "华夏航空股份有限公司",
  },
  {
    tenant: "linglong",
    sourceKey: "linglong-official-careers",
    label: "玲珑轮胎官方招聘",
    companyName: "玲珑轮胎",
  },
  {
    tenant: "avicsz",
    sourceKey: "avicsz-official-careers",
    label: "中航科创官方招聘",
    companyName: "中航科创",
  },
  {
    tenant: "yiming",
    sourceKey: "yiming-official-careers",
    label: "一鸣官方招聘",
    companyName: "一鸣",
  },
  {
    tenant: "lxty",
    sourceKey: "lxty-official-careers",
    label: "隆鑫通用动力股份有限公司官方招聘",
    companyName: "隆鑫通用动力股份有限公司",
  },
  {
    tenant: "zzpxx",
    sourceKey: "zzpxx-official-careers",
    label: "平行线教育官方招聘",
    companyName: "平行线教育",
  },
  {
    tenant: "feilihua",
    sourceKey: "feilihua-official-careers",
    label: "菲利华官方招聘",
    companyName: "菲利华",
  },
  {
    tenant: "shuanghui",
    sourceKey: "shuanghui-official-careers",
    label: "双汇官方招聘",
    companyName: "双汇",
  },
  {
    tenant: "dongpeng",
    sourceKey: "dongpeng-official-careers",
    label: "广东东鹏控股股份有限公司官方招聘",
    companyName: "广东东鹏控股股份有限公司",
  },
  {
    tenant: "luxottica",
    sourceKey: "luxottica-official-careers",
    label: "依视路陆逊梯卡官方招聘",
    companyName: "依视路陆逊梯卡",
  },
  {
    tenant: "sdpr",
    sourceKey: "sdpr-official-careers",
    label: "深度传媒官方招聘",
    companyName: "深度传媒",
  },
  {
    tenant: "dreame5",
    sourceKey: "dreame5-official-careers",
    label: "领润创业孵化器官方招聘",
    companyName: "领润创业孵化器",
  },
  {
    tenant: "zinwi",
    sourceKey: "zinwi-official-careers",
    label: "真味生物官方招聘",
    companyName: "真味生物",
  },
  {
    tenant: "zhongwenzaixian",
    sourceKey: "zhongwenzaixian-official-careers",
    label: "中文在线官方招聘",
    companyName: "中文在线",
  },
  {
    tenant: "hcyy",
    sourceKey: "hcyy-official-careers",
    label: "恒昌医药集团官方招聘",
    companyName: "恒昌医药集团",
  },
  {
    tenant: "zarsion",
    sourceKey: "zarsion-official-careers",
    label: "泽信物业官方招聘",
    companyName: "泽信物业",
  },
  {
    tenant: "riyue",
    sourceKey: "riyue-official-careers",
    label: "日月股份官方招聘",
    companyName: "日月股份",
  },
  {
    tenant: "bmsg",
    sourceKey: "bmsg-official-careers",
    label: "明月海藻集团官方招聘",
    companyName: "明月海藻集团",
  },
  {
    tenant: "ropeok",
    sourceKey: "ropeok-official-careers",
    label: "罗普特科技集团官方招聘",
    companyName: "罗普特科技集团",
  },
  {
    tenant: "shengquan",
    sourceKey: "shengquan-official-careers",
    label: "圣泉集团官方招聘",
    companyName: "圣泉集团",
  },
  {
    tenant: "concentrix",
    sourceKey: "concentrix-official-careers",
    label: "Concentrix官方招聘",
    companyName: "Concentrix",
  },
  {
    tenant: "fangyuan",
    sourceKey: "fangyuan-official-careers",
    label: "芳源官方招聘",
    companyName: "芳源",
  },
  {
    tenant: "9377",
    sourceKey: "9377-official-careers",
    label: "创思官方招聘",
    companyName: "创思",
  },
  {
    tenant: "qiaodantiyu",
    sourceKey: "qiaodantiyu-official-careers",
    label: "中乔体育股份有限公司官方招聘",
    companyName: "中乔体育股份有限公司",
  },
  {
    tenant: "foryouge",
    sourceKey: "foryouge-official-careers",
    label: "华阳通用官方招聘",
    companyName: "华阳通用",
  },
  {
    tenant: "huaxin",
    sourceKey: "huaxin-official-careers",
    label: "华新建材集团股份有限公司官方招聘",
    companyName: "华新建材集团股份有限公司",
  },
  {
    tenant: "ronglian",
    sourceKey: "ronglian-official-careers",
    label: "荣联科技集团股份有限公司官方招聘",
    companyName: "荣联科技集团股份有限公司",
  },
  {
    tenant: "yanjinpuzi",
    sourceKey: "yanjinpuzi-official-careers",
    label: "盐津铺子食品股份有限公司官方招聘",
    companyName: "盐津铺子食品股份有限公司",
  },
  {
    tenant: "xinhecheng1",
    sourceKey: "xinhecheng1-official-careers",
    label: "浙江新和成股份有限公司官方招聘",
    companyName: "浙江新和成股份有限公司",
  },
  {
    tenant: "yunquna",
    sourceKey: "yunquna-official-careers",
    label: "运去哪官方招聘",
    companyName: "运去哪",
  },
  {
    tenant: "zongshen",
    sourceKey: "zongshen-official-careers",
    label: "宗申产业集团有限公司官方招聘",
    companyName: "宗申产业集团有限公司",
  },
  {
    tenant: "liyuanheng",
    sourceKey: "liyuanheng-official-careers",
    label: "利元亨官方招聘",
    companyName: "利元亨",
  },
  {
    tenant: "yabaoyaoye",
    sourceKey: "yabaoyaoye-official-careers",
    label: "亚宝药业集团官方招聘",
    companyName: "亚宝药业集团",
  },
  {
    tenant: "yaopharma",
    sourceKey: "yaopharma-official-careers",
    label: "药友制药官方招聘",
    companyName: "药友制药",
  },
  {
    tenant: "bingchuan1",
    sourceKey: "bingchuan1-official-careers",
    label: "冰川网络官方招聘",
    companyName: "冰川网络",
  },
  {
    tenant: "grainrain",
    sourceKey: "grainrain-official-careers",
    label: "谷雨官方招聘",
    companyName: "谷雨",
  },
  {
    tenant: "feng1",
    sourceKey: "feng1-official-careers",
    label: "丰e足食官方招聘",
    companyName: "丰e足食",
  },
  {
    tenant: "huafeng",
    sourceKey: "huafeng-official-careers",
    label: "华峰集团有限公司官方招聘",
    companyName: "华峰集团有限公司",
  },
  {
    tenant: "hm",
    sourceKey: "hm-official-careers",
    label: "HM集团官方招聘",
    companyName: "HM集团",
  },
  {
    tenant: "scc",
    sourceKey: "scc-official-careers",
    label: "深南电路官方招聘",
    companyName: "深南电路",
  },
  {
    tenant: "juhua",
    sourceKey: "juhua-official-careers",
    label: "巨化集团官方招聘",
    companyName: "巨化集团",
  },
  {
    tenant: "mspharm",
    sourceKey: "mspharm-official-careers",
    label: "民生医药控股官方招聘",
    companyName: "民生医药控股",
  },
  {
    tenant: "hailiang",
    sourceKey: "hailiang-official-careers",
    label: "海亮集团有限公司官方招聘",
    companyName: "海亮集团有限公司",
  },
  {
    tenant: "syhci",
    sourceKey: "syhci-official-careers",
    label: "首颐医疗官方招聘",
    companyName: "首颐医疗",
  },
  {
    tenant: "weili",
    sourceKey: "weili-official-careers",
    label: "威力官方招聘",
    companyName: "威力",
  },
  {
    tenant: "sanyuan",
    sourceKey: "sanyuan-official-careers",
    label: "北京三元食品股份有限公司官方招聘",
    companyName: "北京三元食品股份有限公司",
  },
  {
    tenant: "glsc",
    sourceKey: "glsc-official-careers",
    label: "国联民生证券官方招聘",
    companyName: "国联民生证券",
  },
  {
    tenant: "zhonglian",
    sourceKey: "zhonglian-official-careers",
    label: "众联世纪官方招聘",
    companyName: "众联世纪",
  },
  {
    tenant: "tospolighting",
    sourceKey: "tospolighting-official-careers",
    label: "横店集团得邦照明股份有限公司官方招聘",
    companyName: "横店集团得邦照明股份有限公司",
  },
  {
    tenant: "tsingtao",
    sourceKey: "tsingtao-official-careers",
    label: "青岛啤酒官方招聘",
    companyName: "青岛啤酒",
  },
  {
    tenant: "kaisheng",
    sourceKey: "kaisheng-official-careers",
    label: "广州立白企业集团有限公司官方招聘",
    companyName: "广州立白企业集团有限公司",
  },
  {
    tenant: "kkworld",
    sourceKey: "kkworld-official-careers",
    label: "快看世界官方招聘",
    companyName: "快看世界",
  },
  {
    tenant: "gempharmatech",
    sourceKey: "gempharmatech-official-careers",
    label: "集萃药康官方招聘",
    companyName: "集萃药康",
  },
  {
    tenant: "bfhc",
    sourceKey: "bfhc-official-careers",
    label: "北方华创微电子官方招聘",
    companyName: "北方华创微电子",
  },
  {
    tenant: "nyocor",
    sourceKey: "nyocor-official-careers",
    label: "金开新能官方招聘",
    companyName: "金开新能",
  },
  {
    tenant: "dingchenglife",
    sourceKey: "dingchenglife-official-careers",
    label: "鼎诚人寿官方招聘",
    companyName: "鼎诚人寿",
  },
  {
    tenant: "hanwang",
    sourceKey: "hanwang-official-careers",
    label: "汉王官方招聘",
    companyName: "汉王",
  },
  {
    tenant: "gongniu",
    sourceKey: "gongniu-official-careers",
    label: "公牛集团官方招聘",
    companyName: "公牛集团",
  },
  {
    tenant: "wjasset",
    sourceKey: "wjasset-official-careers",
    label: "万家基金官方招聘",
    companyName: "万家基金",
  },
  {
    tenant: "kangni",
    sourceKey: "kangni-official-careers",
    label: "南京康尼机电股份有限公司官方招聘",
    companyName: "南京康尼机电股份有限公司",
  },
  {
    tenant: "zhaopinhep",
    sourceKey: "zhaopinhep-official-careers",
    label: "高等教育出版社官方招聘",
    companyName: "高等教育出版社",
  },
  {
    tenant: "bgechina",
    sourceKey: "bgechina-official-careers",
    label: "北京高能时代环境技术股份有限公司官方招聘",
    companyName: "北京高能时代环境技术股份有限公司",
  },
  {
    tenant: "changjiu",
    sourceKey: "changjiu-official-careers",
    label: "北京长久物流股份有限公司官方招聘",
    companyName: "北京长久物流股份有限公司",
  },
  {
    tenant: "dayou",
    sourceKey: "dayou-official-careers",
    label: "大有时空官方招聘",
    companyName: "大有时空",
  },
  {
    tenant: "joeone",
    sourceKey: "joeone-official-careers",
    label: "九牧王股份有限公司官方招聘",
    companyName: "九牧王股份有限公司",
  },
  {
    tenant: "cowealth",
    sourceKey: "cowealth-official-careers",
    label: "合富医疗官方招聘",
    companyName: "合富医疗",
  },
  {
    tenant: "dklt",
    sourceKey: "dklt-official-careers",
    label: "中电科蓝天科技股份有限公司官方招聘",
    companyName: "中电科蓝天科技股份有限公司",
  },
  {
    tenant: "weidian",
    sourceKey: "weidian-official-careers",
    label: "微店官方招聘",
    companyName: "微店",
  },
  {
    tenant: "zgbiotech",
    sourceKey: "zgbiotech-official-careers",
    label: "臻格生物官方招聘",
    companyName: "臻格生物",
  },
  {
    tenant: "egova2",
    sourceKey: "egova2-official-careers",
    label: "通通易联官方招聘",
    companyName: "通通易联",
  },
  {
    tenant: "moonbio",
    sourceKey: "moonbio-official-careers",
    label: "慕恩生物官方招聘",
    companyName: "慕恩生物",
  },
  {
    tenant: "jingyuan",
    sourceKey: "jingyuan-official-careers",
    label: "国芯晶源官方招聘",
    companyName: "国芯晶源",
  },
  {
    tenant: "jht",
    sourceKey: "jht-official-careers",
    label: "万斯家居官方招聘",
    companyName: "万斯家居",
  },
  {
    tenant: "hydl",
    sourceKey: "hydl-official-careers",
    label: "华源电力官方招聘",
    companyName: "华源电力",
  },
  {
    tenant: "nomuraoi-sec",
    sourceKey: "nomuraoi-sec-official-careers",
    label: "野村东方国际证券官方招聘",
    companyName: "野村东方国际证券",
  },
  {
    tenant: "nd",
    sourceKey: "nd-official-careers",
    label: "网龙网络公司官方招聘",
    companyName: "网龙网络公司",
  },
  {
    tenant: "aoni",
    sourceKey: "aoni-official-careers",
    label: "深圳奥尼电子股份有限公司官方招聘",
    companyName: "深圳奥尼电子股份有限公司",
  },
  {
    tenant: "rongtai",
    sourceKey: "rongtai-official-careers",
    label: "荣泰集团官方招聘",
    companyName: "荣泰集团",
  },
  {
    tenant: "terumo-china",
    sourceKey: "terumo-china-official-careers",
    label: "泰尔茂（中国）投资有限公司官方招聘",
    companyName: "泰尔茂（中国）投资有限公司",
  },
  {
    tenant: "quickqt",
    sourceKey: "quickqt-official-careers",
    label: "桥田官方招聘",
    companyName: "桥田",
  },
  {
    tenant: "baiya",
    sourceKey: "baiya-official-careers",
    label: "重庆百亚卫生用品股份有限公司官方招聘",
    companyName: "重庆百亚卫生用品股份有限公司",
  },
  {
    tenant: "daoming",
    sourceKey: "daoming-official-careers",
    label: "道明光学官方招聘",
    companyName: "道明光学",
  },
  {
    tenant: "gtfund",
    sourceKey: "gtfund-official-careers",
    label: "国泰基金官方招聘",
    companyName: "国泰基金",
  },
  {
    tenant: "upr",
    sourceKey: "upr-official-careers",
    label: "深圳市城市规划设计研究院股份有限公司官方招聘",
    companyName: "深圳市城市规划设计研究院股份有限公司",
  },
  {
    tenant: "xmzoda",
    sourceKey: "xmzoda-official-careers",
    label: "中达集团官方招聘",
    companyName: "中达集团",
  },
  {
    tenant: "jingpai",
    sourceKey: "jingpai-official-careers",
    label: "劲牌有限公司官方招聘",
    companyName: "劲牌有限公司",
  },
  {
    tenant: "daaigroup",
    sourceKey: "daaigroup-official-careers",
    label: "新高教集团官方招聘",
    companyName: "新高教集团",
  },
  {
    tenant: "lianheguangdian",
    sourceKey: "lianheguangdian-official-careers",
    label: "中山联合光电科技股份有限公司官方招聘",
    companyName: "中山联合光电科技股份有限公司",
  },
  {
    tenant: "shenzhou",
    sourceKey: "shenzhou-official-careers",
    label: "申洲集团官方招聘",
    companyName: "申洲集团",
  },
  {
    tenant: "ankai",
    sourceKey: "ankai-official-careers",
    label: "安凯官方招聘",
    companyName: "安凯",
  },
  {
    tenant: "kaizhong",
    sourceKey: "kaizhong-official-careers",
    label: "深圳市凯中精密技术股份有限公司官方招聘",
    companyName: "深圳市凯中精密技术股份有限公司",
  },
  {
    tenant: "bydq",
    sourceKey: "bydq-official-careers",
    label: "白云电器官方招聘",
    companyName: "白云电器",
  },
  {
    tenant: "haoxiangni",
    sourceKey: "haoxiangni-official-careers",
    label: "好想你官方招聘",
    companyName: "好想你",
  },
  {
    tenant: "ciphergene",
    sourceKey: "ciphergene-official-careers",
    label: "赛福基因官方招聘",
    companyName: "赛福基因",
  },
  {
    tenant: "mabwell",
    sourceKey: "mabwell-official-careers",
    label: "迈威生物官方招聘",
    companyName: "迈威生物",
  },
  {
    tenant: "rwdls",
    sourceKey: "rwdls-official-careers",
    label: "瑞沃德官方招聘",
    companyName: "瑞沃德",
  },
  {
    tenant: "edag",
    sourceKey: "edag-official-careers",
    label: "爱达克官方招聘",
    companyName: "爱达克",
  },
  {
    tenant: "runner",
    sourceKey: "runner-official-careers",
    label: "厦门建霖健康家居股份有限公司官方招聘",
    companyName: "厦门建霖健康家居股份有限公司",
  },
  {
    tenant: "tycoon",
    sourceKey: "tycoon-official-careers",
    label: "泰昆集团官方招聘",
    companyName: "泰昆集团",
  },
  {
    tenant: "arcticvision",
    sourceKey: "arcticvision-official-careers",
    label: "上药云健康官方招聘",
    companyName: "上药云健康",
  },
  {
    tenant: "bomc4",
    sourceKey: "bomc4-official-careers",
    label: "中山宜必思官方招聘",
    companyName: "中山宜必思",
  },
  {
    tenant: "zhongchi1",
    sourceKey: "zhongchi1-official-careers",
    label: "中驰股份官方招聘",
    companyName: "中驰股份",
  },
  {
    tenant: "btyy",
    sourceKey: "btyy-official-careers",
    label: "倍特药业官方招聘",
    companyName: "倍特药业",
  },
  {
    tenant: "szyhlo",
    sourceKey: "szyhlo-official-careers",
    label: "亚辉龙官方招聘",
    companyName: "亚辉龙",
  },
  {
    tenant: "cosmoschem",
    sourceKey: "cosmoschem-official-careers",
    label: "科思股份官方招聘",
    companyName: "科思股份",
  },
  {
    tenant: "tcnsh",
    sourceKey: "tcnsh-official-careers",
    label: "太仓农商行官方招聘",
    companyName: "太仓农商行",
  },
  {
    tenant: "zhongke1",
    sourceKey: "zhongke1-official-careers",
    label: "中科新生命官方招聘",
    companyName: "中科新生命",
  },
  {
    tenant: "hzymes",
    sourceKey: "hzymes-official-careers",
    label: "瀚海新酶官方招聘",
    companyName: "瀚海新酶",
  },
  {
    tenant: "gwamcc",
    sourceKey: "gwamcc-official-careers",
    label: "中国长城资产官方招聘",
    companyName: "中国长城资产",
  },
  {
    tenant: "jxnm",
    sourceKey: "jxnm-official-careers",
    label: "巨星农牧官方招聘",
    companyName: "巨星农牧",
  },
  {
    tenant: "hlxl",
    sourceKey: "hlxl-official-careers",
    label: "华菱线缆官方招聘",
    companyName: "华菱线缆",
  },
  {
    tenant: "luyang",
    sourceKey: "luyang-official-careers",
    label: "鲁阳节能官方招聘",
    companyName: "鲁阳节能",
  },
  {
    tenant: "gracellbio",
    sourceKey: "gracellbio-official-careers",
    label: "亘喜生物官方招聘",
    companyName: "亘喜生物",
  },
  {
    tenant: "zhenshigroup1",
    sourceKey: "zhenshigroup1-official-careers",
    label: "振石海外官方招聘",
    companyName: "振石海外",
  },
  {
    tenant: "lppz",
    sourceKey: "lppz-official-careers",
    label: "良品铺子股份有限公司官方招聘",
    companyName: "良品铺子股份有限公司",
  },
  {
    tenant: "bjdaoxiangcun1",
    sourceKey: "bjdaoxiangcun1-official-careers",
    label: "北京稻香村食品有限责任公司官方招聘",
    companyName: "北京稻香村食品有限责任公司",
  },
  {
    tenant: "gotoppostar",
    sourceKey: "gotoppostar-official-careers",
    label: "新大陆星驿支付官方招聘",
    companyName: "新大陆星驿支付",
  },
  {
    tenant: "xwtele1",
    sourceKey: "xwtele1-official-careers",
    label: "南京欣网官方招聘",
    companyName: "南京欣网",
  },
  {
    tenant: "yingde",
    sourceKey: "yingde-official-careers",
    label: "盈德气体官方招聘",
    companyName: "盈德气体",
  },
  {
    tenant: "meishuo",
    sourceKey: "meishuo-official-careers",
    label: "美硕科技官方招聘",
    companyName: "美硕科技",
  },
  {
    tenant: "zksh",
    sourceKey: "zksh-official-careers",
    label: "中科三环官方招聘",
    companyName: "中科三环",
  },
  {
    tenant: "haige",
    sourceKey: "haige-official-careers",
    label: "海格通信官方招聘",
    companyName: "海格通信",
  },
  {
    tenant: "jianzhijia",
    sourceKey: "jianzhijia-official-careers",
    label: "健之佳官方招聘",
    companyName: "健之佳",
  },
  {
    tenant: "glxiaozhao",
    sourceKey: "glxiaozhao-official-careers",
    label: "甘李药业官方招聘",
    companyName: "甘李药业",
  },
  {
    tenant: "chinare",
    sourceKey: "chinare-official-careers",
    label: "中国再保官方招聘",
    companyName: "中国再保",
  },
  {
    tenant: "gdzryy",
    sourceKey: "gdzryy-official-careers",
    label: "中润医药官方招聘",
    companyName: "中润医药",
  },
  {
    tenant: "hosecloud",
    sourceKey: "hosecloud-official-careers",
    label: "合思官方招聘",
    companyName: "合思",
  },
  {
    tenant: "xinyuan",
    sourceKey: "xinyuan-official-careers",
    label: "安徽新远科技股份有限公司官方招聘",
    companyName: "安徽新远科技股份有限公司",
  },
  {
    tenant: "huaru",
    sourceKey: "huaru-official-careers",
    label: "华如科技官方招聘",
    companyName: "华如科技",
  },
  {
    tenant: "jintai",
    sourceKey: "jintai-official-careers",
    label: "锦泰财产保险股份有限公司官方招聘",
    companyName: "锦泰财产保险股份有限公司",
  },
  {
    tenant: "xinhua",
    sourceKey: "xinhua-official-careers",
    label: "信华集团官方招聘",
    companyName: "信华集团",
  },
  {
    tenant: "purui",
    sourceKey: "purui-official-careers",
    label: "普瑞官方招聘",
    companyName: "普瑞",
  },
  {
    tenant: "tengya",
    sourceKey: "tengya-official-careers",
    label: "腾亚官方招聘",
    companyName: "腾亚",
  },
  {
    tenant: "jinheshangguan",
    sourceKey: "jinheshangguan-official-careers",
    label: "锦和商管官方招聘",
    companyName: "锦和商管",
  },
  {
    tenant: "sunruifd",
    sourceKey: "sunruifd-official-careers",
    label: "双瑞风电官方招聘",
    companyName: "双瑞风电",
    sparseJobCount: 4,
  },
  {
    tenant: "csci",
    sourceKey: "csci-official-careers",
    label: "中国建筑国际集团官方招聘",
    companyName: "中国建筑国际集团",
    sparseJobCount: 4,
  },
  {
    tenant: "s1979",
    sourceKey: "s1979-official-careers",
    label: "深圳广播电影电视集团官方招聘",
    companyName: "深圳广播电影电视集团",
    sparseJobCount: 4,
  },
  {
    tenant: "mannercoffee",
    sourceKey: "mannercoffee-official-careers",
    label: "Manner Coffee官方招聘",
    companyName: "Manner Coffee",
    sparseJobCount: 4,
  },
  {
    tenant: "cjzq",
    sourceKey: "cjzq-official-careers",
    label: "长江证券股份有限公司官方招聘",
    companyName: "长江证券股份有限公司",
    sparseJobCount: 4,
  },
  {
    tenant: "rifengdz",
    sourceKey: "rifengdz-official-careers",
    label: "日丰官方招聘",
    companyName: "日丰",
    sparseJobCount: 4,
  },
  {
    tenant: "chinahaoyuan1",
    sourceKey: "chinahaoyuan1-official-careers",
    label: "昊源化工官方招聘",
    companyName: "昊源化工",
    sparseJobCount: 4,
  },
  {
    tenant: "vcredit",
    sourceKey: "vcredit-official-careers",
    label: "维信官方招聘",
    companyName: "维信",
    sparseJobCount: 4,
  },
  {
    tenant: "bomc5",
    sourceKey: "bomc5-official-careers",
    label: "武汉安兰斯&庞曼官方招聘",
    companyName: "武汉安兰斯&庞曼",
    sparseJobCount: 4,
  },
  {
    tenant: "xjzy",
    sourceKey: "xjzy-official-careers",
    label: "仙琚制药官方招聘",
    companyName: "仙琚制药",
    sparseJobCount: 4,
  },
  {
    tenant: "tbsw1021",
    sourceKey: "tbsw1021-official-careers",
    label: "泰邦集团官方招聘",
    companyName: "泰邦集团",
    sparseJobCount: 3,
  },
  {
    tenant: "enzemed",
    sourceKey: "enzemed-official-careers",
    label: "恩泽医疗官方招聘",
    companyName: "恩泽医疗",
    sparseJobCount: 3,
  },
  {
    tenant: "aimer",
    sourceKey: "aimer-official-careers",
    label: "爱慕集团官方招聘",
    companyName: "爱慕集团",
    sparseJobCount: 3,
  },
  {
    tenant: "hascovision",
    sourceKey: "hascovision-official-careers",
    label: "华域视觉科技（上海）有限公司官方招聘",
    companyName: "华域视觉科技（上海）有限公司",
    sparseJobCount: 3,
  },
  {
    tenant: "yahee",
    sourceKey: "yahee-official-careers",
    label: "前海亚讯官方招聘",
    companyName: "前海亚讯",
    sparseJobCount: 3,
  },
  {
    tenant: "ksrcb",
    sourceKey: "ksrcb-official-careers",
    label: "昆山农商行官方招聘",
    companyName: "昆山农商行",
    sparseJobCount: 3,
  },
  {
    tenant: "leetx",
    sourceKey: "leetx-official-careers",
    label: "砺星工业科技官方招聘",
    companyName: "砺星工业科技",
    sparseJobCount: 3,
  },
  {
    tenant: "zhenghai",
    sourceKey: "zhenghai-official-careers",
    label: "正海集团官方招聘",
    companyName: "正海集团",
    sparseJobCount: 3,
  },
  {
    tenant: "richen",
    sourceKey: "richen-official-careers",
    label: "励成营养官方招聘",
    companyName: "励成营养",
    sparseJobCount: 3,
  },
  {
    tenant: "guoyao",
    sourceKey: "guoyao-official-careers",
    label: "国药控股国大药房内蒙古有限公司官方招聘",
    companyName: "国药控股国大药房内蒙古有限公司",
    sparseJobCount: 3,
  },
  {
    tenant: "boqzhaopin",
    sourceKey: "boqzhaopin-official-careers",
    label: "泉州银行股份有限公司官方招聘",
    companyName: "泉州银行股份有限公司",
    sparseJobCount: 2,
  },
  {
    tenant: "new-xolift1",
    sourceKey: "new-xolift1-official-careers",
    label: "西子电梯科技有限公司官方招聘",
    companyName: "西子电梯科技有限公司",
    sparseJobCount: 2,
  },
  {
    tenant: "dyyy",
    sourceKey: "dyyy-official-careers",
    label: "第一医药官方招聘",
    companyName: "第一医药",
    sparseJobCount: 2,
  },
  {
    tenant: "huashi",
    sourceKey: "huashi-official-careers",
    label: "华视聚合官方招聘",
    companyName: "华视聚合",
    sparseJobCount: 2,
  },
  {
    tenant: "ccbfund",
    sourceKey: "ccbfund-official-careers",
    label: "建信基金官方招聘",
    companyName: "建信基金",
    sparseJobCount: 1,
  },
  {
    tenant: "canaan-creative",
    sourceKey: "canaan-creative-official-careers",
    label: "Canaan Inc.官方招聘",
    companyName: "Canaan Inc.",
    sparseJobCount: 1,
  },
  {
    tenant: "chinadaja",
    sourceKey: "chinadaja-official-careers",
    label: "杭州市城建开发集团有限公司官方招聘",
    companyName: "杭州市城建开发集团有限公司",
    sparseJobCount: 1,
  },
  {
    tenant: "xd-apdr",
    sourceKey: "xd-apdr-official-careers",
    label: "上海现代建筑规划设计研究院有限公司官方招聘",
    companyName: "上海现代建筑规划设计研究院有限公司",
    sparseJobCount: 1,
  },
  {
    tenant: "cqtianjiao",
    sourceKey: "cqtianjiao-official-careers",
    label: "天骄智慧服务集团官方招聘",
    companyName: "天骄智慧服务集团",
    sparseJobCount: 1,
  },
  {
    tenant: "glzhealth1",
    sourceKey: "glzhealth1-official-careers",
    label: "橄榄枝健康官方招聘",
    companyName: "橄榄枝健康",
    sparseJobCount: 1,
  },
  {
    tenant: "zjrbjob",
    sourceKey: "zjrbjob-official-careers",
    label: "浙报集团官方招聘",
    companyName: "浙报集团",
    sparseJobCount: 1,
  },
  {
    tenant: "cets",
    sourceKey: "cets-official-careers",
    label: "中海艾普油气测试（天津）有限公司官方招聘",
    companyName: "中海艾普油气测试（天津）有限公司",
    sparseJobCount: 1,
  },
  {
    tenant: "rle-china",
    sourceKey: "rle-china-official-careers",
    label: "睿力汽车官方招聘",
    companyName: "睿力汽车",
    sparseJobCount: 1,
  },
  {
    tenant: "cffexit",
    sourceKey: "cffexit-official-careers",
    label: "中金所技术公司官方招聘",
    companyName: "中金所技术公司",
    sparseJobCount: 1,
  },
  {
    tenant: "huafang",
    sourceKey: "huafang-official-careers",
    label: "花房集团官方招聘",
    companyName: "花房集团",
    sparseJobCount: 1,
  },
  {
    tenant: "xiamen-honglu",
    sourceKey: "xiamen-honglu-official-careers",
    label: "厦门虹鹭官方招聘",
    companyName: "厦门虹鹭",
    sparseJobCount: 1,
  },
  {
    tenant: "mingyue",
    sourceKey: "mingyue-official-careers",
    label: "明月镜片官方招聘",
    companyName: "明月镜片",
    sparseJobCount: 1,
  },
  {
    tenant: "lehuiguoji",
    sourceKey: "lehuiguoji-official-careers",
    label: "乐惠官方招聘",
    companyName: "乐惠",
    sparseJobCount: 1,
  },
  {
    tenant: "runben",
    sourceKey: "runben-official-careers",
    label: "润本官方招聘",
    companyName: "润本",
    sparseJobCount: 1,
  },
  {
    tenant: "haima",
    sourceKey: "haima-official-careers",
    label: "老管家物业官方招聘",
    companyName: "老管家物业",
    sparseJobCount: 1,
  },
  {
    tenant: "ghny",
    sourceKey: "ghny-official-careers",
    label: "辽宁光辉农韵现代农业有限公司官方招聘",
    companyName: "辽宁光辉农韵现代农业有限公司",
    sparseJobCount: 1,
  },
  {
    tenant: "leadchina",
    sourceKey: "leadchina-official-careers",
    label: "先导智能官方招聘",
    companyName: "无锡先导智能装备股份有限公司",
  },
  {
    tenant: "maxwell-gp",
    sourceKey: "maxwell-gp-official-careers",
    label: "迈为科技官方招聘",
    companyName: "苏州迈为科技股份有限公司",
  },
  {
    tenant: "bodor",
    sourceKey: "bodor-official-careers",
    label: "邦德激光官方招聘",
    companyName: "济南邦德激光股份有限公司",
  },
  {
    tenant: "blueswords",
    sourceKey: "blueswords-official-careers",
    label: "兰剑智能官方招聘",
    companyName: "兰剑智能",
  },
  {
    tenant: "gwpst",
    sourceKey: "gwpst-official-careers",
    label: "长城电源官方招聘",
    companyName: "长城电源",
  },
  {
    tenant: "huatai-elec",
    sourceKey: "huatai-elec-official-careers",
    label: "华太集团官方招聘",
    companyName: "华太集团",
  },
  {
    tenant: "cetccq",
    sourceKey: "cetccq-official-careers",
    label: "中电科芯片技术集团官方招聘",
    companyName: "中电科芯片技术(集团)有限公司",
  },
  {
    tenant: "cksic",
    sourceKey: "cksic-official-careers",
    label: "中科芯官方招聘",
    companyName: "中科芯集成电路有限公司",
  },
  {
    tenant: "founderic1",
    sourceKey: "founderic1-official-careers",
    label: "方正微电子官方招聘",
    companyName: "深圳方正微电子有限公司",
  },
  {
    tenant: "innosilicon",
    sourceKey: "innosilicon-official-careers",
    label: "芯动科技官方招聘",
    companyName: "芯动科技",
  },
  {
    tenant: "bestsemi",
    sourceKey: "bestsemi-official-careers",
    label: "屹唐半导体官方招聘",
    companyName: "屹唐半导体",
  },
  {
    tenant: "bpsemi",
    sourceKey: "bpsemi-official-careers",
    label: "晶丰明源官方招聘",
    companyName: "晶丰明源",
  },
  {
    tenant: "centec",
    sourceKey: "centec-official-careers",
    label: "盛科通信官方招聘",
    companyName: "苏州盛科通信股份有限公司",
  },
  {
    tenant: "smee",
    sourceKey: "smee-official-careers",
    label: "上海微电子装备官方招聘",
    companyName: "上海微电子装备有限公司",
  },
  {
    tenant: "cfmee",
    sourceKey: "cfmee-official-careers",
    label: "芯碁微装官方招聘",
    companyName: "芯碁微装",
  },
  {
    tenant: "fullsemi",
    sourceKey: "fullsemi-official-careers",
    label: "富芯半导体官方招聘",
    companyName: "富芯半导体",
    sparseJobCount: 2,
  },
  {
    tenant: "calbjs",
    sourceKey: "calbjs-official-careers",
    label: "中创新航官方招聘",
    companyName: "中创新航科技集团股份有限公司",
  },
  {
    tenant: "kaijin2",
    sourceKey: "kaijin2-official-careers",
    label: "凯金官方招聘",
    companyName: "凯金",
  },
  {
    tenant: "pudutech",
    sourceKey: "pudutech-official-careers",
    label: "普渡机器人官方招聘",
    companyName: "普渡机器人",
  },
  {
    tenant: "jouav",
    sourceKey: "jouav-official-careers",
    label: "纵横股份官方招聘",
    companyName: "纵横股份",
  },
  {
    tenant: "lyncon",
    sourceKey: "lyncon-official-careers",
    label: "羚控科技官方招聘",
    companyName: "羚控科技",
  },
  {
    tenant: "t-ray",
    sourceKey: "t-ray-official-careers",
    label: "天锐星通官方招聘",
    companyName: "天锐星通",
  },
  {
    tenant: "ciqtek",
    sourceKey: "ciqtek-official-careers",
    label: "国仪量子官方招聘",
    companyName: "国仪量子",
  },
  {
    tenant: "jssoft",
    sourceKey: "jssoft-official-careers",
    label: "金山云官方招聘",
    companyName: "金山云",
  },
  {
    tenant: "actri",
    sourceKey: "actri-official-careers",
    label: "航空工业西安航空计算所官方招聘",
    companyName: "中国航空工业集团公司西安航空计算技术研究所",
  },
  {
    tenant: "dongfengnissan",
    sourceKey: "dongfengnissan-official-careers",
    label: "东风日产官方招聘",
    companyName: "东风日产乘用车公司",
  },
  {
    tenant: "bjsasc",
    sourceKey: "bjsasc-official-careers",
    label: "神舟航天软件官方招聘",
    companyName: "北京神舟航天软件技术股份有限公司",
  },
  {
    tenant: "dearsamsung",
    sourceKey: "dearsamsung-official-careers",
    label: "中国三星官方招聘",
    companyName: "中国三星",
  },
  {
    tenant: "yaskawa",
    sourceKey: "yaskawa-official-careers",
    label: "安川集团（中国地区）官方招聘",
    companyName: "安川集团（中国地区）",
  },
  {
    tenant: "sansi",
    sourceKey: "sansi-official-careers",
    label: "上海三思电子官方招聘",
    companyName: "上海三思电子工程有限公司",
  },
  {
    tenant: "cnsszn",
    sourceKey: "cnsszn-official-careers",
    label: "深视智能官方招聘",
    companyName: "深视智能",
  },
  {
    tenant: "raytrontek",
    sourceKey: "raytrontek-official-careers",
    label: "睿创微纳官方招聘",
    companyName: "睿创微纳",
  },
  {
    tenant: "luxshare-tech",
    sourceKey: "luxshare-tech-official-careers",
    label: "立讯技术官方招聘",
    companyName: "立讯技术",
  },  {
    tenant: "moons",
    sourceKey: "moons-official-careers",
    label: "上海鸣志电器股份有限公司官方招聘",
    companyName: "上海鸣志电器股份有限公司",
  },
  {
    tenant: "bomc",
    sourceKey: "bomc-official-careers",
    label: "中山大洋电机股份有限公司官方招聘",
    companyName: "中山大洋电机股份有限公司",
  },
  {
    tenant: "lango-tech",
    sourceKey: "lango-tech-official-careers",
    label: "朗国科技官方招聘",
    companyName: "朗国科技",
  },
  {
    tenant: "chemsemi",
    sourceKey: "chemsemi-official-careers",
    label: "常州承芯半导体有限公司官方招聘",
    companyName: "常州承芯半导体有限公司",
    sparseJobCount: 4,
  },
  {
    tenant: "farasisenergy",
    sourceKey: "farasisenergy-official-careers",
    label: "孚能科技官方招聘",
    companyName: "孚能科技",
  },
  {
    tenant: "sokon",
    sourceKey: "sokon-official-careers",
    label: "赛力斯集团官方招聘",
    companyName: "赛力斯集团",
  },
  {
    tenant: "cheryholding",
    sourceKey: "cheryholding-official-careers",
    label: "奇瑞控股官方招聘",
    companyName: "奇瑞控股",
  },
  {
    tenant: "metapwr",
    sourceKey: "metapwr-official-careers",
    label: "沛塬电子官方招聘",
    companyName: "沛塬电子",
  },
  {
    tenant: "dzwy",
    sourceKey: "dzwy-official-careers",
    label: "新大正物业集团官方招聘",
    companyName: "新大正物业集团",
  },
  {
    tenant: "copm",
    sourceKey: "copm-official-careers",
    label: "中海物业集团有限公司官方招聘",
    companyName: "中海物业集团有限公司",
  },
  {
    tenant: "arrowgroup",
    sourceKey: "arrowgroup-official-careers",
    label: "箭牌家居集团官方招聘",
    companyName: "箭牌家居集团",
  },
  {
    tenant: "vanchen1",
    sourceKey: "vanchen1-official-careers",
    label: "万辰集团（好想来母公司）官方招聘",
    companyName: "万辰集团（好想来母公司）",
  },
  {
    tenant: "tigermed",
    sourceKey: "tigermed-official-careers",
    label: "杭州泰格医药科技股份有限公司官方招聘",
    companyName: "杭州泰格医药科技股份有限公司",
  },
  {
    tenant: "hnlshm4",
    sourceKey: "hnlshm4-official-careers",
    label: "鸣鸣很忙集团官方招聘",
    companyName: "鸣鸣很忙集团",
  },
  {
    tenant: "3sbio",
    sourceKey: "3sbio-official-careers",
    label: "三生制药官方招聘",
    companyName: "三生制药",
  },
  {
    tenant: "sinotrans",
    sourceKey: "sinotrans-official-careers",
    label: "中国外运官方官方招聘",
    companyName: "中国外运官方",
  },
  {
    tenant: "yonda1",
    sourceKey: "yonda1-official-careers",
    label: "永达集团【新】官方招聘",
    companyName: "永达集团【新】",
  },
  {
    tenant: "pylontech1",
    sourceKey: "pylontech1-official-careers",
    label: "派能科技官方招聘",
    companyName: "派能科技",
  },
  {
    tenant: "baixiangfood",
    sourceKey: "baixiangfood-official-careers",
    label: "白象食品集团官方招聘",
    companyName: "白象食品集团",
  },
  {
    tenant: "huaxiaeye",
    sourceKey: "huaxiaeye-official-careers",
    label: "华厦眼科医院集团官方招聘",
    companyName: "华厦眼科医院集团",
  },
  {
    tenant: "sun-stone",
    sourceKey: "sun-stone-official-careers",
    label: "索通官方招聘",
    companyName: "索通",
  },
  {
    tenant: "kailas",
    sourceKey: "kailas-official-careers",
    label: "广州凯乐石运动科技有限公司官方招聘",
    companyName: "广州凯乐石运动科技有限公司",
  },
  {
    tenant: "delton",
    sourceKey: "delton-official-careers",
    label: "广合官方招聘",
    companyName: "广合",
  },
  {
    tenant: "aixuexi1",
    sourceKey: "aixuexi1-official-careers",
    label: "爱学习教育集团官方招聘",
    companyName: "爱学习教育集团",
  },
  {
    tenant: "njcttq1",
    sourceKey: "njcttq1-official-careers",
    label: "南京正大天晴制药有限公司官方招聘",
    companyName: "南京正大天晴制药有限公司",
  },
  {
    tenant: "amer",
    sourceKey: "amer-official-careers",
    label: "安美科技官方招聘",
    companyName: "安美科技",
  },
  {
    tenant: "yiducloud1",
    sourceKey: "yiducloud1-official-careers",
    label: "医渡科技官方招聘",
    companyName: "医渡科技",
  },
  {
    tenant: "mintai",
    sourceKey: "mintai-official-careers",
    label: "浙江民泰商业银行股份有限公司官方招聘",
    companyName: "浙江民泰商业银行股份有限公司",
  },
  {
    tenant: "fosunpharma",
    sourceKey: "fosunpharma-official-careers",
    label: "复星医药集团官方招聘",
    companyName: "复星医药集团",
  },
  {
    tenant: "pmish-tech",
    sourceKey: "pmish-tech-official-careers",
    label: "上海精测官方招聘",
    companyName: "上海精测",
  },
  {
    tenant: "irootech",
    sourceKey: "irootech-official-careers",
    label: "树根科技官方招聘",
    companyName: "树根科技",
  },
  {
    tenant: "shenlan1",
    sourceKey: "shenlan1-official-careers",
    label: "深蓝航天-2027届校园官方招聘",
    companyName: "深蓝航天-2027届校园",
  },
  {
    tenant: "sanan-e",
    sourceKey: "sanan-e-official-careers",
    label: "三安光电官方招聘",
    companyName: "三安光电",
  },
  {
    tenant: "siic",
    sourceKey: "siic-official-careers",
    label: "上实集团官方招聘",
    companyName: "上实集团",
  },
  {
    tenant: "bjceris",
    sourceKey: "bjceris-official-careers",
    label: "赛瑞斯咨询官方招聘",
    companyName: "赛瑞斯咨询",
  },
  {
    tenant: "yifanyy",
    sourceKey: "yifanyy-official-careers",
    label: "亿帆医药官方招聘",
    companyName: "亿帆医药",
  },
  {
    tenant: "ccd",
    sourceKey: "ccd-official-careers",
    label: "CCD站官方招聘",
    companyName: "CCD站",
  },
  {
    tenant: "cgws1",
    sourceKey: "cgws1-official-careers",
    label: "长城证券官方招聘",
    companyName: "长城证券",
  },
  {
    tenant: "megarobo",
    sourceKey: "megarobo-official-careers",
    label: "镁伽官方招聘",
    companyName: "镁伽",
  },
  {
    tenant: "irayple",
    sourceKey: "irayple-official-careers",
    label: "华睿科技官方招聘",
    companyName: "华睿科技",
  },
  {
    tenant: "tsinghua-eiri",
    sourceKey: "tsinghua-eiri-official-careers",
    label: "清华四川能源互联网研究院官方招聘",
    companyName: "清华四川能源互联网研究院",
  },
  {
    tenant: "jinzaifood",
    sourceKey: "jinzaifood-official-careers",
    label: "劲仔食品官方招聘",
    companyName: "劲仔食品",
  },
  {
    tenant: "longcheerzp1",
    sourceKey: "longcheerzp1-official-careers",
    label: "上海龙旗科技股份有限公司官方招聘",
    companyName: "上海龙旗科技股份有限公司",
  },
  {
    tenant: "powerred",
    sourceKey: "powerred-official-careers",
    label: "跑红官方招聘",
    companyName: "跑红",
  },
  {
    tenant: "satlpec",
    sourceKey: "satlpec-official-careers",
    label: "卫星化学股份有限公司申官方招聘",
    companyName: "卫星化学股份有限公司申",
  },
  {
    tenant: "tsingmicro",
    sourceKey: "tsingmicro-official-careers",
    label: "清微智能官方招聘",
    companyName: "清微智能",
  },

  {
    tenant: "cscnrczp",
    sourceKey: "cscnrczp-official-careers",
    label: "中国星网官方招聘",
    companyName: "中国星网",
  },
  {
    tenant: "vinda",
    sourceKey: "vinda-official-careers",
    label: "维达国际控股有限公司官方招聘",
    companyName: "维达国际控股有限公司",
  },
  {
    tenant: "chempartner",
    sourceKey: "chempartner-official-careers",
    label: "睿智医药官方招聘",
    companyName: "睿智医药",
  },
  {
    tenant: "cmi",
    sourceKey: "cmi-official-careers",
    label: "招商船舶官方招聘",
    companyName: "招商船舶",
  },
  {
    tenant: "crcci",
    sourceKey: "crcci-official-careers",
    label: "中国铁建国际集团有限公司官方招聘",
    companyName: "中国铁建国际集团有限公司",
  },
  {
    tenant: "intellif",
    sourceKey: "intellif-official-careers",
    label: "云天励飞官方招聘",
    companyName: "云天励飞",
  },
  {
    tenant: "joywingmau",
    sourceKey: "joywingmau-official-careers",
    label: "鑫荣懋集团官方招聘",
    companyName: "鑫荣懋集团",
  },
  {
    tenant: "wooduan1",
    sourceKey: "wooduan1-official-careers",
    label: "无端科技官方招聘",
    companyName: "无端科技",
  },
  {
    tenant: "gzsie",
    sourceKey: "gzsie-official-careers",
    label: "赛意官方招聘",
    companyName: "赛意",
  },
  {
    tenant: "webray",
    sourceKey: "webray-official-careers",
    label: "远江盛邦安全科技集团股份有限公司官方招聘",
    companyName: "远江盛邦安全科技集团股份有限公司",
  },
  {
    tenant: "lzlj2",
    sourceKey: "lzlj2-official-careers",
    label: "国窖公司官方招聘",
    companyName: "国窖公司",
  },
  {
    tenant: "novogene",
    sourceKey: "novogene-official-careers",
    label: "北京诺禾致源科技股份有限公司官方招聘",
    companyName: "北京诺禾致源科技股份有限公司",
  },
  {
    tenant: "hr-zjtkjt",
    sourceKey: "hr-zjtkjt-official-careers",
    label: "桐昆集团官方招聘",
    companyName: "桐昆集团",
  },
  {
    tenant: "galaxy",
    sourceKey: "galaxy-official-careers",
    label: "银河航天官方招聘",
    companyName: "银河航天",
  },
  {
    tenant: "youshan",
    sourceKey: "youshan-official-careers",
    label: "友山科技官方招聘",
    companyName: "友山科技",
  },
  {
    tenant: "kapeixi",
    sourceKey: "kapeixi-official-careers",
    label: "卡佩希官方招聘",
    companyName: "卡佩希",
  },
  {
    tenant: "aiper",
    sourceKey: "aiper-official-careers",
    label: "元鼎2026官方招聘",
    companyName: "元鼎2026",
  },
  {
    tenant: "youibot1",
    sourceKey: "youibot1-official-careers",
    label: "优艾智合官方招聘",
    companyName: "优艾智合",
  },
  {
    tenant: "yuewen",
    sourceKey: "yuewen-official-careers",
    label: "阅文集团官方招聘",
    companyName: "阅文集团",
  },
  {
    tenant: "tellhowsofthr",
    sourceKey: "tellhowsofthr-official-careers",
    label: "泰豪软件官方招聘",
    companyName: "泰豪软件",
  },
  {
    tenant: "tfzl",
    sourceKey: "tfzl-official-careers",
    label: "同飞股份官方招聘",
    companyName: "同飞股份",
  },
  {
    tenant: "microsatehr",
    sourceKey: "microsatehr-official-careers",
    label: "卫星创新院官方招聘",
    companyName: "卫星创新院",
  },
  {
    tenant: "aimsphm",
    sourceKey: "aimsphm-official-careers",
    label: "安脉盛官方招聘",
    companyName: "安脉盛",
  },
  {
    tenant: "kingmed",
    sourceKey: "kingmed-official-careers",
    label: "广州金域医学检验中心有限公司官方招聘",
    companyName: "广州金域医学检验中心有限公司",
  },
  {
    tenant: "lxjchina1",
    sourceKey: "lxjchina1-official-careers",
    label: "安徽老乡鸡餐饮有限公司官方招聘",
    companyName: "安徽老乡鸡餐饮有限公司",
  },
  {
    tenant: "zongshen4",
    sourceKey: "zongshen4-official-careers",
    label: "重庆宗申机车工业制造有限公司官方招聘",
    companyName: "重庆宗申机车工业制造有限公司",
  },
  {
    tenant: "hkaco",
    sourceKey: "hkaco-official-careers",
    label: "虹科--Science leads Success官方招聘",
    companyName: "虹科--Science leads Success",
  },
  {
    tenant: "yatsenglobal",
    sourceKey: "yatsenglobal-official-careers",
    label: "逸仙集团官方招聘",
    companyName: "逸仙集团",
  },
  {
    tenant: "jala-sh",
    sourceKey: "jala-sh-official-careers",
    label: "自然堂集团官方招聘",
    companyName: "自然堂集团",
  },
  {
    tenant: "cetctj",
    sourceKey: "cetctj-official-careers",
    label: "中电太极集团官方招聘",
    companyName: "中电太极集团",
  },
  {
    tenant: "kaiquanhr",
    sourceKey: "kaiquanhr-official-careers",
    label: "凯泉官方招聘",
    companyName: "凯泉",
  },
  {
    tenant: "unix-group",
    sourceKey: "unix-group-official-careers",
    label: "优理奇官方招聘",
    companyName: "优理奇",
  },
  {
    tenant: "gejian-semi",
    sourceKey: "gejian-semi-official-careers",
    label: "格见半导体官方招聘",
    companyName: "格见半导体",
  },
  {
    tenant: "xingheng",
    sourceKey: "xingheng-official-careers",
    label: "星恒电源股份有限公司官方招聘",
    companyName: "星恒电源股份有限公司",
  },
  {
    tenant: "hongyantruck1",
    sourceKey: "hongyantruck1-official-careers",
    label: "上汽红岩官方招聘",
    companyName: "上汽红岩",
  },
  {
    tenant: "frontop",
    sourceKey: "frontop-official-careers",
    label: "凡拓数字官方招聘",
    companyName: "凡拓数字",
  },
  {
    tenant: "wisecotech",
    sourceKey: "wisecotech-official-careers",
    label: "睿智合创官方招聘",
    companyName: "睿智合创",
  },
  {
    tenant: "safeglp",
    sourceKey: "safeglp-official-careers",
    label: "赛赋医药官方招聘",
    companyName: "赛赋医药",
  },
  {
    tenant: "zhenshigroup",
    sourceKey: "zhenshigroup-official-careers",
    label: "振石控股集团有限公司官方招聘",
    companyName: "振石控股集团有限公司",
  },
  {
    tenant: "galaxea",
    sourceKey: "galaxea-official-careers",
    label: "星海图官方招聘",
    companyName: "星海图",
  },
  {
    tenant: "junzhenggroup",
    sourceKey: "junzhenggroup-official-careers",
    label: "内蒙古君正能源化工集团股份有限公司官方招聘",
    companyName: "内蒙古君正能源化工集团股份有限公司",
  },
  {
    tenant: "sklinter",
    sourceKey: "sklinter-official-careers",
    label: "宁波赛柯国际贸易有限公司官方招聘",
    companyName: "宁波赛柯国际贸易有限公司",
  },
  {
    tenant: "eastonpharma",
    sourceKey: "eastonpharma-official-careers",
    label: "苑东生物官方招聘",
    companyName: "苑东生物",
  },
  {
    tenant: "jifengseat",
    sourceKey: "jifengseat-official-careers",
    label: "继峰座椅官方招聘",
    companyName: "继峰座椅",
  },
  {
    tenant: "leoking",
    sourceKey: "leoking-official-careers",
    label: "朗坤科技官方招聘",
    companyName: "朗坤科技",
  },
  {
    tenant: "bdstar",
    sourceKey: "bdstar-official-careers",
    label: "北斗星通官方招聘",
    companyName: "北斗星通",
  },
  {
    tenant: "maiheinfo1",
    sourceKey: "maiheinfo1-official-careers",
    label: "麦和官方招聘",
    companyName: "麦和",
  },
  {
    tenant: "lgensol",
    sourceKey: "lgensol-official-careers",
    label: "LG新能源官方招聘",
    companyName: "LG新能源",
  },
  {
    tenant: "shlanbao",
    sourceKey: "shlanbao-official-careers",
    label: "上海兰宝官方招聘",
    companyName: "上海兰宝",
  },
  {
    tenant: "wgtechjx",
    sourceKey: "wgtechjx-official-careers",
    label: "沃格集团官方招聘",
    companyName: "沃格集团",
  },
  {
    tenant: "ksb",
    sourceKey: "ksb-official-careers",
    label: "上海凯士比泵有限公司官方招聘",
    companyName: "上海凯士比泵有限公司",
  },
  {
    tenant: "qleltd1",
    sourceKey: "qleltd1-official-careers",
    label: "渠梁电子有限公司官方招聘",
    companyName: "渠梁电子有限公司",
  },
  {
    tenant: "jcaregroup",
    sourceKey: "jcaregroup-official-careers",
    label: "青岛佳家康官方招聘",
    companyName: "青岛佳家康",
  },
  {
    tenant: "szssmec1",
    sourceKey: "szssmec1-official-careers",
    label: "深圳市国微电子有限公司官方招聘",
    companyName: "深圳市国微电子有限公司",
  },
  {
    tenant: "intsig",
    sourceKey: "intsig-official-careers",
    label: "合合信息官方招聘",
    companyName: "合合信息",
  },
  {
    tenant: "pliith",
    sourceKey: "pliith-official-careers",
    label: "普立思生物科技有限公司官方招聘",
    companyName: "普立思生物科技有限公司",
  },
  {
    tenant: "minospace",
    sourceKey: "minospace-official-careers",
    label: "微纳星空官方招聘",
    companyName: "微纳星空",
  },
  {
    tenant: "yiconcept",
    sourceKey: "yiconcept-official-careers",
    label: "衣臻时装有限公司官方招聘",
    companyName: "衣臻时装有限公司",
  },
  {
    tenant: "evisionics",
    sourceKey: "evisionics-official-careers",
    label: "芯视界微电子科技有限公司官方招聘",
    companyName: "芯视界微电子科技有限公司",
  },
  {
    tenant: "tkgroup",
    sourceKey: "tkgroup-official-careers",
    label: "东江北森官方招聘",
    companyName: "东江北森",
  },
  {
    tenant: "cetc36",
    sourceKey: "cetc36-official-careers",
    label: "中国电子科技集团公司第三十六研究所0607官方招聘",
    companyName: "中国电子科技集团公司第三十六研究所0607",
  },
  {
    tenant: "wljhealth1",
    sourceKey: "wljhealth1-official-careers",
    label: "王老吉官方招聘",
    companyName: "王老吉",
  },
  {
    tenant: "actionstech",
    sourceKey: "actionstech-official-careers",
    label: "炬芯科技官方招聘",
    companyName: "炬芯科技",
  },
  {
    tenant: "lbxx",
    sourceKey: "lbxx-official-careers",
    label: "蜡笔小新官方招聘",
    companyName: "蜡笔小新",
  },
  {
    tenant: "zillnk",
    sourceKey: "zillnk-official-careers",
    label: "恒湾科技官方招聘",
    companyName: "恒湾科技",
  },
  {
    tenant: "apiins",
    sourceKey: "apiins-official-careers",
    label: "亚太财产保险有限公司官方招聘",
    companyName: "亚太财产保险有限公司",
  },
  {
    tenant: "tnong",
    sourceKey: "tnong-official-careers",
    label: "天农食品官方招聘",
    companyName: "天农食品",
  },
  {
    tenant: "kemen",
    sourceKey: "kemen-official-careers",
    label: "陈克明食品股份有限公司官方招聘",
    companyName: "陈克明食品股份有限公司",
  },
  {
    tenant: "ti5robot1",
    sourceKey: "ti5robot1-official-careers",
    label: "钛虎机器人科技（上海）有限公司官方招聘",
    companyName: "钛虎机器人科技（上海）有限公司",
  },
  {
    tenant: "mediatek",
    sourceKey: "mediatek-official-careers",
    label: "联发科技官方招聘",
    companyName: "联发科技",
  },
  {
    tenant: "xcc-zxz",
    sourceKey: "xcc-zxz-official-careers",
    label: "浙江五洲新春集团股份有限公司官方招聘",
    companyName: "浙江五洲新春集团股份有限公司",
  },
  {
    tenant: "lcgljt",
    sourceKey: "lcgljt-official-careers",
    label: "绿城房地产建设管理集团有限公司官方招聘",
    companyName: "绿城房地产建设管理集团有限公司",
  },
  {
    tenant: "stronglaser",
    sourceKey: "stronglaser-official-careers",
    label: "东莞市盛雄激光先进装备股份有限公司官方招聘",
    companyName: "东莞市盛雄激光先进装备股份有限公司",
  },
  {
    tenant: "tianjushi",
    sourceKey: "tianjushi-official-careers",
    label: "天俱时工程科技集团有限公司官方招聘",
    companyName: "天俱时工程科技集团有限公司",
  },
  {
    tenant: "cape",
    sourceKey: "cape-official-careers",
    label: "中国航空综合技术研究所微官方招聘",
    companyName: "中国航空综合技术研究所微",
  },
  {
    tenant: "aura",
    sourceKey: "aura-official-careers",
    label: "奥拉半导体官方招聘",
    companyName: "奥拉半导体",
  },
  {
    tenant: "mailveken",
    sourceKey: "mailveken-official-careers",
    label: "维科技术股份有限公司官方招聘",
    companyName: "维科技术股份有限公司",
  },
  {
    tenant: "orientcable",
    sourceKey: "orientcable-official-careers",
    label: "东方电缆官方招聘",
    companyName: "东方电缆",
  },
  {
    tenant: "wago",
    sourceKey: "wago-official-careers",
    label: "WAGO万可官方招聘",
    companyName: "WAGO万可",
  },
  {
    tenant: "bamatea",
    sourceKey: "bamatea-official-careers",
    label: "八马茶业股份有限公司官方招聘",
    companyName: "八马茶业股份有限公司",
  },
  {
    tenant: "hwatsing1",
    sourceKey: "hwatsing1-official-careers",
    label: "华海清科-2027官方招聘",
    companyName: "华海清科-2027",
  },
  {
    tenant: "forlinx1",
    sourceKey: "forlinx1-official-careers",
    label: "飞凌嵌入式官方招聘",
    companyName: "飞凌嵌入式",
  },
  {
    tenant: "kjgb",
    sourceKey: "kjgb-official-careers",
    label: "高标官方招聘",
    companyName: "高标",
  },
  {
    tenant: "holley",
    sourceKey: "holley-official-careers",
    label: "华立科技股份有限公司官方招聘",
    companyName: "华立科技股份有限公司",
  },
  {
    tenant: "ingin",
    sourceKey: "ingin-official-careers",
    label: "恩井智控官方招聘",
    companyName: "恩井智控",
  },
  {
    tenant: "xtjj",
    sourceKey: "xtjj-official-careers",
    label: "邢台市交通建设集团有限公司官方招聘",
    companyName: "邢台市交通建设集团有限公司",
  },
  {
    tenant: "lesoon",
    sourceKey: "lesoon-official-careers",
    label: "丽迅物流官方招聘",
    companyName: "丽迅物流",
  },
  {
    tenant: "higold",
    sourceKey: "higold-official-careers",
    label: "悍高集团官方招聘",
    companyName: "悍高集团",
  },
  {
    tenant: "wiskind",
    sourceKey: "wiskind-official-careers",
    label: "万事达工业科技股份有限公司官方招聘",
    companyName: "万事达工业科技股份有限公司",
  },
  {
    tenant: "ccgrass",
    sourceKey: "ccgrass-official-careers",
    label: "共创草坪官方招聘",
    companyName: "共创草坪",
  },
  {
    tenant: "xchengtech",
    sourceKey: "xchengtech-official-careers",
    label: "公司投递官方招聘",
    companyName: "公司投递",
  },
  {
    tenant: "morningcore",
    sourceKey: "morningcore-official-careers",
    label: "宸芯科技股份有限公司官方招聘",
    companyName: "宸芯科技股份有限公司",
  },
  {
    tenant: "hzncc",
    sourceKey: "hzncc-official-careers",
    label: "华中数控官方招聘",
    companyName: "华中数控",
  },
  {
    tenant: "zcset",
    sourceKey: "zcset-official-careers",
    label: "芯晖官方招聘",
    companyName: "芯晖",
  },
  {
    tenant: "bhidi",
    sourceKey: "bhidi-official-careers",
    label: "中国电建集团北京勘测设计研究院有限公司官方招聘",
    companyName: "中国电建集团北京勘测设计研究院有限公司",
  },
  {
    tenant: "ceecoic",
    sourceKey: "ceecoic-official-careers",
    label: "能建海投官方招聘",
    companyName: "能建海投",
  },
  {
    tenant: "weldtone",
    sourceKey: "weldtone-official-careers",
    label: "韦尔通科技官方招聘",
    companyName: "韦尔通科技",
  },
  {
    tenant: "vivogx",
    sourceKey: "vivogx-official-careers",
    label: "vivo广西官方招聘",
    companyName: "vivo广西",
  },
  {
    tenant: "malawangzi",
    sourceKey: "malawangzi-official-careers",
    label: "麻辣王子官方招聘",
    companyName: "麻辣王子",
  },
  {
    tenant: "dymind",
    sourceKey: "dymind-official-careers",
    label: "帝迈生物官方招聘",
    companyName: "帝迈生物",
  },
  {
    tenant: "topdon",
    sourceKey: "topdon-official-careers",
    label: "深圳鼎匠创新科技股份有限公司官方招聘",
    companyName: "深圳鼎匠创新科技股份有限公司",
  },
  {
    tenant: "amies",
    sourceKey: "amies-official-careers",
    label: "芯上微装官方招聘",
    companyName: "芯上微装",
  },
  {
    tenant: "tdhx",
    sourceKey: "tdhx-official-careers",
    label: "天地和兴官方招聘",
    companyName: "天地和兴",
  },
  {
    tenant: "monalisagroup",
    sourceKey: "monalisagroup-official-careers",
    label: "蒙娜丽莎集团官方招聘",
    companyName: "蒙娜丽莎集团",
  },
  {
    tenant: "denso",
    sourceKey: "denso-official-careers",
    label: "电装集团官方招聘",
    companyName: "电装集团",
  },
  {
    tenant: "syloon1",
    sourceKey: "syloon1-official-careers",
    label: "宁波赛龙控股集团有限公司站官方招聘",
    companyName: "宁波赛龙控股集团有限公司站",
  },
  {
    tenant: "gzupdc",
    sourceKey: "gzupdc-official-careers",
    label: "市城规公司官方招聘",
    companyName: "市城规公司",
  },
  {
    tenant: "shengyukeji",
    sourceKey: "shengyukeji-official-careers",
    label: "升宇科技官方招聘",
    companyName: "升宇科技",
  },
  {
    tenant: "avicmti",
    sourceKey: "avicmti-official-careers",
    label: "中国航空制造技术研究院官方招聘",
    companyName: "中国航空制造技术研究院",
  },
  {
    tenant: "haiercash",
    sourceKey: "haiercash-official-careers",
    label: "海尔消费金融官方招聘",
    companyName: "海尔消费金融",
  },
  {
    tenant: "znvhr",
    sourceKey: "znvhr-official-careers",
    label: "深圳力维智联技术有限公司官方招聘",
    companyName: "深圳力维智联技术有限公司",
  },
  {
    tenant: "polycac",
    sourceKey: "polycac-official-careers",
    label: "保利工艺官方招聘",
    companyName: "保利工艺",
  },
  {
    tenant: "chang-qiang",
    sourceKey: "chang-qiang-official-careers",
    label: "长强官方招聘",
    companyName: "长强",
  },
  {
    tenant: "dikaxuan1",
    sourceKey: "dikaxuan1-official-careers",
    label: "迪卡轩品牌官方招聘",
    companyName: "迪卡轩品牌",
  },
  {
    tenant: "hbn",
    sourceKey: "hbn-official-careers",
    label: "深圳市护家科技有限公司官方招聘",
    companyName: "深圳市护家科技有限公司",
  },
  {
    tenant: "hrnordkete",
    sourceKey: "hrnordkete-official-careers",
    label: "诺德凯（苏州）智能装备有限公司官方招聘",
    companyName: "诺德凯（苏州）智能装备有限公司",
  },
  {
    tenant: "luxpowertek",
    sourceKey: "luxpowertek-official-careers",
    label: "鹏城新能官方招聘",
    companyName: "鹏城新能",
  },
  {
    tenant: "hzgnj",
    sourceKey: "hzgnj-official-careers",
    label: "菇娘家官方招聘",
    companyName: "菇娘家",
  },
  {
    tenant: "ecdigit",
    sourceKey: "ecdigit-official-careers",
    label: "易碳官方招聘",
    companyName: "易碳",
  },

  {
    tenant: "longshine1",
    sourceKey: "longshine1-official-careers",
    label: "朗新科技集团股份有限公司官方招聘",
    companyName: "朗新科技集团股份有限公司",
  },
  {
    tenant: "yat-pro",
    sourceKey: "yat-pro-official-careers",
    label: "亚特电器官方招聘",
    companyName: "亚特电器",
  },
  {
    tenant: "darryring",
    sourceKey: "darryring-official-careers",
    label: "迪阿股份有限公司官方招聘",
    companyName: "迪阿股份有限公司",
  },
  {
    tenant: "yumccrewtas",
    sourceKey: "yumccrewtas-official-careers",
    label: "百胜中国餐厅招募官方招聘",
    companyName: "百胜中国餐厅招募",
  },
  {
    tenant: "smpv",
    sourceKey: "smpv-official-careers",
    label: "上汽集团大乘用车官方招聘",
    companyName: "上汽集团大乘用车",
  },
  {
    tenant: "hspharm",
    sourceKey: "hspharm-official-careers",
    label: "豪森官方招聘",
    companyName: "豪森",
  },
  {
    tenant: "cttq",
    sourceKey: "cttq-official-careers",
    label: "正大天晴官方招聘",
    companyName: "正大天晴",
  },
  {
    tenant: "cpgroup",
    sourceKey: "cpgroup-official-careers",
    label: "正大集团官方招聘",
    companyName: "正大集团",
  },
  {
    tenant: "vital",
    sourceKey: "vital-official-careers",
    label: "先导科技集团官方招聘",
    companyName: "先导科技集团",
  },
  {
    tenant: "asymchem",
    sourceKey: "asymchem-official-careers",
    label: "凯莱英官方招聘",
    companyName: "凯莱英",
  },
  {
    tenant: "mova",
    sourceKey: "mova-official-careers",
    label: "MOVA官方招聘",
    companyName: "MOVA",
  },
  {
    tenant: "sunshinepcb",
    sourceKey: "sunshinepcb-official-careers",
    label: "明阳电路官方招聘",
    companyName: "明阳电路",
  },
  {
    tenant: "gjzq",
    sourceKey: "gjzq-official-careers",
    label: "国金证券官方招聘",
    companyName: "国金证券",
  },
  {
    tenant: "futurefoton",
    sourceKey: "futurefoton-official-careers",
    label: "北汽福田汽车股份有限公司官方招聘",
    companyName: "北汽福田汽车股份有限公司",
  },
  {
    tenant: "hitachienergy",
    sourceKey: "hitachienergy-official-careers",
    label: "日立能源官方招聘",
    companyName: "日立能源",
  },
  {
    tenant: "wzgsp",
    sourceKey: "wzgsp-official-careers",
    label: "冠盛集团官方招聘",
    companyName: "冠盛集团",
  },
  {
    tenant: "bontopgroup",
    sourceKey: "bontopgroup-official-careers",
    label: "邦泰集团官方招聘",
    companyName: "邦泰集团",
  },
  {
    tenant: "yizumi",
    sourceKey: "yizumi-official-careers",
    label: "伊之密官方招聘",
    companyName: "伊之密",
  },
  {
    tenant: "mywind",
    sourceKey: "mywind-official-careers",
    label: "明阳智慧能源集团股份公司官方招聘",
    companyName: "明阳智慧能源集团股份公司",
  },
  {
    tenant: "tfcsz",
    sourceKey: "tfcsz-official-careers",
    label: "天孚通信官方招聘",
    companyName: "天孚通信",
  },
  {
    tenant: "czcb",
    sourceKey: "czcb-official-careers",
    label: "浙江稠州商业银行股份有限公司官方招聘",
    companyName: "浙江稠州商业银行股份有限公司",
  },
  {
    tenant: "leiligroup",
    sourceKey: "leiligroup-official-careers",
    label: "江苏雷利官方招聘",
    companyName: "江苏雷利",
  },
  {
    tenant: "ovt-omnivision",
    sourceKey: "ovt-omnivision-official-careers",
    label: "豪威科技（上海）有限公司官方招聘",
    companyName: "豪威科技（上海）有限公司",
  },
  {
    tenant: "suzhoubenqhospital",
    sourceKey: "suzhoubenqhospital-official-careers",
    label: "明基医院集团官方招聘",
    companyName: "明基医院集团",
  },
  {
    tenant: "cas-space",
    sourceKey: "cas-space-official-careers",
    label: "中科宇航官方招聘",
    companyName: "中科宇航",
  },
  {
    tenant: "henlius",
    sourceKey: "henlius-official-careers",
    label: "复宏汉霖Henlius官方招聘",
    companyName: "复宏汉霖Henlius",
  },
  {
    tenant: "zyqrpharma1",
    sourceKey: "zyqrpharma1-official-careers",
    label: "启瑞药业官方招聘",
    companyName: "启瑞药业",
  },
  {
    tenant: "enn",
    sourceKey: "enn-official-careers",
    label: "新奥集团官方招聘",
    companyName: "新奥集团",
  },
  {
    tenant: "ghsmc",
    sourceKey: "ghsmc-official-careers",
    label: "杭州积海半导体有限公司官方招聘",
    companyName: "杭州积海半导体有限公司",
  },
  {
    tenant: "shining3d",
    sourceKey: "shining3d-official-careers",
    label: "先临三维官方招聘",
    companyName: "先临三维",
  },
  {
    tenant: "wantwant",
    sourceKey: "wantwant-official-careers",
    label: "旺旺官方招聘",
    companyName: "旺旺",
  },
  {
    tenant: "babycare",
    sourceKey: "babycare-official-careers",
    label: "Babycare-今天你投简历了吗？官方招聘",
    companyName: "Babycare-今天你投简历了吗？",
  },
  {
    tenant: "nvtpower",
    sourceKey: "nvtpower-official-careers",
    label: "东莞新能德科技有限公司官方招聘",
    companyName: "东莞新能德科技有限公司",
  },
  {
    tenant: "yasc",
    sourceKey: "yasc-official-careers",
    label: "YASC官方招聘",
    companyName: "YASC",
  },
  {
    tenant: "wlzq",
    sourceKey: "wlzq-official-careers",
    label: "万联官方招聘",
    companyName: "万联",
  },
  {
    tenant: "acrobiosystems",
    sourceKey: "acrobiosystems-official-careers",
    label: "ACRO官方招聘",
    companyName: "ACRO",
  },
  {
    tenant: "zhuanzhuan",
    sourceKey: "zhuanzhuan-official-careers",
    label: "转转官方招聘",
    companyName: "转转",
  },
  {
    tenant: "neweastech",
    sourceKey: "neweastech-official-careers",
    label: "新毅东官方招聘",
    companyName: "新毅东",
  },
  {
    tenant: "junshibiosciences",
    sourceKey: "junshibiosciences-official-careers",
    label: "君实生物官方招聘",
    companyName: "君实生物",
  },
  {
    tenant: "comix",
    sourceKey: "comix-official-careers",
    label: "深圳齐心集团股份有限公司官方招聘",
    companyName: "深圳齐心集团股份有限公司",
  },
  {
    tenant: "aipower",
    sourceKey: "aipower-official-careers",
    label: "仪电智算官方招聘",
    companyName: "仪电智算",
  },
  {
    tenant: "echint",
    sourceKey: "echint-official-careers",
    label: "成都奕成科技股份有限公司官方招聘",
    companyName: "成都奕成科技股份有限公司",
  },
  {
    tenant: "wasionelectric",
    sourceKey: "wasionelectric-official-careers",
    label: "wayon energy campus recruitment for 2027官方招聘",
    companyName: "wayon energy campus recruitment for 2027",
  },
  {
    tenant: "svolt",
    sourceKey: "svolt-official-careers",
    label: "蜂巢能源官方招聘",
    companyName: "蜂巢能源",
  },
  {
    tenant: "thpmgnew",
    sourceKey: "thpmgnew-official-careers",
    label: "PMI官方招聘",
    companyName: "PMI",
  },
  {
    tenant: "jxepdipowerchina",
    sourceKey: "jxepdipowerchina-official-careers",
    label: "电建江西院官方招聘",
    companyName: "电建江西院",
  },
  {
    tenant: "sddmsh",
    sourceKey: "sddmsh-official-careers",
    label: "东明石化官方招聘",
    companyName: "东明石化",
  },
  {
    tenant: "yfdyf1",
    sourceKey: "yfdyf1-official-careers",
    label: "益丰校招官方招聘",
    companyName: "益丰校招",
  },
  {
    tenant: "hbdsjjt",
    sourceKey: "hbdsjjt-official-careers",
    label: "集团官方招聘",
    companyName: "集团",
  },
  {
    tenant: "aosom1",
    sourceKey: "aosom1-official-careers",
    label: "遨森电商官方招聘",
    companyName: "遨森电商",
  },
  {
    tenant: "hec",
    sourceKey: "hec-official-careers",
    label: "东阳光官方招聘",
    companyName: "东阳光",
  },
  {
    tenant: "eeo",
    sourceKey: "eeo-official-careers",
    label: "Classin官方招聘",
    companyName: "Classin",
  },
  {
    tenant: "risun",
    sourceKey: "risun-official-careers",
    label: "旭阳集团官方招聘",
    companyName: "旭阳集团",
  },
  {
    tenant: "ascentagepharma",
    sourceKey: "ascentagepharma-official-careers",
    label: "亚盛医药官方招聘",
    companyName: "亚盛医药",
  },
  {
    tenant: "insight-med",
    sourceKey: "insight-med-official-careers",
    label: "北芯生命官方招聘",
    companyName: "北芯生命",
  },
  {
    tenant: "ghbank",
    sourceKey: "ghbank-official-careers",
    label: "广东华兴银行官方招聘",
    companyName: "广东华兴银行",
  },
  {
    tenant: "eyuanmat",
    sourceKey: "eyuanmat-official-careers",
    label: "珠海奕源科技有限公司官方招聘",
    companyName: "珠海奕源科技有限公司",
  },
  {
    tenant: "uniconn",
    sourceKey: "uniconn-official-careers",
    label: "壹连官方招聘",
    companyName: "壹连",
  },
  {
    tenant: "csc108",
    sourceKey: "csc108-official-careers",
    label: "中信建投证券官方招聘",
    companyName: "中信建投证券",
  },
  {
    tenant: "lzlj1",
    sourceKey: "lzlj1-official-careers",
    label: "窖龄酒官方招聘",
    companyName: "窖龄酒",
  },
  {
    tenant: "jd-energy",
    sourceKey: "jd-energy-official-careers",
    label: "西安奇点能源股份有限公司官方招聘",
    companyName: "西安奇点能源股份有限公司",
  },
  {
    tenant: "tigstor",
    sourceKey: "tigstor-official-careers",
    label: "深圳市今朝时代股份有限公司官方招聘",
    companyName: "深圳市今朝时代股份有限公司",
  },
  {
    tenant: "whxmc",
    sourceKey: "whxmc-official-careers",
    label: "新芯股份官方招聘",
    companyName: "新芯股份",
  },
  {
    tenant: "sinder",
    sourceKey: "sinder-official-careers",
    label: "信得科技官方招聘",
    companyName: "信得科技",
  },
  {
    tenant: "univhr",
    sourceKey: "univhr-official-careers",
    label: "优宁维集团官方招聘",
    companyName: "优宁维集团",
  },
  {
    tenant: "tuoren",
    sourceKey: "tuoren-official-careers",
    label: "驼人控股集团官方招聘",
    companyName: "驼人控股集团",
  },
  {
    tenant: "snowman",
    sourceKey: "snowman-official-careers",
    label: "福建雪人集团股份有限公司官方招聘",
    companyName: "福建雪人集团股份有限公司",
  },
  {
    tenant: "zjadgroup",
    sourceKey: "zjadgroup-official-careers",
    label: "农发集团官方招聘",
    companyName: "农发集团",
  },
  {
    tenant: "lopal",
    sourceKey: "lopal-official-careers",
    label: "龙蟠科技官方招聘",
    companyName: "龙蟠科技",
  },
  {
    tenant: "honghetech",
    sourceKey: "honghetech-official-careers",
    label: "鸿合科技股份有限公司官方招聘",
    companyName: "鸿合科技股份有限公司",
  },
  {
    tenant: "paratera",
    sourceKey: "paratera-official-careers",
    label: "并行集团官方招聘",
    companyName: "并行集团",
  },
  {
    tenant: "onoff",
    sourceKey: "onoff-official-careers",
    label: "欧伏电气股份有限公司官方招聘",
    companyName: "欧伏电气股份有限公司",
  },
  {
    tenant: "porton",
    sourceKey: "porton-official-careers",
    label: "博腾制药官方招聘",
    companyName: "博腾制药",
  },
  {
    tenant: "yofccampus",
    sourceKey: "yofccampus-official-careers",
    label: "长飞光纤光缆股份有限公司(YOFC)官方招聘",
    companyName: "长飞光纤光缆股份有限公司(YOFC)",
  },
  {
    tenant: "leedarson1",
    sourceKey: "leedarson1-official-careers",
    label: "立达信物联科技官方招聘",
    companyName: "立达信物联科技",
  },
  {
    tenant: "syamt",
    sourceKey: "syamt-official-careers",
    label: "富创精密官方招聘",
    companyName: "富创精密",
  },
  {
    tenant: "homa-hr",
    sourceKey: "homa-hr-official-careers",
    label: "广东奥马冰箱有限公司官方招聘",
    companyName: "广东奥马冰箱有限公司",
  },
  {
    tenant: "anycubic",
    sourceKey: "anycubic-official-careers",
    label: "纵维立方官方招聘",
    companyName: "纵维立方",
  },
  {
    tenant: "sanhome",
    sourceKey: "sanhome-official-careers",
    label: "南京圣和药业股份有限公司官方招聘",
    companyName: "南京圣和药业股份有限公司",
  },
  {
    tenant: "jereh",
    sourceKey: "jereh-official-careers",
    label: "_ —杰瑞集团官方招聘",
    companyName: "_ —杰瑞集团",
  },
  {
    tenant: "guorenzp",
    sourceKey: "guorenzp-official-careers",
    label: "国任保险官方招聘",
    companyName: "国任保险",
  },
  {
    tenant: "famsun",
    sourceKey: "famsun-official-careers",
    label: "丰尚公司官方招聘",
    companyName: "丰尚公司",
  },
  {
    tenant: "donson",
    sourceKey: "donson-official-careers",
    label: "东信时代官方招聘",
    companyName: "东信时代",
  },
  {
    tenant: "yangtenggroup",
    sourceKey: "yangtenggroup-official-careers",
    label: "扬腾创新官方招聘",
    companyName: "扬腾创新",
  },
  {
    tenant: "mosopower",
    sourceKey: "mosopower-official-careers",
    label: "茂硕电源官方招聘",
    companyName: "茂硕电源",
  },
  {
    tenant: "jsyardhz",
    sourceKey: "jsyardhz-official-careers",
    label: "杰西亚-搜索官方招聘",
    companyName: "杰西亚-搜索",
  },
  {
    tenant: "ptm-biolab",
    sourceKey: "ptm-biolab-official-careers",
    label: "景杰生物官方招聘",
    companyName: "景杰生物",
  },
  {
    tenant: "joinsilicon",
    sourceKey: "joinsilicon-official-careers",
    label: "中茵微电子官方招聘",
    companyName: "中茵微电子",
  },
  {
    tenant: "hrbiopharm",
    sourceKey: "hrbiopharm-official-careers",
    label: "宏韧医药官方招聘",
    companyName: "宏韧医药",
  },
  {
    tenant: "ryytn",
    sourceKey: "ryytn-official-careers",
    label: "认养一头牛驿站官方招聘",
    companyName: "认养一头牛驿站",
  },
  {
    tenant: "hanyao",
    sourceKey: "hanyao-official-careers",
    label: "邯药公司官方招聘",
    companyName: "邯药公司",
  },
  {
    tenant: "heyou",
    sourceKey: "heyou-official-careers",
    label: "加入和祐官方招聘",
    companyName: "加入和祐",
  },
  {
    tenant: "histudy",
    sourceKey: "histudy-official-careers",
    label: "快乐学习官方招聘",
    companyName: "快乐学习",
  },
  {
    tenant: "dongguanbank1",
    sourceKey: "dongguanbank1-official-careers",
    label: "东莞银行股份有限公司官方招聘",
    companyName: "东莞银行股份有限公司",
  },
  {
    tenant: "sznari",
    sourceKey: "sznari-official-careers",
    label: "长园深瑞继保自动化有限公司官方招聘",
    companyName: "长园深瑞继保自动化有限公司",
  },
  {
    tenant: "70mai",
    sourceKey: "70mai-official-careers",
    label: "七十迈官方招聘",
    companyName: "七十迈",
  },
  {
    tenant: "sansurehr",
    sourceKey: "sansurehr-official-careers",
    label: "圣湘生物科技股份有限公司官方招聘",
    companyName: "圣湘生物科技股份有限公司",
  },
  {
    tenant: "xmhjjt",
    sourceKey: "xmhjjt-official-careers",
    label: "厦门火炬集团有限公司官方招聘",
    companyName: "厦门火炬集团有限公司",
  },
  {
    tenant: "xynovatech",
    sourceKey: "xynovatech-official-careers",
    label: "曦诺未来官方招聘",
    companyName: "曦诺未来",
  },
  {
    tenant: "goldenhome1",
    sourceKey: "goldenhome1-official-careers",
    label: "金牌厨柜家居科技股份有限公司官方招聘",
    companyName: "金牌厨柜家居科技股份有限公司",
  },
  {
    tenant: "dalipal",
    sourceKey: "dalipal-official-careers",
    label: "达力普石油专用管有限公司官方招聘",
    companyName: "达力普石油专用管有限公司",
  },
  {
    tenant: "streamax",
    sourceKey: "streamax-official-careers",
    label: "锐明技术官方招聘",
    companyName: "锐明技术",
  },
  {
    tenant: "zhaopinxiziec",
    sourceKey: "zhaopinxiziec-official-careers",
    label: "西子健康官方招聘",
    companyName: "西子健康",
  },
  {
    tenant: "greenway-battery",
    sourceKey: "greenway-battery-official-careers",
    label: "博力威官方招聘",
    companyName: "博力威",
  },
  {
    tenant: "injet-instrument",
    sourceKey: "injet-instrument-official-careers",
    label: "英杰晨晖网站官方招聘",
    companyName: "英杰晨晖网站",
  },
  {
    tenant: "chinastock",
    sourceKey: "chinastock-official-careers",
    label: "中国银河证券股份有限公司官方招聘",
    companyName: "中国银河证券股份有限公司",
  },
  {
    tenant: "purcotton1",
    sourceKey: "purcotton1-official-careers",
    label: "全棉时代官方招聘",
    companyName: "全棉时代",
  },
  {
    tenant: "hillstonenet",
    sourceKey: "hillstonenet-official-careers",
    label: "山石网科通信技术股份有限公司官方招聘",
    companyName: "山石网科通信技术股份有限公司",
  },
  {
    tenant: "laoenpusi1",
    sourceKey: "laoenpusi1-official-careers",
    label: "劳恩普斯官方招聘",
    companyName: "劳恩普斯",
  },
  {
    tenant: "sph2",
    sourceKey: "sph2-official-careers",
    label: "上药控股官方招聘",
    companyName: "上药控股",
  },
  {
    tenant: "tingchaoge",
    sourceKey: "tingchaoge-official-careers",
    label: "听潮阁官方招聘",
    companyName: "听潮阁",
  },
  {
    tenant: "viva",
    sourceKey: "viva-official-careers",
    label: "维亚官方招聘",
    companyName: "维亚",
  },
  {
    tenant: "babybus",
    sourceKey: "babybus-official-careers",
    label: "宝宝巴士官方招聘",
    companyName: "宝宝巴士",
  },
  {
    tenant: "oetsky",
    sourceKey: "oetsky-official-careers",
    label: "格蓝若官方招聘",
    companyName: "格蓝若",
  },
  {
    tenant: "winnermedical",
    sourceKey: "winnermedical-official-careers",
    label: "稳健医疗官方招聘",
    companyName: "稳健医疗",
  },
  {
    tenant: "wuzheng1",
    sourceKey: "wuzheng1-official-careers",
    label: "山东五征集团有限公司官方招聘",
    companyName: "山东五征集团有限公司",
  },
  {
    tenant: "luyuan",
    sourceKey: "luyuan-official-careers",
    label: "浙江绿源电动车有限公司官方招聘",
    companyName: "浙江绿源电动车有限公司",
  },
  {
    tenant: "gths",
    sourceKey: "gths-official-careers",
    label: "国泰华盛官方招聘",
    companyName: "国泰华盛",
  },
  {
    tenant: "navinfo102",
    sourceKey: "navinfo102-official-careers",
    label: "四维总官方招聘",
    companyName: "四维总",
  },
  {
    tenant: "joinnlab",
    sourceKey: "joinnlab-official-careers",
    label: "北京昭衍新药研究中心股份有限公司官方招聘",
    companyName: "北京昭衍新药研究中心股份有限公司",
  },
  {
    tenant: "egova",
    sourceKey: "egova-official-careers",
    label: "数字政通官方招聘",
    companyName: "数字政通",
  },
  {
    tenant: "qiyuanzp",
    sourceKey: "qiyuanzp-official-careers",
    label: "启元实验室官方招聘",
    companyName: "启元实验室",
  },
  {
    tenant: "zxmoto",
    sourceKey: "zxmoto-official-careers",
    label: "张雪机车官方招聘",
    companyName: "张雪机车",
  },
  {
    tenant: "ruhlamat",
    sourceKey: "ruhlamat-official-careers",
    label: "儒拉玛特官方招聘",
    companyName: "儒拉玛特",
  },
  {
    tenant: "tianyupharm",
    sourceKey: "tianyupharm-official-careers",
    label: "浙江天宇药业股份有限公司官方招聘",
    companyName: "浙江天宇药业股份有限公司",
  },
  {
    tenant: "nerin",
    sourceKey: "nerin-official-careers",
    label: "中国瑞林官方招聘",
    companyName: "中国瑞林",
  },
  {
    tenant: "ruyifilm",
    sourceKey: "ruyifilm-official-careers",
    label: "儒意电影官方招聘",
    companyName: "儒意电影",
  },
  {
    tenant: "fast",
    sourceKey: "fast-official-careers",
    label: "法士特官方招聘",
    companyName: "法士特",
  },
  {
    tenant: "pharmaresources",
    sourceKey: "pharmaresources-official-careers",
    label: "泓博医药官方招聘",
    companyName: "泓博医药",
  },
  {
    tenant: "flagchem",
    sourceKey: "flagchem-official-careers",
    label: "江苏中旗科技股份有限公司官方招聘",
    companyName: "江苏中旗科技股份有限公司",
  },
  {
    tenant: "xsjthr",
    sourceKey: "xsjthr-official-careers",
    label: "宁波旭升集团股份有限公司官方招聘",
    companyName: "宁波旭升集团股份有限公司",
  },
  {
    tenant: "smbccn",
    sourceKey: "smbccn-official-careers",
    label: "三井住友银行（中国）有限公司官方招聘",
    companyName: "三井住友银行（中国）有限公司",
  },
  {
    tenant: "ashsh",
    sourceKey: "ashsh-official-careers",
    label: "生生物流官方招聘",
    companyName: "生生物流",
  },
  {
    tenant: "super",
    sourceKey: "super-official-careers",
    label: "山蒲照明官方招聘",
    companyName: "山蒲照明",
  },
  {
    tenant: "yingfu",
    sourceKey: "yingfu-official-careers",
    label: "英孚教育官方招聘",
    companyName: "英孚教育",
  },
  {
    tenant: "gnlifetech",
    sourceKey: "gnlifetech-official-careers",
    label: "循证科技官方招聘",
    companyName: "循证科技",
  },
  {
    tenant: "jiayinfintech",
    sourceKey: "jiayinfintech-official-careers",
    label: "嘉银科技官方招聘",
    companyName: "嘉银科技",
  },
  {
    tenant: "sdqcpc",
    sourceKey: "sdqcpc-official-careers",
    label: "齐成控股集团官方招聘",
    companyName: "齐成控股集团",
  },
  {
    tenant: "robotphoenix",
    sourceKey: "robotphoenix-official-careers",
    label: "翼菲科技官方招聘",
    companyName: "翼菲科技",
  },
  {
    tenant: "lgmg",
    sourceKey: "lgmg-official-careers",
    label: "临工重机官方招聘",
    companyName: "临工重机",
  },
  {
    tenant: "baictruck",
    sourceKey: "baictruck-official-careers",
    label: "北汽重卡官方招聘",
    companyName: "北汽重卡",
  },
  {
    tenant: "eswin-si",
    sourceKey: "eswin-si-official-careers",
    label: "西安奕斯伟材料科技股份有限公司官方招聘",
    companyName: "西安奕斯伟材料科技股份有限公司",
  },
  {
    tenant: "daxinoppo",
    sourceKey: "daxinoppo-official-careers",
    label: "大信集团 . 西南OPPO官方招聘",
    companyName: "大信集团 . 西南OPPO",
  },
  {
    tenant: "heavengifts",
    sourceKey: "heavengifts-official-careers",
    label: "爱奇迹官方招聘",
    companyName: "爱奇迹",
  },
  {
    tenant: "soaring",
    sourceKey: "soaring-official-careers",
    label: "索英电气官方招聘",
    companyName: "索英电气",
  },
  {
    tenant: "noposion",
    sourceKey: "noposion-official-careers",
    label: "诺普信官方招聘",
    companyName: "诺普信",
  },
  {
    tenant: "sansec",
    sourceKey: "sansec-official-careers",
    label: "三未信安官方招聘",
    companyName: "三未信安",
  },
  {
    tenant: "voss",
    sourceKey: "voss-official-careers",
    label: "福士汽车官方招聘",
    companyName: "福士汽车",
  },
  {
    tenant: "zybio",
    sourceKey: "zybio-official-careers",
    label: "中元汇吉官方招聘",
    companyName: "中元汇吉",
  },
  {
    tenant: "wika",
    sourceKey: "wika-official-careers",
    label: "威卡中国官方招聘",
    companyName: "威卡中国",
  },
  {
    tenant: "gzmetro",
    sourceKey: "gzmetro-official-careers",
    label: "广州地铁集团有限公司官方招聘",
    companyName: "广州地铁集团有限公司",
  },
  {
    tenant: "mirmiles",
    sourceKey: "mirmiles-official-careers",
    label: "美迈科技官方招聘",
    companyName: "美迈科技",
  },
  {
    tenant: "bananain1",
    sourceKey: "bananain1-official-careers",
    label: "三立人官方招聘",
    companyName: "三立人",
  },
  {
    tenant: "oseasy",
    sourceKey: "oseasy-official-careers",
    label: "噢易云官方招聘",
    companyName: "噢易云",
  },
  {
    tenant: "mp-tech",
    sourceKey: "mp-tech-official-careers",
    label: "江苏芯长征微电子集团股份有限公司官方招聘",
    companyName: "江苏芯长征微电子集团股份有限公司",
  },
  {
    tenant: "farben",
    sourceKey: "farben-official-careers",
    label: "法本信息官方招聘",
    companyName: "法本信息",
  },
  {
    tenant: "xmgdjt",
    sourceKey: "xmgdjt-official-careers",
    label: "厦门轨道建设发展集团有限公司官方招聘",
    companyName: "厦门轨道建设发展集团有限公司",
  },
  {
    tenant: "foresealife",
    sourceKey: "foresealife-official-careers",
    label: "前海人寿官方招聘",
    companyName: "前海人寿",
  },
  {
    tenant: "zhongshianhong2",
    sourceKey: "zhongshianhong2-official-careers",
    label: "瘦吧科技官方招聘",
    companyName: "瘦吧科技",
  },
  {
    tenant: "citicdesign",
    sourceKey: "citicdesign-official-careers",
    label: "中信建筑设计研究总院有限公司官方招聘",
    companyName: "中信建筑设计研究总院有限公司",
  },
  {
    tenant: "kniulink",
    sourceKey: "kniulink-official-careers",
    label: "牛芯半导体企业官方招聘",
    companyName: "牛芯半导体企业",
  },
  {
    tenant: "astroai",
    sourceKey: "astroai-official-careers",
    label: "麦一科技官方招聘",
    companyName: "麦一科技",
  },
  {
    tenant: "bicheng",
    sourceKey: "bicheng-official-careers",
    label: "碧橙数字官方招聘",
    companyName: "碧橙数字",
  },
  {
    tenant: "fuerda",
    sourceKey: "fuerda-official-careers",
    label: "宁波福尔达智能科技股份有限公司-校招官方招聘",
    companyName: "宁波福尔达智能科技股份有限公司-校招",
  },
  {
    tenant: "7sef",
    sourceKey: "7sef-official-careers",
    label: "七色纺商业连锁有限公司官方招聘",
    companyName: "七色纺商业连锁有限公司",
  },
  {
    tenant: "yfytalent",
    sourceKey: "yfytalent-official-careers",
    label: "一飞院官方招聘",
    companyName: "一飞院",
  },
  {
    tenant: "zhongkehuanbao",
    sourceKey: "zhongkehuanbao-official-careers",
    label: "中科环保官方招聘",
    companyName: "中科环保",
  },
  {
    tenant: "nationalchip",
    sourceKey: "nationalchip-official-careers",
    label: "国芯微nationalchip官方招聘",
    companyName: "国芯微nationalchip",
  },
  {
    tenant: "asustek",
    sourceKey: "asustek-official-careers",
    label: "华硕科技（苏州）有限公司官方招聘",
    companyName: "华硕科技（苏州）有限公司",
  },
  {
    tenant: "sibionics1",
    sourceKey: "sibionics1-official-careers",
    label: "硅基仿生校招官方招聘",
    companyName: "硅基仿生校招",
  },
  {
    tenant: "ahxunying",
    sourceKey: "ahxunying-official-careers",
    label: "安徽巡鹰新能源集团有限公司官方招聘",
    companyName: "安徽巡鹰新能源集团有限公司",
  },
  {
    tenant: "lkksh",
    sourceKey: "lkksh-official-careers",
    label: "李锦记酱料中国官方招聘",
    companyName: "李锦记酱料中国",
  },
  {
    tenant: "newland",
    sourceKey: "newland-official-careers",
    label: "新大陆科技集团官方招聘",
    companyName: "新大陆科技集团",
  },
  {
    tenant: "lsjyzp",
    sourceKey: "lsjyzp-official-careers",
    label: "湖北绿色家园材料技术股份有限公司官方招聘",
    companyName: "湖北绿色家园材料技术股份有限公司",
  },
  {
    tenant: "chinacpt",
    sourceKey: "chinacpt-official-careers",
    label: "康比特官方招聘",
    companyName: "康比特",
  },
  {
    tenant: "gz-foreseahealth",
    sourceKey: "gz-foreseahealth-official-careers",
    label: "广州总医院官方招聘",
    companyName: "广州总医院",
  },
  {
    tenant: "csvw",
    sourceKey: "csvw-official-careers",
    label: "众里寻星 新篇将启官方招聘",
    companyName: "众里寻星 新篇将启",
  },
  {
    tenant: "gloria",
    sourceKey: "gloria-official-careers",
    label: "GOELIA歌莉娅官方招聘",
    companyName: "GOELIA歌莉娅",
  },
  {
    tenant: "tianyinb",
    sourceKey: "tianyinb-official-careers",
    label: "天益医疗官方招聘",
    companyName: "天益医疗",
  },
  {
    tenant: "visionstar",
    sourceKey: "visionstar-official-careers",
    label: "剧星传媒（超新星）官方招聘",
    companyName: "剧星传媒（超新星）",
  },
  {
    tenant: "aswatson",
    sourceKey: "aswatson-official-careers",
    label: "屈臣氏饮料官方招聘",
    companyName: "屈臣氏饮料",
  },
  {
    tenant: "giada",
    sourceKey: "giada-official-careers",
    label: "深圳杰和-首页官方招聘",
    companyName: "深圳杰和-首页",
  },
  {
    tenant: "cictmobile",
    sourceKey: "cictmobile-official-careers",
    label: "中信科移动官方招聘",
    companyName: "中信科移动",
  },
  {
    tenant: "nawaa",
    sourceKey: "nawaa-official-careers",
    label: "南华期货官方招聘",
    companyName: "南华期货",
  },
  {
    tenant: "genxinyuecom",
    sourceKey: "genxinyuecom-official-careers",
    label: "亘芯悦官方招聘",
    companyName: "亘芯悦",
  },
  {
    tenant: "ecmax",
    sourceKey: "ecmax-official-careers",
    label: "苏州极易科技股份有限公司官方招聘",
    companyName: "苏州极易科技股份有限公司",
  },
  {
    tenant: "snyu1",
    sourceKey: "snyu1-official-careers",
    label: "翔宇实业集团有限公司官方招聘",
    companyName: "翔宇实业集团有限公司",
  },
  {
    tenant: "univista-isg",
    sourceKey: "univista-isg-official-careers",
    label: "合见工软官方招聘",
    companyName: "合见工软",
  },
  {
    tenant: "cndi",
    sourceKey: "cndi-official-careers",
    label: "中国南山官方招聘",
    companyName: "中国南山",
  },
  {
    tenant: "csic717",
    sourceKey: "csic717-official-careers",
    label: "717研究所官方招聘",
    companyName: "717研究所",
  },
  {
    tenant: "tuniu",
    sourceKey: "tuniu-official-careers",
    label: "途牛旅游网官方招聘",
    companyName: "途牛旅游网",
  },
  {
    tenant: "xingqudao",
    sourceKey: "xingqudao-official-careers",
    label: "兴趣岛官方招聘",
    companyName: "兴趣岛",
  },
  {
    tenant: "alandgroup",
    sourceKey: "alandgroup-official-careers",
    label: "艾兰得官方招聘",
    companyName: "艾兰得",
  },
  {
    tenant: "szbxl",
    sourceKey: "szbxl-official-careers",
    label: "柏星龙官方招聘",
    companyName: "柏星龙",
  },
  {
    tenant: "acpl-cummins",
    sourceKey: "acpl-cummins-official-careers",
    label: "安徽康明斯官方招聘",
    companyName: "安徽康明斯",
  },
  {
    tenant: "zbom",
    sourceKey: "zbom-official-careers",
    label: "志邦家居官方招聘",
    companyName: "志邦家居",
  },
  {
    tenant: "watchdata",
    sourceKey: "watchdata-official-careers",
    label: "握奇数据官方招聘",
    companyName: "握奇数据",
  },
  {
    tenant: "strlaser",
    sourceKey: "strlaser-official-careers",
    label: "四川思创激光科技有限公司官方招聘",
    companyName: "四川思创激光科技有限公司",
  },
  {
    tenant: "yarbo",
    sourceKey: "yarbo-official-careers",
    label: "汉阳科技官方招聘",
    companyName: "汉阳科技",
  },
  {
    tenant: "hollyland",
    sourceKey: "hollyland-official-careers",
    label: "昊一源官方招聘",
    companyName: "昊一源",
  },
  {
    tenant: "chinalife",
    sourceKey: "chinalife-official-careers",
    label: "中国人寿官方招聘",
    companyName: "中国人寿",
  },
  {
    tenant: "jobtaikang",
    sourceKey: "jobtaikang-official-careers",
    label: "泰康官方招聘",
    companyName: "泰康",
  },
  {
    tenant: "cfmoto",
    sourceKey: "cfmoto-official-careers",
    label: "春风动力官方招聘",
    companyName: "春风动力",
  },
  {
    tenant: "jzfz",
    sourceKey: "jzfz-official-careers",
    label: "基准方中官方招聘",
    companyName: "基准方中",
  },
  {
    tenant: "kanion",
    sourceKey: "kanion-official-careers",
    label: "江苏康缘药业股份有限公司官方招聘",
    companyName: "江苏康缘药业股份有限公司",
  },
  {
    tenant: "dcits",
    sourceKey: "dcits-official-careers",
    label: "神州信息官方招聘",
    companyName: "神州信息",
  },
  {
    tenant: "cmhk",
    sourceKey: "cmhk-official-careers",
    label: "招商局集团官方招聘",
    companyName: "招商局集团",
  },
  {
    tenant: "cn",
    sourceKey: "cn-official-careers",
    label: "财险官方招聘",
    companyName: "财险",
  },
  {
    tenant: "djbx",
    sourceKey: "djbx-official-careers",
    label: "大家保险集团有限责任公司官方招聘",
    companyName: "大家保险集团有限责任公司",
  },
  {
    tenant: "jmgroup-o",
    sourceKey: "jmgroup-o-official-careers",
    label: "JM华中华东区官方招聘",
    companyName: "JM华中华东区",
  },
  {
    tenant: "hoshine",
    sourceKey: "hoshine-official-careers",
    label: "合盛官方招聘",
    companyName: "合盛",
  },
  {
    tenant: "ccthr",
    sourceKey: "ccthr-official-careers",
    label: "中国诚通官方招聘",
    companyName: "中国诚通",
  },
  {
    tenant: "xtransfer",
    sourceKey: "xtransfer-official-careers",
    label: "XTransfer官方招聘",
    companyName: "XTransfer",
  },
  {
    tenant: "smec",
    sourceKey: "smec-official-careers",
    label: "芯联集成电路制造股份有限公司官方招聘",
    companyName: "芯联集成电路制造股份有限公司",
  },
  {
    tenant: "uniqlo",
    sourceKey: "uniqlo-official-careers",
    label: "优衣库官方招聘",
    companyName: "优衣库",
  },
  {
    tenant: "charleskeith",
    sourceKey: "charleskeith-official-careers",
    label: "桦洁商贸（上海）有限公司官方招聘",
    companyName: "桦洁商贸（上海）有限公司",
  },
  {
    tenant: "eppen",
    sourceKey: "eppen-official-careers",
    label: "公司微信公众号官方招聘",
    companyName: "公司微信公众号",
  },
  {
    tenant: "fox-ess",
    sourceKey: "fox-ess-official-careers",
    label: "麦田能源官方招聘",
    companyName: "麦田能源",
  },
  {
    tenant: "ronbay",
    sourceKey: "ronbay-official-careers",
    label: "容百集团官方招聘",
    companyName: "容百集团",
  },
  {
    tenant: "njzq",
    sourceKey: "njzq-official-careers",
    label: "南京证券官方招聘",
    companyName: "南京证券",
  },
  {
    tenant: "xtc-xny1",
    sourceKey: "xtc-xny1-official-careers",
    label: "厦钨新能源官方招聘",
    companyName: "厦钨新能源",
  },
  {
    tenant: "reactor-micro",
    sourceKey: "reactor-micro-official-careers",
    label: "亚成微电子官方招聘",
    companyName: "亚成微电子",
  },
  {
    tenant: "vistar",
    sourceKey: "vistar-official-careers",
    label: "辰显光电官方招聘",
    companyName: "辰显光电",
  },
  {
    tenant: "hetao101",
    sourceKey: "hetao101-official-careers",
    label: "核桃编程官方招聘",
    companyName: "核桃编程",
  },
  {
    tenant: "hengdian2",
    sourceKey: "hengdian2-official-careers",
    label: "英洛华科技股份有限公司官方招聘",
    companyName: "英洛华科技股份有限公司",
  },
  {
    tenant: "jsgian",
    sourceKey: "jsgian-official-careers",
    label: "精研科技官方招聘",
    companyName: "精研科技",
  },
  {
    tenant: "yntrust",
    sourceKey: "yntrust-official-careers",
    label: "云南国际信托有限公司官方招聘",
    companyName: "云南国际信托有限公司",
  },
  {
    tenant: "ldrobot",
    sourceKey: "ldrobot-official-careers",
    label: "乐动机器人官方招聘",
    companyName: "乐动机器人",
  },
  {
    tenant: "suzhoubank",
    sourceKey: "suzhoubank-official-careers",
    label: "苏州银行官方招聘",
    companyName: "苏州银行",
  },
  {
    tenant: "nbjingchengmotor",
    sourceKey: "nbjingchengmotor-official-careers",
    label: "精成电机官方招聘",
    companyName: "精成电机",
  },
  {
    tenant: "senci",
    sourceKey: "senci-official-careers",
    label: "对外官方招聘",
    companyName: "对外",
  },
  {
    tenant: "cscb",
    sourceKey: "cscb-official-careers",
    label: "长行官方招聘",
    companyName: "长行",
  },
  {
    tenant: "igetcool",
    sourceKey: "igetcool-official-careers",
    label: "少年得到官方招聘",
    companyName: "少年得到",
  },
  {
    tenant: "aucma",
    sourceKey: "aucma-official-careers",
    label: "澳柯玛股份有限公司官方招聘",
    companyName: "澳柯玛股份有限公司",
  },
  {
    tenant: "britesemi",
    sourceKey: "britesemi-official-careers",
    label: "灿芯半导体官方招聘",
    companyName: "灿芯半导体",
  },
  {
    tenant: "qwwz",
    sourceKey: "qwwz-official-careers",
    label: "青蛙王子（中国）日化有限公司官方招聘",
    companyName: "青蛙王子（中国）日化有限公司",
  },
  {
    tenant: "bfhc1",
    sourceKey: "bfhc1-official-careers",
    label: "华丞电子官方招聘",
    companyName: "华丞电子",
  },
  {
    tenant: "hisunpharm",
    sourceKey: "hisunpharm-official-careers",
    label: "海正药业官方招聘",
    companyName: "海正药业",
  },
  {
    tenant: "jsboth",
    sourceKey: "jsboth-official-careers",
    label: "柏诚科技股份有限公司官方招聘",
    companyName: "柏诚科技股份有限公司",
  },
  {
    tenant: "trsgroup1",
    sourceKey: "trsgroup1-official-careers",
    label: "唐人神官方招聘",
    companyName: "唐人神",
  },
  {
    tenant: "cmfchina",
    sourceKey: "cmfchina-official-careers",
    label: "招商基金官方招聘",
    companyName: "招商基金",
  },
  {
    tenant: "yunzhangfang",
    sourceKey: "yunzhangfang-official-careers",
    label: "云帐房官方招聘",
    companyName: "云帐房",
  },
  {
    tenant: "shenghonggroup",
    sourceKey: "shenghonggroup-official-careers",
    label: "盛虹控股集团有限公司官方招聘",
    companyName: "盛虹控股集团有限公司",
  },
  {
    tenant: "qhkyfund",
    sourceKey: "qhkyfund-official-careers",
    label: "前海开源基金管理有限公司官方招聘",
    companyName: "前海开源基金管理有限公司",
  },
  {
    tenant: "gention",
    sourceKey: "gention-official-careers",
    label: "格通智联官方招聘",
    companyName: "格通智联",
  },
  {
    tenant: "innostar",
    sourceKey: "innostar-official-careers",
    label: "益诺思官方招聘",
    companyName: "益诺思",
  },
  {
    tenant: "stonkam",
    sourceKey: "stonkam-official-careers",
    label: "广州敏视官方招聘",
    companyName: "广州敏视",
  },
  {
    tenant: "geek3",
    sourceKey: "geek3-official-careers",
    label: "极客未来（新）官方招聘",
    companyName: "极客未来（新）",
  },
  {
    tenant: "mspharm3",
    sourceKey: "mspharm3-official-careers",
    label: "杭州民生健康药业股份有限公司官方招聘",
    companyName: "杭州民生健康药业股份有限公司",
  },
  {
    tenant: "iwhalecloud1",
    sourceKey: "iwhalecloud1-official-careers",
    label: "浩鲸科技官方招聘",
    companyName: "浩鲸科技",
  },
  {
    tenant: "woanhome",
    sourceKey: "woanhome-official-careers",
    label: "卧安机器人官方招聘",
    companyName: "卧安机器人",
  },
  {
    tenant: "enginetech",
    sourceKey: "enginetech-official-careers",
    label: "安擎官方招聘",
    companyName: "安擎",
  },
  {
    tenant: "bhzq",
    sourceKey: "bhzq-official-careers",
    label: "渤海证券股份有限公司官方招聘",
    companyName: "渤海证券股份有限公司",
  },
  {
    tenant: "idcgroup",
    sourceKey: "idcgroup-official-careers",
    label: "艾迪西集团官方招聘",
    companyName: "艾迪西集团",
  },
  {
    tenant: "pantum",
    sourceKey: "pantum-official-careers",
    label: "纳思达官方招聘",
    companyName: "纳思达",
  },
  {
    tenant: "southsurvey",
    sourceKey: "southsurvey-official-careers",
    label: "南方测绘集团官方招聘",
    companyName: "南方测绘集团",
  },
  {
    tenant: "newlandpayment",
    sourceKey: "newlandpayment-official-careers",
    label: "新大陆支付技术官方招聘",
    companyName: "新大陆支付技术",
  },
  {
    tenant: "leyaoyao",
    sourceKey: "leyaoyao-official-careers",
    label: "星云开物官方招聘",
    companyName: "星云开物",
  },
  {
    tenant: "yaxon",
    sourceKey: "yaxon-official-careers",
    label: "厦门雅迅智联科技股份有限公司官方招聘",
    companyName: "厦门雅迅智联科技股份有限公司",
  },
  {
    tenant: "xpgco",
    sourceKey: "xpgco-official-careers",
    label: "厦门港务控股集团有限公司官方招聘",
    companyName: "厦门港务控股集团有限公司",
  },
  {
    tenant: "warrant",
    sourceKey: "warrant-official-careers",
    label: "华纳大药厂官方招聘",
    companyName: "华纳大药厂",
  },
  {
    tenant: "kumhosunny2",
    sourceKey: "kumhosunny2-official-careers",
    label: "锦湖日丽官方招聘",
    companyName: "锦湖日丽",
  },
  {
    tenant: "hengdian5",
    sourceKey: "hengdian5-official-careers",
    label: "横店资本官方招聘",
    companyName: "横店资本",
  },
  {
    tenant: "ringpu1",
    sourceKey: "ringpu1-official-careers",
    label: "瑞普生物股份有限公司官方招聘",
    companyName: "瑞普生物股份有限公司",
  },
  {
    tenant: "ccccltd",
    sourceKey: "ccccltd-official-careers",
    label: "中国交建官方招聘",
    companyName: "中国交建",
  },
  {
    tenant: "haid1",
    sourceKey: "haid1-official-careers",
    label: "海大官方招聘",
    companyName: "海大",
  },
  {
    tenant: "genertec",
    sourceKey: "genertec-official-careers",
    label: "通用技术集团官方招聘",
    companyName: "通用技术集团",
  },
  {
    tenant: "nesc",
    sourceKey: "nesc-official-careers",
    label: "东北证券股份有限公司官方招聘",
    companyName: "东北证券股份有限公司",
  },
  {
    tenant: "yangzijiang",
    sourceKey: "yangzijiang-official-careers",
    label: "扬子江药业集团官方招聘",
    companyName: "扬子江药业集团",
  },
  {
    tenant: "popmart",
    sourceKey: "popmart-official-careers",
    label: "泡泡玛特官方招聘",
    companyName: "泡泡玛特",
  },
  {
    tenant: "qilu-pharma",
    sourceKey: "qilu-pharma-official-careers",
    label: "齐鲁制药集团有限公司官方招聘",
    companyName: "齐鲁制药集团有限公司",
  },
  {
    tenant: "weichai",
    sourceKey: "weichai-official-careers",
    label: "潍柴集团官方招聘",
    companyName: "潍柴集团",
  },
  {
    tenant: "suna-opto",
    sourceKey: "suna-opto-official-careers",
    label: "苏纳SUNA官方招聘",
    companyName: "苏纳SUNA",
  },
  {
    tenant: "linshimuye",
    sourceKey: "linshimuye-official-careers",
    label: "LINSY 林氏官方招聘",
    companyName: "LINSY 林氏",
  },
  {
    tenant: "norincogroupzhaopin",
    sourceKey: "norincogroupzhaopin-official-careers",
    label: "中国兵器工业官方招聘",
    companyName: "中国兵器工业",
  },
  {
    tenant: "sxqc",
    sourceKey: "sxqc-official-careers",
    label: "陕汽控股官方招聘",
    companyName: "陕汽控股",
  },
  {
    tenant: "twsz",
    sourceKey: "twsz-official-careers",
    label: "深圳市共进电子有限公司官方招聘",
    companyName: "深圳市共进电子有限公司",
  },
  {
    tenant: "sph",
    sourceKey: "sph-official-careers",
    label: "上海医药官方招聘",
    companyName: "上海医药",
  },
  {
    tenant: "ebscn",
    sourceKey: "ebscn-official-careers",
    label: "光大证券股份有限公司官方招聘",
    companyName: "光大证券股份有限公司",
  },
  {
    tenant: "zjtlcb",
    sourceKey: "zjtlcb-official-careers",
    label: "浙江泰隆商业银行官方招聘",
    companyName: "浙江泰隆商业银行",
  },
  {
    tenant: "zhxcn",
    sourceKey: "zhxcn-official-careers",
    label: "中迅农科官方招聘",
    companyName: "中迅农科",
  },
  {
    tenant: "leekr",
    sourceKey: "leekr-official-careers",
    label: "利氪科技官方招聘",
    companyName: "利氪科技",
  },
  {
    tenant: "ylyuehuolizp",
    sourceKey: "ylyuehuolizp-official-careers",
    label: "悦联商业官方招聘",
    companyName: "悦联商业",
  },
  {
    tenant: "gravityxr",
    sourceKey: "gravityxr-official-careers",
    label: "万有引力（宁波）电子科技有限公司官方招聘",
    companyName: "万有引力（宁波）电子科技有限公司",
  },
  {
    tenant: "yzkgbdagroup",
    sourceKey: "yzkgbdagroup-official-careers",
    label: "亦庄控股官方招聘",
    companyName: "亦庄控股",
  },
  {
    tenant: "sgssemi",
    sourceKey: "sgssemi-official-careers",
    label: "盛吉盛官方招聘",
    companyName: "盛吉盛",
  },
  {
    tenant: "creality",
    sourceKey: "creality-official-careers",
    label: "创想三维官方招聘",
    companyName: "创想三维",
  },
  {
    tenant: "hcmicro",
    sourceKey: "hcmicro-official-careers",
    label: "华创微官方招聘",
    companyName: "华创微",
  },
  {
    tenant: "mengniu",
    sourceKey: "mengniu-official-careers",
    label: "蒙牛官方招聘",
    companyName: "蒙牛",
  },
  {
    tenant: "miniso",
    sourceKey: "miniso-official-careers",
    label: "名创优品官方招聘",
    companyName: "名创优品",
  },
  {
    tenant: "shenergy",
    sourceKey: "shenergy-official-careers",
    label: "申能集团官方招聘",
    companyName: "申能集团",
  },
  {
    tenant: "olight",
    sourceKey: "olight-official-careers",
    label: "傲雷集团官方招聘",
    companyName: "傲雷集团",
  },
  {
    tenant: "kylinos",
    sourceKey: "kylinos-official-careers",
    label: "麒麟软件官方招聘",
    companyName: "麒麟软件",
  },
  {
    tenant: "pingcheng",
    sourceKey: "pingcheng-official-careers",
    label: "品诚电商官方招聘",
    companyName: "品诚电商",
  },
  {
    tenant: "kunlunxin1",
    sourceKey: "kunlunxin1-official-careers",
    label: "昆仑芯官方招聘",
    companyName: "昆仑芯",
  },
  {
    tenant: "skechers1",
    sourceKey: "skechers1-official-careers",
    label: "斯凯奇官方招聘",
    companyName: "斯凯奇",
  },
  {
    tenant: "polyharmony",
    sourceKey: "polyharmony-official-careers",
    label: "保利和润房地产投资顾问有限公司官方招聘",
    companyName: "保利和润房地产投资顾问有限公司",
  },
  {
    tenant: "careerktc",
    sourceKey: "careerktc-official-careers",
    label: "深圳市康冠科技股份有限公司官方招聘",
    companyName: "深圳市康冠科技股份有限公司",
  },
  {
    tenant: "yuwellhr",
    sourceKey: "yuwellhr-official-careers",
    label: "江苏鱼跃医疗设备股份有限公司官方招聘",
    companyName: "江苏鱼跃医疗设备股份有限公司",
  },
  {
    tenant: "jingxinpharm1",
    sourceKey: "jingxinpharm1-official-careers",
    label: "浙江京新药业股份有限公司官方招聘",
    companyName: "浙江京新药业股份有限公司",
  },
  {
    tenant: "sanycampus",
    sourceKey: "sanycampus-official-careers",
    label: "三一集团有限公司官方招聘",
    companyName: "三一集团有限公司",
  },
  {
    tenant: "linkhou",
    sourceKey: "linkhou-official-careers",
    label: "灵猴机器人2027官方招聘",
    companyName: "灵猴机器人2027",
  },
  {
    tenant: "hdcq",
    sourceKey: "hdcq-official-careers",
    label: "陕西汉德车桥有限公司官方招聘",
    companyName: "陕西汉德车桥有限公司",
  },
  {
    tenant: "qxkj1",
    sourceKey: "qxkj1-official-careers",
    label: "南京全信传输科技股份有限公司官方招聘",
    companyName: "南京全信传输科技股份有限公司",
  },
  {
    tenant: "saicmaxus",
    sourceKey: "saicmaxus-official-careers",
    label: "上汽大通汽车有限公司官方招聘",
    companyName: "上汽大通汽车有限公司",
  },
  {
    tenant: "cmazhaopin1",
    sourceKey: "cmazhaopin1-official-careers",
    label: "长安马自达汽车有限公司官方招聘",
    companyName: "长安马自达汽车有限公司",
  },
  {
    tenant: "gdadri",
    sourceKey: "gdadri-official-careers",
    label: "省建院官方招聘",
    companyName: "省建院",
  },
  {
    tenant: "yuto",
    sourceKey: "yuto-official-careers",
    label: "深圳市裕同包装科技股份有限公司官方招聘",
    companyName: "深圳市裕同包装科技股份有限公司",
  },
  {
    tenant: "healthai",
    sourceKey: "healthai-official-careers",
    label: "北京医疗健康大模型官方招聘",
    companyName: "北京医疗健康大模型",
  },
  {
    tenant: "pxjydl1",
    sourceKey: "pxjydl1-official-careers",
    label: "大连科苑同芳官方招聘",
    companyName: "大连科苑同芳",
  },
  {
    tenant: "esrtech",
    sourceKey: "esrtech-official-careers",
    label: "ESR官方招聘",
    companyName: "ESR",
  },
  {
    tenant: "yfpo",
    sourceKey: "yfpo-official-careers",
    label: "延锋彼欧汽车外饰有限公司官方招聘",
    companyName: "延锋彼欧汽车外饰有限公司",
  },
  {
    tenant: "chinacamel1",
    sourceKey: "chinacamel1-official-careers",
    label: "骆驼集团股份有限公司官方招聘",
    companyName: "骆驼集团股份有限公司",
  },
  {
    tenant: "thad",
    sourceKey: "thad-official-careers",
    label: "清华大学建筑设计研究院有限公司官方招聘",
    companyName: "清华大学建筑设计研究院有限公司",
  },
  {
    tenant: "zhmag",
    sourceKey: "zhmag-official-careers",
    label: "正海磁材官方招聘",
    companyName: "正海磁材",
  },
  {
    tenant: "sgm",
    sourceKey: "sgm-official-careers",
    label: "上汽通用汽车有限公司官方招聘",
    companyName: "上汽通用汽车有限公司",
  },
  {
    tenant: "sinounitex",
    sourceKey: "sinounitex-official-careers",
    label: "铭璨集团官方招聘",
    companyName: "铭璨集团",
  },
  {
    tenant: "tronly1",
    sourceKey: "tronly1-official-careers",
    label: "强力新材官方招聘",
    companyName: "强力新材",
  },
  {
    tenant: "westmining",
    sourceKey: "westmining-official-careers",
    label: "西部矿业官方招聘",
    companyName: "西部矿业",
  },
  {
    tenant: "atazpower",
    sourceKey: "atazpower-official-careers",
    label: "广州旭之源科技有限公司官方招聘",
    companyName: "广州旭之源科技有限公司",
  },
  {
    tenant: "sfcc",
    sourceKey: "sfcc-official-careers",
    label: "日出集团官方招聘",
    companyName: "日出集团",
  },
  {
    tenant: "lkkplant",
    sourceKey: "lkkplant-official-careers",
    label: "李锦记中国工厂官方招聘",
    companyName: "李锦记中国工厂",
  },
  {
    tenant: "esunsoft",
    sourceKey: "esunsoft-official-careers",
    label: "亿星软件官方招聘",
    companyName: "亿星软件",
  },
  {
    tenant: "ikd-china1",
    sourceKey: "ikd-china1-official-careers",
    label: "爱柯迪官方招聘",
    companyName: "爱柯迪",
  },
  {
    tenant: "xverse",
    sourceKey: "xverse-official-careers",
    label: "元象XVERSE官方招聘",
    companyName: "元象XVERSE",
  },
  {
    tenant: "jovohr",
    sourceKey: "jovohr-official-careers",
    label: "九丰能源集团官方招聘",
    companyName: "九丰能源集团",
  },
  {
    tenant: "hitrendtech1",
    sourceKey: "hitrendtech1-official-careers",
    label: "钜泉科技官方招聘",
    companyName: "钜泉科技",
  },
  {
    tenant: "theory1",
    sourceKey: "theory1-official-careers",
    label: "上海希奥睿国际贸易有限公司官方招聘",
    companyName: "上海希奥睿国际贸易有限公司",
  },
  {
    tenant: "jwkaiwu2",
    sourceKey: "jwkaiwu2-official-careers",
    label: "深圳市经纬开物仪器有限公司官方招聘",
    companyName: "深圳市经纬开物仪器有限公司",
  },
  {
    tenant: "hbjt",
    sourceKey: "hbjt-official-careers",
    label: "湖北省建设投资集团有限公司官方招聘",
    companyName: "湖北省建设投资集团有限公司",
  },
  {
    tenant: "china-tcc",
    sourceKey: "china-tcc-official-careers",
    label: "中国天辰工程有限公司官方招聘",
    companyName: "中国天辰工程有限公司",
  },
];

/**
 * 上游招聘门户已整体下线、客户端无法修复的来源。保留定义与历史数据，但不再参与采集，
 * 避免每天的 failedSources 告警被这些源长期占满。
 * ghny（辽宁光辉农韵）：2026-12-02 起首页与 API 全部 302 到「参数错误」页。
 */
export const ZHIYE_DISABLED_SOURCE_KEYS: ReadonlySet<string> = new Set(["ghny-official-careers"]);

export const ZHIYE_SOURCES: readonly CareerSourceDefinition[] = ZHIYE_SOURCE_SPECS.map((spec) => ({
  source_key: spec.sourceKey,
  label: spec.label,
  kind: "company_careers",
  entry_url: zhiyeJobsPageUrl(spec.tenant),
  access: "http",
  enabled: !ZHIYE_DISABLED_SOURCE_KEYS.has(spec.sourceKey),
  notes:
    spec.sourceKey === "ghny-official-careers"
      ? `${zhiyeSourceNotes(spec)} 2026-12-07 复验：租户门户首页与 API 均 302 到 /info「参数错误」，上游已下线，停用等待恢复。`
      : zhiyeSourceNotes(spec),
}));

export function zhiyeSiteUrl(tenant: string): string {
  return `https://${tenant}.zhiye.com`;
}

export function zhiyeJobsPageUrl(tenant: string): string {
  return `${zhiyeSiteUrl(tenant)}/social/jobs`;
}

export function buildZhiyeListBody(pageIndex: number, pageSize: number): Record<string, unknown> {
  return {
    PageIndex: pageIndex,
    PageSize: pageSize,
    Category: ["1"],
    KeyWords: "",
    SpecialType: 0,
    PortalId: "",
    DisplayFields: ZHIYE_DISPLAY_FIELDS,
  };
}

export interface ZhiyeJobSummary {
  readonly id: string;
  readonly title: string;
  readonly locations: readonly string[];
  readonly duty: string | null;
  readonly requirement: string | null;
  readonly degreeRaw: string | null;
  readonly experienceRaw: string | null;
  readonly employmentType: EmploymentType;
  readonly publishedAt: string | null;
  readonly org: string | null;
  readonly salary: string | null;
  readonly raw: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeLocations(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const name = text(entry);
    if (name !== null) {
      seen.add(name);
    }
  }
  return [...seen];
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

/**
 * PostDate 形如 `2026-11-10T14:12:17`，按日期截断；零值 `0001-01-01T00:00:00`、
 * 空串与不可解析值返回 null（平台用零值表示「未设置」）。
 */
function parseZhiyePostDate(value: unknown): string | null {
  const raw = text(value);
  if (raw === null || raw.startsWith(EMPTY_POST_DATE_PREFIX)) {
    return null;
  }
  const match = POST_DATE_PATTERN.exec(raw);
  if (match === null) {
    return null;
  }
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  return Number.isNaN(new Date(`${date}T00:00:00Z`).getTime()) ? null : date;
}

function mapEmploymentType(kind: string | null): EmploymentType {
  // 社招列表（Category=["1"]）中 Kind 缺省即社招全职，平台有时省略该字段。
  if (kind === null) {
    return "experienced";
  }
  if (kind.includes("实习")) {
    return "internship";
  }
  if (kind.includes("全职") || kind.includes("社会招聘")) {
    return "experienced";
  }
  return "unknown";
}

function toSummary(item: Record<string, unknown>): ZhiyeJobSummary {
  const id = normalizeId(item["JobAdId"]);
  const title = text(item["JobAdName"]);
  if (id === null || title === null) {
    throw new ParseFailedError("zhiye 列表条目缺少 JobAdId / JobAdName");
  }
  return {
    id,
    title,
    locations: normalizeLocations(item["LocNames"]),
    duty: text(item["Duty"]),
    requirement: text(item["Require"]),
    degreeRaw: text(item["Degree"]),
    experienceRaw: text(item["YearsOfWorking"]),
    employmentType: mapEmploymentType(text(item["Kind"])),
    publishedAt: parseZhiyePostDate(item["PostDate"]),
    org: text(item["Org"]),
    salary: text(item["Salary"]),
    raw: item,
  };
}

interface ZhiyeDataPage {
  readonly data: unknown[];
  readonly total: number | null;
}

/** 统一校验响应信封，返回 Data 数组与可选 Count；空数组仍按原分类抛错。 */
function parseZhiyeDataArray(body: Buffer | string): ZhiyeDataPage {
  let parsed: unknown;
  try {
    parsed = typeof body === "string" ? JSON.parse(body) : JSON.parse(body.toString("utf8"));
  } catch {
    throw new SchemaChangedError("zhiye 列表响应不是合法 JSON", undefined);
  }
  if (!isRecord(parsed)) {
    throw new SchemaChangedError("zhiye 列表响应不是对象");
  }
  const code = parsed["Code"];
  if (Number(code) !== 200) {
    throw new SchemaChangedError(
      `zhiye 列表响应状态异常：Code=${code === undefined ? "null" : String(code)}`,
    );
  }
  const data = parsed["Data"];
  if (!Array.isArray(data)) {
    throw new SchemaChangedError("zhiye 列表响应缺少 Data 数组");
  }
  const rawTotal = parsed["Count"];
  const numericTotal = typeof rawTotal === "string" && rawTotal.trim() !== "" ? Number(rawTotal) : rawTotal;
  const total =
    typeof numericTotal === "number" && Number.isFinite(numericTotal) && numericTotal >= 0
      ? Math.trunc(numericTotal)
      : null;
  if (data.length === 0 && total !== 0) {
    throw new EmptyResultError("zhiye 列表响应 Data 为空数组");
  }
  return { data, total };
}

export function parseZhiyeList(body: Buffer | string): ZhiyeJobSummary[] {
  return parseZhiyeDataArray(body).data.map((item) => {
    if (!isRecord(item)) {
      throw new ParseFailedError("zhiye 列表条目不是对象");
    }
    return toSummary(item);
  });
}

export interface ZhiyeListPage {
  readonly summaries: readonly ZhiyeJobSummary[];
  readonly skipped: readonly string[];
  readonly total: number | null;
}

/**
 * 单条脏数据只跳过并记录原因，整页信封层面的结构问题仍抛出：
 * 契约 C-POLISH-COLLECTOR@1 要求缺正文的条目不影响同页其他岗位。
 */
export function parseZhiyeListLenient(body: Buffer | string): ZhiyeListPage {
  const summaries: ZhiyeJobSummary[] = [];
  const skipped: string[] = [];
  const page = parseZhiyeDataArray(body);
  for (const item of page.data) {
    if (!isRecord(item)) {
      skipped.push("zhiye 列表条目不是对象");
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
  return { summaries, skipped, total: page.total };
}

export interface ZhiyeRawJobContext {
  readonly sourceKey: string;
  readonly companyName: string;
  readonly jobsPageUrl: string;
  readonly fetchedAt: string;
}

export function toZhiyeRawJob(item: ZhiyeJobSummary, ctx: ZhiyeRawJobContext): RawCollectedJobV1 {
  const sections = [item.duty, item.requirement].filter(
    (section): section is string => section !== null,
  );
  if (sections.length === 0) {
    throw new ParseFailedError(`zhiye 职位 ${item.id} 缺少职责与要求正文`, ctx.sourceKey);
  }

  return {
    schema_version: "1.0",
    source_key: ctx.sourceKey,
    source_job_id: item.id,
    company_name: ctx.companyName,
    title: item.title,
    official_url: ctx.jobsPageUrl,
    raw_text: sections.join("\n\n"),
    raw_payload: item.raw,
    // 平台 PostDate 是北京墙上时间；published_at 需为 UTC ISO，取北京时间当日 00:00 的 UTC 表达。
    published_at: item.publishedAt === null ? null : beijingAt(item.publishedAt, "00:00").toISOString(),
    fetched_at: ctx.fetchedAt,
    collector_version: ZHIYE_COLLECTOR_VERSION,
    hints: {
      role_family: "unknown",
      locations: [...item.locations],
      degree_raw: item.degreeRaw,
      experience_raw: item.experienceRaw,
      employment_type: item.employmentType,
      skill_terms: [],
    },
  };
}

export interface ZhiyeAdapterOptions {
  readonly tenant: string;
  readonly sourceKey: string;
  readonly companyName: string;
  readonly pageLimit?: number;
  readonly definition?: CareerSourceDefinition;
  readonly sleep?: (ms: number) => Promise<void>;
  /** 兼容既有构造参数；`fetched_at` 一律取响应采集时刻，不使用本地时钟。 */
  readonly now?: () => string;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * 限流/鉴权/服务端错误不是结构变更：按 access_blocked 或瞬态 timeout 上报，
 * 否则告警与降级判断会把它们误记为 schema_changed。
 */
function classifyHttpStatus(status: number, sourceKey: string): void {
  if (status === 429) {
    throw new AccessBlockedError("rate_limit", "zhiye 列表响应 HTTP 429（触发限流）", sourceKey);
  }
  if (status === 403) {
    throw new AccessBlockedError("forbidden", "zhiye 列表响应 HTTP 403（禁止访问）", sourceKey);
  }
  if (status >= 500 && status <= 599) {
    throw new RequestTimeoutError(`zhiye 列表响应 HTTP ${status}（服务端错误，瞬态）`, sourceKey);
  }
}

function buildListRequest(
  url: string,
  pageIndex: number,
  sourceKey: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return createPageRequest({
    url,
    sourceKey,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(buildZhiyeListBody(pageIndex, PAGE_SIZE)),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** 解析函数不带 sourceKey，适配器路径上补回，便于失败归因到具体信源。 */
function attachSourceKey(error: unknown, sourceKey: string): unknown {
  if (!(error instanceof SchemaChangedError) && !(error instanceof ParseFailedError) && !(error instanceof EmptyResultError)) {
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

export function createZhiyeOfficialCareersAdapter(
  transport: FetchTransport,
  options: ZhiyeAdapterOptions,
): CareerSourceAdapter {
  const definition =
    options.definition ??
    ZHIYE_SOURCES.find((item) => item.source_key === options.sourceKey);
  if (definition === undefined) {
    throw new ConfigError(`来源 ${options.sourceKey} 未在 ZHIYE_SOURCES 中登记`);
  }
  const defaultPageLimit = Math.max(1, Math.min(options.pageLimit ?? 1, MAX_PAGE_LIMIT));
  const listUrl = `${zhiyeSiteUrl(options.tenant)}${ZHIYE_LIST_PATH}`;
  const jobsPageUrl = zhiyeJobsPageUrl(options.tenant);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return {
    definition,
    async collect(
      signal?: AbortSignal,
      callOptions?: CareerCollectOptions,
    ): Promise<CareerCollectResult> {
      const pageLimit = Math.max(1, Math.min(callOptions?.pageLimit ?? defaultPageLimit, MAX_PAGE_LIMIT));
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
          buildListRequest(listUrl, pageIndex, definition.source_key, signal),
        );
        classifyHttpStatus(response.status, definition.source_key);
        let page: ZhiyeListPage;
        try {
          page = parseZhiyeListLenient(response.body);
        } catch (error) {
          // 首页空 Data 视为该源当前无在招岗位；后续页空 Data 只表示翻页到底，保留已采结果。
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
            const job = toZhiyeRawJob(summary, {
              sourceKey: definition.source_key,
              companyName: options.companyName,
              jobsPageUrl,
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
          `zhiye 采集 0 条产出，跳过 ${skipped.length} 条脏数据，拒绝静默丢弃：${skipped.slice(0, 3).join("; ")}`,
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