# 🌱 农场成长记录

[← 返回项目首页](../README.md)

这里记录 QQ Farm Bot 已完成的重要功能和改进。最新记录在最前面。

## 更新流水图

```mermaid
flowchart TB
    A[2026-08-03<br/>土地展示与生涯统计] --> B[2026-08-07<br/>手机抓包登录]
    B --> C[2026-08-13<br/>青酿换万金活动]
    C --> D[2026-08-14<br/>土地变异效果]
    D --> E[2026-08-17<br/>未来活动分析]
    E --> F[2026-08-18<br/>鹊桥寄情活动]
    F --> G[2026-08-19<br/>内置微信扫码与自动重登]
    G --> H[2026-08-20<br/>活动礼包与钻石余额]
    H --> I[2026-08-21<br/>背包种子排序与策略精简]
    I --> J[2026-08-25<br/>低配服务器资源治理]
    J --> K[2026-08-26<br/>雨落成诗与下线治理]
    K --> L[2026-09-01<br/>好友成熟调度与访问治理与小红花活动支持]
    L --> M[2026-09-08<br/>NapCat QQ 扫码登录]
    M --> N[2026-09-10 · v2.7.0<br/>萌宠成长日记与变异效果补全]
    N --> O[2026-09-24 · v2.7.1<br/>秋祈良愿与快乐不独享活动]

    O --> P[2026-10-15 · v2.8.0<br/>奶茶热销中活动与经营自动化]

    P --> Q[2026-10-29 · v2.9.0<br/>登录页改版与插件系统]

    Q --> R[2026-10-29 · v2.9.1<br/>登录页续费弹窗与品牌位置]

    R --> S[2026-10-29 · v2.9.2<br/>README 发行版安装说明]

    S --> T[2026-10-29 · v2.9.3<br/>完整部署包不再重复构建前端]

    T --> U[2026-10-29 · v2.9.4<br/>修复构建时依赖源不可用]

    U --> V[2026-10-31 · v2.10.0<br/>网络调度与自动任务互斥] --> W[2026-10-31 · v2.11.0<br/>抓包协议分析与专题文档] --> X[2026-11-01 · v2.11.1<br/>版本徽标与凭证重新计时] --> Y[2026-11-01 · v2.11.2<br/>修复运行时长不显示] --> Z[2026-11-01 · v2.11.3<br/>日志状态文件独立目录] --> AA[2026-11-01 · v2.11.4<br/>宠物自动喂食与交互优化] --> AB[2026-11-01 · v2.11.5<br/>商城分享礼包自动领取] --> AC[2026-11-01 · v2.11.6<br/>手机端排版修复]
    AC[2026-11-01 · v2.11.6<br/>手机端排版修复] --> AD[2026-11-01 · v2.11.7<br/>商城分享礼包与界面细节]
    AD[2026-11-01 · v2.11.7<br/>商城分享礼包与界面细节] --> AE[2026-11-01 · v2.11.8<br/>全局邮件服务与批量通知] --> AF[2026-11-01 · v2.11.9<br/>修复全局邮件设置保存报错] --> AG[2026-11-01 · v2.11.10<br/>邮件服务可用性判断与通知模板] --> AH[2026-11-01 · v2.11.11<br/>已运行时长按首次登录累计] --> AI[2026-11-01 · v2.12.0<br/>独立图鉴与藏品宝典] --> AJ[2026-11-01 · v2.13.0<br/>官方 1.16 数据与蓝晶土地] --> AK[2026-11-01 · v2.13.1<br/>启动修复与插件同步] --> AL[2026-11-02 · v2.13.2<br/>变异图标与自动喂食入口] --> AM[2026-11-02 · v2.13.3<br/>页签文字居中] --> AN[2026-11-02 · v2.13.4<br/>商城限购周期] --> AO[2026-11-02 · v2.14.1<br/>Windows 本机 NapCat Shell] --> AP[2026-11-02 · v2.14.2<br/>Windows 全自动装 NapCat] --> AQ[2026-11-03 · v2.14.3<br/>Windows 用自带 QQNT 运行时] --> AR[2026-11-03 · v2.14.4<br/>藏品激活升星与陈列] --> AS[2026-11-03 · v2.14.5<br/>Windows 找回密码] --> AT[2026-11-03 · v2.14.6<br/>修复 QQ 扫码页签缺失] --> AU[2026-11-03 · v2.14.7<br/>扫码页签按需显示] --> AV[2026-11-03 · v2.14.8<br/>扫码登录鉴权自愈] --> AW[2026-11-03 · v2.14.9<br/>土地详情与蓝晶土地] --> AX[2026-11-04 · v2.14.10<br/>购买数量同时受限购与余额] --> AY[2026-11-07 · v2.14.11<br/>自动任务锁与奶茶雇佣修复] --> AZ[2026-11-07 · v2.14.12<br/>装扮页面与 open_id 补全] --> BC[2026-11-08 · v2.15.2<br/>断线自愈] --> BE[2026-11-08 · v2.15.4<br/>Worker 报错带栈] --> BH[2026-11-08 · v2.16.0<br/>公告时间显示修复] --> BI[2026-11-08 · v2.16.1<br/>邀请奖励与心跳误判修复] --> BK[2026-11-08 · v2.16.3<br/>修复 QQ 号连环掉线] --> BL[2026-11-08 · v2.16.4<br/>邀请奖励绑定后才发] --> BM[2026-11-08 · v2.16.5<br/>Windows 释放 QQ 登录态] --> BN[2026-11-08 · v2.16.6<br/>重新扫码后重新计时] --> BO[2026-11-08 · v2.16.7<br/>掉线后重新计时] --> BP[2026-11-09 · v2.16.8<br/>顶号防护与排行归属] --> BQ[2026-11-10 · v2.16.9<br/>已运行时长不再跳变] --> BR[2026-11-10 · v2.16.10<br/>示例账号脱敏] --> BS[2026-11-10 · v2.16.11<br/>Windows 完整包内置依赖] --> BT[2026-11-16 · v2.17.0<br/>牧场玩法适配] --> BU[2026-11-18 · v2.18.0<br/>牧场全链路稳定性与自动化]
    classDef seed fill:#e8f8ee,stroke:#20b967,color:#183d2a,stroke-width:2px;
    BU --> BV[2026-11-18 · v2.18.1<br/>NapCat 拉取中断与测速修复] --> BW[2026-11-18 · v2.18.2<br/>入栏确认与仓库满修复] --> BX[2026-11-18 · v2.18.3<br/>巡查倒计时与启动权限修复]
    BX --> BY[2026-11-18 · v2.18.4<br/>Alpine 软件源修复] --> BZ[2026-11-19 · v2.18.5<br/>自动策略分类与牧场稳定性] --> CA[2026-11-19 · v2.18.6<br/>牧草补草修复与面板性能优化]
    CA --> CB[2026-11-20 · v2.18.7<br/>账号设置加载与保存优化] --> CC[2026-11-20 · v2.18.8<br/>兑换集市优先级与好友同步修复] --> CD[2026-11-21 · v2.18.9<br/>罐头化肥双开关与牧场物品图标]
    CD --> CE[2026-11-21 · v2.18.10<br/>牧场购买超时与分析周期修正]
    CE --> CF[2026-11-22 · v2.18.11<br/>牧场排行榜与偷取筛选]
    CF --> CG[2026-11-23 · v2.18.12<br/>好友号池与自动加好友]
    CG --> CH[2026-11-23 · v2.18.13<br/>NapCat 定时重启与自动读等级周期]
    CH --> CI[2026-11-25 · v2.19.0<br/>以薯换福活动与自动化]
    CI --> CJ[2026-11-25 · v2.19.1<br/>以薯换福完整玩法与主题修复]
    CJ --> CK[2026-11-26 · 本地待发布<br/>夜间资料补读与账号停止修复]
    CK --> CL[2026-11-26 · v2.19.1<br/>内存诊断与采样导出]
    CL --> CM[2026-11-27 · v2.19.2<br/>安卓兼容与资源更新]
    CM --> CN[2026-11-28 · v2.19.3<br/>App 登录与活动领取修复]
    CN --> CO[2026-11-29 · v2.19.4<br/>QQ 扫码与 HAR 登录]
    CO --> CP[2026-12-07 · v2.19.4<br/>土地道具、密友商店与资产统计]
    CP --> CQ[2026-12-07 · v2.19.4<br/>升级预估、图鉴进度与超变背包]
    class A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P,Q,R,S,T,U,V,W,X,Y,Z,AA,AB,AC,AD,AE,AF,AG,AH,AI,AJ,AK,AL,AM,AN,AO,AP,AQ,AR,AS,AT,AU,AV,AW,AX,AY,AZ,BC,BE,BG,BH,BI,BK,BL,BM,BN,BO,BP,BQ,BR,BS,BT,BU,BV,BW,BX,BY,BZ,CA,CB,CC,CD,CE,CF,CG,CH,CI,CJ,CK,CL,CM,CN,CO,CP,CQ seed;
```

## 详细记录

### 2026-12-07 · v2.19.4 · 升级预估、图鉴进度与超变背包

- 首页升级时间优先根据当前已种作物的成熟计划与可靠经验加成计算；不足部分按本次会话历史效率外推并明确标注，区分自动与手动收获，断线或数据不足时不显示过期预估。
- 图鉴新增图鉴等级与积分进度，区分未知数据和真实零值；切换账号或图鉴时阻止旧响应覆盖当前数据。
- 背包新增超变果实分类与计数，按明确物品类型分类，保留手动批量出售及原有道具操作。
- 修复图鉴读取失败被误当作成功空列表的问题；网络或解析异常正确报错，合法空列表与可用的兼容解析保持原有行为。
- 合并同一账号、同一连接下重叠的只读背包详情请求；请求完成后不缓存结果，购买、使用、出售等前后库存核验仍独立读取。
- 普通商城在购买请求编码与发送前校验商品编号和数量，拒绝零、负数、小数、无效值及溢出值；保留正常数字、十进制字符串和省略数量时购买 1 个的行为。

### 2026-12-07 · v2.19.4 · 土地道具、密友商店与资产统计

- 土地详情支持手动升级或解锁选中的单块土地，先核对目标、升级条件与余额；不传目标时仍保留原有批量操作。
- 新增口令兑换，支持当前账号或最多 20 个有权限的在线账号手动提交，逐账号展示结果；保留口令大小写，提交结果不确定时不自动重试。
- 新增稀有商店查询与手动购买，展示货架、物品、币种、价格、库存、限购与下次刷新时间；购买前重读货架，核对物品、币种、单价和数量，异常回执提示核对，避免重复扣减。
- 新增密友面板，集中查看密友、申请、候选与互动记录，支持申请、同意、拒绝、备注、解除与亲密度升级奖励领取；展示指定目标的亲密度周额度，结果不确定时阻止重复写入并提示刷新核对。
- 背包新增农场互动道具分类入口，按道具类型限制自家或好友农场、土地等目标；使用具体库存条目单次放置，清理限本人自家明确选择的道具类型，校验库存、有效期与目标。
- 农场首页展示金币、点券、金豆首次可靠余额之后的今日净变化，包含支出；资产分别建立基线，同日重启保留，跨日重新观测，离线或余额未确认时显示「—」，不将未知值当作 0。
- 牧场每日福利补充已领取、缺货、服务端条件与读取失败等不可领取原因；自动领取仍以回执为准，避免异常回包导致重复购买。
- 补齐参考作物、图鉴、物品与增益配置及阶段图片；在线资源同 ID 内容优先，审核后的补充配置与本地素材只补缺失内容，保留资源检查、安装与回滚流程。
- 游戏客户端默认版本更新至已核验参考仓采用的 `1.18.0.6_20261201`，QQ 与微信使用相同基线；旧标准保存值启动时自动升级，登录和心跳的旧版本回包不再降低当前会话版本。
- 完善 NapCat 定时维护的启动看护与重启确认，修复看护进程编号错误，保持启动时确认值与所属进程一致。

### 2026-11-29 · v2.19.4 · QQ 扫码与 HAR 登录

- 新增仅支持 QQ 的 HAR 登录，管理员可按需开启入口；文件在浏览器本地解析，校验 Code 与好友 GID 后保存账号。
- HAR 好友 GID 在账号启动前写入配置，登录成功后刷新好友资料；原始 HAR 文件不上传、不写入账号配置。

### 2026-11-28 · v2.19.3 · App 登录与活动领取修复

- 修复以薯换福活动红点未下发时自动领种子被跳过的问题；区分缺省字段与明确不可领取，保留已领取、结算阶段及异常回执的防重复限制。
- 修复微信自动分享暴击未实际执行的问题，补齐活动分享与分享上报，按实际回执和活动状态确认加价；上报失败提供明确日志，补报不重复执行活动分享。
- 以薯换福手动领取、兑换和出售优先排队，自动任务在安全边界让路，保留在途请求和交易互斥；收购记录按只读请求进入场景队列，不再等待整轮自动任务锁。
- 修复注册及续费的卡密预览将月卡误显示为天卡的问题，按实际时长展示。

- 新增手机端扫码登录接口：QQ 扫码复用 NapCat 扫码插件，微信扫码复用应用宝协议，按 App 约定提供任务创建、状态轮询、取码、取消与二维码图片；状态映射与真实任务一致，未就绪时返回具体原因而不是笼统失败。
- 手机端保存微信账号时按登录任务补齐扫码会话与 wxid，写入登录凭证，账号掉线后可继续自动续期与重登；网页面板原有扫码流程不受影响。
- 手机端兑换商店显示商品与奖励说明文字，说明取自物品配置，缺失时不显示占位文字。
- 修复抓包服务在重启后没有自动运行、后台显示「已关闭」且「测试连接」按钮不可点的问题：管理面板启动时按已保存配置拉起嵌入抓包，测试连接前再自愈一次；按钮不再因运行状态未知而禁用。
- 启动器「3) Docker 自动网关模式」在会话宿主与后端容器均在线时改为在线更新前后端，保留游戏会话与账号连接；环境未运行仍按首次启动处理，宿主升级命令保持不变。
- 修复手机端「我的农场」库存与化肥四项数据未显示的问题：普通/有机化肥余量、普通/典藏收藏点随背包接口一起返回，化肥带时长文案，收藏点保留原数值。
- 启动器「3) Docker 自动网关模式」首次启动自动配置并启用 NapCat（与「2) QQ 登录版」一致），首次启动后扫码容器与农场服务一起拉起；已在运行时仍为在线更新前后端、会话宿主与账号连接保持不变。

### 2026-11-27 · v2.19.2 · 安卓兼容与资源更新

- 补充安卓现有页面所需的宠物、商城、活动、图鉴与牧场接口，并兼容策略、好友操作间隔与自动化设置保存；保留网页返回字段，未适配操作明确提示。
- 新增管理员资源更新，支持检查、手动安装和回滚配置表及图片；每 6 小时自动检查仅提示，不自动安装。校验成功后切换版本，失败保留原资源，同一操作读取一致资源版本。
- 资源更新入口位于管理后台的好友号池与全局设置之间，兼容旧链接。
- 以薯换福增加活动总开关、领取提成间隔与兑换优先级；按账号保存配置，交易前确认价格与库存，异常回执不自动重复提交。
- 修复活动执行状态读写未绑定账号的问题，确保各账号的自动化状态独立保存。
- 区分游戏在线与线程存活，补充连接、重连、离线和停止中状态；连接中的账号仍可手动停止。
- 补齐以薯换福的 App 服务端接口：活动状态、收购记录、领种、分享暴击、领取提成、出售蜜薯和兑换商品；活动阶段、种子与蜜薯库存、收购价与价格档位、兑换限购在状态接口一次返回。
- 同步分享暴击的协议定义与价格加速字段，按游戏回包校验暴击价与当日分享状态；分享统计上报改为尽力而为，不影响已生效的暴击结果。
- 提成、出售与兑换在提交前后核对余额、库存和剩余额度，回执与状态不一致时报「结果待核对」，不重复提交，避免重复扣减。
- 补全红薯种子、蜜薯、福气币、黄金·红薯等 7 个物品，红薯与黄金·红薯植种，对应图鉴条目与图标；校正价格档位区间，档位按到手价落档。
- 设置「我的账户」新增当前登录凭证展示，默认显示占位文字，可切换显示与隐藏，并支持一键复制，复制失败时回退手动选择。
- 未升级游戏协议版本与相关二进制，本次仅适配服务端接口。
- 安卓安装包尚未联调，节令日历仅提供已确认的赠礼能力。

### 2026-11-26 · 本地待发布 · 抓包登录修复

- 编辑账号抓包获取 Code 后自动保存并启动，完成弹窗保留保存及启动结果；切换抓包登录时清理会覆盖新 Code 的旧扫码凭证。
- 完善代理启动、停止串行化和连接释放，过期会话同步释放监听，避免连续抓包时旧监听未退出导致端口占用；修正明文 HTTP 代理转发的请求行，外部进程占用仍明确报错。

### 2026-11-26 · v2.19.1 · 内存诊断采样

- 管理员系统配置新增立即采样、JSON 导出；后台启动后及每 5 分钟采样，最多保留 288 份，后端重启后重新累计。
- 采集后端主线程、账号线程与独立会话宿主的堆、外部内存、ArrayBuffer、WASM 内存，以及待处理请求、调度任务和主要缓存数量；只读取本地统计，不触发游戏请求或强制 GC。
- 同进程 RSS 只按进程统计，ArrayBuffer 已包含于 external，导出附带统计口径；采集并发受限、同轮请求合并，超时或旧宿主不支持时标记不完整。
- 方式 3 部署须升级独立宿主才能采集完整宿主数据，会有一次重连；仅更新后端仍可采集后端数据。


### 2026-11-26 · 本地待发布 · 抓包登录展示配置

- 后台新增展示 IP/域名和展示端口，留空使用自动获取的值；保存后抓包登录弹窗与复制内容使用展示值。
- 新增「显示全部可用地址」开关，默认开启；关闭后不返回或展示地址列表。
- 展示配置与抓包监听、API 地址及代理启动参数隔离，列表保持原始地址和实际端口。


### 2026-11-26 · 本地待发布 · 夜间资料补读与账号停止修复

- 好友资料自动补读按北京时间 02:00–06:00 调度，所有在线可用微信账号保持串行轮换，每账号每轮 5 批、每批最多 10 人，前 4 批后间隔 10 分钟，第 5 批后冷却 30 分钟。
- 查询前等待自动任务空闲，等待后及逐目标复核时窗，已完成资料保留，轮次与冷却持久化。
- 好友号池支持完整导入超过 500 条有效记录，状态条展示夜间时段和下次可用时间。
- 修复网关模式停止参数不匹配，停止时取消自动刷新及重登，完善停止结果确认与错误反馈。
- 神秘商店读取、购买与放弃使用独立等待时限，避免沿用默认 10 秒过早报错。

### 2026-11-25 · v2.19.1 · 以薯换福完整玩法与主题修复

