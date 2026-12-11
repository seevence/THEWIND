# THEWIND · Employment Trends Platform

> An AI platform that turns public job postings and government policies into a daily employment brief.
> Competition entry (team: 疯狂KEC) for the Changsha University of Science & Technology "CodeArts" AI developer contest.

THEWIND collects job postings from official corporate career sites and policy documents from government portals,
normalizes roles, skills and student-friendliness, then publishes a searchable job catalog, career insights and a
daily employment report — every item links back to its official source.

## Features

- **Jobs**: direction ranking, keyword search (Chinese skill names included), city / student-friendly filters, job detail with source and observations.
- **Insights**: AI trend brief (facts, inferences, actions, limitations, confidence), anomaly signals, role and skill trends, policy/job links.
- **Daily report**: overview, AI commentary (pre-generated and cached), per-source collection results, archive.
- **Hot companies**, **policy documents** with relevance filtering.
- **Agent access**: MCP (11 read-only `thewind_*` tools), public API v1 (`/api/v1/career/*`, ETag/304) and RSS feeds.
- **Admin**: `/admin/career` for collection, source health, LLM fallback and insight/comment status.
- Mobile-first UI: 44px touch targets, sticky detail actions, safe-area handling.

## Quick start

```bash
cp .env.example .env          # DATABASE_URL / LLM_* / ADMIN_PASSWORD / SESSION_SECRET
docker compose up -d --build  # http://localhost:3000
```

Collection and the daily report run at **06:10 by default** (Asia/Shanghai); editorials are pre-generated in the
background and cached, so pages never call a model.

## Data sources & license

