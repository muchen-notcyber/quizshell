// ==========================================================================
// 刷题壳专属：生词本增强数据（轮机双语例句 / 词根词缀 / 图解示意图）
// --------------------------------------------------------------------------
// 本文件为壳侧手工维护数据，不随 lianti 同步，请勿覆盖。
// 结构：
//   window.VOCAB_ENRICH.examples  word -> [{en, zh}]  轮机专业场景双语例句
//   window.VOCAB_ENRICH.roots     word -> {parts:[[词段,含义]...], note}  构词拆解
//   window.VOCAB_ENRICH.images    word -> {label, svg}  离线示意图（线性 SVG，随主题着色）
//   window.VOCAB_ENRICH.aliases   词形别名 -> 规范词（变体共用同一份数据）
// 未收录的词不展示对应区块；收录请保持现有 JSON 形状。
// ==========================================================================
(function () {
  'use strict';

  var E = {};

  // ================= 双语例句（轮机专业语境） =================
  E.examples = {
    "camshaft": [
      { en: "The camshaft is driven by the crankshaft through gears.", zh: "凸轮轴通过齿轮由曲轴驱动。" },
      { en: "In a four-stroke diesel engine, the camshaft rotates at half the crankshaft speed.", zh: "在四冲程柴油机中，凸轮轴转速为曲轴转速的一半。" }
    ],
    "crankshaft": [
      { en: "The crankshaft converts the reciprocating motion of the piston into rotary motion.", zh: "曲轴将活塞的往复运动转化为回转运动。" },
      { en: "The main bearings support the crankshaft in the bedplate.", zh: "主轴承把曲轴支承在机座上。" }
    ],
    "piston": [
      { en: "The piston receives the force of the expanding combustion gas.", zh: "活塞承受燃气膨胀产生的推力。" },
      { en: "Piston rings seal the gap between the piston and the cylinder liner.", zh: "活塞环密封活塞与气缸套之间的间隙。" }
    ],
    "cylinder": [
      { en: "The cylinder liner is cooled by the jacket cooling water.", zh: "气缸套由缸套冷却水冷却。" },
      { en: "The cylinder cover is bolted to the top of the cylinder block.", zh: "气缸盖用螺栓固定在机体顶部。" }
    ],
    "boiler": [
      { en: "The boiler pressure must be kept within the safe working limit.", zh: "锅炉压力必须保持在安全工作极限以内。" },
      { en: "Blow down the boiler regularly to remove accumulated sludge.", zh: "定期对锅炉排污，以清除积存的泥渣。" }
    ],
    "exhaust gas boiler": [
      { en: "The exhaust gas boiler recovers heat from the main engine exhaust gas.", zh: "废气锅炉回收主机排气的热量。" }
    ],
    "propeller": [
      { en: "The propeller converts the torque of the engine into thrust.", zh: "螺旋桨把主机的扭矩转换为推力。" },
      { en: "Cavitation on the propeller blades will reduce efficiency and cause erosion.", zh: "桨叶空泡会降低效率并造成剥蚀。" }
    ],
    "shaft": [
      { en: "The propeller shaft transmits power from the engine to the propeller.", zh: "螺旋桨轴把主机功率传递给螺旋桨。" },
      { en: "The shafting must be aligned carefully during installation.", zh: "轴系安装时必须仔细校中。" }
    ],
    "bearing": [
      { en: "Lubricating oil forms a film between the journal and the bearing.", zh: "滑油在轴颈和轴承之间形成油膜。" },
      { en: "The bearing clearance is measured with a feeler gauge or by lead wire.", zh: "轴承间隙用塞尺或压铅丝法测量。" }
    ],
    "pump": [
      { en: "The centrifugal pump must be primed before starting.", zh: "离心泵起动前必须灌泵（引水）。" },
      { en: "The pump is running with abnormal noise, stop it and check the bearing.", zh: "水泵运转有异响，停泵检查轴承。" }
    ],
    "valve": [
      { en: "The relief valve opens automatically when the pressure exceeds the set value.", zh: "压力超过设定值时，安全阀自动开启。" },
      { en: "Turn the handwheel slowly to close the valve.", zh: "缓慢转动手轮关闭阀门。" }
    ],
    "gear": [
      { en: "The reduction gearbox reduces the engine speed to match the propeller.", zh: "减速齿轮箱把主机转速降到匹配螺旋桨的转速。" }
    ],
    "gearbox": [
      { en: "Check the oil level and pressure of the gearbox every watch.", zh: "每班检查齿轮箱的油位和油压。" }
    ],
    "turbocharger": [
      { en: "The turbocharger is driven by the energy of the exhaust gas.", zh: "涡轮增压器由废气能量驱动。" },
      { en: "Surging of the turbocharger may occur at low load operation.", zh: "低负荷运行时增压器可能发生喘振。" }
    ],
    "compressor": [
      { en: "The main air compressor supplies starting air for the engine.", zh: "主空压机为柴油机提供起动空气。" },
      { en: "Drain the water from the air compressor intercooler regularly.", zh: "定期排放空压机中冷器的凝水。" }
    ],
    "injector": [
      { en: "The fuel injector atomizes the fuel into fine droplets.", zh: "喷油器把燃油雾化成细小油滴。" },
      { en: "A dripping injector will cause afterburning and exhaust smoke.", zh: "喷油器滴油会引起后燃和排烟。" }
    ],
    "nozzle": [
      { en: "The nozzle holes are checked and cleaned with a fine wire.", zh: "喷孔用细钢丝通针检查清洁。" }
    ],
    "flywheel": [
      { en: "The flywheel stores rotational energy and makes the engine run smoothly.", zh: "飞轮储存旋转能量，使柴油机运转平稳。" }
    ],
    "connecting rod": [
      { en: "The connecting rod connects the piston to the crankshaft.", zh: "连杆把活塞与曲轴连接起来。" },
      { en: "The connecting rod big end bearing is split for removal.", zh: "连杆大端轴承做成剖分式以便拆装。" }
    ],
    "bedplate": [
      { en: "The bedplate supports the crankshaft and the whole engine structure.", zh: "机座支承曲轴和整个柴油机结构。" }
    ],
    "alternator": [
      { en: "The auxiliary engine drives the alternator to generate electricity.", zh: "副机（发电机原动机）驱动发电机发电。" },
      { en: "The standby alternator started automatically when No.1 tripped.", zh: "1号发电机跳闸后备用发电机自动起动。" }
    ],
    "generator": [
      { en: "The emergency generator starts automatically when the main power fails.", zh: "主电源失电时，应急发电机自动起动。" },
      { en: "The generator tripped due to overload.", zh: "发电机因过载跳闸。" }
    ],
    "rudder": [
      { en: "The rudder is actuated by the steering gear.", zh: "舵由舵机驱动。" },
      { en: "Test the rudder movement before leaving port.", zh: "离港前试验舵的动作。" }
    ],
    "steering gear": [
      { en: "The steering gear must have two independent power units.", zh: "舵机必须有两套独立的动力单元。" }
    ],
    "anchor": [
      { en: "The anchor is lowered and hoisted by the windlass.", zh: "锚由锚机抛出和绞起。" }
    ],
    "windlass": [
      { en: "The windlass is used to control the anchor chain.", zh: "锚机用来控制锚链。" }
    ],
    "mooring": [
      { en: "Check all mooring lines and winches before berthing.", zh: "靠泊前检查所有系泊缆绳和绞缆机。" }
    ],
    "fire pump": [
      { en: "At sea the fire pump must be kept ready for immediate use.", zh: "海上航行时消防泵必须保持随时可用。" }
    ],
    "bilge": [
      { en: "The bilge pump removes water collected in the bilge well.", zh: "舱底水泵抽除舱底水井内的积水。" }
    ],
    "purifier": [
      { en: "The oil purifier separates water and impurities from the lubricating oil.", zh: "分油机把滑油中的水分和杂质分离出来。" },
      { en: "Clean the purifier bowl according to the schedule.", zh: "按计划清洗分油机分离筒。" }
    ],
    "separator": [
      { en: "The separator removes water and sludge from the fuel oil.", zh: "分油机把燃油中的水分和油渣分离出来。" }
    ],
    "fresh water generator": [
      { en: "The fresh water generator produces fresh water from sea water by vacuum distillation.", zh: "造水机通过真空蒸馏从海水制取淡水。" }
    ],
    "engine room": [
      { en: "The engine room is the heart of the ship.", zh: "机舱是船舶的心脏。" },
      { en: "Record the engine room log every watch.", zh: "每班填写机舱日志。" }
    ],
    "main engine": [
      { en: "The main engine must be stopped before any maintenance work is carried out.", zh: "进行任何检修工作前必须先停主机。" },
      { en: "Slow down the main engine in heavy weather.", zh: "恶劣天气时主机降速运行。" }
    ],
    "auxiliary engine": [
      { en: "The auxiliary engines supply electric power for the ship.", zh: "副机为全船提供电力。" }
    ],
    "maintenance": [
      { en: "Regular maintenance can prevent most machinery failures.", zh: "定期保养能预防大多数机械故障。" },
      { en: "Carry out maintenance according to the planned maintenance system.", zh: "按计划保养体系（PMS）开展保养。" }
    ],
    "vibration": [
      { en: "Excessive vibration may be caused by loose holding down bolts.", zh: "振动过大可能是由地脚螺栓松动引起的。" }
    ],
    "temperature": [
      { en: "The exhaust temperature of each cylinder should be recorded every watch.", zh: "每班应记录各缸排气温度。" },
      { en: "The cooling water temperature is kept at about 85 degrees.", zh: "冷却水温度保持在85℃左右。" }
    ],
    "pressure": [
      { en: "Check the lubricating oil pressure before starting the engine.", zh: "起动柴油机前检查滑油压力。" },
      { en: "The lube oil pressure is low, an alarm has sounded.", zh: "滑油压力偏低，报警已经响了。" }
    ],
    "corrosion": [
      { en: "Zinc anodes are fitted to protect the sea water pipes from corrosion.", zh: "装设锌阳极以保护海水管路免受腐蚀。" }
    ],
    "wear": [
      { en: "Measure the cylinder liner wear regularly.", zh: "定期测量气缸套磨损。" }
    ],
    "clearance": [
      { en: "Check the bearing clearance with a feeler gauge.", zh: "用塞尺检查轴承间隙。" }
    ],
    "overload": [
      { en: "The breaker tripped because of overload.", zh: "断路器因过载跳闸。" }
    ],
    "short circuit": [
      { en: "A short circuit in the winding caused the fire.", zh: "绕组短路引起了火灾。" }
    ],
    "insulation": [
      { en: "Measure the insulation resistance of the motor regularly.", zh: "定期测量电动机的绝缘电阻。" }
    ],
    "lifeboat": [
      { en: "The lifeboat engine must be started and tested every week.", zh: "救生艇发动机必须每周起动试验。" }
    ],
    "bunkering": [
      { en: "During bunkering, watch the tank level and the overflow alarm carefully.", zh: "加装燃油期间，密切注意舱位和溢流报警。" }
    ],
    "lubricating oil": [
      { en: "The lubricating oil reduces friction and carries away heat.", zh: "润滑油减少摩擦并带走热量。" },
      { en: "Sample the lubricating oil for analysis every three months.", zh: "每三个月取滑油油样送检。" }
    ],
    "fuel oil": [
      { en: "The heavy fuel oil is heated to reduce its viscosity before injection.", zh: "重油在喷射前要加热以降低粘度。" }
    ],
    "diesel oil": [
      { en: "Diesel oil is often used during manoeuvring.", zh: "机动操纵时通常使用轻柴油。" }
    ],
    "starting air": [
      { en: "Starting air at about 30 bar is stored in the air receivers.", zh: "约30bar的起动空气储存在空气瓶中。" }
    ],
    "cooling water": [
      { en: "The expansion tank makes up the loss of cooling water.", zh: "膨胀水柜补充冷却水的损耗。" }
    ],
    "sea water": [
      { en: "In the central cooling system, sea water cools the central coolers.", zh: "中央冷却系统中，海水冷却中央冷却器。" }
    ],
    "scavenge": [
      { en: "Scavenge air is supplied by the turbocharger blower.", zh: "扫气空气由涡轮增压器压气机提供。" }
    ],
    "exhaust valve": [
      { en: "The exhaust valve opens before the piston reaches the bottom dead centre.", zh: "排气阀在活塞到达下止点前开启。" }
    ],
    "alarm": [
      { en: "An alarm will sound if the lube oil pressure falls below the set point.", zh: "滑油压力低于设定值时将发出报警。" },
      { en: "Extend the alarm list and find the point in alarm.", zh: "调出报警列表，找出报警点。" }
    ],
    "survey": [
      { en: "The ship must pass the annual survey of the classification society.", zh: "船舶必须通过船级社的年度检验。" }
    ],
    "spare parts": [
      { en: "Spare parts for the main engine are stored in the engine room store.", zh: "主机备件存放在机舱备件间。" }
    ],
    "safety": [
      { en: "Safety drills are carried out every week on board.", zh: "船上每周进行安全演习。" }
    ],
    "operation": [
      { en: "Follow the operation manual of the maker.", zh: "遵照厂家的操作说明书。" },
      { en: "The operation of the main engine is controlled from the console.", zh: "主机的操作在操纵台上进行。" }
    ]
  };

  // ================= 别名（变体词共用数据） =================
  E.aliases = {
    "cylinder liner": "cylinder",
    "cylinders": "cylinder",
    "crank shaft": "crankshaft",
    "crankshafts": "crankshaft",
    "propeller shaft": "shaft",
    "thrust bearing": "bearing",
    "main bearing": "bearing",
    "big end bearing": "bearing",
    "centrifugal pump": "pump",
    "safety valve": "valve",
    "relief valve": "valve",
    "stop valve": "valve",
    "globe valve": "valve",
    "air compressor": "compressor",
    "main air compressor": "compressor",
    "fuel injector": "injector",
    "fuel valve": "injector",
    "lube oil": "lubricating oil",
    "lubrication oil": "lubricating oil",
    "heavy fuel oil": "fuel oil",
    "hfo": "fuel oil",
    "do": "diesel oil",
    "mgo": "diesel oil",
    "fresh water generator": "fresh water generator",
    "fwg": "fresh water generator",
    "aux engine": "auxiliary engine",
    "auxiliary engines": "auxiliary engine",
    "auxiliary machinery": "auxiliary engine",
    "main engines": "main engine",
    "generators": "generator",
    "emergency generator": "generator",
    "oil separator": "separator",
    "oil purifier": "purifier",
    "purifiers": "purifier",
    "turbo chargers": "turbocharger",
    "turbo-charger": "turbocharger",
    "connection rod": "connecting rod",
    "connecting-rod": "connecting rod",
    "start air": "starting air",
    "cooling water system": "cooling water",
    "seawater": "sea water",
    "fresh water": "cooling water",
    "steering": "steering gear",
    "heat exchanger": "cooler",
    "anchor windlass": "windlass"
  };

  // ================= 词根词缀 / 构词法 =================
  // parts: [词段, 含义]；note: 串联口诀。未收录词由 vocab_plus.js 用内置词典自动拆解兜底。
  E.roots = {
    "camshaft": { parts: [["cam", "凸轮"], ["shaft", "轴"]], note: "凸轮＋轴 → 顶动气阀的凸轮轴" },
    "crankshaft": { parts: [["crank", "曲柄"], ["shaft", "轴"]], note: "曲柄＋轴 → 把往复运动变成旋转" },
    "flywheel": { parts: [["fly", "飞"], ["wheel", "轮"]], note: "会“飞”转的大轮子，储能稳速" },
    "gearbox": { parts: [["gear", "齿轮"], ["box", "箱"]], note: "装齿轮的箱 → 齿轮箱/减速箱" },
    "turbocharger": { parts: [["turbo", "涡轮"], ["charger", "增压器"]], note: "废气驱动的涡轮＋压气增压" },
    "supercharger": { parts: [["super", "超"], ["charger", "增压器"]], note: "机械驱动的“超”级增压" },
    "propeller": { parts: [["pro-", "向前"], ["pell", "推"], ["-er", "者/物"]], note: "向前推的东西 → 螺旋桨" },
    "propulsion": { parts: [["pro-", "向前"], ["puls", "推"], ["-ion", "名词后缀"]], note: "向前推 → 推进（装置）" },
    "turbine": { parts: [["turb", "旋转/搅动"], ["-ine", "名词后缀"]], note: "转动的叶轮 → 涡轮/透平" },
    "generator": { parts: [["gener", "产生"], ["-ator", "器具"]], note: "产生电的器具 → 发电机" },
    "compressor": { parts: [["com-", "共同/聚"], ["press", "压"], ["-or", "器具"]], note: "往一起压 → 压气机" },
    "injector": { parts: [["in-", "进入"], ["ject", "喷射"], ["-or", "器具"]], note: "喷进去 → 喷油器" },
    "governor": { parts: [["govern", "控制"], ["-or", "器具"]], note: "控制转速的装置 → 调速器" },
    "separator": { parts: [["se-", "分开"], ["par", "分隔"], ["-ator", "器具"]], note: "把油水分开 → 分油机" },
    "purifier": { parts: [["pur", "纯净"], ["-ify", "使…"], ["-er", "者"]], note: "使之纯净 → 分油机/净化器" },
    "combustion": { parts: [["com-", "完全"], ["bust", "燃烧"], ["-ion", "名词后缀"]], note: "完全烧起来 → 燃烧" },
    "revolution": { parts: [["re-", "反复"], ["volut", "转"], ["-ion", "名词后缀"]], note: "反复转一圈 → 转/转速 (r/min)" },
    "rotor": { parts: [["rot", "旋转"], ["-or", "器具"]], note: "转的部分 → 转子（对应 stator 定子）" },
    "stator": { parts: [["sta", "站立"], ["-or", "器具"]], note: "不动的部分 → 定子" },
    "motor": { parts: [["mot", "运动"], ["-or", "器具"]], note: "动起来的机器 → 电动机" },
    "remote": { parts: [["re-", "远"], ["mote", "移动"]], note: "隔远操作 → 遥控/远程" },
    "ventilation": { parts: [["vent", "风"], ["-il-", null], ["-ation", "名词后缀"]], note: "通风换气" },
    "refrigerator": { parts: [["re-", "再"], ["friger", "冷"], ["-ator", "器具"]], note: "反复制冷的器具 → 冰机/冰箱" },
    "insulation": { parts: [["insul", "岛→隔离"], ["-ation", "名词后缀"]], note: "像岛一样隔开 → 绝缘/隔热" },
    "maintenance": { parts: [["main", "手"], ["ten", "持"], ["-ance", "名词后缀"]], note: "用手维持 → 保养/维护" },
    "consumption": { parts: [["con-", "用掉"], ["sumpt", "取用"], ["-ion", "名词后缀"]], note: "取用掉 → 消耗（油耗）" },
    "transmission": { parts: [["trans-", "横过"], ["miss", "送"], ["-ion", "名词后缀"]], note: "送过去 → 传动/传递" },
    "inspection": { parts: [["in-", "进入"], ["spect", "看"], ["-ion", "名词后缀"]], note: "进去看 → 检查/检验" },
    "emergency": { parts: [["e-", "出"], ["merg", "沉没"], ["-ency", "名词后缀"]], note: "突然冒出的险情 → 应急" },
    "submarine": { parts: [["sub-", "下面"], ["marine", "海的"]], note: "海面之下 → 潜艇/海底的" },
    "navigate": { parts: [["nav", "船"], ["ig", "驱动"], ["-ate", "动词后缀"]], note: "驱动船走 → 航行" },
    "navigation": { parts: [["nav", "船"], ["ig", "驱动"], ["-ation", "名词后缀"]], note: "航海术 → 航行/导航" },
    "hydraulic": { parts: [["hydr", "水"], ["-aulic", "管路后缀"]], note: "用水（油液）传力 → 液压的" },
    "thermometer": { parts: [["thermo", "热"], ["meter", "计"]], note: "测热的计 → 温度计" },
    "pyrometer": { parts: [["pyro", "火/高温"], ["meter", "计"]], note: "测高温的计 → 高温计/排气温度表" },
    "tachometer": { parts: [["tacho", "速度"], ["meter", "计"]], note: "测转速的计 → 转速表" },
    "cylinder": { parts: [["cylind", "圆筒"], ["-er", "物"]], note: "圆筒状的东西 → 气缸/缸" },
    "marine": { parts: [["mari", "海"], ["-ne", "后缀"]], note: "海的 → 船用的（marine engine 船用主机）" }
  };

  // ================= 图解示意图（线性 SVG，随主题着色） =================
  function svg(inner) {
    return "<svg viewBox='0 0 400 250' xmlns='http://www.w3.org/2000/svg' role='img'>" + inner + "</svg>";
  }
  var ST = "<g fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>";
  var TX = "</g>";
  function t(x, y, s, size, anchor) {
    return "<text x='" + x + "' y='" + y + "' font-size='" + (size || 12) + "' fill='currentColor' stroke='none' text-anchor='" + (anchor || "middle") + "'>" + s + "</text>";
  }
  // 直线箭头：线段 + 手写尖角（避免 marker id 冲突）
  function arr(x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, L = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / L, uy = dy / L, px = -uy, py = ux;
    var bx = x2 - ux * 9, by = y2 - uy * 9;
    return "<path d='M" + x1 + " " + y1 + " L" + bx + " " + by + "'/>" +
      "<path d='M" + bx + " " + by + " L" + (bx + ux * 9 + px * 4.5) + " " + (by + uy * 9 + py * 4.5) + "'/>" +
      "<path d='M" + bx + " " + by + " L" + (bx + ux * 9 - px * 4.5) + " " + (by + uy * 9 - py * 4.5) + "'/>";
  }

  E.images = {
    "camshaft": {
      label: "凸轮轴传动示意（凸轮轴齿轮:曲轴齿轮 = 2:1）",
      svg: svg(ST
        + "<line x1='70' y1='85' x2='330' y2='85'/>"
        + "<path d='M108 85 A12 12 0 1 0 132 85 L120 66 Z'/>"
        + "<circle cx='120' cy='60' r='4'/><line x1='120' y1='56' x2='120' y2='40'/><line x1='106' y1='40' x2='134' y2='40'/>"
        + "<path d='M268 85 A12 12 0 1 0 292 85 L280 66 Z'/>"
        + "<circle cx='200' cy='85' r='30'/><circle cx='200' cy='85' r='4'/>"
        + "<line x1='200' y1='51' x2='200' y2='59'/><line x1='200' y1='111' x2='200' y2='119'/><line x1='166' y1='85' x2='174' y2='85'/><line x1='226' y1='85' x2='234' y2='85'/>"
        + "<circle cx='200' cy='140' r='18'/><circle cx='200' cy='140' r='3'/>"
        + "<circle cx='200' cy='196' r='24'/><circle cx='200' cy='196' r='4'/>"
        + "<line x1='200' y1='168' x2='200' y2='176'/><line x1='200' y1='216' x2='200' y2='224'/><line x1='172' y1='196' x2='180' y2='196'/><line x1='220' y1='196' x2='228' y2='196'/>"
        + "<line x1='110' y1='196' x2='300' y2='196'/>"
        + TX
        + t(120, 30, "气阀 Valve", 10)
        + t(120, 116, "凸轮", 10)
        + t(200, 42, "凸轮轴齿轮", 10)
        + t(232, 143, "中间齿轮", 10, "start")
        + t(200, 236, "曲轴齿轮", 10)
        + t(304, 188, "曲轴", 10)
        + t(72, 70, "凸轮轴", 11, "start")
        + t(356, 100, "2:1", 11))
    },
    "crankshaft": {
      label: "曲柄连杆机构示意",
      svg: svg(ST
        + "<line x1='150' y1='26' x2='150' y2='112'/><line x1='230' y1='26' x2='230' y2='112'/>"
        + "<rect x='156' y='36' width='68' height='32'/>"
        + "<line x1='158' y1='46' x2='222' y2='46'/><line x1='158' y1='54' x2='222' y2='54'/><line x1='158' y1='62' x2='222' y2='62'/>"
        + "<circle cx='190' cy='72' r='5'/>"
        + "<line x1='192' y1='77' x2='240' y2='136'/>"
        + "<circle cx='244' cy='140' r='5'/>"
        + "<line x1='206' y1='164' x2='238' y2='136'/><line x1='214' y1='170' x2='248' y2='142'/>"
        + "<path d='M190 180 A28 28 0 0 0 236 176 L212 164 Z'/>"
        + "<circle cx='210' cy='166' r='4'/>"
        + "<line x1='120' y1='166' x2='320' y2='166' stroke-dasharray='6 4'/>"
        + TX
        + t(200, 14, "气缸", 10)
        + t(246, 44, "活塞", 10, "start")
        + t(246, 60, "活塞环", 10, "start")
        + t(262, 106, "连杆", 10, "start")
        + t(262, 136, "曲柄销", 10, "start")
        + t(288, 152, "曲轴", 10, "start")
        + t(126, 156, "主轴颈", 10, "start"))
    },
    "piston": {
      label: "活塞剖面示意",
      svg: svg(ST
        + "<path d='M160 62 Q200 42 240 62'/>"
        + "<line x1='160' y1='62' x2='160' y2='150'/><line x1='240' y1='62' x2='240' y2='150'/>"
        + "<rect x='160' y='76' width='80' height='8'/><rect x='160' y='92' width='80' height='8'/><rect x='160' y='108' width='80' height='8'/>"
        + "<line x1='160' y1='150' x2='170' y2='186'/><line x1='240' y1='150' x2='230' y2='186'/>"
        + "<line x1='170' y1='186' x2='230' y2='186'/>"
        + "<circle cx='200' cy='166' r='12'/><circle cx='200' cy='166' r='5'/>"
        + TX
        + t(254, 60, "活塞头", 10, "start")
        + t(254, 84, "活塞环", 10, "start")
        + t(254, 104, "环槽", 10, "start")
        + t(252, 172, "活塞裙", 10, "start")
        + t(200, 212, "活塞销", 10)
        + "<g fill='none' stroke='currentColor' stroke-width='1.5'><line x1='200' y1='178' x2='200' y2='200'/></g>")
    },
    "cylinder": {
      label: "气缸套与冷却水空间剖面",
      svg: svg(ST
        + "<rect x='120' y='20' width='160' height='26'/>"
        + "<rect x='120' y='46' width='160' height='190'/>"
        + "<rect x='138' y='46' width='124' height='10'/>"
        + "<rect x='145' y='56' width='110' height='170'/>"
        + "<path d='M132 66 q4 8 0 16 q-4 8 0 16 q4 8 0 16 q-4 8 0 16 q4 8 0 16 q-4 8 0 16'/>"
        + "<path d='M267 66 q4 8 0 16 q-4 8 0 16 q4 8 0 16 q-4 8 0 16 q4 8 0 16 q-4 8 0 16'/>"
        + "<rect x='152' y='178' width='96' height='48'/>"
        + "<line x1='154' y1='186' x2='246' y2='186'/><line x1='154' y1='194' x2='246' y2='194'/>"
        + TX
        + t(200, 12, "燃烧室", 10)
        + t(200, 36, "气缸盖", 10)
        + t(52, 100, "气缸套", 10, "start")
        + "<g fill='none' stroke='currentColor' stroke-width='1.2'><line x1='84' y1='96' x2='141' y2='96'/><line x1='84' y1='150' x2='130' y2='150'/><line x1='84' y1='205' x2='118' y2='205'/><line x1='282' y1='205' x2='296' y2='205'/></g>"
        + t(52, 154, "冷却水", 10, "start")
        + t(52, 209, "机体", 10, "start")
        + t(300, 209, "活塞", 10, "start"))
    },
    "boiler": {
      label: "废气锅炉（烟管）示意",
      svg: svg(ST
        + "<path d='M150 44 Q210 16 270 44'/><line x1='150' y1='44' x2='150' y2='230'/><line x1='270' y1='44' x2='270' y2='230'/><line x1='150' y1='230' x2='270' y2='230'/>"
        + "<line x1='166' y1='88' x2='166' y2='184'/><line x1='183' y1='88' x2='183' y2='184'/><line x1='200' y1='88' x2='200' y2='184'/><line x1='217' y1='88' x2='217' y2='184'/><line x1='234' y1='88' x2='234' y2='184'/><line x1='251' y1='88' x2='251' y2='184'/>"
        + "<path d='M154 118 q7 5 14 0 t14 0 t14 0 t14 0 t14 0 t14 0 t14 0 t14 0' stroke-width='1.5'/>"
        + arr(104, 62, 144, 62)
        + arr(276, 208, 316, 208)
        + arr(206, 26, 206, 8)
        + TX
        + t(112, 50, "废气进", 10, "start")
        + t(212, 68, "蒸汽", 10)
        + t(210, 106, "炉水", 10)
        + t(322, 196, "出", 10, "start")
        + t(210, 168, "烟管", 10)
        + t(210, 246, "烟管中流过废气，管外炉水吸热产汽", 10))
    },
    "propeller": {
      label: "螺旋桨与推力示意",
      svg: svg(ST
        + "<rect x='60' y='118' width='112' height='14'/>"
        + "<circle cx='196' cy='125' r='18'/>"
        + "<g><path d='M212 117 C 252 94 296 100 300 120 C 296 140 254 144 212 133 Z'/></g>"
        + "<g transform='rotate(120 196 125)'><path d='M212 117 C 252 94 296 100 300 120 C 296 140 254 144 212 133 Z'/></g>"
        + "<g transform='rotate(240 196 125)'><path d='M212 117 C 252 94 296 100 300 120 C 296 140 254 144 212 133 Z'/></g>"
        + "<path d='M168 92 A40 40 0 0 1 224 94'/>"
        + arr(150, 60, 92, 60)
        + TX
        + t(228, 86, "转向", 10, "start")
        + t(118, 48, "推力 Thrust", 11)
        + t(330, 84, "桨叶", 10, "start")
        + t(240, 190, "桨毂", 10, "start")
        + t(110, 158, "螺旋桨轴", 10))
    },
    "valve": {
      label: "截止阀剖面示意",
      svg: svg(ST
        + "<line x1='60' y1='150' x2='340' y2='150'/><line x1='60' y1='195' x2='340' y2='195'/>"
        + "<line x1='62' y1='142' x2='62' y2='203'/><line x1='338' y1='142' x2='338' y2='203'/>"
        + "<path d='M188 150 L200 164 L212 150'/>"
        + "<circle cx='200' cy='134' r='13'/>"
        + "<line x1='200' y1='121' x2='200' y2='60'/>"
        + "<rect x='182' y='88' width='36' height='24'/>"
        + "<ellipse cx='200' cy='52' rx='42' ry='9'/><circle cx='200' cy='52' r='4'/>"
        + arr(84, 172, 116, 172)
        + arr(128, 172, 160, 172)
        + arr(252, 172, 284, 172)
        + arr(296, 172, 328, 172)
        + TX
        + t(258, 42, "手轮", 10, "start")
        + t(240, 76, "阀杆", 10, "start")
        + t(242, 130, "阀盘", 10, "start")
        + t(244, 168, "阀座", 10, "start")
        + t(300, 122, "阀体", 10, "start"))
    },
    "pump": {
      label: "离心泵结构示意",
      svg: svg(ST
        + "<line x1='70' y1='120' x2='168' y2='120'/><line x1='70' y1='136' x2='168' y2='136'/>"
        + arr(100, 128, 140, 128)
        + "<circle cx='210' cy='128' r='52'/>"
        + "<path d='M242 88 L272 42'/><path d='M264 102 L298 60'/>"
        + arr(272, 42, 276, 36)
        + "<circle cx='210' cy='128' r='27'/>"
        + "<path d='M210 128 Q224 116 232 102'/>"
        + "<path d='M212 130 Q232 124 242 110'/>"
        + "<path d='M212 134 Q230 142 236 156'/>"
        + "<path d='M206 134 Q196 148 200 158'/>"
        + "<circle cx='210' cy='128' r='4'/>"
        + TX
        + t(96, 110, "吸入", 10, "start")
        + t(292, 34, "排出", 10, "start")
        + t(210, 60, "蜗壳", 10)
        + t(210, 200, "叶轮 Impeller", 11)
        + t(262, 132, "泵轴", 10, "start")
        + t(210, 224, "起动前必须灌泵", 10))
    },
    "bearing": {
      label: "滑动轴承与油楔示意",
      svg: svg(ST
        + "<path d='M140 118 A66 66 0 0 0 260 118'/>"
        + "<path d='M252 118 A52 52 0 0 1 148 118'/>"
        + "<line x1='140' y1='118' x2='148' y2='118'/><line x1='252' y1='118' x2='260' y2='118'/>"
        + "<circle cx='204' cy='118' r='44'/>"
        + "<path d='M196 72 A44 44 0 0 1 234 84'/>"
        + arr(168, 148, 186, 148)
        + arr(190, 148, 202, 148)
        + arr(200, 224, 200, 190)
        + TX
        + t(238, 64, "转向", 10, "start")
        + t(302, 96, "轴颈", 10, "start")
        + t(302, 150, "轴瓦", 10, "start")
        + t(302, 122, "油楔", 10, "start")
        + "<g fill='none' stroke='currentColor' stroke-width='1.2'><line x1='276' y1='100' x2='250' y2='104'/><line x1='276' y1='146' x2='258' y2='140'/><line x1='276' y1='120' x2='252' y2='120'/></g>"
        + t(200, 240, "滑油入口", 10))
    },
    "gear": {
      label: "齿轮啮合示意（转向相反）",
      svg: svg(ST
        + "<circle cx='140' cy='150' r='56'/><circle cx='140' cy='150' r='40'/>"
        + "<circle cx='140' cy='150' r='48' stroke-dasharray='5 6'/>"
        + "<circle cx='140' cy='150' r='4'/>"
        + "<circle cx='240' cy='150' r='38'/><circle cx='240' cy='150' r='26'/>"
        + "<circle cx='240' cy='150' r='32' stroke-dasharray='5 6'/>"
        + "<circle cx='240' cy='150' r='3'/>"
        + "<path d='M108 112 A48 48 0 0 1 178 114'/>"
        + arr(178, 114, 182, 116)
        + "<path d='M268 128 A32 32 0 0 0 214 126'/>"
        + arr(214, 126, 210, 124)
        + TX
        + t(140, 230, "主动轮", 10)
        + t(240, 230, "从动轮", 10)
        + t(190, 84, "转向相反", 10))
    },
    "turbocharger": {
      label: "废气涡轮增压器示意",
      svg: svg(ST
        + "<line x1='150' y1='125' x2='250' y2='125'/>"
        + "<rect x='176' y='118' width='10' height='14'/><rect x='224' y='118' width='10' height='14'/>"
        + "<circle cx='140' cy='125' r='40'/><circle cx='140' cy='125' r='24'/>"
        + "<line x1='140' y1='101' x2='140' y2='149'/><line x1='116' y1='125' x2='164' y2='125'/><line x1='123' y1='108' x2='157' y2='142'/><line x1='123' y1='142' x2='157' y2='108'/>"
        + "<circle cx='260' cy='125' r='40'/><circle cx='260' cy='125' r='24'/>"
        + "<line x1='260' y1='101' x2='260' y2='149'/><line x1='236' y1='125' x2='284' y2='125'/><line x1='243' y1='108' x2='277' y2='142'/><line x1='243' y1='142' x2='277' y2='108'/>"
        + arr(96, 66, 124, 96)
        + arr(112, 160, 88, 184)
        + arr(304, 66, 276, 96)
        + arr(288, 160, 312, 184)
        + TX
        + t(88, 58, "空气", 10, "start")
        + t(80, 200, "增压空气", 10, "start")
        + t(312, 58, "废气", 10, "start")
        + t(318, 200, "排出", 10, "start")
        + t(140, 186, "压气机", 10)
        + t(260, 186, "涡轮", 10)
        + t(200, 108, "同轴转子", 10))
    },
    "injector": {
      label: "喷油器剖面示意",
      svg: svg(ST
        + "<line x1='176' y1='36' x2='176' y2='150'/><line x1='224' y1='36' x2='224' y2='150'/><line x1='176' y1='36' x2='224' y2='36'/>"
        + "<path d='M182 52 L218 60 L182 70 L218 80 L182 90 L218 98'/>"
        + "<line x1='200' y1='100' x2='200' y2='170'/>"
        + "<path d='M190 152 L200 170 L210 152'/>"
        + "<path d='M180 150 L220 150 L208 188 L192 188 Z'/>"
        + "<path d='M200 194 L178 226' stroke-dasharray='4 4'/><path d='M200 194 L200 230' stroke-dasharray='4 4'/><path d='M200 194 L222 226' stroke-dasharray='4 4'/>"
        + arr(134, 120, 172, 120)
        + TX
        + t(128, 112, "高压燃油", 10, "start")
        + t(248, 60, "调压弹簧", 10, "start")
        + t(248, 122, "针阀", 10, "start")
        + t(250, 178, "喷油嘴", 10, "start")
        + "<g fill='none' stroke='currentColor' stroke-width='1.2'><line x1='240' y1='64' x2='218' y2='66'/><line x1='240' y1='120' x2='208' y2='126'/><line x1='242' y1='176' x2='212' y2='172'/></g>"
        + t(200, 246, "燃烧室", 10))
    },
    "heat exchanger": {
      label: "壳管式热交换器示意",
      svg: svg(ST
        + "<rect x='100' y='86' width='200' height='74' rx='10'/>"
        + "<path d='M100 86 Q84 123 100 160'/><path d='M300 86 Q316 123 300 160'/>"
        + "<line x1='108' y1='98' x2='292' y2='98'/><line x1='108' y1='112' x2='292' y2='112'/><line x1='108' y1='126' x2='292' y2='126'/><line x1='108' y1='140' x2='292' y2='140'/><line x1='108' y1='154' x2='292' y2='154'/>"
        + "<line x1='118' y1='86' x2='118' y2='160'/><line x1='282' y1='86' x2='282' y2='160'/>"
        + arr(120, 50, 120, 82)
        + arr(280, 164, 280, 196)
        + arr(54, 116, 84, 116)
        + arr(316, 116, 346, 116)
        + TX
        + t(120, 42, "热流体进", 10)
        + t(280, 212, "热流体出", 10)
        + t(50, 108, "冷流体进", 10, "start")
        + t(350, 108, "冷流体出", 10, "start")
        + t(200, 236, "两种流体不混合，隔壁换热", 10))
    }
  };

  // 图解别名：常见词形 → 现有图
  E.imageAliases = {
    "cylinder liner": "cylinder",
    "liner": "cylinder",
    "connecting rod": "crankshaft",
    "crank": "crankshaft",
    "main bearing": "bearing",
    "thrust bearing": "bearing",
    "journal bearing": "bearing",
    "centrifugal pump": "pump",
    "safety valve": "valve",
    "stop valve": "valve",
    "globe valve": "valve",
    "relief valve": "valve",
    "exhaust valve": "valve",
    "fuel injector": "injector",
    "fuel valve": "injector",
    "exhaust gas boiler": "boiler",
    "auxiliary boiler": "boiler",
    "donkey boiler": "boiler",
    "propeller shaft": "propeller",
    "cooling system": "heat exchanger",
    "cooler": "heat exchanger",
    "central cooler": "heat exchanger",
    "lube oil cooler": "heat exchanger",
    "air cooler": "heat exchanger",
    "reduction gearbox": "gear",
    "gear wheel": "gear",
    "air compressor": "turbocharger",
    "gas turbine": "turbocharger"
  };

  // ================= 轮机词典补充词条（2026-10-31 题库审计后手工增补） =================
  // 覆盖题库选项/题干里高频但主词典未收录的缩写与技术词；词典就绪后自动并入 MARINE_DICT。
  // 形状：word -> { p: 音标(可空), m: [轮机释义...], d: '日常释义' }
  E.dictSupplement = {
    "rpm":        { m: ["转速（转/分，r/min）"], d: "每分钟转数" },
    "mcr":        { m: ["最大持续功率（Maximum Continuous Rating）"] },
    "smcr":       { m: ["约定最大持续功率（Specified MCR，主机动力的选型基准）"] },
    "sfoc":       { m: ["燃油消耗率（Specific Fuel Oil Consumption，g/kWh）"] },
    "dwt":        { m: ["载重吨位（Deadweight Tonnage）"], d: "载重吨" },
    "nox":        { m: ["氮氧化物（NOx，排放控制对象）"] },
    "sox":        { m: ["硫氧化物（SOx，排放控制对象）"] },
    "mgo":        { m: ["轻柴油（Marine Gas Oil）"] },
    "iso":        { m: ["国际标准化组织（ISO，如 ISO 8217 燃油标准）"] },
    "pretreatment": { m: ["预处理（燃油/给水预处理）"] },
    "tribological": { m: ["摩擦学的（摩擦副润滑特性）"] },
    "uncleaned":  { m: ["未清洁的；未清理的"] },
    "mlc":        { m: ["《海事劳工公约》（Maritime Labour Convention）"] },
    "mcc":        { m: ["电动机控制中心（Motor Control Center）"] },
    "mep":        { m: ["平均有效压力（Mean Effective Pressure）"] },
    "doc":        { m: ["《符合证明》（ISM 规则 Document of Compliance）"], d: "文件；单据" },
    "fss":        { m: ["消防安全系统规则（FSS Code）"] },
    "aut":        { m: ["机舱自动化附加标志（AUT，自动化等级）"] },
    "me-c":       { m: ["MAN B&W ME-C 型电控柴油机（智能主机）"] },
    "bfo":        { m: ["船用燃料油（Bunker Fuel Oil）"] },
    "fopx":       { m: ["阿法拉伐 FOPX 型部分排渣分油机"] },
    "alcap":      { m: ["阿法拉伐 ALCAP 型分油机（净化劣质燃油）"] },
    "dielectric": { p: "/ˌdaɪɪˈlektrɪk/", m: ["电介质；绝缘材料"], d: "绝缘的；不导电的" },
    "transducer": { p: "/trænzˈdjuːsə/", m: ["变送器；传感器；换能器"], d: "转换器" },
    "capacitance":{ p: "/kəˈpæsɪtəns/", m: ["电容；电容量"] },
    "disassembly":{ m: ["拆卸；分解"], d: "拆除" },
    "harbour":    { m: ["港口；港域"], d: "海港" },
    "core":       { m: ["铁芯；（反应堆）堆芯"], d: "核心；要点" },
    "combinatory":{ m: ["组合的；联合的"] },
    "gasification": { m: ["气化（燃料气化）"] },
    "pushbutton": { m: ["按钮（push-button）"] },
    "max":        { d: "最大的；最大值" },
    "clockwise":  { m: ["顺时针（的）"] },
    "anti-clockwise": { m: ["逆时针（的）"] },
    "watch-keeper": { m: ["值班人员（值班轮机员/驾驶员）"] },
    "spurling":   { m: ["锚链舱；锚链管（spurling pipe）"] },
    "conradson":  { m: ["康拉德逊残碳（Conradson carbon residue，燃油结焦倾向指标）"] },
    "sulzer":     { m: ["苏尔寿（Sulzer，船用柴油机制造商）"] },
    "sperre":     { m: ["斯佩雷（Sperre，船用空压机品牌）"] },
    "english":    { d: "英语；英国的" },
    "february":   { d: "二月" },
    "australia":  { d: "澳大利亚" },
    "australian": { d: "澳大利亚的" }
  };

  // 词典懒加载就绪后把补充词条并入 MARINE_DICT（不改 app.js 与 dictionary.js）。
  // 只补空位：主词典已有释义的词以主词典为准。
  function mergeDictSupplement() {
    var D = window.MARINE_DICT;
    if (!D || !E.dictSupplement || D.__vpSupplemented) return;
    D.__vpSupplemented = true;
    Object.keys(E.dictSupplement).forEach(function (w) {
      var e = E.dictSupplement[w];
      if (!D.m[w] || !D.m[w].length) D.m[w] = (e.m || []).slice();
      if (!D.w[w]) D.w[w] = [e.p || '', e.d || ''];
    });
  }
  // 包装加载器：词典每次加载完成即合并（幂等），且不改变"启动空闲懒加载"的时机
  (function armDictSupplement() {
    var L = window.__MarineDictLoader;
    if (!L || !L.ensure || L.__vpSupplementArmed) return;
    L.__vpSupplementArmed = true;
    var origEnsure = L.ensure;
    L.ensure = function () {
      var p = origEnsure.apply(this, arguments);
      p.then(function (ok) { if (ok) mergeDictSupplement(); }).catch(function () {});
      return p;
    };
    if (window.MARINE_DICT) mergeDictSupplement(); // 冷启动极端时序下可能已就绪
  })();

  window.VOCAB_ENRICH = E;
})();