- 完善「以薯换福」：红薯小铺、兑换商店和收购记录集中展示，支持领取每日种子、小铺提成及按数量出售、兑换。
- 自家出售前重新核对价格与库存，异常回执提示核对，避免重复提交。
- 活动配置支持自动领种子、自动分享收购价、自动领提成、优先种红薯、自动出售和自动兑换，各账号独立保存，默认关闭。
- 兑换商店展示商品奖励、福气币价格及每日或活动限购，购买数量同时受余额和剩余限购约束；活动结算阶段同步限制相关操作。
- 补全红薯、款冬花、山茶花及黄金果实的名称和图片，修复背包、图鉴中的占位名称，以及奶茶、蝶梦等变异图标缺失。
- 修复兑换按钮只有鼠标悬停才显示的问题，按钮跟随主题色，活动标题增加半透明底板，提升壁纸背景下的可读性。
- 活动写操作带并发保护及结果核对；返回异常时保留冷却，避免短时重复提交。

### v2.19.0 · 以薯换福活动与自动化（2026-11-25）

- 新增 11-25 至 12-09 限时活动「以薯换福」，活动中心可直接进入，展示每日种子、蜜薯、收购价、福气币和活动规则。
- 支持领取每日种子和出售蜜薯，写入前校验活动阶段、价格与库存，活动配置按账号独立保存。

### v2.18.13 · NapCat 定时重启与自动读等级周期（2026-11-23）

**NapCat 定时维护**
- QQ 扫码部署每 30 小时安排一次维护：暂停创建新扫码任务，现有任务最多等待 10 分钟，再通过部署侧看护重启 NapCat；面板按维护握手确认启动与就绪状态。
- Docker、Windows 启动器与 Linux 源码看护分别接入；Linux 源码模式须配置 NapCat 启动命令。

**自动读等级改为 48 小时周期**
- `core/src/services/friend-pool-autoread.js`：每批 5 条、两次 tick 至少隔 2 分钟、批间 8~15 秒；每 48 小时一个周期，周期内最多读 400 条，读完等下个周期（`cycleStartedAt` / `readInCycle` 持久化，跨重启保留）。
- 账号选择改为「所有在跑的微信账号按最久未用轮换」，不再限定当前账号加的好友，也取消单账号 24 小时冷却；某账号不可用时自动换号，全部不可用则跳过本轮。
- `core/src/services/friend-pool.js` 新增 `markProfileError(uid, message, kind)`：读取失败写 `lastReadError/readFailCount`，加好友失败写 `lastApplyError/applyFailCount`；资料读取成功后清除旧的读取错误。
- `core/src/services/invite.js`：读等级失败（含拜访关闭 1002007）与加好友失败都会写回号池；分享链接失效（失效/过期/撤销等）额外标记为不可加。
- 前端 `web/src/components/friends/PoolReadStatus.vue` 展示「本周期已读 N/400」与周期重置倒计时；`web/src/components/admin/AdminFriendPoolPanel.vue` 在列表里直接显示最近一次读取/加好友失败原因，悬停状态标签也能看到。

**好友功能开放**
- 新增 `core/src/config/friend-vip.js` 的 `FRIEND_VIP_ENABLED` 开关（默认 false）：`requireFriendVip` 在关闭时对全部登录用户放行；`/api/user/me` 返回 `friendVipEnabled:false`，前端好友申请页据此跳过 VIP 检查直接显示功能入口。

**牧场设置同步好友**
- `web/src/components/settings/RanchSettings.vue`「抚摸指定好友」区新增「同步好友」按钮：先 POST `/api/friends/clear-cache` 清缓存，再以 `forceSync=true` GET `/api/friends` 实时拉取，成功后 toast 提示人数；名单加载支持 forceSync 参数，空列表文案改为引导点同步按钮，不再只读本地缓存导致好友加载不出来。

**每日分享礼包修复**
- 修正 `core/src/proto/sharepb.proto` 字段号：`ReportShareRequest{field_1=1, field_4=4}`、`ReportShareReply{bytes result=1}`、`ClaimShareRewardRequest{bool field_1=1}`、`ClaimShareRewardReply{repeated corepb.Item items=1}`（旧版把 items 误声明在 field 3、field 1 是 bogus success，导致领取成功被判失败）。
- 重写 `core/src/services/share.js`：新增 `runShareFlow()` 走完整「CheckCanShare → ReportShare(1/42) → ClaimShareReward(true)」三步，成功判据改为不抛错（items 仅作日志摘要），不再靠 ItemNotify(80021) observer hack；`1009001`/「已经领取」视为当日完成并持久化 `share-claim-daily.json`；`performDailyShare` 与 `claimDailyShareRewardIfAvailable` 共用同一流程，保留各自去重与 10 分钟冷却；导出 `reportShare`/`reportActivityShare`。
- `core/src/services/activity.js` 青梅酿翻倍分享上报改用 `{field_1:11, field_4:215}`，不再检查旧 `success` 字段。
- 重写 `core/test/share-auto.test.js` 覆盖三步流程/已领取去重/开关关闭零 RPC/无可分享入口/活动场景号；专项 6/6 通过。

**独立会话宿主（session-host）保活**
- 参照参考项目的进程拆分，把真实游戏连接从后端剥离成常驻的 `session-host` 进程（`core/src/session/host.js`）：每个账号一个会话 worker 持有 WebSocket，后端通过本地 socket / named pipe 以 `SessionClient`（`core/src/session/ipc.js`）附着；后端更新或重启时会话不销毁，新后端用 `attachSession` 接管、`resume` 结算在途请求并恢复场景，不需要重新扫码。
- 新增零依赖的 `packages/session-contract/`（帧编解码、运行路径解析、独占锁与子进程注册表，`SESSION_IPC_VERSION=1`）；新增 `core/src/session/{runtime-paths,contract,hosted-network,gateway-worker}.js`；`core/src/utils/network.js` 增加 hosted 分支与 `configureHostedSession/activateHostedSession/detachHostedSession/getSessionSnapshot/getSessionTelemetry/loginGameScene/invalidateGameScene`；`worker.js` / `worker-manager.js` / `runtime-engine.js` / `client.js` 增加附着模式启动、detach 优雅下线、后端实例写锁与 graceful shutdown；`/api/game-version` 返回 `serviceSummary`。
- 新增 `tools/service-control.mjs`：start / status(--json) / update(all|backend|web) / stop(backend|host|all) / rollback / host-healthcheck，在线更新先构建候选再切换后端，宿主始终在线；`start.sh` 增加 `session-start/status/update/stop/rollback/health` 子命令；`docker-compose.yml` 增加 `session-host` 服务与共享 runtime 卷，`core/Dockerfile` 打入契约包。
- 新增 `core/test/session-host-ipc.test.js`：真实 IPC 握手 / status / listSessions 与 IPC 版本不匹配拒绝，2/2 通过。全量 core 1156 项、web 28 项、vue-tsc 与构建通过。

### v2.18.12 · 好友号池、好友申请与自动加好友（2026-11-23）

**好友号池**
- 新增好友号池（`data/friend-pool.json` v2）与后台「好友号池」管理面板：支持批量导入 UID、按 UID 筛选与全选全部结果，条目自动补读等级（按账号 24h 冷却、每批 2 条、worker 空闲执行）。
- 采集器用账号密码登录面板后按 `name` 自动注册；导入记录展示完整卡片数据并支持一键复制与手动导入，多个采集器可同时接入。

**好友申请与自动化**
- 微信 / QQ 账号可自动加好友：从分享链接批量读取好友资料，经 `Enter(reason=5, share_key)` 获取 `apply_token` 后调用 `FriendService.ApplyFriend` 发送申请；支持按农场等级与犬种筛选、自动补读等级与拜访状态。
- 好友拜访开关接入自动化，按错误码区分未开拜访开关、token 过期、今日上限与好友位已满。

**权限与日志**
- 好友功能接入 VIP 卡密权限网关，非 VIP 返回 `errorType: vip_required`。
- 后台新增「系统日志」面板，集中查看运行与错误日志。
### v2.18.11 · 牧场排行榜、偷取筛选与作物信息补全（2026-11-22）

**牧场排行榜**
- 牧场首页「好友」功能卡改为「排行榜 / 本站排行」（与农场首页一致，原「图鉴」卡保持不变，`web/src/views/RanchDashboard.vue`），牧场菜单 `web/src/router/ranch-menu.ts` 在「图鉴」前新增「牧场排行」；牧场好友入口仍可从底部导航进入。
- `core/src/controllers/admin-current-user-routes.js` 的 `/api/ranking` 牧场分支不再固定返回不可用：读取 `data/stats/ranch-<accountId>.json`，按 `space=ranch` 排名。`earn`（收获）累加 `collect/harvest/produce/sell/exchange/claimTask/claimIllustrated/claimWeight/dailyBenefit` 的成功次数，`steal` 取偷取操作次数；不伪造金额。
- 牧场只保留总历史统计，除 `period=total` 外统一返回 `available:false` 并说明原因；前端周期按钮对应禁用，切换到牧场自动落回「总榜」。
- `core/src/services/ranch.js` 的统计持久化补齐 `operations` 与 `operationsDate`，兼容旧的只有 `totalOperations` 的文件。
- 修复排行读不到数据：文件名正则从双反斜杠 `/^ranch-(.+)\\.json$/` 修正为 `/^ranch-(.+)\.json$/`。

**农场偷取筛选**
- 新增两个自动化开关 `friend_steal_super_mutant_only`、`friend_steal_mutant_only`（`core/src/models/store.js`），设置面板在「偷取」模块内提供说明。
- `core/src/services/friend-visit.js` 的 `getStealFilterOptions()` 统一读取开关，三处 `analyzeFriendLands` 调用传入策略；无最终候选时不查询也不再发送偷取请求。
- `core/src/services/friend-land-analyzer.js` 在成熟且可偷的分支内复核：`onlyMutant` 看变异效果是否非空；`onlySuperMutant` 用超变图鉴 `param`（果实 ID）与展示作物的果实 ID 比对——此前直接拿展示作物 ID 比果实 ID 永远不命中，会导致开着筛选取不到任何作物，已修正。

**作物信息补全**
- `core/src/config/gameConfig.js` 新增 `getPlantDisplayName` 与 `getMutantDisplaySource`：按 `plant.mutant_effect_plant` 建立「展示 ID → 源作物与变异效果」索引，名字与图标按「作物 → 果实反查 → 物品名 → 变异来源」回退。
- `getPlantImageByPhase` 保持原有候选顺序（作物资源名 → 种子物品 → 按 ID 推导），仅在都缺资源时用果实物品的资源名兜底，避免改变既有变异阶段图行为。
- 农场土地与收获列表、好友土地与可偷列表、互动记录统一使用该名字解析，不再出现「植物1040112」占位名或空图。
- 剩余 43 条缺失阶段图均为官方资源包未导出的活动作物（如 `Crop_9001`、`Crop_8001`、`Crop_1542`、`Crop_883`），本地确实无素材，不做伪造。

**Windows 启动器 NapCat 启动失败**
- 现象：启动器选「2) 启动 QQ 扫码版」后输出 `[NapCat] 进程退出，code=1`，控制台没有任何原因。
- 根因：NapCat 启动时执行 `mkdir os.tmpdir()/napcat-plugin-uploads`，该机器上系统 Temp 下建目录被拒（`EPERM`），NapCat 直接退出；错误只写在 `data/napcat/napcat-runtime.err.log`。
- 修复：`core/scripts/win-launcher.js` 把 NapCat 子进程的 `TEMP/TMP/TMPDIR` 指向 `data/napcat/tmp` 并预建 `napcat-plugin-uploads`；进程非 0 退出时把 `napcat-runtime.err.log` 的尾部打印到控制台。`napcat/docker-entrypoint.sh` 同步预建 `${TMPDIR:-/tmp}/napcat-plugin-uploads`（容器内 best-effort）。
- 验证：用相同环境变量直接跑 `data/napcat/index.js`，NapCat 正常加载到二维码登录阶段，不再触发 EPERM；`bash -n` 与 NapCat 维护/看护单测通过。

**验证**
- 新增 `core/test/ranking-ranch.test.js`、`core/test/friend-steal-filters.test.js`、`core/test/crop-metadata.test.js`；core 全量 1119 项、1118 通过、1 跳过、0 失败。
- web 测试 28/28、`vue-tsc` 与生产构建通过。

### v2.18.10 · 牧场购买超时与分析周期修正（2026-11-21）

- **购买超时（524）**：`core/src/services/ranch.js` 的 `buy` 分支把 `ShopInfo` 与 `GetBag` 改成 `Promise.all` 并发读取，少一个往返；`core/src/services/ranch-session.js` 的 `inScene` 新增排队超时（手动 20 秒、后台 40 秒），超时返回 `SCENE_QUEUE_TIMEOUT` 可读错误，不再让请求挂到反向代理 60 秒断开。网关侧仍可能在极端排队时提前超时，但用户会先看到明确提示。
- **前端**：`web/src/composables/useRanchResource.ts` 的 `mutate` 失败后不再调用 `refresh()`，避免失败请求后再叠一次完整读取。
- **分析周期**：`getResource('analytics')` 的 `cycleSeconds` 改为 `infant_sec + grow_sec`。抓包实证 `mature_ready_at_ms - infant_ready_at_ms` 等于 `mature_sec`，即成熟时长是总时长，原实现再加一遍使周期翻倍、`harvestExpPerHour` 只有真值一半。
- **好友互动停排**：参考 PR #157，抚摸（11009）、放蚊子（11003）写前/写后读取服务端 `GetRanchOpTimes` 的 `remaining_times`，次数为 0 时按上海时区日界记下次日重置时刻；停排期间跳过该动作，并把重置时刻纳入下一次巡查调度，避免次数用尽后整晚空跑。
- **喂后自动生产**：新增 `autoProduceAfterFeed`（`ranch_auto_produce_after_feed`，默认关闭）开关。`FeedAnimal` 成功后若动物处于可生产阶段且尚未生产，复核快照后对同一动物发 `TriggerProduce`；只在自动使用罐头真正执行时触发，不额外增加协议调用。
- **罐头上限入口**：`ranch-settings.js` 的 `LIMITS` 新增 `feedAnimalMaxPerRun`（默认 1，范围 1–99）；自动喂动物段按该上限截断每轮次数，装罐仍用既有 `canMaxPerRun`。前端「饲料与设施」弹窗新增「单次装罐上限（个）」与「每轮喂动物上限（次）」两个输入框，均带说明文字。
- **验证**：core 全量 1106 项 / 1105 通过 / 0 失败 / 1 跳过；web 单元测试 28/28；`vue-tsc -b` 与 `vite build` exit 0。


### v2.18.9 · 罐头/化肥双开关与牧场日常细化（2026-11-21）

- 牧场「日常」新增「自动使用无机罐头」「自动使用有机罐头」两个独立开关：按 `MCCanConfig` 的 `feed_type` 分流，只装填对应类型的罐头，与「罐头使用策略」互不影响；旧的「自动装填罐头容器」开关继续可用。服务端返回容器已满（`code=1003002`）时跳过该容器并记录一次原因，不中断后续罐头与其他任务。
- 牧场「自动抚摸动物」支持只作用于指定好友：新增「只抚摸勾选的好友」开关与好友勾选名单（`strokeIncludeGids`），写操作前二次校验名单，防止设置改动后旧任务继续写；好友名单读取时显示加载中状态，读取失败可重试，一个都没勾选时不抚摸任何人。
- 农场新增「自动使用无机化肥」「自动使用有机化肥」两个独立开关，只负责把背包里闲置的化肥用掉；策略本身已在施用同一种化肥时不重复执行，避免一轮里跑两遍。
- 补全牧场物品的图标与名称：故友重逢礼包（101624）图标取自官方 CDN 并记录来源，松果（1008）沿用与官方一致的原图；仓库取名回落到 `RanchConfig.json` 的 `MCItemInfo`，不再显示「物品 101624」这类占位名。
- 自动任务稳定性：好友牧场拜访被服务端拒绝后冷却 30 分钟再试，超时/连接中断这类结果未知的错误仍按原样重试，不会因为一次抖动跳过好友。
- 离线验证：后端全量 1095 项（1094 通过、1 跳过、0 失败），前端 28 项测试、类型检查与生产构建通过。

### v2.18.8 · 兑换集市优先级、好友同步与 NapCat 维护（2026-11-20）

- 兑换集市按货币分别排序：便便、松果两套顺序可拖拽或置顶，开启「按顺序优先兑换」后逐件检查，前一件数量不足就等待，不越级兑换；关闭时保持集市原顺序。折扣显示为具体折数，并同时标注原价与折后价。
- 好友狗信息同步不再逐只报「网关繁忙，后台补数据已让路」：后台任务在自身已持有的场景租约内不再被判为争用，整批延后到下一轮，既不会把好友误记成「无狗」，也不会刷满日志。
- 首页与商场数字规则统一：查询到的准确 0 显示 0，只有未取到数据时才显示「—」。牧场商城兑换页与设置里的兑换顺序列表补充加载中状态。
- 牧场首页优先使用同账号上次读取的数据立即渲染并给出缓存提示；经验效率与升级预计只使用实时样本。
- NapCat 扫码部署每 30 小时安排一次维护：停止创建新扫码任务，现有任务最多等待 10 分钟，然后仅重启 NapCat。Docker、Windows 启动器与 Linux 看护按各自方式接入。
- Linux 源码部署可在项目环境配置里设置 `NAPCAT_LINUX_START_CMD`，配合 `NAPCAT_LINUX_STOP_CMD` 或 `NAPCAT_LINUX_PID_FILE` 使用；未配置时面板不安排自动重启。
- Worker IPC 发送容错，异常退出通知尽量保留异常类型与错误码。Worker 和 HTTP 超时提示包含操作及等待时间；写操作超时不自动重试。牧场经验缺失与牧歌账号锁占用分别显示明确原因。
- 离线验证：后端全量 1089 项（1088 通过、1 跳过、0 失败），前端 27 项测试、类型检查与生产构建通过。

### v2.18.7 · 账号设置加载与保存优化（2026-11-20）

- 账号配置读取与选种预览分离，配置返回即可编辑，预览失败不阻塞设置。移除挂载与监听重复触发的读取。
- 切换账号取消旧请求并校验结果归属；读取失败显示重试入口，未加载完成时阻止保存。
- 管理与续费页面按需加载，全局邮件可用状态只在进入通知页时查询。
- 模块开关只提交本次修改的键，保留原有分模块保存；保存过程不再将配置表单整体切换成加载状态。

### v2.18.6 · 牧草补草修复与面板性能优化（2026-11-19）

- 修复牧场「自动补充已有牧草」设置无法生效的问题；补草策略的规划与写入前校验统一到同一计算，补齐相关回归测试。
- 优化牧场图鉴与首页的渲染性能，减少大面积背景模糊和重复状态请求，改善滚动与切换卡顿。
- 离线验证：后端全量 1082 项（1079 通过、2 取消、1 跳过、0 失败），前端类型检查与生产构建通过。

