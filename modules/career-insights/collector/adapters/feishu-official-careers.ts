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
/** [tenant, 公司全称, 展示名]；sourceKey 一律是 `${tenant}-feishu-careers`，企业名取自各自招聘门户标题。 */
const FEISHU_SPEC_ROWS: readonly (readonly [tenant: string, companyName: string, label: string])[] = [
  ["nio", "蔚来", "蔚来官方招聘（飞书）"],
  ["li", "理想汽车", "理想汽车官方招聘（飞书）"],
  ["xiaopeng", "小鹏集团", "小鹏集团官方招聘（飞书）"],
  ["a9ihi0un9c", "VAST", "VAST官方招聘（飞书）"],
  ["zcnma1sv5kma", "简智新创", "简智新创官方招聘（飞书）"],
  ["cwtus1pn64", "AtlasV", "AtlasV官方招聘（飞书）"],
  ["tranxmart", "千曙科技", "千曙科技官方招聘（飞书）"],
  ["nicebuild", "Plaud", "Plaud官方招聘（飞书）"],
  ["varp4lp3dbc", "记忆科技（深圳）有限公司", "记忆科技（深圳）有限公司官方招聘（飞书）"],
  ["haidilao", "海底捞", "海底捞官方招聘（飞书）"],
  ["jtexpress", "极兔速递", "极兔速递官方招聘（飞书）"],
  ["xtool", "xTool", "xTool官方招聘（飞书）"],
  ["itc-auto", "深圳市鑫信腾科技股份有限公司", "深圳市鑫信腾科技股份有限公司官方招聘（飞书）"],
  ["shengshu", "生数科技", "生数科技官方招聘（飞书）"],
  ["varinno-tech", "望汭（上海）自动化技术有限公司", "望汭（上海）自动化技术有限公司官方招聘（飞书）"],
  ["everrising", "永卓控股", "永卓控股官方招聘（飞书）"],
  ["primebot", "启元机器人", "启元机器人官方招聘（飞书）"],
  ["leadrive", "臻驱科技（上海）股份有限公司", "臻驱科技（上海）股份有限公司官方招聘（飞书）"],
  ["heygears", "黑格", "黑格官方招聘（飞书）"],
  ["modelbest", "面壁智能", "面壁智能官方招聘（飞书）"],
  ["f0exxg5fp6u", "桥介数物（深圳）科技有限公司", "桥介数物（深圳）科技有限公司官方招聘（飞书）"],
  ["booster", "Booster Robotics", "Booster Robotics官方招聘（飞书）"],
  ["agirobot", "智元AGIBOT", "智元AGIBOT官方招聘（飞书）"],
  ["dexmal-inc", "原力灵机", "原力灵机官方招聘（飞书）"],
  ["fapcghl372j", "蓝芯算力", "蓝芯算力官方招聘（飞书）"],
  ["nsingtech", "国民技术股份有限公司", "国民技术股份有限公司官方招聘（飞书）"],
  ["houmo", "后摩智能", "后摩智能官方招聘（飞书）"],
  ["bambulab", "拓竹科技", "拓竹科技官方招聘（飞书）"],
  ["tarsrobot", "它石智航", "它石智航官方招聘（飞书）"],
  ["jm196x6sv7", "动势科技", "动势科技官方招聘（飞书）"],
  ["kiem9mgc6h", "深圳市合元科技有限公司", "深圳市合元科技有限公司官方招聘（飞书）"],
  ["k11pnjpvz1", "元气森林", "元气森林官方招聘（飞书）"],
  ["awaken-intelligence", "Awaken Intelligence", "Awaken Intelligence官方招聘（飞书）"],
  ["asiainfo", "亚信安全", "亚信安全官方招聘（飞书）"],
  ["vivix-ai", "Vivix AI", "Vivix AI官方招聘（飞书）"],
  ["alphaess", "沃太能源股份有限公司", "沃太能源股份有限公司官方招聘（飞书）"],
  ["517tastien", "塔斯汀", "塔斯汀官方招聘（飞书）"],
  ["bigone", "百观科技", "百观科技官方招聘（飞书）"],
  ["hf7l9aiqzx", "去哪儿旅行", "去哪儿旅行官方招聘（飞书）"],
  ["cornerstone", "康诺思腾", "康诺思腾官方招聘（飞书）"],
  ["z1zgmci7a8s", "桂林啄木鸟医疗", "桂林啄木鸟医疗官方招聘（飞书）"],
  ["doctor-glasses", "博士眼镜连锁股份有限公司", "博士眼镜连锁股份有限公司官方招聘（飞书）"],
  ["zeron", "零一汽车", "零一汽车官方招聘（飞书）"],
  ["wdh", "水滴公司", "水滴公司官方招聘（飞书）"],
  ["caz6yhvgk5z", "北京电子数智科技有限责任公司", "北京电子数智科技有限责任公司官方招聘（飞书）"],
  ["dcar", "懂车帝", "懂车帝官方招聘（飞书）"],
  ["yonghui", "永辉超市", "永辉超市官方招聘（飞书）"],
  ["poizon", "得物", "得物官方招聘（飞书）"],
  ["j1szxceol43", "iMile", "iMile官方招聘（飞书）"],
  ["gigaai0118", "极佳科技", "极佳科技官方招聘（飞书）"],
  ["xd-legacy", "XD Inc.", "XD Inc.官方招聘（飞书）"],
  ["ldkj", "深圳市轮动科技有限公司", "深圳市轮动科技有限公司官方招聘（飞书）"],
  ["orinko-ht", "会通新材料股份有限公司", "会通新材料股份有限公司官方招聘（飞书）"],
  ["wcn7iq2vq1am", "Sudo", "Sudo官方招聘（飞书）"],
  ["seer-group", "仙工智能", "仙工智能官方招聘（飞书）"],
  ["lfd4p99lg4", "千象资产", "千象资产官方招聘（飞书）"],
  ["ai2robotics", "智平方", "智平方官方招聘（飞书）"],
  ["lilithgames", "莉莉丝", "莉莉丝官方招聘（飞书）"],
  ["sanzhiyang", "三只羊集团", "三只羊集团官方招聘（飞书）"],
  ["ocn860ugrb9t", "乐享元游", "乐享元游官方招聘（飞书）"],
  ["weworkchina", "WeWork中国", "WeWork中国官方招聘（飞书）"],
  ["ideaoptics", "复享光学", "复享光学官方招聘（飞书）"],
  ["zj-innolight", "苏州旭创科技有限公司", "苏州旭创科技有限公司官方招聘（飞书）"],
  ["govy", "高域科技", "高域科技官方招聘（飞书）"],
  ["everfir", "清杉", "清杉官方招聘（飞书）"],
  ["pinfire", "圈量科技", "圈量科技官方招聘（飞书）"],
  ["nwd4iy9rd2s", "千寻智能（杭州）科技有限公司", "千寻智能（杭州）科技有限公司官方招聘（飞书）"],
  ["lvbsk03ee00", "果下科技", "果下科技官方招聘（飞书）"],
  ["ucoyxk075n", "AISI", "AISI官方招聘（飞书）"],
  ["rigolportal", "普源精电", "普源精电官方招聘（飞书）"],
  ["hailiang", "海亮集团有限公司", "海亮集团有限公司官方招聘（飞书）"],
  ["duxiaoman", "度小满", "度小满官方招聘（飞书）"],
  ["is35svcbne", "中邮消费金融", "中邮消费金融官方招聘（飞书）"],
  ["boke", "波克", "波克官方招聘（飞书）"],
  ["chindatagroup", "秦淮数据集团", "秦淮数据集团官方招聘（飞书）"],
  ["ysi13ckdb9", "智书企飞", "智书企飞官方招聘（飞书）"],
  ["r3c0qt6yjw", "新石器", "新石器官方招聘（飞书）"],
  ["micoworld", "北京米可世界科技有限公司", "北京米可世界科技有限公司官方招聘（飞书）"],
  ["fastbase", "Fastlane", "Fastlane官方招聘（飞书）"],
  ["lightwheel", "启数光轮科技（上海）有限公司", "启数光轮科技（上海）有限公司官方招聘（飞书）"],
  ["zitd5je6f7j", "北京人形机器人创新中心有限公司", "北京人形机器人创新中心有限公司官方招聘（飞书）"],
  ["weikezhijia", "马上消费", "马上消费官方招聘（飞书）"],
  ["infinigence", "无问芯穹", "无问芯穹官方招聘（飞书）"],
  ["lingxinai", "北京聆芯智语科技有限公司", "北京聆芯智语科技有限公司官方招聘（飞书）"],
  ["vvbmjkfulag", "天津费曼动力科技有限公司", "天津费曼动力科技有限公司官方招聘（飞书）"],
  ["xskydata", "XSKY", "XSKY官方招聘（飞书）"],
  ["startorus", "陕西星环聚能科技有限公司", "陕西星环聚能科技有限公司官方招聘（飞书）"],
  ["sensetime", "商汤科技", "商汤科技官方招聘（飞书）"],
  ["momenta", "Momenta", "Momenta官方招聘（飞书）"],
  ["xyzrobotics", "星猿哲科技", "星猿哲科技官方招聘（飞书）"],
  ["feichuangtech1", "飞创", "飞创官方招聘（飞书）"],
  ["sinder-tech", "山东信得科技股份有限公司", "山东信得科技股份有限公司官方招聘（飞书）"],
  ["vitadynamics", "VitaDynamics", "VitaDynamics官方招聘（飞书）"],
  ["wcnsp9ykkv13", "杭州锐健医疗集团股份有限公司", "杭州锐健医疗集团股份有限公司官方招聘（飞书）"],
  ["epropulsion", "广东逸动科技", "广东逸动科技官方招聘（飞书）"],
  ["arashivision", "影石创新科技股份有限公司", "影石创新科技股份有限公司官方招聘（飞书）"],
  ["icnal2nuefj7", "超衍智能科技", "超衍智能科技官方招聘（飞书）"],
  ["vcnuqm4lv2uh", "九方智投控股", "九方智投控股官方招聘（飞书）"],
  ["learnings", "乐信圣文", "乐信圣文官方招聘（飞书）"],
  ["flexivrobotics", "Flexiv", "Flexiv官方招聘（飞书）"],
  ["smartlogictech", "思朗科技", "思朗科技官方招聘（飞书）"],
  ["quvideo", "小影创新科技", "小影创新科技官方招聘（飞书）"],
  ["kurogame", "库洛游戏", "库洛游戏官方招聘（飞书）"],
  ["lizhi2021", "LIZHI", "LIZHI官方招聘（飞书）"],
  ["o4bl6lvhcp", "深圳市艾丽斯卡文化创意有限公司", "深圳市艾丽斯卡文化创意有限公司官方招聘（飞书）"],
  ["zhuziplay", "竹子互联网", "竹子互联网官方招聘（飞书）"],
  ["genscript", "GenScript Biotech", "GenScript Biotech官方招聘（飞书）"],
  ["aviagames", "Avia", "Avia官方招聘（飞书）"],
  ["anbiping", "安必平集团", "安必平集团官方招聘（飞书）"],
  ["aidalan", "大蓝游戏", "大蓝游戏官方招聘（飞书）"],
  ["leiniao-ibg", "雷鸟创新", "雷鸟创新官方招聘（飞书）"],
  ["liangdao-intelligence", "亮道智能", "亮道智能官方招聘（飞书）"],
  ["utopilot", "上海友道智途科技有限公司", "上海友道智途科技有限公司官方招聘（飞书）"],
  ["morus", "Morus木卫", "Morus木卫官方招聘（飞书）"],
  ["voolgacn", "敷尔佳", "敷尔佳官方招聘（飞书）"],
  ["lanhevip", "蓝禾", "蓝禾官方招聘（飞书）"],
  ["molbreeding", "博瑞迪生物技术有限公司", "博瑞迪生物技术有限公司官方招聘（飞书）"],
  ["anker-in", "安克创新", "安克创新官方招聘（飞书）"],
  ["j0eukrlohu", "健康元药业集团股份有限公司", "健康元药业集团股份有限公司官方招聘（飞书）"],
  ["yesv-desaysv", "德赛西威", "德赛西威官方招聘（飞书）"],
  ["schenley", "辛恩励", "辛恩励官方招聘（飞书）"],
  ["aunteajenny", "沪上阿姨", "沪上阿姨官方招聘（飞书）"],
  ["syounggroup", "水羊", "水羊官方招聘（飞书）"],
  ["unileverprestige", "Unilever Prestige China", "Unilever Prestige China官方招聘（飞书）"],
  ["moodytiger", "moodytiger", "moodytiger官方招聘（飞书）"],
  ["jijiapets", "吉家宠物集团", "吉家宠物集团官方招聘（飞书）"],
  ["leoao-inc", "乐刻运动", "乐刻运动官方招聘（飞书）"],
  ["merach", "麦瑞克", "麦瑞克官方招聘（飞书）"],
  ["guanghe", "洋葱学园", "洋葱学园官方招聘（飞书）"],
  ["yeepay", "易宝支付", "易宝支付官方招聘（飞书）"],
  ["toa7dmu9bq", "上海航天电子技术研究所", "上海航天电子技术研究所官方招聘（飞书）"],
  ["zaglobal", "ZA", "ZA官方招聘（飞书）"],
  ["uq1h428xyc", "蓝箭航天", "蓝箭航天官方招聘（飞书）"],
  ["wjinfo", "旷世传声传媒科技有限责任公司", "旷世传声传媒科技有限责任公司官方招聘（飞书）"],
  ["bluefocus", "北京蓝色光标数据科技股份有限公司", "北京蓝色光标数据科技股份有限公司官方招聘（飞书）"],
  ["ta1c5luh9ld", "广西山海星辰传媒集团有限公司", "广西山海星辰传媒集团有限公司官方招聘（飞书）"],
  ["x2-robot", "自变量机器人", "自变量机器人官方招聘（飞书）"],
  ["duodian", "多点Dmall", "多点Dmall官方招聘（飞书）"],
  ["mileseey", "迈测", "迈测官方招聘（飞书）"],
  ["kwh0jtf778", "禾赛科技", "禾赛科技官方招聘（飞书）"],
  ["songmicshome", "致欧家居", "致欧家居官方招聘（飞书）"],
  ["i7drsi3tvf", "库迪咖啡", "库迪咖啡官方招聘（飞书）"],
  ["moonton", "沐瞳科技", "沐瞳科技官方招聘（飞书）"],
  ["meta", "MetaApp", "MetaApp官方招聘（飞书）"],
  ["otirprd79j", "华林证券", "华林证券官方招聘（飞书）"],
  ["asiainfo-sec", "亚信安全", "亚信安全官方招聘（飞书）"],
  ["h2t8ckbsk1", "普冉半导体", "普冉半导体官方招聘（飞书）"],
  ["geg7eg8cyc", "芯耀辉", "芯耀辉官方招聘（飞书）"],
  ["global-intco", "英科再生", "英科再生官方招聘（飞书）"],
  ["ecoflow", "正浩创新", "正浩创新官方招聘（飞书）"],
  ["kengic", "科捷智能", "科捷智能官方招聘（飞书）"],
  ["cpgkpm53xz", "图灵量子", "图灵量子官方招聘（飞书）"],
  ["fcn5hvc5qbfs", "Sharpa Robotics", "Sharpa Robotics官方招聘（飞书）"],
  ["wepie", "微派网络", "微派网络官方招聘（飞书）"],
  ["thundersoft", "ThunderSoft|中科创达是领先的智能操作产品和技术提供商", "ThunderSoft|中科创达是领先的智能操作产品和技术提供商官方招聘（飞书）"],
  ["vrfi1sk8a0", "MiniMax", "MiniMax官方招聘（飞书）"],
  ["zhyt-hrhg", "中和应泰", "中和应泰官方招聘（飞书）"],
  ["n8r2cr07gk", "OBSBOT寻影", "OBSBOT寻影官方招聘（飞书）"],
  ["bcn95a8dacj3", "曦望Sunrise", "曦望Sunrise官方招聘（飞书）"],
  ["webeye", "WebEye", "WebEye官方招聘（飞书）"],
  ["c4298iusig", "智驾新程neueHCT", "智驾新程neueHCT官方招聘（飞书）"],
  ["ai62vrthjus", "柳州五菱新能源汽车有限公司", "柳州五菱新能源汽车有限公司官方招聘（飞书）"],
  ["smallrig", "深圳市乐其创新股份有限公司", "深圳市乐其创新股份有限公司官方招聘（飞书）"],
  ["dx3a2bminsq", "深圳市众擎机器人科技有限公司", "深圳市众擎机器人科技有限公司官方招聘（飞书）"],
  ["huanle", "欢乐互娱", "欢乐互娱官方招聘（飞书）"],
  ["westwell", "westwell 西井科技", "westwell 西井科技官方招聘（飞书）"],
  ["knowinai", "诺因智能", "诺因智能官方招聘（飞书）"],
  ["lmqyq1gos4", "厦门朗驰科技有限公司", "厦门朗驰科技有限公司官方招聘（飞书）"],
  ["rcnrrgo8je7j", "雷鸟科技", "雷鸟科技官方招聘（飞书）"],
  ["pqpx9g5df7x", "行云集成电路", "行云集成电路官方招聘（飞书）"],
  ["acnizrso7ikb", "算力业务线", "算力业务线官方招聘（飞书）"],
  ["xcn5vbnquq58", "阿维塔科技-社会", "阿维塔科技-社会官方招聘（飞书）"],
  ["lcnf8agrw8w8", "广州众山新材料股份有限公司", "广州众山新材料股份有限公司官方招聘（飞书）"],
  ["chitu-ai", "清程极智", "清程极智官方招聘（飞书）"],
  ["xict9zy274v", "深圳奥维领芯科技有限公司", "深圳奥维领芯科技有限公司官方招聘（飞书）"],
  ["hwu746vby10", "源络科技", "源络科技官方招聘（飞书）"],
  ["tcnsu5riq2pr", "烨知心科技", "烨知心科技官方招聘（飞书）"],
  ["k0fqxcszc9", "星动纪元 Robot Era", "星动纪元 Robot Era官方招聘（飞书）"],
  ["yanfu", "衍复投资管理有限公司", "衍复投资管理有限公司官方招聘（飞书）"],
  ["sofunny", "真有趣", "真有趣官方招聘（飞书）"],
  ["zegocloud", "即构", "即构官方招聘（飞书）"],
  ["elex-work", "欢迎加入北京智明星通科技股份有限公司", "欢迎加入北京智明星通科技股份有限公司官方招聘（飞书）"],
  ["dedao", "得到", "得到官方招聘（飞书）"],
  ["all-in-one-gwm", "魏牌新能源期待你的加入！", "魏牌新能源期待你的加入！官方招聘（飞书）"],
  ["e0cmewvq7v7", "未来穿戴健康科技股份有限公司", "未来穿戴健康科技股份有限公司官方招聘（飞书）"],
  ["rivotek", "润芯微科技", "润芯微科技官方招聘（飞书）"],
  ["weilongmeiwei", "卫龙美味", "卫龙美味官方招聘（飞书）"],
  ["payermax", "PayerMax", "PayerMax官方招聘（飞书）"],
  ["dowellservice", "东原仁知服务集团社招", "东原仁知服务集团社招官方招聘（飞书）"],
  ["fehmg", "宏信健康", "宏信健康官方招聘（飞书）"],
  ["pecivkvtit", "深圳市其域创新科技有限公司", "深圳市其域创新科技有限公司官方招聘（飞书）"],
  ["kargobot", "KargoBot", "KargoBot官方招聘（飞书）"],
  ["r712him1th", "HX", "HX官方招聘（飞书）"],
  ["sen-asic", "南京英锐创电子科技有限公司", "南京英锐创电子科技有限公司官方招聘（飞书）"],
  ["jo0ikgajg1", "上海量派投资管理有限公司", "上海量派投资管理有限公司官方招聘（飞书）"],
  ["tsingtengms", "紫光青藤", "紫光青藤官方招聘（飞书）"],
  ["rastargame", "星辉游戏", "星辉游戏官方招聘（飞书）"],
  ["ehaitech", "易海创腾", "易海创腾官方招聘（飞书）"],
  ["jzyxgames", "极致游戏社招", "极致游戏社招官方招聘（飞书）"],
  ["tianzhulingshan", "舒客电商", "舒客电商官方招聘（飞书）"],
  ["gamealestudio", "匠心酿制，精品游戏！", "匠心酿制，精品游戏！官方招聘（飞书）"],
  ["asterfusion", "Asterfusion", "Asterfusion官方招聘（飞书）"],
  ["yftech2012", "远峰科技股份有限公司", "远峰科技股份有限公司官方招聘（飞书）"],
  ["banyangcap", "半鞅私募基金", "半鞅私募基金官方招聘（飞书）"],
  ["osr-tech", "OSR，探索前沿技术，一起让信息安全技术变得易得，易用！", "OSR，探索前沿技术，一起让信息安全技术变得易得，易用！官方招聘（飞书）"],
  ["ninedragonspaper", "玖龙纸业（控股）有限公司", "玖龙纸业（控股）有限公司官方招聘（飞书）"],
  ["echotech", "回响科技", "回响科技官方招聘（飞书）"],
  ["herogames", "英雄游戏", "英雄游戏官方招聘（飞书）"],
  ["e10s8ombcbw", "清闲智能创新（深圳）有限公司", "清闲智能创新（深圳）有限公司官方招聘（飞书）"],
  ["ciderglobal", "我们正在，加入Cider！", "我们正在，加入Cider！官方招聘（飞书）"],
  ["kn50h9mzpl", "开开华彩", "开开华彩官方招聘（飞书）"],
  ["carizon", "酷睿程 (CARIZON)", "酷睿程 (CARIZON)官方招聘（飞书）"],
  ["ewbmxoqgfx", "杭州如涵数字科技有限公司", "杭州如涵数字科技有限公司官方招聘（飞书）"],
  ["brightchip", "欢迎加入新紫光前沿院", "欢迎加入新紫光前沿院官方招聘（飞书）"],
  ["wx5a691zs0", "浙江伊芙丽实业有限公司", "浙江伊芙丽实业有限公司官方招聘（飞书）"],
  ["k13pqewe7i", "歌尔丹拿", "歌尔丹拿官方招聘（飞书）"],
  ["baiyangai", "白杨时代", "白杨时代官方招聘（飞书）"],
  ["a4x-paas", "积加科技", "积加科技官方招聘（飞书）"],
  ["mammotion", "深圳库犸科技有限公司", "深圳库犸科技有限公司官方招聘（飞书）"],
  ["ealklohoih0", "湖北三宁化工股份有限公司", "湖北三宁化工股份有限公司官方招聘（飞书）"],
  ["k32rofd4qx", "斯坦德机器人", "斯坦德机器人官方招聘（飞书）"],
  ["qcraft", "轻舟智航QCraft", "轻舟智航QCraft官方招聘（飞书）"],
  ["ulanzichina", "深圳市唯迹科技有限公司", "深圳市唯迹科技有限公司官方招聘（飞书）"],
  ["meiyijia", "美宜佳控股有限公司", "美宜佳控股有限公司官方招聘（飞书）"],
];

/** 只有少数条目需要额外声明：稀疏源的实测条数与站点主体说明。 */
const FEISHU_SPEC_EXTRAS: Readonly<Record<string, Partial<Pick<FeishuSourceSpec, "sparseJobCount" | "extra_notes">>>> = {
  "tranxmart": { sparseJobCount: 3 },
  "varinno-tech": { sparseJobCount: 3 },
  "sanzhiyang": { sparseJobCount: 2 },
  "lingxinai": { sparseJobCount: 4 },
  "anbiping": { sparseJobCount: 3 },
  "aidalan": { sparseJobCount: 4 },
  "morus": { sparseJobCount: 4 },
  "molbreeding": { sparseJobCount: 2 },
  "mileseey": { sparseJobCount: 1 },
};

export const FEISHU_SOURCE_SPECS: readonly FeishuSourceSpec[] = FEISHU_SPEC_ROWS.map(([tenant, companyName, label]) => ({
  tenant,
  sourceKey: `${tenant}-feishu-careers`,
  label,
  companyName,
  ...FEISHU_SPEC_EXTRAS[tenant],
}));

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