- Jobs (1,662 enabled sources; three registered sources are disabled: Alibaba returns 403 without auth, ByteDance needs a client-side signature, GHNY's upstream portal is offline): official career sites of Tencent, Meituan, Baidu, Huawei, NetEase, Didi, HONOR and China State
  Construction, plus iFLYTEK, Dahua, Inovance, Sunwoda, BOE, Sugon, H3C, Mindray, United Imaging, INVT, SANY,
  Venustech, Xinje, Roborock, Dreame, AAC Technologies, Piotech, SIASUN, EFORT, Hopewind, SofarSolar, Deye,
  Chipone, Mornsun and Unitree, and 27 new companies (public pages, linked back):
  - semiconductors / embedded: Maxscend, Chipsea, TCL Zhonghuan, Nexchip, Joulwatt, Eoptolink, Siglent;
  - power electronics & electrical: Delixi, Tengen, Goldwind, Wetown, Pylontech, Infypower;
  - AI & IT: DPtech, Topsec, MiningLamp, Rokid, Unisound, UCloud, iQIYI offline business;
  - robotics: JAKA, Dobot;
  - medical electronics: Edan, Medcaptain;
  - finance: CICC, Guosen Securities;
  - mobility: Hellobike;
  - plus 34 more companies (same official zhiye job-list pages, linked back):
    - storage / semiconductors: Bestechnic, Biwin Storage, CXMT, Longsys, Southchip (Nanxin), YMTC, Awinic,
      Nanjing Sunlord Electronics;
    - power electronics & PV/storage: Risen Energy, Tongwei, Winline, CosMX;
    - AI & IT: Beisen, FXiaoke, Digital China, Yusys, Wondershare, Zhihuiya, Aqara;
    - automotive electronics & OEMs: AutoChips, Leapmotor, Changan Automobile, Chery, JMC, Fibocom, Neoway;
    - medical electronics: Snibe;
    - industrial computing & electronics manufacturing: Advantech, Lite-On;
    - 5 more: Apsystems (领储宇能, site title "领储宇能科技有限公司", not 昱能科技), BenQ, Hwatsing, Amphenol Fiber,
      Sosen Electronics. These five and Risen Energy have very few open roles (1–3 each; Risen Energy 4), kept as
      sources and flagged on job pages, with genuine empty-page samples preserved;
  - plus 14 more (AI/IT, power electronics and embedded, incl. electrical / PLC engineer roles):
    - power electronics & electrical: Ginlong (Solis), Enpower, Sciyon, Estun, Zhongda Leader, Huayuxin;
    - embedded & industrial software: SigmaStar, NovaStar, FSCUT;
    - AI & IT: IKINGTEC, Neusoft Cloud, Goke Micro, Thunisoft, ArcVideo;
  - 306 more companies in total this round (including the 14 above), across AI/IT, semiconductors/embedded,
    power electronics, automotive electronics, robotics, manufacturing, healthcare and consumer sectors
    (full list in `ZHIYE_SOURCE_SPECS` and [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md));
  - plus 33 more (AI/IT, semiconductors/embedded, power electronics, robotics, UAV, instrumentation and automotive
    electronics, incl. electrical / PLC engineer roles): Lead Intelligent (先导智能), Maxwell (迈为科技), Bodor Laser,
    Blueswords, Great Wall Power (长城电源), Huatai Group (射频电源), CETC Chip Technology, CKSIC, Founder Microelectronics,
    Innosilicon, BESI Semiconductor (屹唐半导体), BPSemi, Centec, SMEE, CFMEE, Fullsemi, CALB, Kaijin, Pudu Robotics,
    Jouav, Lyncon, Kingsoft Cloud, BJSASC, Samsung China, Cnsszn, T-Ray, CIQTEK, Shanghai Sansi, Yaskawa China,
    Dongfeng Nissan, Raytrontek and Luxshare Tech;
- Feishu Hire portals (235 sources): public Feishu Hire (ATS-X) job JSON with an anonymous CSRF token — no signature,
  no CAPTCHA, no reverse engineering. Companies include NIO, Li Auto, XPENG, J&T Express, Haidilao, Poizon, Dongchedi,
  Qunar, Bambu Lab, AGIBOT, ModelBest, Shengshu, AsiaInfo Security, Nations Technologies, AlphaESS and 36 more
  (full list in `FEISHU_SOURCE_SPECS`);
- Moka portals (436 sources): public Moka JSON behind an AES-128-CBC envelope (key delivered with each response
  in `necromancer`, IV from the portal `aesIv`), with per-job detail calls when the list omits descriptions.
  Companies include Geely, Hengrui Pharma, Tesla, China Resources Land, CATL, Dongfeng Motor, Anta, Yuchai,
  Shokz, Sanhua, KPMG, Volkswagen China, Sanechips, ZTE, Huahong, East Money, Fude Life, SmartSens, Geek+,
  Xinye Tech, MetaX, TAL, Kehua, China Railway Construction Bridge Bureau, Easpring, Zuoyebang, Envision,
  Kingsoft Office, Hoymiles, Jointown, Voyah, Huaqin, Autowell, Enflame, Biren, Arm China and Tuya;
- Policies (42 sources): public documents from the Chinese government portal, NDRC (including its Planning Department
  and national special-plan catalogue), Ministry of Education, the MOHRSS "China Employment Network", Ministry of
  Finance, SASAC, Beijing and Guangdong government portals, and provincial/municipal human-resources, social-security
  and education departments (Guangdong, Shandong, Beijing, Wuhan, Xi'an, Zhejiang, Sichuan, Fujian, Shanxi, Hainan,
  Chongqing, Tianjin, Guiyang, Taiyuan, Xinjiang, Guizhou, Yantai, Quanzhou, Jiangsu, Henan, Hubei, Shaanxi, Liaoning),
  including the full text of the 15th Five-Year Plan outline and the CPC Central Committee's recommendations;
- The 439 zhiye-hosted sources (iFLYTEK, Dahua, Inovance, Sunwoda, BOE, Sugon, H3C, Mindray, United Imaging, INVT,
  SANY, Venustech, Xinje, Roborock, Dreame, AAC Technologies, Piotech, SIASUN, EFORT, Hopewind, SofarSolar, Deye,
  Chipone, Mornsun, Unitree, Maxscend, Chipsea, Delixi, Tengen, Goldwind, Wetown, CICC, Guosen Securities,
  iQIYI offline business, DPtech, Topsec, TCL Zhonghuan, Edan, JAKA, Eoptolink, Medcaptain, Siglent, MiningLamp,
  Rokid, Unisound, Hellobike, Nexchip, Pylontech, Dobot, Infypower, Joulwatt and UCloud, Beisen, FXiaoke, AutoChips,
  Bestechnic, Biwin Storage, CXMT, Longsys, Southchip (Nanxin), Risen Energy, Tongwei, YMTC, Aqara, Awinic,
  Digital China, Snibe, Yusys, Leapmotor, Nanjing Sunlord Electronics, Winline, Changan Automobile, Chery,
  Wondershare, JMC, Fibocom, Neoway, Zhihuiya, Advantech, Lite-On, CosMX, Apsystems (领储宇能), BenQ, Hwatsing,
  Amphenol Fiber, Sosen Electronics, Ginlong (Solis), Enpower, Sciyon, Estun, Zhongda Leader, Huayuxin,
  SigmaStar, NovaStar, FSCUT, IKINGTEC, Neusoft Cloud, Goke Micro, Thunisoft, ArcVideo and 85 more
  companies listed in `docs/DATA-SOURCES.md`) come from
  their public zhiye job-list endpoints, each linked back to the official job list page
  (`https://<tenant>.zhiye.com/social/jobs`, e.g. <https://iflytek.zhiye.com/social/jobs>) as the original entry.
  All zhiye sources paginate normally, so the full job list can be browsed page by page on the
  official job list page.
  Apsystems, BenQ, Hwatsing, Amphenol Fiber, Sosen Electronics and Risen Energy list very few open roles
  (1–3 each; Risen Energy 4) and are kept and flagged on job pages.
- Code is MIT licensed; built on the open-source **AIHOT** framework (MIT, Copyright © 2026 数字生命卡兹克). See
  [LICENSE](LICENSE), [NOTICE](NOTICE) and [CREDITS.md](CREDITS.md).
- Chinese README: [README.md](README.md).