#### 牧草补草修复

- 根因一：简单模式下保存设置时会强制覆盖 `feedTargetCount`（单次补草上限）与 `feedReserveCount`（库存预留量），用户改动无法保留；现移除强制覆盖，显式传入的值按校验范围保留。
- 单一默认值：`feedTargetCount` 的默认由 100 统一为 999999（即「补满」），修复后台合并路径下从 legacy 切到 simple 时默认值退化为 100、导致每次只补 100 的问题；`normalizePolicy` 简单情形、简单模式与合并写入三条路径默认值一致，显式设置不受影响。
- 根因二：写入前校验把「单次补草上限」误当成补草后牧草机内的总量上限，与规划逻辑口径不一致，导致补草请求被误判为超限；统一改为由同一函数按当前状态计算允许补草量。
- 补草量取「牧草机剩余容量、单次补草上限、扣除预留后的可用库存」三者最小值；牧草机填充率达到阈值即跳过；仓库读取失败时不补；全程只用库存牧草，`use_gold` 恒为 false。
- 设置页文案调整为「牧草机余量低于（%）时补草 / 单次补草上限 / 库存牧草预留量」，并明确罐头使用策略与自动补草互相独立。
- 回归覆盖：设置保存→重载→其他模块补丁后仍保留、非法值拒绝、阈值边界与容量/预留/独立开关组合、写入前校验拒绝超限请求。

#### 面板性能优化

- 牧场图鉴入口移除逐卡片的大面积 `backdrop-filter` 模糊，图片加 `loading="lazy"` 与异步解码，降低大量卡片滚动时的合成开销。
- 牧场首页去掉挂载时与账号监听 immediate 重复触发的状态请求，保留轮询与实时推送作为数据来源。
- 牧场通用玻璃卡片去掉逐节点背景模糊，保留渐层与阴影观感。

### v2.18.5 · 自动策略分类与牧场稳定性（2026-11-19）

- 插件系统默认关闭并隐藏管理入口，保留插件文件与注册记录。
- 离线验证：后端 1081 项（1080 通过、1 跳过），前端 13 项通过，类型检查及生产构建通过。

#### 自动策略分类调整

- 农场与牧场各有独立的「日常」卡片；牧场的每日分享领罐头沿用原开关，不重置已有设置。
- 牧场下方新增「活动」分类，统一配置节令小札、牧歌初启等活动自动化。牧歌初启的开关不依赖活动详情加载，可提前配置，执行仍受活动开放状态限制。
- 牧场好友卡片移除下方重复的快捷按钮，保留头像同行的操作按钮。

#### 牧场好友名单、仓库与领奖

- 农场和牧场使用各自的好友名单。QQ 兼容查询以农场名单作为候选，仍需服务端确认牧场好友资格；长名单支持分批续查，好友日志优先显示访问时返回的昵称。
- 仓库支持对有有效报价的未锁定实体物品逐批手动出售，提交前重新核对库存与报价；批量和自动出售仍仅处理牧场产物。
- 收获后、补栏前分别检查普通图鉴和重量积分奖励；一项查询失败不阻止另一项领奖。

#### 好友巡查优先级与邮件补领

- 牧场好友巡查先处理当前栏舍已有的可偷产物，再执行催产、清理等操作；达到本轮动作上限后，下一轮继续处理剩余动作。
- 自动领取邮件奖励时，读取失败不再视为空邮箱。批量领取后先重新查询，只对仍可领取的邮件逐封补领；临时失败后在冷却结束时重查。

#### 牧场图鉴、商城与稳定性修复

- 牧场普通与巨大图鉴独立展示；巨大图鉴使用专用名称和图片，并按实际解锁状态单独统计，缺图时使用占位。
- 牧场商城在金券不足、余额未确认或已达限购时直接禁用购买并说明原因。
- 牧场巡查等登录就绪后再启动；每日福利遇到未确认的购买结果时不在同一窗口重复购买。账号进程重启后，旧进程的迟到响应、许可释放和退出事件不会影响新进程。
- 保存设置时隔离账号与农牧场配置，避免切换账号或使用旧设置时覆盖独立保存的牧场开关；农牧场导航失败时及时结束加载状态。
- 离线验证：后端 1071 项（1070 通过、1 跳过），前端 13 项通过，类型检查和生产构建通过。

#### 牧场统计与日志修复

- 累计统计通过账号状态独立推送，不再因完整牧场状态读取失败、超时而显示全零；保留跨日与重启累计。
- 修复日志模块映射遗漏牧场的问题；牧场好友、仓库等操作显示「牧场」标签，同时保留业务分类用于筛选。
- 后续修复：页面读取在排队时不再占用执行中标记；到期自动巡查进入同一串行场景队列，避免连续轮询让巡查永久跳过。
- 增加每分钟限频的巡查完成、分片、取消和跳过说明；无可执行动作不计为成功操作，不虚增账号统计。
- 运行日志去掉场景过滤入口；农场和牧场页面均展示当前账号的全部日志，保留模块、事件、级别与关键词筛选。
- 验证：后端全量 1058 项，1057 通过、1 跳过、0 失败；前端类型检查与生产构建通过。

#### 牧歌问卷自动化修复

- 将 `muge_auto_answer` 纳入可持久化的自动化配置，默认关闭，兼容旧结算开关。
- 保留已有合法答案，未答题默认选择配置中的第一项；保存并重新读取完整问卷后再结算，不重置、不代分享。
- 写前复核活动、开关和问卷状态；回包不明时不重复提交同一操作，已结算跳过。
- 增加跨进程开关持久化、保留答案、补答结算、过期跳过、停止护栏及不明回包去重回归。

### v2.18.4 · Alpine 软件源修复（2026-11-18）

- 容器 runner 阶段安装 tzdata 前，将 Alpine 官方 CDN 替换为阿里云 HTTPS 镜像。
- 保持时区安装、Asia/Shanghai 设置和 tzdata 清理逻辑不变。

### v2.18.0 · 牧场全链路稳定性与自动化（2026-11-18）

- 汇总牧场协议、场景会话、串行调度、资源/动物/图鉴/商城/好友与活动适配，补充安全边界与失败可见性。
- 统一农场与牧场空间切换、首页状态卡、好友布局、账号统计和磨砂玻璃交互，牧场操作统计持久化到账号并跨日/重启保留。
- 完善每日福利、邮件、分享奖励、牧歌初启自动化及故友重逢只读活动；不伪造分享、召回或缺少抓包证据的领奖动作。
- 修复钻石层级读取、农场钻石缓存、自动喂食配置持久化、动态模块旧缓存、好友误判、仓库满刷屏与运行日志场景标识。
- 验证：全量 Node 测试 1051 项，1049 通过、1 跳过、1 项因环境缺少 Python 失败；Web 类型检查与生产构建通过。

### v2.17.0 · 牧场玩法适配（2026-11-16）

**空间切换、账号统计与首页布局统一（2026-11-18）**：
- 农场 / 牧场切换改为整页导航刷新，重新加载对应空间的入口 chunk 与状态，避免切换后旧页面残留。
- 牧场首页巡查、帮助、偷取、账号已运行恢复为两行两列；好友列表恢复每行一个好友。
- 牧场操作统计新增按账号持久化的 `operationsTotal`，跨日与重启保留；农场与牧场均使用图标、名称、纯数字的统一账号统计样式，移除彩色胶囊。
- 验证：牧场专项目测通过（含累计统计跨日、重启、账号隔离回归）。

**钻石层级、自动喂食持久化与牧歌入口收敛（2026-11-18）**：
- 修复牧场钻石恒显示「未知」：status store 的 `status` 为 worker 上报的 stats，钻石在嵌套 `stats.status.diamond`（农场 Dashboard 读 `status.value?.status?.diamond`），牧场此前少读一层导致恒 undefined；改为同层级读取，实时余额优先、农场缓存其次，农场真实为 0 时正确显示 0，不再强制显示「未知 / 0」。
- 修复宠物「启用自动喂食」开关打不开：真正根因是 `normalizeAccountConfig` 未合并 `petAutoFeed`，`applyConfigSnapshot` 写入后经 `setAccountConfigSnapshot` 二次 normalize 被丢弃；补上归一化后写入→回读一致（探针验证 true/7 与 false/12 双向往返）。子代理同时修复 `setPetAutoFeed` 返回 `getConfigSnapshot()`（不含该字段）导致 POST 响应 undefined 的问题，改为回读 `getPetAutoFeed`，前端 `saveAutoFeed` 增响应兜底。
- 牧歌初启页移除内嵌「自动功能」开关区（自动化入口统一到设置页，后端定时器与设置页开关不受影响）；牧场好友列表固定 2×2 网格（去掉 md 断点避免窄屏回落单列）。
- 牧场「今日统计」改名「账号统计」，统计图标改为按操作键字符码和取模稳定分配多彩配色（不闪烁）。
- 验证：core 全量 1050 / 1048 pass / 2 既有失败（offline curve 需本机 python、milk-tea 工作互动键），vue-tsc + vite 构建通过（新 RanchDashboard chunk `RanchDashboard-BI2ntCkY.js` 已确认钻石层级修复生效）。

**分析页动物图片与今日统计对齐农场（2026-11-18）**：牧场分析页动物列在名称旁展示成年动物图片（由后端 analytics 补 image 字段，28 种动物本地素材齐全，加载失败自动隐藏）。牧场首页「今日统计」改为农场同款逻辑与界面：只展示今日实际发生过的动作（不再铺满 0 / 未知），两列网格、左侧图标 + 名称、右侧朴素数字，补全账号未登录与暂无主动作的空态。验证：core 全量 1050 / 1048 pass / 2 既有失败，vue-tsc + vite 构建通过。

**日志标识、福利定时与 HAR 新增玩法（2026-11-18）**：
- 牧场首页状态卡由两列改四项横排四格（牧场巡查 / 帮助 / 偷取 / 账号已运行），压缩大块留白。
- 运行日志：normalizeRuntimeLog 在缺失显式 tag 时按 module 补「农场」「牧场」标识，RuntimeLogPanel 为其新增独立配色。
- 每日福利自动化：新增 ranch-benefit-schedule.js，以 UTC+8 业务日界判定「首次开启 / 每日凌晨 / 中午 11:30–12:29 补领」，状态按账号写入 ranch-benefit-schedule.json，重启可恢复；服务端 dailyBenefit.available 仍是防重复最终闸门，未下发/暂不可领不落盘，下一窗口再试。
- 牧歌初启：第五个开关由「结算已完成的人格测试」改为「自动答题并领取」，只结算用户已保存的全部合法答案，不代答、不清空、不重置。
- 每日分享领罐头自动化：share.js 新增 claimDailyShareRewardIfAvailable()，严格 CheckCanShare → ClaimShareReward，不伪造分享上报；到账以 ItemNotify(80021, delta≥5) 确认，状态持久化到 share-claim-daily.json；store 新增 share_claim_daily（默认关闭），worker 日常任务按开关 gate。
- 故友重逢（2026111800 / 2026111801）：按抓包只读展示规则与增益（#1001 经验提升 / #100601 更多重逢礼包上限），零领奖样本，不编码召回或领奖，明确提示在游戏内完成。
- 客态补草：按 HAR seq268 的 AddFeed(host_gid) 支持给好友牧草机补草（消耗自身牧草），好友页新增「帮补牧草」批量/单项入口与确认提示。
- 验证：ranch-benefit-schedule 5 条 + share-auto 4 条专项全过；core 全量 1050 / 1048 pass / 2 既有失败（crystal-animation 缺本机 python、milk-tea 工作互动键）；web vue-tsc + vite 构建通过。

**牧歌主题与统一日常配置（2026-11-18）**：牧歌页头与四个玩法页签采用主题色磨砂玻璃边缘，内容与规则弹层使用半透明白色磨砂表面；活动目录以完整图标显示牧歌，不再把小图标拉伸作封面。设置按农场 / 牧场分组，牧场日常与活动开关整合到共用入口，其他牧场配置使用独立可滚动弹层，避免父容器裁切。新增五个默认关闭的牧歌开关：成长任务、庆典、牧友与手册奖励，以及用户已完整答题但尚未结算的人格结算。只执行服务端确认可领取的动作；常规养殖任务仍由现有农牧场自动化推进，不伪造邀请、分享，不代答或重置人格测试。自动执行沿用账号锁与场景事务，操作前复查开关与活动有效期，未知结果停止后续动作。

**2026-11-17 404 牧场替换适配（现行方案）**：以本地上游 `11d91147a47579e16cdeaa2dc6f329a8630f945c` 的牧场实现为主要来源，移除旧局部 `animalpb.proto`、分散接口与巡查配置，改用独立 `ranch.proto`、场景事务、完整服务、资源接口、操作账本、分组调度和对象型 `ranch_policy`。`ranch_auto_*` 新开关全部默认关闭，策略经过账号隔离、深拷贝、默认方案与持久化路径。前端接入上游概览、个人、好友、商城、图鉴和分析，保留本项目全局空间切换按钮及主活动入口；农场、多用户权限、好友页修复和部署镜像改动不做上游覆盖。直连现代登录接入场景协调，未确认场景事务能力的网关明确报不支持。旧抓包向量保留并修正 `FeedAnimal` 字段 2 为罐头类型。详细范围及离线验收边界见 `docs/ranch-404-migration.md`。

**404 增量同步与串行调度（2026-11-17）**：对照上游 `11d9114..72491b7` 逐块迁入网络和牧场修复。牧场分组依次执行，Worker 与农场巡查、帮忙和偷取共用账号锁；重入与重启以 epoch 隔离。业务请求单路运行，心跳及 ACE 独立，业务超时废弃旧连接并取消旧队列，metadata trace 不记录报文正文或凭据。补齐重连序号归零、旧 socket 回调隔离和完整登录 deadline；保持本项目拟真节流与网关兼容。牧场 GetAll 参数错误仅在存在有效已知 GID 时回退，连接异常终止后续策略，自动偷取额度错误静默处理。Docker 默认 Node 24、运行日志默认全部场景。

**未解锁调查状态**：成功 HAR 确证农场场景 1、牧场场景 2，登录与切场 payload 已与上游一致；默认客户端版本采用该 HAR 的 `1.17.0.4_20261117`。日志中的 `1045002` 是服务端真实拒绝，版本差异和重连问题尚不足以证明其根因已解决，需重启后在线复测；失败仍阻断后续牧场业务，不伪造解锁。

**牧场首页布局适配**：牧场首页采用农场首页的居中玻璃卡片与响应式分区，接入牧场资料、经验、货币、罐头资源、巡查倒计时、快捷入口、今日操作统计及运行日志。资料或库存读取失败时显示未知或错误状态，不以农场经验、肥料或累计统计替代牧场数据；保留全局空间切换和账号请求隔离。

**统一设置页**：账号设置同时展示原有农场功能配置和牧场策略配置，移除按全局空间二选一的条件。保留两部分各自的保存流程和只读权限，切换空间不再卸载或隐藏另一部分设置。

**牧场界面与好友页收尾（2026-11-17）**：牧场个人、图鉴、分析页统一接入玻璃磨砂卡片（`ranch-glass.css`），并清掉盖住磨砂的白底工具类：`RanchFarmPanel` 根容器与摘要条、`RanchWarehousePanel` 物品卡与分类按钮、`RanchAnalytics` 表头、`RanchFriends` 好友卡片。图鉴网格桌面每行 5 个、卡片留白收紧。牧场好友新增「外挂检测」页签，复用农场 `FriendCheatPanel`、`cheat-detect` 与互动样本（牧场 `InteractRecords` 场景 2），不另造一套打分。排行榜新增农场 / 牧场切换：`GET /api/ranking` 接受 `space` 参数，牧场侧当前没有独立收益与偷取累计，返回 `available:false` 并给出原因，**不用农场数据冒充牧场排行**。活动目录更新改为后端在线扫描失败即返回 503 并带出真实原因、并发扫描复用同一 promise，前端校验 `report.online.available` 后才提示成功。好友链残留清理：`friend-api` 删除 `decodeFriendsByWire`、`fetchQqFriendsByLegacyMethod` 与 GetAll 变体探测，QQ 走 `GetGameFriends` + 已知 GID，微信仍用 `GetAll`；日志不再刷「请求参数错误」。QQ 牧场空白根因：旧客户端版本 `1.16.3.8_20261028` 登录只拿到场景 1，切场被服务端拒绝 `1045002`；升级 `1.17.0.4_20261117` 后日志出现「已解锁场景: 1,2」与「已进入牧场」，仍需在线复测确认。

**土地详情交互与磨砂背景（2026-11-17）**：土地详情弹层原先点击地块就直接弹出，作物信息只能看场景里的卡片。现在点地块先弹植物信息气泡（作物名、状态、成熟倒计时、季数、阶段进度、变异效果、催熟 / 铲除），气泡底部新增一张「土地 Lv.X ›」卡片，点它才打开土地详情（等级对比、加成表、升级条件与消耗）。

- `LandCard` 新增 `land` 事件，经 `FarmScene` 转发到 `FarmPanel` 的 `openLandDetail`，不再复用 `select`，避免点一次地块同时弹出气泡和土地详情。
- 遮罩由 `bg-black/50 backdrop-blur-sm` 改为白色半透明 `bg-white/20 backdrop-blur-md`；弹窗本身 `bg-white` 改 `bg-white/70 backdrop-blur-xl backdrop-saturate-150`，深色模式对应 `dark:bg-gray-900/70`，背后农场场景保持可见。

**牧场首页资源与图鉴密度（2026-11-17）**：牧场首页资源格由 8 项扩到 10 项并改成五列铺满。新增牧草（7001，图走 `/game-config/seed_images_named/seed_images/7001.png`）与便便（7002，图走 `/game-config/ranch-icons/poop.png`）两项；金券 / 松果此前的 `1007_official.png`、`1008_official.png` 根本不存在（404），改用 `seed_images_named/seed_images/1007.png` 与 `1008.png`，其中 1008 松果图是从 QQ 小程序缓存 `mcRes` 的 bundle manifest 反解 GUID 后按 `https://cdn-resource.nqf.qq.com/release/remote/mcRes/native/fd/fd10e7f8-2056-47c8-a892-96fd654d7cca.5e256.png` 取回并落到 `core/src/gameConfig/seed_images_named/seed_images/1008.png`。普通 / 巨大图鉴图标由 32x34 的 `ranch-icons/illustrated-normal.png` / `illustrated-giant.png` 换成农场侧同款清晰徽章 `resource-icons/illustrated-crop.png` / `illustrated-mutant.png`，首页快捷入口的「图鉴」卡同步换图。钻石原先在场景 2 背包缺项时显示「未知」，现在回落到农场统计的 `status.status.diamond`（`stats.js` 的权威余额），不再把缺失当 0 也不显示未知。布局上首页整体收紧（`.game-home` gap 14→10、用户卡 padding 与头像缩小、资源卡 min-height 96→84、金额 22→19px），右侧牧场插图 `.farm-scene` 由 46%/320px 缩到 30%/200px；移动端资源格改 2 列。牧场图鉴改为 `repeat(auto-fill, minmax(116px, 1fr))` 自适应网格（640px 起 126px、1024px 起 134px），卡片改成 40px 小图 + 文字横排、名称单行省略，信息少的卡片也铺满不留空白；顶部四个统计块由 `p-4` 改 `px-3 py-2` 并单独走 `.ranch-illustrated-stats` 网格。

**牧歌初启、冬季节令与补草阈值（2026-11-17）**：对照上游 `liyangpengs/qq-farm-bot` 的 `baa5e7dc` / `2c3a3dbe` / `17c3d950` / `6d7aebe7` 四个提交，补入本项目原先没有的部分。

- **牧歌初启**：新增 `core/src/proto/muge.proto`（`package gamepb.activitypb`，自带 `Muge*` 系列消息，与活动服务共用 `ActivityService/List|Operate`）、`core/src/activity-data/muge-20261117.json`（题目 10 / 人格结果 10 / 任务 24）与 `core/src/services/muge-activity.js`。服务只做协议定义支撑的读取与领取：`claimCelebration` / `claimFriends` / `claimTask` / `claimHandbook` / `saveAnswers` / `settle` / `claimShare` 七个操作，写操作串行，回包与请求 id / cmd / 子活动对不上一律报「未确认」而不是谎报成功；答案保存与清空必须分开提交。前端新建 `web/src/components/activity/MugeActivityPanel.vue`（兴牧庆典 / 牧友同行 / 成长手册 / 牧场人格四个分区、任务按解锁日分组、人格测试逐题保存后结算），挂在 `/activity` 的牧歌卡片上。
- **节令小札冬季节令**：`core/src/gameConfig/SolarTerms.json` 由 13 条补到 16 条，新增 403 立冬 / 404 小雪 / 405 大雪，带上游 `solar-calendar.json` 的 `description`、问题与提示文案；`activity.js` 的 `normalizeSolarTerm` 增加 `description` 输出，节令详情不再只有名字。
- **牧场补草阈值**：策略新增 `grassThresholdPercent`（默认 20，1..100）。`ranch-automation.js` 的补草段改为「填充率低于阈值才补、但一次补到 `min(容量, 单次上限)`」，只消耗库存牧草，`use_gold` 仍固定 false；设置页牧场模块新增「牧草余量低于（%）时补满 / 单次补草上限 / 牧草预留量」三个输入。
- **便便兑换优先级**：`80012`（有机化肥 4 小时）排在 `80011`（1 小时）之前，其它 7002 商品照旧参与，不加白名单，避免用户可兑换面变窄。
- **牧场活动时间窗**：`RanchActivity.vue` 重写为卡片列表，时间统一按「秒或毫秒」归一后再判断，显示进行中 / 未开始 / 已结束与区间，服务端未下发时间时显示「时间未公布」，不猜档期。
- **牧场首页钻石**：牧场页不再依赖实时连接是否有过推送，挂载、切换账号以及实时连接缺失时都会主动拉一次 `/api/status`；钻石仍回落到农场统计的 `status.status.diamond`。
- **牧场每日福利（已实现）**：抓包（`2026-11-18 00:38`）确认牧场福利不是 ranchbridge 协议，而是官方商城 `mallpb.MallService.GetMallListBySlotType{slot_type:6, is_manual_open:false, global_scene_id:2}` 回包里 `goods_id=2001`「每日福利」——免费、`limit_type=1 / limit_count=1`、奖励 `80021` 有机罐头 ×1，领取走 `Purchase{goods_id:2001, count:1}`。农场商城用的 `mallpb` 是私有 bytes 布局（`price`/`limit` 是 bytes、`goods_list` 是 `repeated bytes`），改字段号会打挂农场商城，因此新增 `RanchMall*` 独立消息承接官方字段：`RanchMallListRequest` / `RanchMallGoods` / `RanchMallShareInfo` / `RanchMallPurchaseRequest` / `RanchMallPurchaseResponse`，两套并存互不影响；`GetMallListBySlotTypeResponse.goods_list` 仍按 `repeated bytes` 取出再逐条用官方布局解码。新服务 `core/src/services/ranch-daily-benefit.js` 负责读取与领取，回包 `goods_id` 对不上或 `success !== true` 一律报 `RANCH_DAILY_BENEFIT_UNKNOWN`「回包未能确认，请刷新核对，勿重复提交」，已领取 / 未下发都在发请求前拦下。接入面：`ranch-settings` 新增 `autoDailyBenefit → dailyBenefit` 开关（`ranch_auto_daily_benefit`），`ranch.js` 的 `action('dailyBenefit')` 与 `getResource('dailyBenefit')`（60 秒缓存）走商城接口，`ranch-automation` 在可领时才发一次，`ranch-operation-log` 把奖励读 `reward_items` 并归到 `shop` 模块，`GET /api/ranch/daily-benefit` 供前端读取。牧场首页资源卡下方新增每日福利条（可领取 / 今日已领 / 未下发 + 奖励预览 + 领取按钮），设置页「日常与活动」新增「自动领取每日福利」。
**界面收敛与自动化补充（2026-11-18）**：

- **牧场首页钻石**：此前已加主动拉 `/api/status`，本轮把钻石金额改为直接读农场状态快照 `status.status.diamond`，场景 2 背包不下发钻石时不再显示「未知」，也不把缺失当 0。
- **我的订单**：服务端返回 `gamepb.orderpb.OrderService.GetOrderPanel code=1046001 订单栏还未开放` 时，`RanchPersonal.vue` 不再把裸错误红字铺满页面，改为友好说明并标明开放要求（以服务端开放为准）。
- **入口收敛**：移除牧场首页的每日福利条与牧歌活动页内的 5 个自动化开关（仅移除展示，后端自动领取 / 结算逻辑与开关键保持不变），统一在「日常与活动」与自动策略中呈现。
- **邮件奖励自动领取**：`runDailyRoutinesInternal` 原本无条件调用 `checkAndClaimEmails`，新增 `mail_claim` 自动化键（默认 `true` 保持现有行为），worker 改为 `automation.mail_claim !== false` 才执行；「日常与活动」农场日常任务区新增对应开关。
- **兑换集市优先项**：`ranch-settings` 的 `SWITCHES` 新增 `autoExchangeOrganicFirst → exchangeOrganicFirst`（配置键 `ranch_auto_exchange_organic_first`），`ranch-automation` 的便便兑换排序改为受该开关控制——开启时 `80012`（有机化肥 4 小时）优先于 `80011`（1 小时），关闭时保持集市原顺序；设置页「兑换集市」模块新增开关 UI，其余 7002 商品照旧参与。
- **验证**：`ranch-automation` 专项 59/59（含「关闭时保持集市顺序」回归），全量与 web 构建见本轮交付说明。

**牧场交互与稳定性修复（2026-11-18）**：

- **空间切换**：牧场「我的牧场」点切换农场偶发 `Failed to fetch dynamically imported module`，根因是构建后 chunk 哈希变化、浏览器缓存旧入口仍引用旧文件。路由层加 `onError` 捕获 chunk 加载失败，用 sessionStorage 5 秒节流自动刷新一次。
- **生涯与钻石**：牧场「查看角色生涯」按全局空间分流——牧场读 `/api/ranch/profile` 展示牧场等级/经验并明确说明暂无独立生涯统计，不再拿农场生涯冒充；钻石改为实时余额优先、`GET /api/status` 的 `diamondCached`（由农场登录后写入 `data/farm-diamond-cache.json`，与账号隔离）其次、都读不到显示「未知」，不再强制 0。
- **运行日志降噪与场景标识**：仓库已满（`code=1003001`）是自动化每 5 秒反复收获的已知状态，改为 5 分钟提示一次并统计跳过次数，同时暂停农场巡查 1 分钟后恢复；最佳种子选择降为 `logDebug`（默认 info 级别不进前端日志，debug 可恢复）。`normalizeRuntimeLog` 按 `module=farm/ranch` 补「农场/牧场」标识，日志面板补对应颜色。
- **牧场好友**：进好友家若从好友列表点入、该 GID 又被 `GetGameFriends` 剔除会误判「不是好友」，导致自动化失败且今日统计一直 0。改为可信已知好友名单放行（拉黑仍严格拒绝），好友详情按 GID 做 30 秒 TTL 缓存以缩短加载时间；后端 `record` 本就同时统计手动与自动动作，好友动作成功后今日统计即正常累加。
- **交互细节**：巡查项由固定「等待巡查」改为显示下次巡查时间或「巡查中」（读 `ranchNextChecks` 的 nextAt/running）；好友列表改 2×2 网格；兑换集市与好友页按钮适配主题磨砂玻璃；动物头像缺失回退默认图；兑换集市补「优先 4 小时有机化肥（80012），其次 1 小时（80011）」说明。
- **其他**：修复宠物自动喂食开关读 `undefined.enabled`、每日福利开关保存后被通用 `/api/automation` 陈旧快照覆盖回关闭（保存时剔除 `ranch_*` 键，交由 `/api/ranch/settings` 独占管理）。
- **验证**：core 全量 1050/1048/2（两项为既有失败：离线曲线需本机 python、奶茶工作互动键）；`vue-tsc -b` 与 `vite build` 均通过。未提交、未推送。

**牧场解锁误报修复**：QQ、微信现代登录可能记录场景列表仅含 1，旧逻辑在发送 `PlayerSceneLogin` 前即本地抛出 `SCENE_LOCKED`。现在不以登录快照缺项作为最终拒绝依据，使用已有正式切场协议；只有回包场景与目标一致后才补本地场景缓存并继续业务。服务端拒绝、回复场景不符仍阻止业务。离线回归覆盖列表缺项但切场成功、场景不符、服务端拒绝；不据此宣称真实账号在线验收通过。

> 下文为旧方案及历次修改的历史记录；旧配置名、只读目录和「未实现」说明不作为当前牧场能力清单。

**新玩法**：QQ 农场新增独立的「牧场 / 栏舍动物」玩法，有独立的动物配置、金币与仓库规则，不能套用农场逻辑。本次完成从协议到前端、定时器自动化的全链路接入。

**协议证据**：从 QQ 小程序缓存 `mcboot/game.js` 提取官方 protobuf 生成代码（字段名 + 字段号明文），用 TSDK 解密 HAR 全部 5078 帧，两者字段号逐项交叉验证一致。新增 `core/src/proto/animalpb.proto`（`evidence: official-generated-code`），附固定 hex 回归测试 7 条，重建字节与抓包 sha256 逐字节吻合。分析过程见 `docs/ranch-protocol-analysis.md`。

**落地范围**（按技能规定的单向顺序）：
1. proto → `core/src/services/ranch.js`（9 个 RPC：GetRanchDetail / PlaceAnimal / TriggerProduce / HarvestRanch / FeedAnimal / GetRanchOpTimes / StrokeAnimal / CleanAllRanch / AddFeed）
2. Worker IPC 9 个 case → `core/src/runtime/data-provider.js` → `core/src/controllers/admin-ranch-routes.js`（`/api/ranch/detail`、`/api/ranch/op-times`、`/api/ranch/:action`）
3. 前端 `web/src/stores/ranch.ts` + `web/src/views/Ranch.vue` + 菜单入口（牧场页：栏舍卡片网格、一键操作、投喂 / 入栏表单、使坏次数）
4. 定时器：3 个自动化开关（ranch_harvest / ranch_feed / ranch_add_feed）+ 检测间隔 ranchCheckIntervalMinutes，接入统一调度器；设置页新增牧场模块面板

**设计取舍**：只落地 9 个有成功抓包样本的 RPC。CollectProduce / HarvestAnimal / DonateAnimal / StealProduce / CleanRanch / PutHazard 官方文档有 RPC 名但无抓包样本，按「不猜协议」红线未实现，待补抓包。自动化判据用 `can_harvest`(field 7) 与 `can_feed`(field 18) 的 bool 值（实测抓包里均为 1）。

**验证**：新增 `core/test/animal-proto.test.js` 7 条全过；core 全量 681/684，3 条失败为 HEAD 既有（hire preferences / work-interact keys / offline curve），与本次无关；`pnpm -C web build` 成功产出 `Ranch-*.js` 分包；所有改动文件 `node -c` 通过。

**UI 返工（同版本内修正）**：牧场页最初直接渲染 protobuf 解码结果，int64 的 `Long` 对象显示成 `{low,high,unsigned}`、`bytes` 显示成 `{"0":8,"1":71}`，时间字段变成 `[object Object]`。本次把 `core/src/services/ranch.js` 的 `call()` 改用 `Reply.toObject(..., {longs:String, enums:String, bytes:String, defaults:true})`，int64 → 十进制字符串、bytes → base64；`admin-ranch-routes.js` 在 HTTP 边界补 `animal_name`（`getItemById` 映射，24 种动物）与 `grass_ok` 布尔，前端不再展示裸 ID / base64。牧场页按「晨光牧场」绿色渐变卡片重做：顶部统计条（栏舍/窝位/可收获/待喂食，全部来自真实数据）、自动开关行（3 个真实 store 键直读直写）、动物卡片网格（真实名称 + 状态 + 生长进度）、底部功能卡（牧草机 / 每日操作额度 / 幼崽入栏）+ 投喂表单。底部导航在农场旁新增「牧场」入口，并从「更多」中移除。所有按钮仍只对应有抓包样本的协议，重量奖励领取、补给商店购买、出售产物等无样本功能未实现，已在页脚说明中注明。

**界面细化与好友页精简**：

- **牧场图标**：`i-carbon-cattle` 在已安装的 `@iconify-json/carbon` 里并不存在（cattle / cow / farm 全无），所以底部导航的牧场位只画出一个绿点。按 `web/uno.config.ts` 既有的 shortcuts 惯例加 `'i-carbon-cattle': 'i-fas-paw'`，一处映射修好 5 个引用点（底部导航、侧边栏、设置页模块卡、牧场页标题与空态）。
- **窝位与动物头像**：窝位区改为居中（`mx-auto max-w-5xl` + `flex flex-wrap justify-center`，卡片固定 `w-[260px]`，1 只和 8 只都居中）；每只动物改显示内置头像，`admin-ranch-routes.js` 在 HTTP 边界加 `animal_image: getItemImageById(animal_id)`，走 `/game-config` 本地静态素材（24 种动物 24/24 齐全），加载失败回退图标。
- **图鉴农场 / 牧场切换**：`web/src/views/Illustrated.vue` 顶部新增「农场 / 牧场」分段开关，右侧的作物/超变/藏品/变异 tab 与筛选、一键购买在牧场侧隐藏。牧场侧数据来自新接口 `GET /api/illustrated/ranch`（`admin-illustrated-routes.js`），从 `core/src/gameConfig/ItemInfo.json` 里 `type=105` 的 24 条生成——名称、解锁等级、金券价格（`sells` 形如 `"1007:540"`）与头像，**不请求任何游戏 RPC**（牧场图鉴协议无抓包样本，按红线不猜），也不要求账号在线。新增 `web/src/components/illustrated/RanchBookCard.vue` 复用图鉴卡片视觉。
- **好友页精简**：去掉「用 open_id 换 GID」与「扫码补 open_id」两个按钮及其弹窗、接口调用链（`Friends.vue` / `FriendsSyncSettings.vue` / `POST /api/friends/sync-open-ids` / `POST /api/friends/harvest-open-ids` / 两个 Worker IPC 分支 / 登录后两块自动补全逻辑）。同时删除 `friend-api.js` 的 `probeGetAllVariants()` 及其 5 个专用编码助手——它每次登录都会尝试 15 种 `GetAll` 变体，全部返回 `code=1000020 请求参数错误`，把运行日志刷满。`decodeFriendsByWire`、`fetchQqFriendsByLegacyMethod`、`getAllFriends`、`syncFriendsFromOpenIds`、`harvestFriendOpenIds` 与对应的登录引导逻辑保留（`syncKnownFriendGidsFromRecentVisitorsOnce` / `bootstrapQqFriendGids` 不依赖 open_id）。
- **牧草不被自动出售**：`sellAllFruits()` 在遍历背包时显式跳过牧草（`7001`）。牧草能在农场种植，但属于牧场牧草机的口粮；本项目的果实判定走 `Plant.json` 的 `fruit`（id 从 40001 起），牧草并不在其中、`sells` 也是 `null`，所以本来就卖不掉——这里再加一道显式拦截，防止以后配置变动后把它清空。
- **牧草机已满不再报错**：`AddFeed` 返回 `code=1045136 牧草机已满` 属正常状态，`runRanchTick` 的加料段包了一层 try/catch 静默跳过，不再每分钟刷一条 `牧场巡查执行失败`。

**本轮验证**：所有改动文件 `node -c` 通过；`node --test test/*.test.js` 684 条 / 682 通过，2 条失败（offline curve extraction、work interact automation keys）经 `git show HEAD:core/src/models/store.js` 替换复测确认为 HEAD 既有；`friend-openids` / `friend-openid-harvest` / `animal-proto` 三组 14 条全过；`vue-tsc -b` 类型检查通过；`vite build` 成功产出 `Ranch-*.js` 与 `Illustrated-*.js` 分包。

**2026-11-17 牧场巡查与部署补充**：新增独立 `ranch_enabled` 总开关（默认关闭，旧操作选择保留），自动生产与清理；巡查支持固定间隔和到期优先策略、每轮动作上限、单次投喂与加牧草数量。统一调度仍先执行农场，牧场在每个 RPC 之间检查农场到期与五秒时间片；一个在途 RPC 不会被强行中断。收获或生产后安排一分钟后的状态复查；到期策略也覆盖运送结束及生产到期后的状态延迟。普通动作轮转，避免每轮动作上限为 1 时加草永久挤掉投喂；农场到期让路在本轮至少尝试一个操作后执行，避免慢状态查询导致牧场始终无法操作。关闭总开关后不再发起下一条牧场巡查请求。设置的读取、保存、账号默认方案和 Worker 广播均贯通。新 HAR 中的奖励与建筑协议另行记录证据，未核实字段不会直接用于自动领取或升级。部署支持可配置 `NODE_IMAGE` 和 NapCat 多镜像候选，详细拉取行为与限制见部署说明。

**完整策略对照补强**：参考 liyangpengs/qq-farm-bot 的牧场自动化分阶段与动态开关设计，每个操作前重新读取总开关及对应子开关；关闭某项操作后取消本轮剩余计划。异常携带已尝试动作数，Worker 仍推进轮转游标，避免持续失败的目标阻塞后面的动物。协议回复解码失败抛出 `RANCH_REPLY_DECODE_FAILED`，不再以空对象返回并记录完成。上游的自动补栏、购买牧草、出售、装桶、升级、好友互动和任务领奖尚未全部移植：已有成功 wire 样本但缺正式定义的部分，以及缺成功样本的部分，继续按协议证据边界处理。

**2026-11-17 全局空间切换**：参考上游空间导航，新增持久化农场 / 牧场切换，移除底部独立牧场项，个人入口随空间切换 `/personal` 与 `/ranch`；商城、图鉴、好友沿用页面地址并按全局空间显示对应内容，活动保持不变。首页牧场资源改用牧场详情统计与牧场物品库存，避免将农场金币、肥料和等级误标为牧场数据。牧场商城为本地动物配置目录（参考价，不可直接购买）；好友牧场通过已接入的 `GetRanchDetail(host_gid)` 只读查看，不调用农场购买或偷菜接口。账号 / 空间切换时清空旧数据并丢弃迟到响应。完整牧场购买、互动及游戏进度图鉴仍受协议证据范围限制。

### v2.16.11 · Windows 完整包内置后端依赖（2026-11-10）

**问题**：Windows 用户解压 `*-win-x64-full.zip` 后选 2 启动，NapCat 起来了但面板崩溃：
`Error: Cannot find module 'express'`。原因是完整包只预置了 `web/dist`，`core/node_modules` 仍要运行时安装，而 `start.bat → win-launcher.js` 的启动路径里**没有装依赖这一步**（`start.sh` 有）。

**修复**：
1. 发版流水线在打 `win-x64-full` 时执行 `npm install --omit=dev`，把 `core/node_modules` 直接压进包内（依赖全是纯 JS，无原生模块，跨平台无风险）。
2. 启动器新增 `ensureCoreDeps()`：启动面板前检查 `core/node_modules/express/package.json`，缺失就先 `pnpm -C core install --prod`、失败再回落 `npm install --omit=dev`，两条路都失败才报错退出。
3. NapCat 下载兜底：PowerShell 回退分支加 `[Net.ServicePointManager]::SecurityProtocol = Tls12`（5.1 默认不启用 TLS1.2，会报「未能创建 SSL/TLS 安全通道」）；本地 zip 解压失败时删除该文件，避免半截包反复触发同一个错误。

**测试**：`core/test/win-launcher.test.js` 新增 `coreDepsPresent` 用例，该文件 15 pass；全量 673 pass。

**CI**：61MB 的前端产物被两个 \ull\ 任务并发拉取时偶发失败，改为用 \gh run download\ 自己下载并重试 5 次。

### v2.16.10 · 示例数据脱敏（2026-11-10）

**问题**：`account-identity.js` 的注释与两个测试用例里，把某个真实 QQ 号与真实昵称当成了示例值，随代码一起进了公开仓库。用户数据目录 `core/data/` 本身一直在 `.gitignore` 里（`git ls-files core/data` 为空，`accounts.json` 从未被提交），但**示例值**这层漏了。

**处理**：注释与测试里的 QQ 号改成 `10001000`、昵称改成「测试账号」，行为与断言逻辑不变。

### v2.16.9 · QQ 已运行时长跳变（2026-11-10）

**现象**：QQ 账号刚登录时「已运行」是对的，过一会儿跳一下，之后就比真实时间长得多；微信账号正常。

**原因**：锚点（`loginSince`）缺失时用 `Date.now() - workerUptime` 反推起点。但锚点被清（手动启动、被踢、触发下线提醒）的那一刻，worker 可能还是上一个会话的进程，`uptime` 是旧时长，反推回去就把旧时长接上了 —— 显示上就是「先对、再跳、之后不准」。另外展示值取了 `max(workerUptime, now - since)`，同样会把旧时长顶上去。

**修复**：
- 锚点一律取「此刻」，不再用 worker uptime 反推。
- 展示值只用锚点计算，不再和 worker uptime 取 max（`sessionUptime` 仍保留给经验效率用）。
- 手动启动 QQ 账号（`data-provider.startAccount`）先清锚点，等价于「这次扫码/填码重新计时」。
- 触发下线提醒（离线满 1 分钟）时清锚点。
- 新增 `core/test/runtime-uptime.test.js` 4 项覆盖上述边界。

### v2.16.8 · 顶号死循环与排行榜归属（2026-11-09）

**现象**：两个微信账号反复「被踢下线（已在其他终端登录）→ 自动刷新 Code 成功 → 重启 → 又被踢」；排行榜日榜出现名字叫「神秘农场」的行，实际账号早已删除。

**原因**：
1. 被外部顶号后仍无条件走 `scheduleAutoRelogin`，重登成功又把对面顶回去，双方互相踢。
2. 定时刷新 Code 不看最近是否被顶过，到点就把号重新拉回战场。
3. 排行榜遍历 `data/stats/*.json`，已删除账号的统计文件还在，`name` 取不到就显示兜底名——就是那条幽灵行。

**修复**：
- 新增 `core/src/services/kick-guard.js`：30 分钟窗口内被外部顶号超过 3 次即判定「不要再自动重登」，`isRecentlyKicked()` 供定时刷新避让；网络类原因不计入。
- `worker-manager` 的 `account_kicked` 分支接入该判定，命中时写日志「已停止自动重登（继续重登只会互相顶）」。
- `auto-code-refresh` 的定时器在账号刚被顶过时跳过本轮并提示。
- 新增 `core/src/services/account-identity.js`：以 `qq:<uin>` / `wx:<openId|wxid>` 作为稳定身份，`addOrUpdateAccount` 时把旧 id 的统计迁移到新 id，删号重登不会丢数据。
- `GET /api/ranking` 跳过 `_identities.json` 等索引文件，且只统计现存账号；删除账号的数据留在磁盘封存。
- 前端兜底名由「神秘农场」改为「未命名农场」。


### v2.16.7 · 2026-11-08 · 掉线/被踢后「已运行」也清零

用户补充：自动掉线之后，再扫码登录应该重新开始计时。

- `worker-manager.js` 新增 `resetLoginSince(accountId)`，在三条「账号非正常停止」的路径上调用：
  1. `ws_reconnect_failed`（多次重连失败，已自动停号）；
  2. `account_kicked`（被踢下线）；
  3. `ws_400` 且是 QQ 号（Code 失效、必须重新扫码）。
- 微信号 `ws_400` 走自动刷新 Code 后能自愈，**不清零**，避免把累计时长误清。
- 配合 v2.16.6 的「换凭证即清零」，现在无论是手动停止、重新扫码还是掉线停号，「已运行」都会从下一次登录重新算起。

### v2.16.6 · 2026-11-08 · 重新扫码后「已运行」重新计时

用户反馈：刚扫码登录没多久，首页「已运行」显示 `6天 21:23:19`，另一个号显示 `17:02:23`。

- **机制回顾**：`loginSince` 是持久化在账号记录里的计时锚点，`applySessionUptime()` 用它把 worker 自己会归零的 uptime 还原成累计时长。当初这样设计是为了让「自动刷新 Code 重启 worker」不清零。
- **问题**：这个锚点只有**手动停止账号**时才清（`clearAccountLogin`）。重新扫码走的是「保存账号」，没清锚点，于是一个 6 天前首次登录过的账号，重扫后继续从 6 天前算起。
- **修复**：`admin-account-routes.js` 在保存账号时比较 `loginBuffer`，发现凭证变化就 `clearAccountLogin`，让「已运行」从这次扫码重新计时；自动刷新 Code 不经过该接口，因此不会把累计时长清零。

### v2.16.5 · 2026-11-08 · Windows 恢复「拿完 Code 退掉 QQ」，改为全部号就绪后统一释放

v2.16.3 为了止住「一个号掉线、其他号跟着掉」，把「拿完 Code 就登出 NapCat」整个去掉了。
但那条逻辑原本是给 **Windows** 用的：NapCat 握着 QQ 登录会**抢占本机 QQ**，用户电脑上的 QQ 被挤下线。Linux / macOS 没有这个现象。

- **Windows**：所有在跑的 QQ 号都连上游戏后（每个号上报 `qq_code_consumed`），主进程等 3 秒统一 `releaseIdleSession()` 一次。
  这样既把 QQ 还给本机，又不会在别的号还需要重连时提前失效凭证。
- **Linux / macOS**：不释放，重连仍可复用原 Code。
- **扫码进行中**（`napcat-login.hasActiveTasks()`）跳过本轮释放，不会踢掉正在扫的号。
- **代价**：Windows 上释放之后，如果某个号后续被重启，它需要重新扫码（QQ 号本来也没有可再生凭证）。

### v2.16.4 · 2026-11-08 · 邀请奖励改为「绑定后才发」，并挡住小号复用同一游戏号

原实现里被邀请人**注册就立刻到账**，只要有一台挂机账号，就能不停注册小号刷天数。
现在改成**双方都待定**，等这个新号真正绑上一台挂机账号（账号创建时写入标识）再一次性发放。

- **绑定标识**：QQ 号取 `uin`，微信端取 `openId/wxid`，组合成 `platform:标识` 存进 `data/invites.json` 的 `identities`。
  这类标识不会因为重新登录、换设备而改变，可以当作「这台游戏账号归谁」的凭据。
- **一账号一奖励**：同一标识只能给一个注册用户结算。若第 3 个小号又绑了别人已用过的 `qq1`，`markInviteeBound` 直接判 `identity_reused`，记录标记为拦截，双方都拿不到天数；注册本身不受影响。
- **仍然不强制绑定**：不填邀请码、不绑账号都能正常用面板，只是拿不到邀请奖励。
- **后台可查**：邀请奖励页签的拦截原因里会多出 `identity_reused`，能直接看到是哪个账号想复用。

### v2.16.3 · 2026-11-08 · 修复「一个 QQ 号掉线，其他号跟着掉」

用户反馈：三个 QQ 号同时掉线，日志里全出现同一个账号的退出记录，怀疑是一个号重启牵连了其他号。

- **元凶：NapCat 自动登出。** v2.14.12 加过「拿到 Code 后把 QQ 从 NapCat 里登出」，但 NapCat 是所有 QQ 号**共用**的同一个实例。登出会让小程序会话失效，之后任何一次 WS 重连都拿到 `400`；而 worker 重启（看门狗、异常、手动）必然触发重连——于是一个号重启 → NapCat 已登出 → 重连 400 → 该号停 → 下个号重启同样 400，形成连环掉线。
  - 现在**拿到 Code 后不再登出**；只有当一个 QQ 号都不在跑时（`stopWorker` 后 2 秒检查），才放掉 NapCat 里的 QQ 会话。
- **看门狗误杀。** `WATCHDOG_TIMEOUT_MS` 90 秒、且一次没回心跳就重启；worker 正在处理长任务时很容易踩线，而误杀一次就要用旧 Code 重连。现在放宽到 **180 秒**，并要求**连续两次**都没心跳才重启（`wrk.watchdogMisses`）。
- **QQ 号不再无限重试。** QQ 号没有可再生凭证，按阶梯重试只会反复撞 400、刷屏并拖累其他号。现在 `ws_400` 分支判断平台：QQ 号直接停止并提示「Code 已失效，请重新扫码」，微信号才走自动刷新。

### v2.16.2 · 2026-11-08 · 网关健康上报与停止语义

- **健康快照**：`core/src/runtime/gateway-client.js` 的 `getGatewayHealth()` 原来返回一个从不更新的空对象，在途请求恒为 0。现在按 `pending` 统计请求数与最老耗时，`isGatewayIdleForLowPriority()` 也改为看真实在途数——否则后台任务永远觉得自己最闲，会一起涌上来压垮连接。
- **断线可恢复**：网关进程挂掉时 socket 会 close，旧实现里 `reconnect()` 是空函数，worker 之后再也收不到 `login`。现在 `reconnect()` 会重建 socket 并带**原 Code** 重新握手；网关仍持有连接时走 `reused`，不会多消耗一个凭证。
- **停止语义**：`stopNetwork()` 会把挂起请求立即 reject（原来要等 30 秒超时）；网关进程收到 `stop` 后自行退出，避免残留僵尸网关占着管道。
- **错误回传**：网关的 `ws_error`（如 `400 Unexpected server response`）会记录并回传，`getWsErrorState()` 能拿到，上层据此提示「Code 失效，请重新扫码」而不是笼统的离线。
- **日志合并**：网关进程的 `log` 帧并入 worker 日志，排查时一条日志看得全。

### v2.16.1 · 2026-11-08 · 邀请奖励与心跳误判修复

- **邀请奖励**：新增 `core/src/services/invite-rewards.js`（与游戏内的分享码 `services/invite.js` 完全分开，互不影响）。
  - 每个账号惰性生成 8 位邀请码（去掉 0/O/1/I 易混字符）；被邀请人注册即得天数，邀请人奖励先记 `pending`，等对方绑定第一个挂机账号后结算。
  - 防刷闸门：禁止自邀、同一账号只算一次、邀请人需满 24 小时、单人每日次数、同 IP 每日次数、每日奖励天数封顶；被拒也会写审计记录。
  - 后台「邀请奖励」页签：启用开关、双方天数、各项限额、`requireBoundAccount` 开关、拦截原因归类与明细。
  - 注册页邀请码为**可选**，输入时实时校验并显示双方可得天数，不填不影响注册。
- **节令小札修复**：`core/src/services/activity-center-helpers.js` 从未导出 `readProtoFields` 等 6 个 proto 读取工具，活动插件取到 `undefined` 直接报错。现用惰性代理导出，避免与 `activity.js` 的循环依赖。
- **网关心跳误判**：`core/src/utils/network.js` 原来只看「上次心跳回复距今多久」，空闲期游戏 60~90 秒才回一次就被判死 → 主动断线重连 → 二维码/Code 一次性凭证作废。
  - 现在任意下行帧都刷新 `lastInboundAt`，静默窗口 30 秒 → 90 秒，连续 4 次心跳探针失败才重连（可用 `FARM_HEARTBEAT_TIMEOUT_MS`、`FARM_HEARTBEAT_MAX_MISS` 覆盖）。
- **QQ 号不再自动刷新 Code**：QQ 号没有 wxid/登录缓冲，重登路径对 QQ 号直接跳过并提示重新扫码，不再刷两条「缺少 wxid」错误。

### v2.16.0（2026-11-08）公告时间显示修复

- 系统公告的「最近更新」不再显示成 58822 年：后端存的是毫秒，前端却按秒乘了 1000，多乘了整整一千倍
- 时间戳显示统一走 `parseEpoch()`：秒、毫秒两种历史数据都能正确认出，以后再有新旧格式混用也不会跳出鬼日期
- 补了 4 条前端单测盯住这个换算（毫秒、秒、空值、格式化输出）


### v2.15.6（2026-11-08）网关模式修复

- 网关模式下业务请求不再抢跑：worker 会先等网关把游戏登录做完再发请求，网关进程自己也会等连接就绪再转发，避免启动时满屏「连接未打开: GetGameFriends」
- 网关模式重新把登录、断线事件交回业务层（复用直连的事件总线），登录成功才会真正启动自动化任务
- 网关模式掉线超过 60 秒仍未恢复时自动上报停号并按秒级阶梯重新取码，不再出现「已经掉线但界面还显示运行中」

### v2.15.5 · 2026-11-08 · NapCat 下载源扩充

- Windows 一键装 NapCat Shell 的下载源新增 gh-proxy.org 家族（含 v4 / v6 / cdn / axisnow 节点）与 gh.dpik.top，下载慢的地区更容易连上
- 新增 `FARM_NAPCAT_SHELL_URLS`：一次填多个自定义源（逗号、分号、空格都可分隔），自动去重后按顺序回退
- 每个候选源下载后仍校验 zip 头与体积，拦截页不会被当成安装包

### v2.15.4 · 2026-11-08 · Worker 报错带栈

- Worker 报错现在带上调用栈（日志里多一行「报错栈」），「Maximum call stack size exceeded」这类错误不再无从定位
- 顺带确认网关模式的包装层已改为调用覆盖前的实现，worker 启动不再爆栈

### v2.15.3 · 2026-11-08 · 修复网关模式爆栈

- 修复开启网关模式后 worker 启动即报「Maximum call stack size exceeded」：包装层调到了自己，改成先冻结直连实现再覆盖
- 顺带修掉 gateway 模式下轮询账号状态时的同类隐患，不再出现「Worker 超过 90 秒无响应」的连锁重启
- 新增 `gateway-wiring` 回归测试，锁住「包装必须调用覆盖前的实现」这条约束

### v2.15.2 · 2026-11-08 · 断线自愈

- 断线重连次数 5 → 8、单次间隔封顶 30 秒，2 分钟以内的网络抖动可以靠同一份 code 自己扛回来
- 掉线重登改为阶梯：10 秒 → 30 秒 → 90 秒 → 5 分钟，不再干等默认 60 分钟
- 重登成功即清零阶梯；日志写明第几次重试与倒计时，便于判断是抖动还是真掉线

### v2.15.1 · 2026-11-08 · 连接网关开关

- 管理后台「全局设置」新增「连接网关」开关：开启后自动写入配置，重启面板生效，无需改环境变量
- 界面直接显示当前实际生效的模式，并提示环境变量 `FARM_NETWORK_MODE` 会覆盖这里的设置
- 保存后立刻提示「重启面板后生效」；非法取值一律回落直连，不会把账号卡在错误模式里

### v2.15.0 · 2026-11-08 · 连接网关与资源工具

- 新增「连接网关」模式（`FARM_NETWORK_MODE=gateway`）：连接与业务拆成两个进程，改代码重启 worker 不再掉线、不用重新扫码
- 网络假死分两级：连续 2 次请求无回音先让路（停业务只留心跳），累计 7 次才判死重连，退避 30s→180s 封顶
- 新增 `tools/asset-fetcher/`：按 bundle 清单从官方 CDN 直接取图，附 `audit-image-refs.py` 与 `audit-item-images.js` 两个审计脚本（`--check` 可进 CI）

### v2.14.12 · 2026-11-07

- 新增「装扮」页（更多 → 装扮）：小屋、木牌、栅栏、围栏、盆栽、狗屋、仓库、街道、头像框、铭牌共 119 件，缩略图直接读本地缓存
- 已解锁状态改为读游戏 SkinService（已拥有 / 当前穿戴），不再只看背包，修掉「解锁了仍显示未拥有」
- 头像框与铭牌替换改用 avatarframepb 的 Equip（只带 frame_id），修掉 1039004「头像框未拥有」与 1036002「皮肤当前不可用」
- 好友新增「用 open_id 换 GID」：贴入 open_id 列表即可补全 GID，NapCat 登录后也会自动用攒到的 open_id 补齐
- NapCat 取码后自动退出 QQ 登录，把号还给本机 QQ，不再顶掉常用登录
- 同步官方 1.16.3.8 数据与双端 TSDK wasm（客户端版本 1.16.3.8_20261028）


### 2026-11-07 · v2.14.11 · 自动任务锁与奶茶雇佣修复

- 自动任务锁在释放后仍残留在原异步上下文的持有记录里，导致任务内注册的定时器被误判成“重入”，绕过排队直接执行。
- 现在锁记录带有效标记，释放即失效；释放之后触发的定时器会重新排队，不再和下一个任务并发操作同一账号。
- 修复奶茶店没有任何员工时，雇佣接口读取员工位列表抛 `Cannot read properties of undefined` 的问题。
- 内置插件 milk-tea 升级到 1.3.1，同步上述修复。
- 补充两项回归测试：锁释放后定时器必须排队、店铺无员工时仍能正常发起雇佣。

### 2026-11-04 · v2.14.10 · 购买数量同时受限购与余额

- 同步上游 `f21322d0`。该提交修的是「商城购买数量只看限购、不看余额」；本项目
  `getShopMaxQuantity()` 与购买弹窗本来就把余额算进上限，不存在这个缺陷，所以这次是**对齐写法**
  而不是补洞：把两处各算一遍的逻辑抽成公共函数，顺手修掉真正存在的两个小问题。
- 新增 `web/src/utils/purchase-count.ts`：`affordableCount()` 按每种货币的 `floor(余额/单价)`
  取最紧的一种，`purchaseMaxCount()` 再与限购剩余、硬上限取最小值。余额未知或单价异常的
  费用**不参与约束**——当成 0 会误报「买不起」，这类情况交给服务端校验兜底。
- 商城限购现在两种写法都认：普通商店是 `limitCount`/`boughtNum`，商城礼包是 `limit.remaining`。
  原来只认前一种，商城礼包的上限会退化成硬上限。
- 购买弹窗的硬上限从 99 放宽到 9999：99 件对「永久限购」类商品太小，选不到上限还要手输。
- 新增 `web/tests/purchase-count.test.mjs`（Node 自带 runner + typescript 转译），覆盖余额不足、
  余额未知、单价为 0、免费商品、售罄等边界，共 3 组用例。

### 2026-11-03 · v2.14.9 · 土地详情与蓝晶土地

- 新增土地详情弹层：点农场里的土地卡片，可看到当前等级与下一级的加成对比
  （产量 / 成长提速 / 经验 / 变异概率 / 共鸣），以及升级需要的角色等级、材料数量和缺口。
- 修正 `plantpb.proto`：`LandUnlockCondition` 与 `LandUpgradeCondition` 之前的字段号是错的，
  服务端下发的前置土地、等级门槛、材料都被解成了别的字段，所以条件一直「看不懂」。
- 新增 `core/src/services/farm-land-upgrade.js`，服务端条件缺失时用
  `LandLevel.json` / `LandLevelNeed.json` 兜底，并明确标注「部分条件暂未获取」而不是瞎猜。
- 补齐 1~6 级土地配置与 `web/public/land-assets/*.png`，蓝晶土地（第 6 级）的加成可在详情里查看。
- 「当前等级及以上地块数量」这类门槛要整张地图才能算，所以分析器在收集完所有地块后再统一计算。

### 2026-11-03 · v2.14.8 · QQ 扫码登录鉴权自愈

- 现象：扫码确认后页面停在「请使用 QQ 扫码登录」，底下红字 `Unauthorized`，拿不到农场 Code。
- 根因：NapCat 在 `SetQuickLoginQQ` / 注销 / `RestartNapCat` 之后会作废旧 Credential，而它以
  HTTP 200 + `{code:-1,message:"Unauthorized"}` 的形式返回；旧代码只清缓存不重试，直接把英文报错抛给前端。
- 修复：`webUi()` 遇到鉴权失败先重新登录再重试同一请求；`resetNapcat()` 重启后主动清空 Credential。
- 另外：扫码插件 Token 改为优先读插件自己的 `config.json`（`NAPCAT_PLUGIN_TOKEN_FILE`），
  用户用 NapCat 插件市场重装插件后 Token 会变，此前会一直 401。
- 错误文案改成可操作的中文提示，不再出现裸 `Unauthorized`。
- 新增回归测试 `core/test/napcat-login-retry.test.js`：模拟首次 Unauthorized，断言会重新登录并重试。

### 2026-11-03 · v2.14.7 · QQ 扫码页签改为按需显示

- 页签显示条件从「NapCat 就绪」改成「启动器选了扫码版」，选 1/3（普通面板）时不再出现。
- `GET /api/napcat-login/capability` 返回 `launchEnabled`、`enabled`、`hasToken`、`tokenPath`、`reasons`。
- 面板未就绪时按 `reasons` 逐条显示，例如「没有读到 NapCat Token（路径）」。
- 启动器在选 1/2 启动前用 `warnIfPanelRunning()` 检查 3007 端口，被占用时提示旧面板仍在运行。

### 2026-11-03 · v2.14.6 · 修复 Windows 下「QQ 扫码」页签缺失

- 根因：`.env` 里已经写了 `NAPCAT_LOGIN_ENABLED=true` 等开关，但 core 进程自己不读 `.env`（只有 Linux 的 `start.sh` 会 export），启动器也只写文件没注入 → 面板读到的开关为空，页签被隐藏。
- 启动器新增 `panelEnv()`，把 `.env` 的键值并入面板子进程环境（Node 模式与 QQ 扫码模式都注入）。
- 账号弹窗的「QQ 扫码」页签改为常驻；未检测到 NapCat 时页内给出指引（用 `start.bat` 选 2）并提供「重新检测」按钮。
- 实测：注入 `NAPCAT_LOGIN_ENABLED/NAPCAT_TOKEN_FILE/NAPCAT_OPENAUTH_URL/NAPCAT_WEBUI_URL` 后 `isConfigured()` 返回 true。

### 2026-11-03 · v2.14.5 · Windows 启动器支持找回管理员密码

- 菜单新增 `5) 重置管理员密码`，与 Linux 的 `./start.sh reset-admin` 等价。
- `start.bat reset-admin` / `--reset-admin` 可直接在命令行重置，无需进菜单。
- 默认随机生成 16 位密码（大小写+数字+符号各至少一个，去掉 `0O1lI`），写回 `.env` 的 `FARM_ADMIN_PASSWORD`。
- 自定义密码会先做策略校验（≥6 位、至少两类字符），不合规直接给出提示。
- 重置写库后提示「面板正在运行请先关闭再启动」，避免内存状态覆盖。

### 2026-11-03 · v2.14.4 · 藏品激活、升星与珍藏室陈列

- 跟上游 `4e0c5609` 补齐藏品写操作：`UpgradeCollection`、`ClaimCollectionReward`、`SwitchSceneDisplay` 三个协议调用。
- 藏品详情支持激活与升星，操作前重读状态、核对星级/材料/余额，回包逐项核对后才更新界面。
- 藏品积分奖励支持单档领取与一键领取，一次请求可领多档。
- 蓝晶藏品可陈列到珍藏室或取消陈列；陈列位只认 `slot_type = 1`。
- 背包使用藏品礼包后提示「获得：X ×N」，不再是笼统的「已使用」。
- 结果无法确认时返回 `COLLECTION_RESULT_UNKNOWN`，提示刷新核对，不自动重发。

### 2026-11-03 · v2.14.3 · Windows 扫码版改用 NapCat 自带的 QQNT 运行时

- 之前选 `2` 走 `NapCatWinBootMain.exe`，需要本机装 QQ 9.9.x，且版本不匹配时直接 `code=1` 退出。
- 现在改为运行解压目录里的 `node.exe index.js`：`NapCat.Shell.Windows.Node.zip` 自带 QQNT 运行时
  （`wrapper.node` + `win64/`，当前 `9.9.31-49738`），**不需要安装 QQ，也不影响你本机的 QQ**。
- 顺带修复启动面板失败：`where pnpm` 返回的是无扩展名 shim，`spawn('pnpm')` 报 `ENOENT`；
  现在补 `.cmd` 并用 `cmd /c` 启动。
- 启动完成会打印 NapCat WebUI 的 Token，并给出二维码图片路径
  （`data\napcat\napcat\cache\qrcode.png`），扫码流程写进提示。
- 启动器会写 `napcat\config\webui.json`（端口 6099 + Token），面板与插件共用同一个 Token。

### 2026-11-02 · v2.14.2 · Windows 选 2 全自动安装 NapCat Shell

- 选 `2` 后不再要求用户手动下载 `NapCat.Shell.Windows.Node.zip`：
  `core/scripts/win-launcher.js` 自动下载（`v4.18.42` 直链）→ 校验 zip → 解压到 `data\napcat\`。
- 下载源按顺序回退：`FARM_NAPCAT_SHELL_URL` 自定义 → GitHub 官方直链 → `ghproxy.net` → `mirror.ghproxy.com`。
- 增加 zip 真实性校验（`PK` 头 + ≥5MB），避免把截获/拦截的 HTML 当压缩包解压。
- 解压优先 `tar`（Windows 10 自带），失败回退 PowerShell `Expand-Archive`。
- 启动前检查依赖并只告警不阻断：Node.js < 20、未检测到 QQ NT（`C:\Program Files\Tencent\QQNT`）。
- 全部源都失败时，提示三种手动兜底（放 zip / 设镜像 / 自己解压），不影响选 1 的面板模式。

### 2026-11-02 · v2.14.1 · Windows 一键启动改用本机 NapCat Shell（不依赖 Docker）

- `start.bat` 改为菜单式启动器：`1` 只跑面板、`2` 起 QQ 扫码版、`3` 状态、`4` 停止。
- QQ 扫码版不再用 Docker：直接启动本机 NapCat Shell（`NapCat.Shell.Windows.Node.zip`），
  由 `core/scripts/win-launcher.js` 自动完成插件安装与接线：
  - 复制 `napcat/plugins/qq-miniapp-openauth` 到 NapCat 的 `plugins/`；
  - 在 `napcat.mjs` 的插件白名单里登记（否则 NapCat 不会加载）；
  - 生成 `data\napcat\auth\token`，同时写入插件 `config.json` 与 `.env` 的 `NAPCAT_TOKEN_FILE`；
  - 写入 `NAPCAT_WEBUI_URL` / `NAPCAT_OPENAUTH_URL` 指向 `127.0.0.1:6099`；
  - 先启动 NapCat（`NapCatWinBootMain.exe`），等 6099 就绪再启动面板。
- 需要的前置条件：QQ NT 9.9.x、Node.js 20+、`data\napcat\napcat\napcat.mjs` 存在
  （把 zip 放进 `data\napcat\` 也可由启动器自动解压）。
- Linux / macOS 的 Docker 方案不变，`./start.sh 2` 行为未改动。

### 2026-11-02 · v2.13.4 · 商城限购周期与协议补齐

- 新增：道具商城卡片显示限购周期与剩余次数，形如「每日限购 1/2 · 剩余 2」；
  周期来自官方 `PurchaseLimit.limit_type`（1=每日、2=每周、3=每月、4=永久），
  后端由 `core/src/services/mall.js` 的 `mallLimitPeriodLabel()` 统一映射。
- 协议：`core/src/proto/mallpb.proto` 补上 `PurchaseLimit` 定义；
  `shoppb.proto` 补 `is_display_countdown`/`end_time`/`discount_price`/折扣起止时间/
  `show_conds`/`owned`；`collectionpb.proto` 补藏品升星与领取积分奖励的消息定义。
- 说明：这些字段之前被 protobuf 视为未知字段丢弃，补齐后不影响既有逻辑，
  但为后续展示折扣倒计时、已拥有标记留出数据。

### 2026-11-02 · v2.13.3 · 页签文字居中

- 修复：图鉴页的「作物图鉴 / 超变图鉴 / 蓝晶藏品 / 变异宝典」与「全部 / 已解锁 / 未解锁」
  两组分段按钮只有内边距没有对齐，文字靠上、看起来"偏离"。现在按钮本身是
  `inline-flex items-center justify-center` 且高度撑满容器，文字水平垂直都居中。
- 修复：移动端页签行原来 `overflow-hidden` 会把最后一个页签裁掉，改为 `overflow-x-auto`
  可横向滑动，并在窄屏收窄最小宽度与左右内边距。
- 同步：商城的同类分段按钮（`ShopTabToolbar`）也改成同样的居中方式，避免同一问题。

### 2026-11-02 · v2.13.2 · 变异图标与自动喂食入口

- 修复：变异宝典的图标地址原来拼的是配置 `id`（`mutant/1.png`），实际文件按 `icon` 命名
  （`golden.png`、`tata.png`…），所以整页图标 404。现在优先用 `icon`，兼容
  `gui/texture/mutant/icon/naicha/spriteFrame.png` 这类整条路径，再回退到 `id`，
  并在宿主与插件素材目录里确认文件存在。
- 新增：设置 →「日常与活动」→「日常任务」里加入「自动喂食」开关与保持天数输入，
  与宠物页共用同一份账号配置（`/api/dog/auto-feed`），任一处修改另一处会同步。

### 2026-11-01 · v2.13.1 · 启动修复与插件同步

- 修复：`core/src/config/gameConfig.js` 的阶段图目录扫描误用了 `loadConfigs()` 的局部变量
  `basePath`，导致启动时抛 `basePath is not defined`、配置加载中断。改为从
  `plantPhaseManifestPath` 推导目录。
- 同步：素材插件 `material-plugin` 1.2.3 → **1.3.0**、节令小札 `solar-terms` 1.1.0 → **1.1.4**
  （与上游 `e15426d4` 对齐；两边仅清单版本变化，素材与后端一致）。
- 阶段图：目录扫描生效后覆盖从 248 种提升到 **314** 种，仍缺 2 种官方未提供。

### 2026-11-01 · v2.13.0 · 官方 1.16 数据与蓝晶土地

- **数据同步官方 1.16.1.6_20261028**：`Plant.json` 285 → 318 条、`ItemInfo.json` 879 → 1074 条、`RoleLevel.json` 200 → 240 级、`MutantEffect.json` 14 → 18 种；合并后作物 318 种、可种植种子 231 种、物品 1074 项。
- **TSDK 升级为双端构建**：QQ `v3.9.0.1793452320`、微信 `v3.9.0.1793451777`，初始化改为「预解密元数据段 → `decrypt_all_data()` → `x()`」，与官方新版 mergewasm 对齐。
- **蓝晶土地（6 级）**：`getLandTypeByLevel(6)` → `blue`，可施肥类型、土地统计、前端贴图（`land_dry6` / `land_valid6` / `land_valid6_2x2`）全部打通，土地等级上限由 5 提到 6。
- **修复 200 级以上普通种子的等级判断**：此前把所有 `requiredLevel >= 200` 的种子都当活动种子豁免；现在只有活动种子（EventPlants 登记）豁免，普通种子按真实等级（最高 240）判断。
- **图鉴按等级升序排列**：一眼看出已解锁与还差多少级，不再按接口顺序。
- **素材插件升级 1.2.3**：补齐 22 种作物的阶段动画贴图（阶段图覆盖率 318/318）与 3 张特效图。
- **测试基线**：`node --test test/*.test.js` 573 项全绿；抓包回归用例改为固定会话版本号，不再因默认版本升级而失效。

### 2026-11-01 · v2.12.0 · 独立图鉴与藏品宝典

- 图鉴页由两个分类扩展为四个：**作物图鉴 / 超变图鉴 / 蓝晶藏品 / 变异宝典**，页面仍在侧栏独立的「图鉴」入口。
- 新增 `core/src/services/collections.js`：读取 `gamepb.collectionpb.CollectionService.GetCollections`，归一化系列、藏品、星级、积分里程碑、加成与陈列展台；只读，不做写操作。
- 新增 `core/src/proto/collectionpb.proto` 与 `gameConfig/collections/*`（系列/藏品/星级/积分/条件/展台/概率）配置。
- 变异宝典读取本地官方配置（`MutantEffect` + `MutantPublicity`），展示常规变异、装扮变异与藏品系列变异及概率、保底次数，**不需要账号在线**。
- 新增接口：`GET /api/collections`（当前账号藏品快照）、`GET /api/illustrated/mutations`（变异宝典，本地配置）。
- 同步官方资源：新增藏品图标 124 张（`seed_images_named/seed_images/`）、变异图标 1 张，`ItemInfo.json` 追加 40 条藏品/展台物品定义（839 → 879，既有行语义不变）。
- `gameConfig.indexSeedImageDir()` 支持新的 `seed_images/` 子目录布局（文件名即物品 ID）。

### 2026-11-01 · v2.11.11 · 已运行时长按首次登录累计

- **现象**：日志里「自动刷新 Code 成功，已重启账号」之后，首页「已运行」又从 `00:00:00` 开始；访问凭证倒计时是单独的，本来就该按新凭证重新计时。
- **原因**：worker 进程内的运行计时（`accountRunStartedAt`）随进程重启归零，重启后上报的 `uptime` 自然从 0 开始，面板直接拿它显示。
- **改法**：账号记录新增 `loginSince`（首次登录成功时间戳），只在第一次登录时写入；主进程收到状态时用 `now - loginSince` 还原累计时长。刷新 Code 走的是 `restartWorker`，不经过 `stopAccount`，因此不会清空；只有用户手动「停止」账号才调用 `clearAccountLogin` 重新计时。
- **副带**：状态里新增 `sessionUptime`（本次进程运行时长），「EXP 效率」「升级预估」改用它会话时长，避免用累计时长算出偏低的速率。
- **验证**：新增 `account-login-since.test.js` 覆盖「只写一次 / 更新账号不丢 / 手动停止后清空」，全量单测 565 项通过。

### 2026-11-01 · v2.11.10 · 邮件服务可用性判断与通知模板

- **修复**：管理后台已经配好并按「测试邮件」成功，但用户「通知设置」里仍显示「管理员还没有配置邮件服务」，开关不可点。
- **根因**：可用性原来只来自 `GET /api/settings`，而该接口以「选中的账号」为前提；通知设置页在没选账号时不会请求它，前端就停留在默认的 `available: false`。
- **改法**：新增 `GET /api/settings/mailer`（与账号无关，仅返回 `{available, senderName}`），前端 `useSettingStore.fetchGlobalMailer()` 在进入设置页时无条件调用一次。
- **新增模板**：管理后台「邮件通知」加入四个常用模板（维护更新 / 续费提醒 / 功能更新 / 服务恢复），点击后一键填入主题与正文，正文里已写明「维护后需要重新登录账号」等操作步骤。
- **验证**：`pnpm -C web build`、`pnpm -C web lint` 通过，全量单测 563 项通过。

### 2026-11-01 · v2.11.9 · 修复全局邮件设置保存报错

- **修复**：管理后台「全局设置 → 全局邮件服务」在保存、读取、测试时都会报 `next is not a function`，界面看起来「点了没反应」。
- **根因**：`registerAdminMailerRoutes` 把 express 中间件 `requireAdminRole(req, res, next)` 当普通函数调用（只传了 `req`、`res`），中间件内部 `next()` 抛错，被统一 catch 成 500。
- **改法**：邮件相关五个路由改成标准中间件挂载 `app.get(path, requireAdminRole, handler)`，不再手动调用；未注入中间件时退化为放行。
- **验证**：新增回归测试校验「每条邮件路由都挂载了中间件」以及「超级管理员放行 / 普通用户 403」；用真实 express + 真实 `requireAdminRole` 跑通 `GET /api/admin/mailer`(200)、`GET /api/admin/mail-recipients`(200)、普通用户 403；全量单测 563 项通过。

### 2026-11-01 · v2.11.8 · 全局邮件服务与批量通知

- 新增管理员全局邮件服务（`store.globalMailer`）：SMTP 服务器/端口/账号/授权码/发件人/默认主题与正文，配好即可复用；授权码只落服务端，接口只回「已设置」。
- 后台接口：`GET/POST /api/admin/mailer`、`POST /api/admin/mailer/test`、`GET /api/admin/mail-recipients`、`POST /api/admin/mail/send`；一次最多 300 个收件人，逐封发送（间隔 300ms）。
- 用户侧：通知设置的 SMTP 渠道新增「使用管理员配置的邮件服务」（`offlineReminder.useGlobalMailer`），开启后只填收件邮箱，掉线提醒走管理员 SMTP。
- 后台「全局设置」新增「全局邮件服务」卡片（含测试邮件）；新增「邮件通知」页：搜索用户、仅看有邮箱、全选当前列表、包含已过期用户（默认关闭），发送后列出成功/失败/跳过明细。
- 收件地址优先取用户通知设置里的收件邮箱，缺省回退账号资料里的邮箱；没有邮箱的用户直接跳过并在结果中标注。

### 2026-11-01 · v2.11.7 · 商城分享礼包与界面细节

- 奶茶活动的分享动作支持 `force`：当日快乐值已领时，仍会真正向服务器发一次分享请求，而不是直接跳过。
- `mall.js` 购买遇到 `code=103012` 时会补一次真实分享再重试；仍被拦时抛出可读错误，后台接口返回 `400 + errorType=share_required`，前端按提示展示而不是 500。
- 奶茶插件版本 1.2.0 → 1.3.0，服务端启动时自动升级已安装副本。
- 数据分析页：顶部页签与「全部作物」面板补上白色毛玻璃卡片背景。
- 宠物页资本模式：开关行与守护宠物选择区改为白底卡片，选中状态用主题色浅底。

### 2026-11-01 · v2.11.6 · 手机端排版修复

- 首页「EXP 效率」在窄屏下被压成一列竖排文字：改为不参与压缩（`flex: 0 0 auto` + `nowrap`），窄屏时整行独占。
- 升级预估拆成「约 N 小时后升级」与「还差 N 经验」两段，窄屏下第二段自动换行，不再把数字挤出屏幕。
- 设置页右侧的版本/运行时长徽标改为可换行的第二行：手机端页签占满整行，徽标落到下方独立一行，内部版本号与运行时长上下两行显示，不再遮挡页签。
- 仅前端样式与文案结构调整，后端与协议无改动；构建与 lint 通过。

### 2026-11-01 · v2.11.5 · 商城分享礼包自动领取

- 商城「奶茶分享礼包」等分享专属商品在购买时若返回 `code=103012 你还没有完成分享！`，先自动调用奶茶活动的分享指令补做一次，再重试购买，前端不再弹 500 错误。
- 奶茶活动新增 `share` 动作（官方面板 cmd 70，活动 id `2026110104`），并在 manifest、设置页与自动化注册表新增「自动完成分享」开关（默认开启，窗口内每天一次）。
- 修复设置页账号管理滚动后顶部卡片被直角裁切的问题：内容滚动区改为圆角裁切（`.main-scroll-area`），与底部导航的圆角风格一致。
- 后端保持 CommonJS 与现有协议不变；新增 2 项测试（分享指令下发、分享后重试购买），全量 553 项通过。

### 2026-11-01 · v2.11.4 · 宠物自动喂食与交互优化

- 新增「宠物自动喂食」：可设置保持天数（默认 10 天），低于阈值自动补狗粮。
- 补粮优先级：有 1 天狗粮就一直用 1 天狗粮补到保持天数；没有 1 天狗粮时，剩 7 天用 3 天狗粮、剩 5 天用 5 天狗粮。
- 后台每 15 分钟检查一次；登录启动序列与资本模式派出前也会检查，日志里能看到补充记录。
- 宠物页换新皮肤：页头与页签改为卡片 + 胶囊风格；喂食卡片改为纵向布局，窄屏不再挤成一团。
- 资本模式：守护宠物从下拉框改为头像列表直接选；派出前确认守护时长，不足时按自动喂食配置先补粮，并记录跳过原因。
- 新增 `core/src/services/pet-auto-feed.js`、`core/test/pet-auto-feed.test.js`（7 项），测试总数 551。

### 2026-11-01 · v2.11.3 · 日志状态文件独立目录

- `core/src/services/logger.js` 的两个 `DailyRotateFile` 不再把 `auditFile` 写在日志目录，改为 `<数据目录>/logstate/combined-audit.json` 与 `error-audit.json`；`data/logs/` 里不再出现 `.combined-log-audit.json` / `.error-log-audit.json` 这两个隐藏文件。
- 新增 `migrateLegacyAuditFile()`：启动时若发现老位置的隐藏状态文件、且新位置还没有，就把它迁移过去（同盘 rename，跨盘退化为 copy + unlink），保证轮转不因为换路径而断档。
- `.gitignore` 增补 `core/data/logstate/`、`/data/logstate/`（`core/data/` 本来就整体忽略，这里显式列出方便排查）。
- 注意：状态文件只在 `data/` 下，属于本部署的运行态数据；换部署目录时不会跟着走，旧部署目录里的那份可以随旧部署一起删掉。

### 2026-11-01 · v2.11.2 · 修复运行时长不显示

- 根因：`web/src/components/settings/ServerStatusBadge.vue` 调用的是 `api.get('/health')`，而 axios 的 `baseURL` 是 `/`，请求实际打到 `/health`，被 SPA 回退返回 `index.html`（200 + HTML），拿到的是字符串而非 JSON，`startedAt` 恒为 0，于是只显示「运行中」。
- 修复：改为 `api.get('/api/health')`，并对返回值加类型保护（非对象直接忽略）；取不到启动时间时只渲染「运行中」，不再出现「运行 运行中」。
- 版本号仍来自后端 `/api/health` 的 `version`（取不到回退构建时的 `APP_VERSION`），所以升到 v2.11.2 后徽标会显示正在运行的 core 版本。

### 2026-11-01 · v2.11.1 · 版本徽标与凭证重新计时

- 设置页页签栏右端新增 `web/src/components/settings/ServerStatusBadge.vue`：显示 `vX.Y.Z` 与「运行 0h 3m 44s」，数据来自 `/api/health`；本地每秒自增、每分钟校准一次，服务重启后会自动对上新的启动时间。
- `/api/health` 返回值扩展：新增 `version`（读 `core/package.json`）与 `startedAt`（`Date.now() - process.uptime()`），原有 `uptime` / `timestamp` 保持不变，老前端不受影响。
- 修复微信账号「凭证倒计时永远为负」：`core/src/runtime/data-provider.js` 的 `credentialExpireAt` 改为以最近一次确认获取凭证的时间（`credentialUpdatedAt`，即最近一次扫码或凭证轮转）为基准，老账号无该字段时回退到 `createdAt`；重新扫码后倒计时会重新开始。
- 前端凭证文案同步调整：过期但在线时显示「已超过预计时长，账号仍在线（重新扫码可重新计时）」，避免让人误以为凭证已失效。
- 测试：`core/test/data-provider-credentials.test.js` 按新语义重写（凭证写入时间基准、重新扫码重置、老账号回退、无时间戳不外推），全量 **543 条全绿**。

### 2026-10-31 · v2.11.0 · 抓包协议分析与专题文档

- 新增 `tools/decode-latest-protocols.js`、`tools/audit-capture-compatibility.js`：薄包装 `core/scripts/inspect-protocol-capture.js`，无需 tsx，退出码透传；后者在没写 `--audit` 时自动带上审计。
- 新增 `docs/tools.md`：npm script、`inspect:protocol` 全部选项、手动脚本清单与写脚本约定。
- 新增 `docs/network-concurrency.md`：五班次容量表、非前台合计上限、critical 预留槽、4s 防饿死、空闲闸门与 `GatewayBusyError`、网关健康退避 30s→60s、`withAutomationLock` 与 30 个写操作串行化、`runStartupSequence()` 顺序。
- 新增 `docs/config-storage.md`：数据目录三级优先级、数据文件表、`json-db.js` 原子写、迁移与升级、`gameConfig` 清单与插件素材合并、`sync-config-tables.js` 硬约束。
- 新增 `docs/tsdk-runtime.md`：TSDK 版本/校验和、wasm 初始化五步、ACE 开关行为、更新流程与常见报错。
- 新增 `docs/game-update-20261031.md`：当前客户端版本与配置规模、`audit-game-resources.js` 实测覆盖度（种子图 100%、阶段图缺新春红包/枸杞/寒兰）、更新后六步流程。
- 新增 `docs/weather-activity.md`：雨落成诗活动 id 与 5 个自动化开关、6 个接口、整蛊注意点、特效图抽取。
- 新增 `docs/shop-protocols.md`：货币 id、商城与神秘商人接口、限购与「点券不足当天不再尝试」、后台路由、充值来源常量。
- 新增 `docs/friend-pet-cache.md`：已知 GID 四来源与 35 条分批、好友列表与宠物缓存失效策略、每轮 12 个 / 10 分钟冷却、放虫放草上限、免打扰与黑名单。
- 新增 `docs/pet-protocols.md`：狗的 id 与食物时长、命令串行化、技能礼包、宠物日记、后台路由与缓存。
- `README.md` 新增「抓包协议分析」命令段，并把「使用文档」升级为「项目文档」索引（链接 9 篇专题）。

### 2026-10-31 · v2.10.0 · 网络调度与自动任务互斥

- 新增 `core/src/services/automation-lock.js`：按账号维护一把可重入的互斥锁，自动任务（每日例行、星空领取、神秘商人、巡田计划、放虫放草、面板写操作等）串行执行，碰到正在执行的同类任务会友好让位。
- 重写 `core/src/utils/request-priority.js`：拆出 critical / foreground / farm / friend / background 五个班次，各自有在途与排队上限，并为心跳/活动并发预留专属槽位。
- background 班次增加空闲闸门：前台有请求在飞、心跳漏拍、或有请求卡住超过 5 秒时直接不发；排队超时抛 `GatewayBusyError` 交给下一轮。
- 防饿死：低优先级请求排队超过 4 秒自动提升为前台优先级，避免永远轮不到。
- 网关健康退避：心跳丢失或在途请求卡住时，巡田与好友循检按 30s→60s 指数退避，网关恢复立即重置。
- 登录后启动序列化：每日例行 → 星空领取 → 神秘商人 → 放虫放草，不再各自开一个定时器抢请求。
- 新增 `core/src/config/sell-conditions.js`：解析 `ItemInfo.json` 的 `sell_cond` / `cond_sells`，将「活动结束后」「活动区间外」「道具过期后」三种限制落到背包与出售流程，避免把不该卖的道具一键卖掉。
- 新增 `core/src/utils/error-classifier.js`：`api_response` 增加 `errorType`（offline / timeout / rate_limit / gateway_busy / automation_busy / auth / protocol / server / unknown）与 `retryable`便于前端判断是否自动重试。
- 天面板等级预测文案：超过一天显示「约 X 天后升级」，并补上还差多少经验。
- 新增单测：`automation-lock`、`request-gate-lanes`、`sell-conditions`、`error-classifier`，后端测试从 515 增至 542。


### 2026-10-29 · v2.9.4 · 修复构建时依赖源不可用

- 现象：`./start.sh` 选 1 或 2，镜像构建走到 `RUN pnpm -C core install --prod --frozen-lockfile` 直接失败，报 `Error when performing the request to https://registry.npmmirror.com/pnpm/10.30.2` 与 `ETIMEDOUT 116.117.158.52:443`。
- 原因：`core/Dockerfile` 用 `corepack enable` 安装 pnpm，而 corepack 每次都要联网去镜像源拉 pnpm 本体。镜像源一旦不可达，整次构建就失败；之前能构建成功只是因为那一层还在本地缓存里。
- 修复：不再使用 corepack，改用 npm 安装 pnpm（版本取自 `package.json` 的 `packageManager`）；镜像源支持「主源 + 备用源」依次重试，每个源最多 3 次，任一可用即可完成构建。
- 可配置：`docker-compose.yml` 通过构建参数传入镜像源，可在 `.env` 里设置 `NPM_REGISTRY` / `NPM_REGISTRY_FALLBACK`，或执行 `docker compose build --build-arg NPM_REGISTRY=<源>`。
- `.dockerignore` 排除 `core/data`、`/data`、`*.zip`、`*.bak` 等运行期数据与打包产物，构建上下文从几百 MB 降回源码体积。
- `.env` 模板补充镜像源说明；老版本生成的 `.env` 会在下次启动时自动补上这几行注释提示。

### 2026-10-29 · v2.9.3 · 完整部署包不再重复构建前端

- 现象：下载 `*-full.zip` 解压后执行 `./start.sh` 选 1 或 2，仍然看到前端在重新构建。
- 根因：`core/Dockerfile` 无条件执行 `pnpm install --frozen-lockfile` + `pnpm build:web`；同时 `.dockerignore` 里排除了 `web/dist`，所以即使完整包自带构建产物，Docker 构建时也拿不到、只能重来一遍。
- 修复：`core/Dockerfile` 改为「存在 `web/dist/index.html` 就跳过前端依赖安装与构建」，只有源码包才现场构建；`.dockerignore` 不再排除 `web/dist`（只排除仓库根目录的 `/dist`）。
- `start.sh` 的 Docker 模式启动前会明确打印「复用包内已构建的前端产物」或「未找到前端产物，会现场构建前端」。
- 发行说明模板 `.github/release-notes.md`、包内 `使用说明.txt`、README 都补充了完整包与源码包的区别说明。

### 2026-10-29 · v2.9.2 · README 发行版安装说明

- README 新增「📦 发行版安装（免编译，推荐）」章节：不必安 Git / pnpm，直接下载 Releases 里的 zip 解压启动。
- Windows：下载 `*-win-x64-full.zip` 解压后双击 `start.bat`，首次启动自动生成 `.env` 与随机管理员密码并打印在窗口里。
- Linux：给出一条命令取最新版本并下载、解压、`./start.sh` 启动（含 `full` → `source` 替换、钉版本号、免菜单 `./start.sh 1|2`、`status|logs|restart|stop`、无 `unzip` 时用 `python3 -m zipfile -e` 的写法）。
- 补充 full / source 两种包的对照表，并说明管理员密码在项目根目录 `.env` 的 `FARM_ADMIN_PASSWORD`、忘记密码用 `node scripts/reset-admin-password.js` 重置。
- 顺手修正「详细部署与运维见 docs/部署说明.md」处缺失的反引号。
- 前后端包版本统一更新为 `2.9.2`。

### 2026-10-29 · v2.9.1 · 登录页续费弹窗与品牌位置调整

- 登录页品牌区（Logo + 标题 + 标语）改为固定左上角，不再与登录卡片同排居中。
- 修复登录页「账号续费」点击无反应：原先跳转 `/account` 会被登录守卫弹回，现改为直接弹出续费窗口。
- 新增登录页续费窗口 `web/src/components/login/LoginRenewModal.vue`：输入账号 + 卡密即可核销，复用免登录接口 `POST /api/public/renew`（与「我的账户 → 卡密续费」同一套 `userStore.renewUser` 逻辑），因此**已过期、无法登录的账号也能续费**。
- 新增只读辅助接口 `GET /api/public/account-status`（`core/src/controllers/public-renew-routes.js`），续费前提示「该账号已过期 / 有效期至」，并按 IP 复用登录限流。
- 续费成功后自动把账号回填登录框并记住账号，可直接登录；未开放公开续费时提示改用登录后的卡密续费入口。
- 前后端包版本统一更新为 `2.9.1`。

### 2026-10-29 · v2.9.0 · 登录页改版、系统公告与活动插件系统

- 登录页改版：全屏农场插画背景 + 右侧卡片布局，新增「记住账号」、密码显隐与快捷入口（账号续费、更新日志、GitHub 开源地址）；登录/注册/找回密码逻辑保持不变。
- 新增系统公告：登录后按公告更新时间弹窗展示，确认后按账号记录已读；管理后台新增「公告」板块，可编辑公告内容并选择每个账号确认一次或每次登录都提示。
- 管理后台新增「插件」板块：支持上传 zip 插件包即时安装生效，提供启用、停用、回滚与卸载（卸载需输入插件 ID 确认），素材插件禁止停用与卸载。
- 落地插件框架：主进程宿主负责安装/激活/回滚与静态路由，worker 侧提供自动化注册、面板 API 透传、水果预留与素材配置合并；新增 `adm-zip` 依赖与插件注册表。
- 内置活动插件「奶茶热销中」「节气小札」，内置素材插件包，自动合并活动植物、种子、果实与生长阶段图片；素材插件缺失的作物资源回退到宿主目录。
- 自动化注册表与设置页联动：插件开关写入账号配置，活动窗口过期后自动关闭对应开关，插件停用或卸载时强制关闭关联自动化。
- 新增 `core/scripts/audit-game-resources.js`，比对 `Plant.json`、宿主种子/阶段图与插件素材的覆盖情况：种子图覆盖率 100%，生长阶段图仅缺新春红包、枸杞、寒兰 3 个特殊植物。
- 登录页新增「更新日志」弹窗，记录全部历史版本；README 与 `docs/CHANGELOG.md` 同步本次更新。
- 前后端包版本统一更新为 `2.9.0`。

### 2026-10-15 · v2.8.0 · 奶茶热销中活动与经营自动化

- 活动中心新增“奶茶热销中”，接入店铺开业与改名、营业额与升级、等级预览、奶茶配方与制作、员工雇佣与互动、打工工资、营业记录和排行榜查询，配套官方场景、弹窗及物品素材。
- 接入活动商城、快乐值每日与档位奖励、成长基金奖励，手工操作复用后端动作与资源、限额校验；拒绝钻石购买，成长基金仅领取已解锁且达到条件的奖励。
- “设置 → 账号设置 → 日常与活动”新增自动领取营业收益、工资、每日快乐值、快乐值档位和成长基金奖励，以及自动升级店铺、制作奶茶、使用宣传喇叭、雇佣员工和购买已解锁种子开关。
- 自动雇佣支持时长与员工类型选择，指定类型不可用时依次尝试其他空闲好友和实习员工；资源或剩余经营时长不足时跳过，并补充雇佣结果校验与操作日志。
- 新增奶茶点券限时礼包自动购买，按剩余限购数量整批购买，点券不足时跳过；增加并发保护和检查间隔，补全商城商品识别与展示。
- 区分活动经营期与领奖期，按有效期控制入口、手工操作和自动化开关；配置加载、调度及活动结束时阻止过期任务重新执行，并关闭历史开关。
- 补全活动植物、种子、果实、黄金作物及生长阶段素材和来源记录，完善活动植物占地大小与种植等级边界覆盖。
- 优化制作、店铺与奖励弹窗，缩小店铺升级奖励图标、统一名称区域高度，并限制奖励区域范围，避免遮挡“立即升级”按钮。
- 补充活动查询与动作校验、活动时间边界、过期开关防回启、雇佣兜底、商城礼包购买及作物素材相关测试。
- 前后端包版本统一更新为 `2.8.0`，同步 npm 锁文件中的包版本。

### 2026-09-24 · v2.7.1 · 秋祈良愿与快乐不独享活动

- 活动中心新增“秋祈良愿”和“快乐不独享”，展示活动时间、祈愿次数、待领取签文、快乐值、每日奖励和档位奖励，并补充对应活动素材与奖励配置。
- 后端接入两项活动的查询、祈愿、领取签文、分享奖励、每日快乐值和档位奖励协议，增加烟花道具使用支持及活动边界校验。
- “设置 → 账号设置 → 日常与活动”新增祈愿方向、自动祈愿、自动领取祈愿奖励、自动领取每日快乐值和自动领取档位奖励开关；活动结束后自动关闭历史开关并阻止后台任务继续执行。
- 补充活动协议字段、物品与植物配置、奖励图标、活动页面和背包操作，完善活动状态同步、操作前置校验及相关自动化测试。

### 2026-09-10 · v2.7.0 · 萌宠成长日记与变异效果补全

- 活动中心新增“萌宠成长日记”，支持比熊养成、爪印手记、拾物小铺、节令赠礼与宝藏护送，展示成长进度、每日次数、活动库存和奖励状态，并接入官方场景与物品素材。
- “设置 → 账号设置 → 日常与活动”新增萌宠活动自动化配置，支持领养与领取比熊、自动投喂、自动寻宝、领取手记奖励和种子礼包、领取节令赠礼、开启护送宝藏、领取夺宝补偿及选择锦囊；资源不足时跳过，锦囊刷新仅使用免费额度。
- 萌宠活动入口和自动化开关按活动有效期管理，配置加载与任务执行时拦截过期活动，避免历史开关重新启动已结束任务。
- 优化萌宠活动页面分区、宝藏护送展示与白露节令场景，补充活动作物、种子、果实和图鉴物品配置及图片，完善作物生长阶段素材与泡泡棉花糖的 2×2 占地配置。
- 补充晶辉、比熊和乐园变异的名称与图标，土地卡片新增晶辉动画效果。
- 修复商城头像框购买状态识别，结合商城限购记录判断是否已购买，避免重复显示可购买状态。

### 2026-09-08 · NapCat QQ 扫码登录与 Docker 部署

- 将 QQ MiniApp OpenAuth 能力直接集成到项目中，新增受管理后台鉴权保护的 NapCat 登录任务接口，可完成 QQ 扫码、确认登录、获取农场 Code、添加账号和退出临时 QQ 会话的完整流程。
- “添加账号”新增按能力动态显示的“QQ 扫码”标签；进入标签后自动获取二维码，移除额外刷新按钮，支持点击二维码刷新，并在二维码过期前自动换新。
- 修正扫码任务状态判断：只有 NapCat 明确返回已登录并提供真实 QQ 号后才开始获取农场 Code，避免尚未扫码时提前显示清理会话或误用已过期二维码。
- 修复项目或容器重启后 NapCat 恢复旧 QQ 会话、再次扫码返回 `QQ Is Logined` 的问题；生成新二维码前会清空快速登录账号，并把离线残留会话一并视为待清理状态。
- 修复已停止账号通过 QQ 扫码更新 Code 后只保存但不启动的问题；扫码保存现在会明确调度账号启动，原本运行中的账号则使用新 Code 重启。
- 同一管理员重复打开扫码界面时复用当前任务，取消操作保持幂等；轮询类错误改为面板内提示，避免右上角连续弹出通用“请求失败”通知。
- OpenAuth 调用会等待插件上下文就绪，降低扫码刚完成时出现 `OneBot context not available` 的概率；成功取得 Code 后立即返回并在后台清理临时会话，缩短账号添加等待时间，同时在清理完成前阻止下一个扫码任务进入不安全状态。
- 从 NapCat 当前账号上下文读取 QQ 号和昵称，扫码添加账号时优先使用真实昵称，并保留 QQ 号作为缺少昵称时的回退名称。
- 新增可选 `napcat` Compose profile，默认保持关闭以适配低配置机器；启用后仅运行农场服务和基于 NapCat 官方镜像构建的派生服务，构建阶段自动安装内置 OpenAuth 插件，无需重复执行一次性安装脚本。
- NapCat WebUI/OpenAuth 内部 Token 在首次启动时随机生成并通过只读共享文件交给农场服务，不要求用户把 Token 写入环境变量；NapCat 配置、QQ 数据和 Token 均持久化到宿主机数据目录。
- 默认采用同时支持 `linux/amd64` 和 `linux/arm64` 的官方镜像版本，覆盖常见 x64/ARM Linux、Intel Mac 和 Apple Silicon Mac，并保留多个可选固定版本及 `latest`。
- 新增 `compose.sh` 启动入口，在 macOS 和 Linux 上自动读取宿主机名称并设置为 QQ 登录设备名称；仍可通过 `NAPCAT_DEVICE_NAME` 显式覆盖。
- 新增 NapCat 登录任务、所有权隔离、登录状态识别、昵称同步、OpenAuth 就绪等待、刷新、重启残留会话与退出清理测试；后端完整测试集 273 项全部通过，并通过前端类型检查、生产构建、Compose 配置校验、派生镜像构建和容器启动冒烟检查。

### 2026-09-01 · 公益小红花活动支持
- 活动奖励基本没有，图一乐。

### 2026-09-01 · 好友成熟调度与访问治理

- 根据好友摘要和土地生长阶段维护内存成熟计划，将固定 25～30 秒偷取轮询改为成熟时间驱动唤醒；好友摘要以 15 分钟低频校准，进程重启后渐进重建计划。
- 每轮最多处理 12 个到期或明确可偷好友，并最多分批进入 3 个未知或过期好友农场补全土地状态，降低好友、地块较多时的瞬时请求量和计算压力。
- 接入好友土地通知、进入农场结果和收获回包，及时修正下一成熟时间；局部通知不会覆盖已缓存的完整土地成熟计划。
- 保留 `Visit.Enter → PlantService.CheckCanOperate → PlantService.Harvest → Visit.Leave` 偷取协议及操作次数更新，并为整个好友访问区间增加串行会话锁，避免自动偷取、帮助任务和手动访问互相覆盖当前农场状态。
- 好友帮助巡查的后续间隔不低于 10 分钟，取消启动时一次性读取全部好友看门狗状态，相关缓存改为随访问逐步填充。
- 批量好友操作仅在服务端明确返回“不支持批量”时执行有界降级；未知错误不再盲目逐地块重试，并确保异常路径退出好友农场。
- 统一登录、WebSocket 和 TSDK 使用的设备环境标识，对矛盾或不完整的自定义设备配置进行校验，减少同一会话内的平台和设备信息冲突。
- 将任务、邮件、施肥等工作从农场高频循环中拆分，改由独立事件或日常调度执行，避免不同任务在同一时间集中触发。
- 新增成熟计划、访问串行化、批量降级、好友节奏和设备协议测试；后端完整测试集共 255 项全部通过。
- 本次调整用于减少无效请求、批量失败放大和明显机器化节奏，不构成规避官方风控或账号安全保证；真实账号下的秒偷及时性和好友手动操作同步仍需实际运行观察，如有问题请及时反馈。

### 2026-08-26 · 雨落成诗活动适配

- 活动中心接入“雨落成诗”，支持查看天气采集瓶、雷雨召唤瓶、雷电徽章、当前天气、采集次数、气象任务和气象研究节点。
- 后端新增天气协议解析，接入活动查询、每日购买天气采集瓶、自动寻找雷雨好友采集、使用雷雨召唤瓶和解锁气象研究节点。
- “设置 → 账号设置 → 日常与活动”新增雨落成诗二级卡片，可按账号开启自动购买天气采集瓶、自动采集好友雷雨、自动使用雷雨召唤瓶和自动解锁气象研究。
- 使坏瓶适配支持，当前并未测试效果。
- 雨落成诗自动开关跟随活动有效期管理，活动未开始或结束后自动关闭，前端二级卡片与活动入口同步置灰或隐藏。
- 新增雨落成诗协议解析、活动边界、召唤瓶请求、闪电变异识别和奖励映射测试。
- 个人地块界面新增闪电雷雨天气、作物闪电特效支持。

### 2026-08-26 · 限时活动下线与开关防回启

- 活动页隐藏即将到期的“心许千灯星垂野”相关内容，停止请求对应活动数据；无进行中活动时展示统一空态，管理员仍可进入活动分析。
- “设置 → 日常与活动”隐藏心许千灯相关活动卡片，并同步处理旧版自动控制页面中的活动开关。
- 心许千灯、青酿换万金和鹊桥寄情等已隐藏活动的自动化开关统一默认为关闭。
- 配置加载、配置提交和后台任务调度前统一强制关闭已隐藏活动开关，避免旧账号的历史开启状态导致过期任务继续运行或再次启动。
- 新增隐藏活动开关防回启测试；后端完整测试集共 191 项全部通过，并通过前端类型检查和生产构建。

### 2026-08-25 · 低配服务器资源治理与线程调度优化

- 新增自动资源档位识别，根据 CPU 核数和物理内存选择调度策略；2 核或不超过 2.5GB 内存的服务器会自动采用保守配置，无需手动开启低配模式。
- 账号 Worker 改为分批、错峰启动，低配环境默认逐个初始化并增加启动间隔，降低多账号同时加载模块和 TSDK/WASM 时的 CPU、磁盘与内存峰值。
- 新增主线程全局任务令牌治理：低配环境下跨账号农场、帮助和偷菜巡查默认单并发执行，Worker 退出或重启时自动清理排队及占用令牌。
- 为不同账号的巡查时间加入稳定偏移，减少多个账号在相同时刻集中发起网络请求；未登录状态的调度轮询由固定 500ms 改为指数退避。
- 状态同步改为业务状态变化时推送并辅以低频全量保底，忽略纯倒计时变化，降低 Worker 与主线程之间的 IPC、序列化和面板广播开销。
- 统一管理后台会话清理、安全限流清理和化肥购买检查等长期定时任务；调度器新增完整销毁能力，可同时清除任务和注册命名空间。
- 调度器状态接口新增主进程和账号 Worker 的 RSS、Heap、External/ArrayBuffer、事件循环平均/最大/P99 延迟，以及全局任务执行和排队数量，便于评估实际账号容量。
- 低配环境在进程 RSS 接近物理内存 80% 时暂停启动新账号，避免继续扩容导致系统 OOM；不设置固定账号数量上限，也不会自动停止已经运行的账号。
- 补充调度器生命周期测试；完整测试集共 186 项全部通过。

### 2026-08-21 · 背包种子排序与选种策略精简

- “背包种子优先”改为后端自动维护顺序，不再提供恢复默认、拖拽、上下移动或删除等手动调整操作。
- 种子按官方客户端规则排列：稀有种子优先，其次按作物经验降序，同经验按种子 ID 升序；页面展示与实际种植共用同一规则。
- 种子顺序从策略设置移至“个人 → 我的背包 → 种子”，包含 2×2 种子；单格种植流程仍会排除 2×2 种子。
- 修正种子等级来源，优先读取种子物品配置；活动或稀有种子统一显示“稀有”，不再显示无意义的“1级”。
- 修正活动植物增量配置覆盖当前官方植物名称的问题，避免复用种子 ID 显示为历史活动作物。
- 删除“优先种植种子”策略及相关配置、执行分支和界面选项；旧主策略自动回退到“最大经验/时”，旧第二优先策略自动回退到“最高等级作物”。
- 修复 2×2 种植路径调用未定义 `getBagSeedPriority` 导致的运行错误，并补充官方背包顺序和旧策略迁移测试。

### 2026-08-20 · 活动礼包与钻石余额

- 道具商城新增鹊桥寄情礼包、千星每日礼包和两档千星礼包，支持展示折扣、每日/活动限购数量及已购进度。
- 按官方商品数据区分购买货币：`1027`、`1028` 使用钻石，`1029` 使用点券；商品卡、余额判断和购买确认文案保持一致。
- 活动商品按服务端结束时间过滤，页面停留期间到期也会自动隐藏，无需手动刷新。
- 道具商城支持自动发现后续活动商品：官方响应中带活动标记或截止时间的新商品无需预置 ID 即可展示，普通常规商品仍按既有范围过滤。
- 修正新版道具商城协议的商品列表、价格货币、折扣、限购和活动截止时间字段，兼容已售罄商品的响应形式。
- 新增钻石余额读取与实时状态同步；商城顶部和概况资源卡现可展示钻石余额。
- 手动填码支持直接粘贴官方 WebSocket 完整 URL：自动提取 `code`、`platform` 和 `ver`，并在保存账号时校准系统客户端版本。
- 补充商城价格货币与限购协议测试，并通过前端类型检查和生产构建。

### 2026-08-19 · 内置微信扫码、版本同步与运行自愈

- 移植进程内应用宝登录协议：通过微信 OAuth 扫码取得会话，再由内置 MMTLS 协议换取农场微信小游戏 Code，不再要求额外部署 YYB-GO 或第三方登录服务。
- “添加账号”开放微信扫码标签；进入标签后自动获取二维码，二维码空态和按钮均可手动获取或刷新。
- 修复扫码请求未携带面板登录 Token、后端无法识别当前用户的问题；扫码会话按当前用户隔离，避免多用户之间串用凭证。
- 微信扫码账号持久化 `loginBuffer`、`refreshtoken` 和 `accesstoken`，账号列表接口不向浏览器返回这些敏感字段。
- 扫码添加成功后默认启动账号，并自动开启“自动刷新获取 Code”，默认间隔为 60 分钟；已有内置凭证的旧微信账号会执行一次默认配置迁移。
- 每 30 分钟主动滚动保活应用宝凭证；手动启动、程序启动和定时刷新会优先通过内置协议获取新 Code，成功后更新账号并重启 Worker。
- 账号被踢或 WebSocket 多次重连失败后，可按自动刷新间隔延迟重登，并保留防止旧 Code 循环重连的停止行为。
- 保留外部微信登录 API 作为旧账号兼容回退；具备 `loginBuffer` 的新扫码账号不会回落到外部 API。默认不要求代理池，若网络环境确需代理，应使用账号固定出口而非随机轮换。
- 接入 WebSocket 服务端版本自动校准：登录回包和心跳回包会检查 `version_force`、`version_recommend`，优先采用强制版本并将完整客户端版本持久化到系统配置。
- Worker 检测到版本变化后上报主进程，主进程同步更新运行时和配置文件，后续 WebSocket URL、登录请求及心跳请求使用新版本。
- 已完成微信二维码在线生成验证、前端类型检查与生产构建；完整凭证生命周期仍需持续运行观察，凭证被撤销或过期时需重新扫码。
- 微信账号 WebSocket 登录返回 400 时接入内置应用宝刷新链路，刷新凭据和农场 Code 后自动重启账号；同账号同时触发的刷新会合并，避免滚动 Token 并发覆盖。
- 增加 Worker 看门狗：每 30 秒探测、90 秒无响应自动重启；一小时内最多自动重启 3 次，超限后停止账号。
- 增加自动恢复熔断：单账号每日最多 8 次恢复，连续刷新失败 3 次后停止自动尝试，成功恢复会清零连续失败计数。
- 账号接口不再接受客户端直接提交 `loginBuffer`、Refresh Token 或 Access Token；更换 `wxid` 时自动清空旧凭据，只有与当前面板用户绑定的有效扫码会话可以写入新凭据。
- 本次未包含业务请求合并、心跳请求容量预留和资源包完整性校验；这些运行质量优化仍属于后续范围。

### 2026-08-18 · 鹊桥寄情活动

- 支持自动使用、自动构建和自动指定好友赠送。
- 当前功能尚未完成全面测试。

### 2026-08-17 · 未来活动分析

- 活动页新增未来活动分析功能。
- 活动正式接入仍需要采集对应数据。

### 2026-08-14 · 土地变异效果

- “个人 → 我的农场 → 土地详情”新增作物变异效果展示，支持黄金、冰冻、爱心、暗化和湿润效果。
- 根据官方 `mutant_effect_plant` 配置映射变异作物，黄金变异可展示对应的金色植物贴图，并兼容多种变异组合。
- 暗化效果使用官方烟雾和粒子素材；其余效果结合对应作物显示金色辉光、冰晶、爱心和下落水滴动画。
- 所有变异动画限制在当前作物区域内，并调整作物锚点，使作物及特效更贴近菱形土地的视觉中心。
- 土地详情展示变异效果的实际作用，例如售价倍数、产量倍数或黄金果实产出。

### 2026-08-13 · 青酿换万金活动

- 新增活动页面。
- “自动控制 → 活动控制”中新增自动开关。

### 2026-08-07 · 手机抓包登录

- 内置纯 Node.js 抓包服务，默认嵌入 Bot 进程，无需单独启动服务或端口。
- 手机设置 Wi-Fi 代理后打开 QQ 农场，即可自动获取登录 Code 并添加账号。
- 支持多 IP 公布、局域网和 Tailscale 组网，面板可根据网络环境选择地址。
- 获取 Code 的同时解析好友 GID，并在后台同步 QQ 平台好友列表。
- 详细步骤见[抓包登录服务手册](../core/docs/capture-service.md)。

### 2026-08-03 · 土地展示重做

- 参考游戏内农场布局，实现等距视角土地展示。
- 完善普通作物各生长阶段图片。
- 完善四格作物展示，并使用官方资源生成对应图片。
- 新增土地资源图片更新指令。

### 2026-08-03 · 生涯统计与体验优化

- 点击头像即可查看生涯统计。
- 新增神秘商人自动购买开关。
- 修复每日任务进度展示错误。
- 修复种子获取策略问题。

### 2026-08-03 · 心许千灯星垂野活动

- 新增活动页面，可查看活动进度、星砂余额和奖励状态。
- 支持“观星礼录”奖励领取与“星砂兑换商店”奖励批量兑换。
- 支持领取“千星游记”阶段奖励和“节令小札”节令奖励。
- 新增“千星游记”和“观星礼录”自动领取选项，每 5 分钟检查一次。
- 补充活动作物、种子、装扮等奖励配置及活动专属图片资源。

### 2026-08-03 · TSDK/WASM 协议更新

- TSDK/WASM 升级至官方 `v3.8.6.1785240280`，适配新版运行时、数据段解密和完整性校验。
- 更新默认 WASM 文件及 SHA-256 校验，确保网关 Token、ACE 心跳和多账号运行正常。
- 新增 TSDK/WASM 更新检查工具，可比较版本、导入导出、数据段和关键运行参数。
- 补充标准更新、验证与回退流程。

### 2026-08-03 · 2×2 作物种植

- 修复活动四格作物“星语铃花”的占地配置，背包中增加 2×2 标识。
- 优化四格作物土地预留策略，优先选择已清空土地更多的区域。
- 收获后土地状态不明确时不再自动铲除，避免误铲仍在生长或进入下一季的四格作物。
- 补充土地展示、活动作物配置和 2×2 种植预留测试。
