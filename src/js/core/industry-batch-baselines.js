/**
 * 行业 0 点批次基线（R2 单位校准版；自动生成，请勿手改；改动请改 JSON / 校准规则后重跑 tools/industry-baselines-build.mjs）
 * 来源：.dsh/artifacts/dingqigou-20261224-industry-benchmark/industry-batch-baselines.json
 * 生成时间：2026-12-24T17:35:45+08:00 · 方法学 v1.0 · 访问日期 2026-12-24
 *
 * ⚠ 公开代理数据局限（原文保留）：公开资料几乎没有覆盖所有行业的‘平均每批生产数量’统一统计；本表以设备批次容量、额定产能×班次、环评批量、MOQ等异质公开指标作代理，各行业证据等级不同。
 *   · 各行业数值单位不同（kg、L、件、只、双、套、颗），不可跨行业相加/排序；同一行业内的数值也未必对应具体商品的零售包装单位，必须先做单位换算。
 *   · 设备额定产能通常高于长期实际平均产出；MOQ通常低于平均订单量。用额定产能当基线会高估‘正常批量’，增加正常柔性小单被标可疑的概率；用MOQ当基线会低估。
 *
 * R2 校准口径：只有 orderUnit(件) 与行业中位单位有确证换算（商品规格字面可证）才 calibrated=true；
 * 其余 calibrated=false / baselineBatchQty=null（不参与低批可疑分级、不降保底 cap，仅平台显示 BASELINE_UNCALIBRATED）。
 * 原始调研中位数与来源完整保留在 INDUSTRY_BATCH_BASELINES / PRODUCT_INDUSTRY_MAP.medianBatchQty|medianUnit|researchBaselineBatchQty。
 */

export const INDUSTRY_BASELINE_META = {
  "sourceFile": "industry-batch-baselines.json",
  "sourceArtifact": ".dsh/artifacts/dingqigou-20261224-industry-benchmark/industry-batch-baselines.json",
  "generatedAt": "2026-12-24T17:35:45+08:00",
  "accessedAt": "2026-12-24",
  "currency": "qty",
  "methodologyVersion": "1.0",
  "baselineDefinition": "median of industry typical batch sizes",
  "quantitySemantics": "各行业沿用其公开数据的自然计量单位（kg/班、kg/日、L/批、kg/批、件/班、套/班等），不是统一的零售件数。数值只表示该行业一个生产批/班/日的代表批量；不可跨行业直接比较绝对数，也不可直接当作任意商品的零售订购门槛。",
  "rangeDefinition": "representativeValueMin/Max 是参与中位数计算的各来源代表值的最小/最大；各来源原始报告区间、换算和指标类型见 sources。",
  "limitations": [
    "公开资料几乎没有覆盖所有行业的‘平均每批生产数量’统一统计；本表以设备批次容量、额定产能×班次、环评批量、MOQ等异质公开指标作代理，各行业证据等级不同。",
    "各行业数值单位不同（kg、L、件、只、双、套、颗），不可跨行业相加/排序；同一行业内的数值也未必对应具体商品的零售包装单位，必须先做单位换算。",
    "设备额定产能通常高于长期实际平均产出；MOQ通常低于平均订单量。用额定产能当基线会高估‘正常批量’，增加正常柔性小单被标可疑的概率；用MOQ当基线会低估。",
    "连续制造（大米、食用油、造纸、乙醇精馏等）没有天然离散‘批次’，本表以日产能或发酵罐/反应罐容积代理，不能当真实批单分布。",
    "不同子品类差异很大：例如车厘子与苹果、TWS耳机与LED灯、玻纤增强PA66与环氧树脂；同一cat-*大类内统一阈值属于粗筛，建议作为观察信号而非违规判定。",
    "网页来源包括供应商挂牌/营销页，尤其Alibaba、MadeinChina、IndiaMart等，未经独立审计，可能存在选择偏差或参数夸大；环评、官方统计、标准、上市公司披露证据相对更强。",
    "所有链接访问日期为2026-12-24；网页内容/挂牌参数可能随时变化。"
  ],
  "calibrationVersion": "r2-unit-calibration-1",
  "calibratedProducts": 17,
  "totalProducts": 26,
  "calibratedSpecs": 39,
  "totalSpecs": 60,
  "calibrationPrinciples": [
    "只有订单单位（件）与行业中位单位可确证换算才 calibrated=true：规格标签字面净含量/包装数量（如 5kg、500g/罐、100只/盒）或同量纲 1:1（1件=1只/双/套/件）。",
    "量纲不同（kg vs L 需密度）、规格未标净重、整卷 vs 分条、发酵液 vs 成品等一律 calibrated=false：baselineBatchQty=null，不参与低批分级、不降保底 cap，平台标 BASELINE_UNCALIBRATED 待运营校准。",
    "未校准不是放过拆单：仍做同商品同规格 7 天内多批的 SUSPECTED_SPLIT 观察（仅平台），但不据此降 cap。",
    "研究原始值只作公开代理观察信号，非违规认定；绝不自动阻断订单。"
  ],
  "builtAt": "2026-12-24T10:49:15.677Z"
};

/** 调研行业原样转写：[{ id, name, medianBatchQty, unit, representativeValueRange, evidenceGrade, notes, sources[], contextReferences? }] */
export const INDUSTRY_BATCH_BASELINES = [
  {
    "id": "fresh-produce",
    "name": "生鲜果蔬（车厘子/蓝莓/小番茄）",
    "medianBatchQty": 50400,
    "unit": "kg/班（8小时包装或分选量）",
    "representativeValueRange": "5,600–100,000 kg/班（参与计算的来源代表值；原始设备口径见sources）",
    "representativeValueMin": 5600,
    "representativeValueMax": 100000,
    "evidenceGrade": "低-中：包装/分选设备产能按8h班次折算，以苹果、蓝莓设备为主，车厘子仅作同类参照",
    "notes": "中位数=50,400 kg/班（三值排序5,600、50,400、100,000后取中间值）。数据缺口：无车厘子/蓝莓/小番茄统一统计的‘平均每批投料/包装量’；仅能以分选/包装线8h产能作代理。单位kg，不等同于零售盒数。",
    "sources": [
      {
        "title": "Dutoit Packing Facilities（Dutoit 包装厂介绍）",
        "url": "https://www.dutoit.com/packing-facilities/",
        "accessedAt": "2026-12-24",
        "value": 100000,
        "unit": "kg/班",
        "metricType": "packing_throughput_capacity",
        "includedInMedian": true,
        "note": "公开资料称一条6通道常规线每班处理苹果100+吨、梨85+吨；四条苹果专线各约75吨/班。取苹果线100 t/班=100,000 kg/班为代表。属包装厂班次产能，不是单农户或单SKU批量。"
      },
      {
        "title": "陶朗分选分级解决方案——蓝莓应用手册（TOMRA Blueberries Application Brochure）",
        "url": "https://www.tomra.cn/wp-content/uploads/pdf/food/categories/blueberries-application-brochure.pdf",
        "accessedAt": "2026-12-24",
        "value": 50400,
        "unit": "kg/班",
        "metricType": "sorting_capacity",
        "includedInMedian": true,
        "note": "蓝莓色选机：72通道每小时产出7,200 kg、54通道5,400 kg；区间5,400–7,200 kg/h，取中值6,300 kg/h×8h=50,400 kg/班。为分选设备额定产能，未扣效率与换线损失。"
      },
      {
        "title": "BBC unveils new flexible filling system（Fruitnet，2018-12-10）",
        "url": "https://www.fruitnet.com/eurofruit/bbc-unveils-new-flexible-filling-system/177367.article",
        "accessedAt": "2026-12-24",
        "value": 5600,
        "unit": "kg/班",
        "metricType": "packing_equipment_capacity",
        "includedInMedian": true,
        "note": "BBC CURO-2小型填充包装系统可包装多达700 kg水果/小时，面向蓝莓、车厘子和小番茄；700 kg/h×8h=5,600 kg/班。属设备额定上限，不代表平均实际班产。"
      }
    ]
  },
  {
    "id": "rice-milling",
    "name": "大米加工（成品米）",
    "medianBatchQty": 200000,
    "unit": "kg/日（成品大米）",
    "representativeValueRange": "65,000–200,000 kg/日（成品米；代表值65,000、200,000、200,000）",
    "representativeValueMin": 65000,
    "representativeValueMax": 200000,
    "evidenceGrade": "中：政府环评/项目公开日产能，以‘日’作为连续加工的生产批期代理",
    "notes": "中位数=200,000 kg/日。GB/T 42299—2023《大米加工企业设计规范》给出的厂型规模为稻谷80/120/150/240（小型）、300/450/480（中型）、≥600（大型）t/d，可佐证大米厂日产能分布很宽；该标准是设计分类而非平均批产量，未计入中位数。",
    "sources": [
      {
        "title": "日产200吨大米加工生产线项目环境影响报告表（安徽霍邱，公开节选）",
        "url": "https://www.huoqiu.gov.cn/group3/M00/71/B9/wKgSG2bX_Q2ATc7gACOcEhlSeCo223.pdf",
        "accessedAt": "2026-12-24",
        "value": 200000,
        "unit": "kg/日",
        "metricType": "plant_daily_capacity",
        "includedInMedian": true,
        "note": "项目名称及建设内容为日产200吨大米加工生产线；取设计日产能200 t/日=200,000 kg成品米/日。设计产能不等于实际平均日产量。"
      },
      {
        "title": "广东粮之源新型粮油生产研发及粮食储备（首期）建设项目环评审批前公示（茂名市生态环境局化州分局，2021-12-06）",
        "url": "https://www.huazhou.gov.cn/mmhzhzbhj/gkmlpt/content/0/967/mpost_967725.html",
        "accessedAt": "2026-12-24",
        "value": 200000,
        "unit": "kg/日",
        "metricType": "plant_daily_capacity",
        "includedInMedian": true,
        "note": "项目概况：1条日产200吨精米生产线和1条日产150吨饭堂米生产线，年产量约10万吨。取精米线200 t/日=200,000 kg/日；另有150 t/日线。"
      },
      {
        "title": "鄂州‘大米移动加工厂’亮相全国科技周（鄂州政府网，2026-06-12）",
        "url": "https://www.ezhou.gov.cn/qypd/qydt/202606/t20260613_768085.html",
        "accessedAt": "2026-12-24",
        "value": 65000,
        "unit": "kg/日",
        "metricType": "plant_daily_capacity",
        "includedInMedian": true,
        "note": "移动加工设备日处理稻谷100吨，产出大米65吨。以成品米65 t/日=65,000 kg/日计入；原料与成品口径不同，已按成品产出取数。"
      }
    ],
    "contextReferences": [
      {
        "title": "GB/T 42299—2023 大米加工企业设计规范（国家标准全文公开系统）",
        "url": "https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=3A5DE9CDF61349D2C156B5708453B655",
        "accessedAt": "2026-12-24"
      }
    ]
  },
  {
    "id": "wheat-noodles",
    "name": "挂面制造",
    "medianBatchQty": 6350,
    "unit": "kg/日（挂面成品，按12小时生产）",
    "representativeValueRange": "6,000–6,700 kg/日（来源代表值6,000、6,700）",
    "representativeValueMin": 6000,
    "representativeValueMax": 6700,
    "evidenceGrade": "中：环评设计日产能，样本仅2个项目且均为陕西吴堡县公开环评",
    "notes": "中位数=(6,000+6,700)/2=6,350 kg/日（偶数个来源取中间两值均值）。来源为县级环评阶段设计产能，并非全国平均；大型挂面企业单线日产能可能显著更高。",
    "sources": [
      {
        "title": "吴堡县空心挂面项目环境影响报告表公开节选——日产挂面6t（12h生产）",
        "url": "https://wubu.gov.cn/zwgk/fdzdgknr/sthjxxgk/hpgg/202108/P020240617414573453820.pdf",
        "accessedAt": "2026-12-24",
        "value": 6000,
        "unit": "kg/日",
        "metricType": "plant_daily_capacity",
        "includedInMedian": true,
        "note": "一条挂面生产线设计生产能力6 t/d（12h生产），产品为空心挂面，包装规格500g/包；取6,000 kg成品/日。"
      },
      {
        "title": "吴堡县空心挂面项目环境影响报告表公开节选——日产挂面6.7t（12h生产）",
        "url": "https://www.wubu.gov.cn/zwgk/fdzdgknr/sthjxxgk/hpgg/202108/P020240617414573704760.pdf",
        "accessedAt": "2026-12-24",
        "value": 6700,
        "unit": "kg/日",
        "metricType": "plant_daily_capacity",
        "includedInMedian": true,
        "note": "项目设一条面条生产线，设计生产能力6.7 t/d（12h生产），年产2000 t空心挂面；取6,700 kg/日。"
      }
    ]
  },
  {
    "id": "edible-oil",
    "name": "食用油精炼（中小型间歇/设备口径）",
    "medianBatchQty": 10500,
    "unit": "kg/日（精炼油，设备日处理量代理）",
    "representativeValueRange": "各来源均报1–20 t/日，取中值10.5 t/日=10,500 kg/日；代表值10,500、10,500、10,500",
    "representativeValueMin": 10500,
    "representativeValueMax": 10500,
    "evidenceGrade": "低-中：设备商公开的批次精炼机组产能，三家口径高度同质；仅覆盖中小型间歇精炼，不代表大型连续精炼厂",
    "notes": "中位数=10,500 kg/日。局限：三个来源报告几乎同一区间，不能视为三项独立统计；土耳其TOBB官方能力计算准则也以间歇精炼罐容积×每日装料批数计算产能，说明‘日产能’与‘单批批量’不是同一指标。大型食用油厂通常为连续精炼，公开‘批次’口径不适用。",
    "sources": [
      {
        "title": "Batch-type Edible Oil Refining Equipment 1TPD to 20TPD（Guance Machinery）",
        "url": "https://www.guanceoilmachinery.com/batch-type-edible-oil-refining-equipment-1tpd-to-20tpd/",
        "accessedAt": "2026-12-24",
        "value": 10500,
        "unit": "kg/日",
        "metricType": "equipment_vendor_daily_capacity",
        "includedInMedian": true,
        "note": "厂商标称batching refining plant产能范围1–20吨/日（TPD）；取范围中值10.5 t/日=10,500 kg/日。TPD是日产能，不是单锅装料量。"
      },
      {
        "title": "1-20tpd edible oil refinery plant（河南华泰集团，2025-11-17）",
        "url": "https://www.cnhuataigroup.com/news/huatai-news/207.html",
        "accessedAt": "2026-12-24",
        "value": 10500,
        "unit": "kg/日",
        "metricType": "equipment_vendor_daily_capacity",
        "includedInMedian": true,
        "note": "标题及正文产品为1–20 tpd食用油脂精炼机组；取中值10.5 t/日=10,500 kg/日。"
      },
      {
        "title": "Edible Oil Refining Plant Vegetable Oil Refinery Machine（Made-in-China，Shanghai Chidan Technology & Engineering Co. Ltd供应商页）",
        "url": "https://www.madeinchina.com/mall/show-Edible-Oil-Refining-Plant-Vegetable-Oil-Refinery-Machine_571902.html",
        "accessedAt": "2026-12-24",
        "value": 10500,
        "unit": "kg/日",
        "metricType": "equipment_vendor_daily_capacity",
        "includedInMedian": true,
        "note": "Small Cooking Oil Refinery Plant：Production Output 1 ton/day ~ 20 ton/day；取中值10.5 t/日=10,500 kg/日。属供应商营销参数，未验证实际运行。"
      }
    ],
    "contextReferences": [
      {
        "title": "Rafine Yağ Üretimi Kapasite Kriteri（土耳其TOBB，间歇/连续精炼产能计算准则）",
        "url": "https://www.tobb.org.tr/SanayiMudurlugu/Documents/KapasiteKriterleri/Rafine%20ya%C4%9F%20%C3%BCretimi.pdf",
        "accessedAt": "2026-12-24"
      }
    ]
  },
  {
    "id": "yogurt-dairy",
    "name": "酸奶/乳品发酵",
    "medianBatchQty": 1500,
    "unit": "L/批（发酵或批次处理罐有效容量代理）",
    "representativeValueRange": "500–2,000 L/批（参与计算的来源代表值500、1,500、2,000）",
    "representativeValueMin": 500,
    "representativeValueMax": 2000,
    "evidenceGrade": "中低：设备厂商公开的批次罐容量；并非乳企实际平均投料批量",
    "notes": "中位数=1,500 L/批。按乳品密度约1.03 kg/L近似约1,545 kg/批；按本商品200g×12盒（2.4 L/件），1,500 L约折625个销售件。实际乳企连续发酵/大罐可远大于此，本值仅代表中小型批次设备档。",
    "sources": [
      {
        "title": "Pasteurisateur à cuve pour yaourts（C. van 't Riet Dairy Technology，DirectIndustry）",
        "url": "https://www.directindustry.fr/prod/c-van-t-riet-dairy-technology-bv/product-193729-2859786.html",
        "accessedAt": "2026-12-24",
        "value": 1500,
        "unit": "L/批",
        "metricType": "equipment_batch_capacity",
        "includedInMedian": true,
        "note": "批次巴氏杀菌/发酵罐，Capacity per batch 1,000 L、1,500 L、2,000 L；取中间规格1,500 L/批。用于酸奶和乳制甜点，批次设计容量。"
      },
      {
        "title": "500L per Batch Milk Yogurt Production Line Equipment（Made-in-China，Jiangsu Chun Nuo供应商页）",
        "url": "https://www.madeinchina.com/mall/show-Yogurt-Production-Line-Milk-Processing-Plant-Unit-Yogurt-Processing-Machine_13477.html",
        "accessedAt": "2026-12-24",
        "value": 500,
        "unit": "L/批",
        "metricType": "equipment_batch_capacity",
        "includedInMedian": true,
        "note": "产品描述为500L per Batch，罐体型号100–1,000L，另有1000–4000 LPH选项；取本页主推500L/批。"
      },
      {
        "title": "Stainless Steel Yogurt and Beer Fermentation Tank (2000L)（Bossgoo，Zhongtai供应商页）",
        "url": "https://www.bossgoo.com/product-detail/stainless-steel-yogurt-and-beer-fermentation-68229429.html",
        "accessedAt": "2026-12-24",
        "value": 2000,
        "unit": "L/批",
        "metricType": "equipment_batch_capacity",
        "includedInMedian": true,
        "note": "标题规格2000L，罐体可选50–2000L；取该型号2,000 L/批。设备可用于酸奶/啤酒发酵，并非仅酸奶。"
      }
    ]
  },
  {
    "id": "nuts-snacks",
    "name": "坚果炒货/烘焙",
    "medianBatchQty": 100,
    "unit": "kg/批（熟制坚果，单锅/单批次）",
    "representativeValueRange": "参与计算的来源代表值100–150 kg/批；公开设备单批规格覆盖约6–500 kg/批",
    "representativeValueMin": 100,
    "representativeValueMax": 150,
    "evidenceGrade": "中：设备厂商公开单批容量，多为商用/中型烘焙机；未扣分选、调味、混配及实际换锅损失",
    "notes": "中位数=100 kg/批。说明：搜索到的设备单批规格可从6 kg（Pisto Mini）、10–35 kg（MIA ROASTER系列）到300–500 kg（大型定制机）不等；本中位数对应商用中型设备。每日坚果为多种坚果混合包装，公开数据仅能代理焙烤单批，不能代表整条混合包装线批量。",
    "sources": [
      {
        "title": "Dry fruit roaster（MIA FOOD TECH，DirectIndustry）",
        "url": "https://www.directindustry.com/prod/mia-food-tech-officine-meccaniche-murialdo/product-177832-1763649.html",
        "accessedAt": "2026-12-24",
        "value": 150,
        "unit": "kg/批",
        "metricType": "equipment_batch_capacity",
        "includedInMedian": true,
        "note": "厂商标注不同型号产能50–250 kg/batch；取范围中值150 kg/批。适用于榛子、杏仁、花生等坚果焙烤/干燥。"
      },
      {
        "title": "Commercial Gas-Fired Automatic Nut Roaster Machine GR-100-C（Kolice）",
        "url": "https://www.kolice.cc/ar/products/commercial-oven-220lb-h-1-1kw-220lb",
        "accessedAt": "2026-12-24",
        "value": 100,
        "unit": "kg/批",
        "metricType": "equipment_batch_capacity",
        "includedInMedian": true,
        "note": "页面参数：Capacity 100 kg (220 lbs)/batch，30 mins/batch；用于葵花籽、腰果、花生、莲子、咖啡豆等。取100 kg/批。"
      },
      {
        "title": "Efficient High Quality Small Peanut Roasting Peanut Roaster Machine GG-GHE-1（Machinio，郑州厂商挂牌）",
        "url": "https://www.machinio.com/listings/64894084-efficient-high-quality-small-peanut-roasting-peanut-roaster-machine-in-zhengzhou-china",
        "accessedAt": "2026-12-24",
        "value": 100,
        "unit": "kg/批",
        "metricType": "equipment_batch_capacity",
        "includedInMedian": true,
        "note": "规格字段：Machinery capacity 100KG/Time（花生烘烤机）；取100 kg/批。交易平台挂牌，证据等级低于厂商官网。"
      }
    ]
  },
  {
    "id": "bakery",
    "name": "烘焙面包（工业面包线）",
    "medianBatchQty": 6000,
    "unit": "kg面团/班（8小时，设备额定产能折算）",
    "representativeValueRange": "4,600–21,760 kg面团/班（参与计算的来源代表值4,600、6,000、21,760）",
    "representativeValueMin": 4600,
    "representativeValueMax": 21760,
    "evidenceGrade": "中低：设备厂商额定产能中值×8h；不同面包品类/面团重量，未扣换产、醒发、烘烤损耗",
    "notes": "中位数=6,000 kg面团/班。本指标为连续工业线的‘一个8h班次额定面团处理量’，不是单次和面机投料批；小型前店后厂单批通常远小于此。按400g吐司成品粗算约1.5万个/班，但烘烤失水等因素未计，仅作量级参考。",
    "sources": [
      {
        "title": "小型面包生产线（株式会社オシキリ / Oshikiri，中文站）",
        "url": "https://www.oshikiri.com/zh-cn/product/%e5%b0%8f%e5%9e%8b%e9%9d%a2%e5%8c%85%e7%94%9f%e4%ba%a7%e7%ba%bf/",
        "accessedAt": "2026-12-24",
        "value": 4600,
        "unit": "kg面团/班",
        "metricType": "equipment_capacity_times_shift",
        "includedInMedian": true,
        "note": "吐司面包（小面团230g）最高2,500个/h；230g×2,500=575 kg面团/h，×8h=4,600 kg面团/班。取吐司规格，甜面包/面包卷30–110g产能不同。"
      },
      {
        "title": "Radini Bakery Equipment for 250-1250 kg Dough/hr（Rademaker）",
        "url": "https://rademaker.com/bakery-equipment/radini/",
        "accessedAt": "2026-12-24",
        "value": 6000,
        "unit": "kg面团/班",
        "metricType": "equipment_capacity_times_shift",
        "includedInMedian": true,
        "note": "Radini柔性生产线适用250–1,250 kg面团/h；取中值750 kg/h×8h=6,000 kg面团/班。可做酥皮、可颂、面包、甜甜圈。"
      },
      {
        "title": "MEGA II LINE Bread production line（Mecatherm，DirectIndustry）",
        "url": "https://www.directindustry.com/prod/mecatherm-sa/product-68989-2797471.html",
        "accessedAt": "2026-12-24",
        "value": 21760,
        "unit": "kg面团/班",
        "metricType": "equipment_capacity_times_shift",
        "includedInMedian": true,
        "note": "标准面包全自动线产能2,140–3,300 kg面团/h（另标最高10,000法棍/h）；取中值2,720 kg/h×8h=21,760 kg面团/班。"
      }
    ]
  },
  {
    "id": "tissue-paper",
    "name": "生活用纸/纸品原纸",
    "medianBatchQty": 10000,
    "unit": "kg/日（卫生纸/生活用纸原纸）",
    "representativeValueRange": "9,000–40,000 kg/日（参与计算的来源代表值；原始日产能范围8–65 t/日）",
    "representativeValueMin": 9000,
    "representativeValueMax": 40000,
    "evidenceGrade": "低-中：造纸设备公开日产能；未扣实际效率、换产，未计原纸到抽纸成品的加工损耗",
    "notes": "中位数=10,000 kg/日。公开高端纸机单机年产能可达2.5万t（按300天折合约83 t/日），小型机8–10 t/日，行业离散度大；本基线落在小型线档，对大型纸企偏低。商品为加工后的抽纸，原纸/纸机口径不等同于成品箱批。",
    "sources": [
      {
        "title": "3200mm Tissue Paper Machine Supplier（Leizhan，2025-04-18）",
        "url": "https://www.papermachinesale.com/3200mm-tissue-paper-machine-supplier.html",
        "accessedAt": "2026-12-24",
        "value": 9000,
        "unit": "kg/日",
        "metricType": "vendor_rated_daily_capacity",
        "includedInMedian": true,
        "note": "3200mm卫生纸生产线：Production capacity 8–10 t/d，工作车速160–220 m/min，定量14–30 gsm；取中值9 t/日=9,000 kg/日。"
      },
      {
        "title": "High Speed 1760mm 10 Tons Per Day Tissue Paper Manufacturing Machine（Made-in-China，Qinyang Guangmao）",
        "url": "https://www.madeinchina.com/mall/show-High-Speed-1760mm-10-Tons-Per-Day-Tissue-Paper-Manufacturing-Machine-Tissue-Paper-Machine-Price-Cost-of-Tissue-Paper-Machine_1226142.html",
        "accessedAt": "2026-12-24",
        "value": 10000,
        "unit": "kg/日",
        "metricType": "vendor_rated_daily_capacity",
        "includedInMedian": true,
        "note": "规格：Capacity 10T/D；可生产卫生纸、餐巾纸等，原纸定量20–40 g/m²；取10,000 kg/日。"
      },
      {
        "title": "Crescent Former Paper Machine Tissue Toilet Paper Jumbo Roll Making Machine（Machinio挂牌）",
        "url": "https://www.machinio.com/listings/102741132-crescent-former-paper-machine-tissue-toilet-paper-roll-making-machine-jumbo-paper-slitting-and-rewinding-machine-in-henan-china",
        "accessedAt": "2026-12-24",
        "value": 40000,
        "unit": "kg/日",
        "metricType": "vendor_rated_daily_capacity",
        "includedInMedian": true,
        "note": "挂牌规格Daily output 15–65 t/d，定量15–40 g/m²；取区间中值40 t/日=40,000 kg/日。交易平台二手/新机挂牌，运行工况未验证。"
      }
    ],
    "contextReferences": [
      {
        "title": "山西云冈纸业TM9新月型高速卫生纸机开机投产（《造纸信息》2024年第7期，知网阅读）",
        "url": "https://read.cnki.net/web/Journal/Article/ZZXX202407027.html",
        "accessedAt": "2026-12-24"
      }
    ]
  },
  {
    "id": "laundry-pods",
    "name": "洗衣凝珠",
    "medianBatchQty": 210000,
    "unit": "颗/班（8小时，设备额定速度中值折算）",
    "representativeValueRange": "84,000–336,000 颗/班（两来源各自区间中点折算后的代表值）",
    "representativeValueMin": 84000,
    "representativeValueMax": 336000,
    "evidenceGrade": "低：仅两家B2B平台设备挂牌，速度/分钟为设备标称；非工厂平均批次，换型、良率、包装速度未计",
    "notes": "中位数=(84,000+336,000)/2=210,000颗/班（偶数个来源取均值）。设备额定产能往往高于实际平均班产，此处是上限型代理；洗衣凝珠品牌代工实际排产常按订单、颜色、香型分批，可能显著小于设备满班产能。",
    "sources": [
      {
        "title": "High Speed Customized Designs Water-Soluble Laundry Detergent Beads Making Machine（Alibaba，CHANGE供应商页）",
        "url": "https://www.alibaba.com/product-detail/High-Speed-Customized-Designs-Water-Soluble_1600700836106.html",
        "accessedAt": "2026-12-24",
        "value": 336000,
        "unit": "颗/班",
        "metricType": "equipment_rated_speed_times_shift",
        "includedInMedian": true,
        "note": "公开属性：8–10排生产，每分钟600–800个；取中值700颗/min×60×8=336,000颗/班。以设备最高档速度作产能代理，实际批次会因配方、模具、换色降低。"
      },
      {
        "title": "Laundry Capsule Forming Filling Packing Machine（Alibaba，FRS供应商页）",
        "url": "https://www.alibaba.com/product-detail/Laundry-Capsule-Forming-Filling-Packing-Machine_62046547886.html",
        "accessedAt": "2026-12-24",
        "value": 84000,
        "unit": "颗/班",
        "metricType": "equipment_rated_speed_times_shift",
        "includedInMedian": true,
        "note": "规格：Packing speed 50–300 pcs/min，腔数1–5，单颗5–100g；取中值175颗/min×60×8=84,000颗/班。"
      }
    ]
  },
  {
    "id": "plastic-bags",
    "name": "塑料垃圾袋/制袋",
    "medianBatchQty": 40800,
    "unit": "只/班（8小时，制袋机速度中值折算）",
    "representativeValueRange": "33,600–40,800 只/班（参与计算的来源代表值33,600、40,800、40,800）",
    "representativeValueMin": 33600,
    "representativeValueMax": 40800,
    "evidenceGrade": "中低：设备厂/供应商公开的制袋速度×8h；不同袋宽、膜厚、是否连卷/抽绳，非实际平均批次",
    "notes": "中位数=40,800只/班。商业上通常按‘卷/箱’售卖（本商品150只/卷）；40,800只/班约折272卷/班，未计入印刷、分卷、装箱、换膜等后道损失。废品/换膜会降低有效产出。",
    "sources": [
      {
        "title": "DFL-500-800型系列电脑点断连卷制袋机（21CP，温州正昌/瑞豪）",
        "url": "https://supply.21cp.com/mechanical/detail/159607588940447744.html",
        "accessedAt": "2026-12-24",
        "value": 40800,
        "unit": "只/班",
        "metricType": "equipment_rated_speed_times_shift",
        "includedInMedian": true,
        "note": "DFL-500/600/700/800生产能力均标30–140 pcs/min；适用于点断连卷垃圾袋。取中值85只/min×60×8=40,800只/班。"
      },
      {
        "title": "Plastic Drawstring Closure Drawtape Bag for Garbage Trash Bag Making Machine CW-1000PG+OR（Made-in-China，Zhejiang Chovyting）",
        "url": "https://www.madeinchina.com/mall/show-Plastic-Drawstring-Closure-Drawtape-Bag-for-Garbage-Trash-Bag-Making-Machine_1017635.html",
        "accessedAt": "2026-12-24",
        "value": 40800,
        "unit": "只/班",
        "metricType": "equipment_rated_speed_times_shift",
        "includedInMedian": true,
        "note": "CW-1000PG+OR抽绳垃圾袋制袋机规格70–100 PCS/MIN；取中值85只/min×60×8=40,800只/班。"
      },
      {
        "title": "3 in 1 Fully Automatic Patch-Handle / Die-cut / Draw-tape Bags Making Machine MSLDD-32（Matila）",
        "url": "https://www.matilataiwan.com/en/products/5e7ebbcaf5884c59a4e273536b7a6e13",
        "accessedAt": "2026-12-24",
        "value": 33600,
        "unit": "只/班",
        "metricType": "equipment_rated_speed_times_shift",
        "includedInMedian": true,
        "note": "MSLDD-32抽绳袋机型速度40–100 bags/min；取中值70只/min×60×8=33,600只/班。抽绳垃圾袋相关，但为多功能三合一机。"
      }
    ]
  },
  {
    "id": "consumer-electronics",
    "name": "消费电子/小家电组装",
    "medianBatchQty": 2368,
    "unit": "件/(线·日)（单条成品组装线日产能代理）",
    "representativeValueRange": "960–24,000 件/(线·日)（参与计算的来源代表值960、2,368、24,000）",
    "representativeValueMin": 960,
    "representativeValueMax": 24000,
    "evidenceGrade": "低-中：企业公开总日产能÷产线数，或单线日产量；涵盖耳机、移动电源、LED灯，自动化程度差异极大",
    "notes": "中位数=2,368件/(线·日)（Dako：38条线、8万–10万台/日，单线区间中值约2,368；与华美兴泰960、HELI 24,000排序后取中位）。这是‘一个成品组装线在一个工作日的产出’代理，不包含SMT主板/在制品批量，也非单张订单排产量。自动化程度、产品复杂度导致跨度25倍，商业上仅作量级参照。",
    "sources": [
      {
        "title": "不只是耳机代工厂，‘创新+智造’让大康科技做出数亿生意？（我爱音频网，2025-07-22）",
        "url": "https://www.52audio.com/archives/246756.html",
        "accessedAt": "2026-12-24",
        "value": 2368,
        "unit": "件/(线·日)",
        "metricType": "company_daily_capacity_per_line",
        "includedInMedian": true,
        "note": "大康科技耳机组装车间共38条生产线，日产能8万–10万台，月产能200万–250万台；按区间折算单线2,105–2,632台/日，取中值约2,368台/(线·日)。属蓝牙耳机成品组装。"
      },
      {
        "title": "‘湘西造’移动电源畅销海外（湖南省工业和信息化厅转载湖南日报，2026-03-30）",
        "url": "https://gxt.hunan.gov.cn/gxt/xxgk_71033/gzdt/dfgz/202603/t20260330_33943810.html",
        "accessedAt": "2026-12-24",
        "value": 960,
        "unit": "件/(线·日)",
        "metricType": "company_daily_capacity_per_line",
        "includedInMedian": true,
        "note": "湖南华美兴泰科技有限公司25条生产线满负荷，企业日产能2.4万台移动电源；24,000÷25=960台/(线·日)。含人机协同装配。"
      },
      {
        "title": "HELI YSO — Home（官网公司产能介绍）",
        "url": "https://www.heliyso.com/bg/home/",
        "accessedAt": "2026-12-24",
        "value": 24000,
        "unit": "件/(线·日)",
        "metricType": "company_daily_capacity_per_line",
        "includedInMedian": true,
        "note": "官网称30条灯线+90条球泡线+80条配件线，年产3亿只，每条线日产24,000只，每线仅1名员工。高度自动化照明产线，取24,000只/(线·日)，是样本中的高值。"
      }
    ]
  },
  {
    "id": "vacuum-flasks",
    "name": "不锈钢真空保温器皿（保温杯/壶）",
    "medianBatchQty": 38334,
    "unit": "只/日（企业级日产能代理）",
    "representativeValueRange": "9,000–60,000 只/日（参与计算的来源代表值9,000、16,667、60,000、60,000）",
    "representativeValueMin": 9000,
    "representativeValueMax": 60000,
    "evidenceGrade": "低：企业公开日产能/月产能推算，多为大型OEM厂；公司级产能而非单批，样本偏向规模型企业",
    "notes": "中位数=(16,667+60,000)/2=38,333.5，取整38,334只/日（排序后中间两值均值）。局限：公司级日/月产能不是单批产量；公开报道多为大厂，不代表行业全体平均。若要设低批量阈值，MOQ口径（约500–3,000只）更接近接单门槛，日产能口径更接近生产饱和度。",
    "sources": [
      {
        "title": "潮州市潮安区维雅康五金实业有限公司（国家大学生就业服务平台企业介绍）",
        "url": "https://ccg.ncss.cn/student/m/jobs/RJiUGLsPtKHPzX7FkKnvrZ/corp.html",
        "accessedAt": "2026-12-24",
        "value": 9000,
        "unit": "只/日",
        "metricType": "company_reported_daily_capacity",
        "includedInMedian": true,
        "note": "企业介绍：7条自动拉伸线、6台真空机等，日产能常态8,000–10,000只、急限可达15,000只以上；取常态区间中值9,000只/日。"
      },
      {
        "title": "BPA Free Stainless Steel Tumbler RK172（Bossgoo，Yongkang Rayko）",
        "url": "http://www.bossgoo.com/product-detail/bpa-free-stainless-steel-tumbler-passed-41461301.html",
        "accessedAt": "2026-12-24",
        "value": 60000,
        "unit": "只/日",
        "metricType": "company_reported_daily_capacity",
        "includedInMedian": true,
        "note": "Supply Ability 60,000 pcs/Day；MOQ 3,000 pcs。取日供应能力60,000只/日；能力上限，不等于实际批产批量。"
      },
      {
        "title": "Zhejiang Bangda Antai Industry Co., Ltd — Canton Fair 365 企业介绍",
        "url": "https://365.cantonfair.org.cn/en-US/shops?id=1889443263",
        "accessedAt": "2026-12-24",
        "value": 60000,
        "unit": "只/日",
        "metricType": "company_reported_daily_capacity",
        "includedInMedian": true,
        "note": "广交会企业页：不锈钢保温杯/壶大厂，日产能超过60,000只（capacity over 60,000 pcs per day）；取60,000只/日作为下限代表值。"
      },
      {
        "title": "大容量1500毫升不锈钢运动水壶产品详情页（Alibaba，永康市易富工贸）",
        "url": "https://www.alibaba.com/product-detail/description/descIframe.html?productId=1601945902042",
        "accessedAt": "2026-12-24",
        "value": 16667,
        "unit": "只/日",
        "metricType": "company_reported_monthly_capacity_divided",
        "includedInMedian": true,
        "note": "产品详情：月产能500,000只；按30天/月折算16,666.7只/日，四舍五入16,667。文中另报常规MOQ 500只（定制颜色/包装1,000只，库存颜色100只），说明MOQ远低于日产能。"
      }
    ]
  },
  {
    "id": "footwear",
    "name": "运动鞋服/鞋类定制（新锐品牌小批量段）",
    "medianBatchQty": 750,
    "unit": "双/(款·色)（新客定制MOQ代理）",
    "representativeValueRange": "500–750 双/款·色（参与计算的来源代表值500、750、750；原始MOQ区间400–1,000）",
    "representativeValueMin": 500,
    "representativeValueMax": 750,
    "evidenceGrade": "低：鞋业 sourcing 指南与工厂/平台MOQ，不是平均实际产量；以新锐品牌小批量定制段为主",
    "notes": "中位数=750双/(款·色)。MOQ是工厂愿意接单的下限，不是平均实际生产批量；实际大货订单常高于MOQ（如JIJIA中型厂600–1,500、大型厂1,000–3,000+）。本值只适合新锐品牌新开款式的0点下限参考，且服装与鞋类不可混用同一基线。",
    "sources": [
      {
        "title": "Low MOQ Shoe Manufacturing in China: What Is Realistic in 2026（JIJIA.GZ，2026-09-04）",
        "url": "https://jijiashoe.com/low-moq-shoe-manufacturing-china/",
        "accessedAt": "2026-12-24",
        "value": 500,
        "unit": "双/款·色",
        "metricType": "moq_proxy",
        "includedInMedian": true,
        "note": "文章按工厂档位给MOQ：创业友好厂400–600双/色、中型600–1,500双、大型出口1,000–3,000+双；真实定制低于300双在经济上不可行。取新锐品牌常对接的创业友好档400–600中值500双/(款·色)。"
      },
      {
        "title": "OEM ODM 男士缓震轻便运动鞋产品页与供应商问答（Alibaba，BISHENGMA SHOES／石狮市百盛玛鞋业）",
        "url": "https://www.alibaba.com/product-detail/OEM-ODM-Men-s-lace-up_1601959214553.html",
        "accessedAt": "2026-12-24",
        "value": 750,
        "unit": "双/款·色",
        "metricType": "moq_proxy",
        "includedInMedian": true,
        "note": "该制造商Q&A：现有款式每色200–300双；全新OEM/ODM款式每款500–1,000双。对新型跑鞋取全新开发口径500–1,000的中值750双/款。工厂宣称30余年经验，平台挂牌信息未独立核验。"
      },
      {
        "title": "Sourcing Shoes From China: A Guide for Dropshippers（HyperSKU，2026-09-03）",
        "url": "https://www.hypersku.com/blog/sourcing-shoes-from-china/",
        "accessedAt": "2026-12-24",
        "value": 750,
        "unit": "双/款·色",
        "metricType": "moq_proxy",
        "includedInMedian": true,
        "note": "文章称批发买家通常每款需500–1,000双才会被工厂认真接单，否则转向小单/代发；取中值750双/款。属采购指南观察，不是官方统计。"
      }
    ]
  },
  {
    "id": "industrial-alcohols",
    "name": "工业乙醇/无水乙醇（发酵罐批次口径）",
    "medianBatchQty": 550000,
    "unit": "L/批（发酵液/发酵罐有效容积代理）",
    "representativeValueRange": "500,000–600,000 L/批（来源代表值500,000、600,000）",
    "representativeValueMin": 500000,
    "representativeValueMax": 600000,
    "evidenceGrade": "中低：学术设计选型+政府环评工艺参数，仅2个来源；为发酵罐容积/发酵液，不是无水乙醇成品质量",
    "notes": "中位数=(500,000+600,000)/2=550,000 L/批。该数值是发酵罐有效容积/成熟醪体积，不是每批得到550 m³无水乙醇；后续蒸馏、分子筛脱水可能连续运行，收率、酒分均未折算。只可作为酒精发酵端的批容量量级，不能直接等同成品乙醇订单吨数。",
    "sources": [
      {
        "title": "Liang Shujun thesis — fuel ethanol plant design, §5.2.3 Volume of fermentation tank（Theseus）",
        "url": "https://www.theseus.fi/bitstream/handle/10024/344445/Liang_shujun.pdf?isAllowed=y&sequence=2",
        "accessedAt": "2026-12-24",
        "value": 500000,
        "unit": "L/批",
        "metricType": "fermenter_volume_proxy",
        "includedInMedian": true,
        "note": "论文§5.2.3称中型/大型发酵罐容积通常100–500 m³，并按工厂产能选取500 m³罐；以选取的500 m³/罐作为单罐批次容积代理=500,000 L。为设计选型，非实测平均装料量。"
      },
      {
        "title": "酒精发酵工艺改进公开附件（临沂市行政审批服务局）：单罐有效容积600m³、共10罐、年产酒精8万吨",
        "url": "http://xzsp.linyi.gov.cn/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1561852976&wbfileid=2982667",
        "accessedAt": "2026-12-24",
        "value": 600000,
        "unit": "L/批",
        "metricType": "fermenter_volume_proxy",
        "includedInMedian": true,
        "note": "附件载明发酵罐单罐有效容积600 m³，共10个罐；生产300天、发酵周期60h，需日处理发酵醪约2,217 t；取单罐有效容积600 m³=600,000 L/批。属企业工艺改进公开参数。"
      }
    ]
  },
  {
    "id": "resins-plastics",
    "name": "合成树脂与工程塑料（环氧树脂/改性尼龙）",
    "medianBatchQty": 8000,
    "unit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
    "representativeValueRange": "6,000–20,000 kg/批（参与计算的来源代表值6,000、8,000、20,000）",
    "representativeValueMin": 6000,
    "representativeValueMax": 20000,
    "evidenceGrade": "中：环氧树脂有政府环评明确的单批产量；PA66复配料为设备产能×8h；两类工艺不宜完全混同",
    "notes": "中位数=8,000 kg。p-3008环氧树脂与政府环评6–10 t/批直接吻合；p-3004 PA66+30%GF为改性造粒，公开环评/设备数据只给连续产能，故只能用6,000 kg/班左右的设备能力代理。两者共用同一行业数值是粗粒度近似，若系统需严格阈值建议拆成‘环氧间歇批量’与‘PA66复配班产’两套。",
    "sources": [
      {
        "title": "淄博市电子级无卤环氧树脂项目环境影响报告公开节选（G300/G26/G240/G5601批次生产参数）",
        "url": "https://epb.zibo.gov.cn/gongkai/channel_c_5f9fa491ab327f36e4c13066_n_1605682663.2363/doc_69787e0269d516b4fac7a729_ca61e99bd0af1c9776f0656b9cadf7ce.pdf",
        "accessedAt": "2026-12-24",
        "value": 8000,
        "unit": "kg/批",
        "metricType": "site_eia_batch_quantity",
        "includedInMedian": true,
        "note": "环评设备匹配分析：G300/G26共用一个10 m³反应槽，批次间歇生产、批次产能均为10 t；G240/G5601共用6 m³搅拌槽，批次产能均为6 t。取两档批量6–10 t中值8 t=8,000 kg/批。"
      },
      {
        "title": "Epoxy Resin Making Plant & Machine（IndiaMart，Labh Epoxy Resin）",
        "url": "https://www.indiamart.com/proddetail/epoxy-resin-making-plant-machine-2851270312312.html",
        "accessedAt": "2026-12-24",
        "value": 20000,
        "unit": "kg/批",
        "metricType": "vendor_batch_capacity",
        "includedInMedian": true,
        "note": "挂牌规格 Capacity: Up to 20 tons per batch；取上限20,000 kg/批。为供应商宣称的最大批次能力，证据弱于环评。"
      },
      {
        "title": "Engineering Plastic Compounding — Jwell Machinery（双螺杆混炼造粒机型表）",
        "url": "https://www.jwellplate.com/solution/engineering-plastic-compounding/",
        "accessedAt": "2026-12-24",
        "value": 6000,
        "unit": "kg/班",
        "metricType": "equipment_capacity_times_shift",
        "includedInMedian": true,
        "note": "CJWH65/75/95产量分别300–800、500–1,000、800–1,500 kg/h；取中位机型CJWH75区间中值750 kg/h×8h=6,000 kg/班。用于PA66等工程塑料填充、增强、阻燃改性造粒的产能代理，并非单批投料。"
      }
    ]
  },
  {
    "id": "solder-paste",
    "name": "无铅锡膏/电子焊接材料",
    "medianBatchQty": 275,
    "unit": "kg/批（成品锡膏）",
    "representativeValueRange": "50–500 kg/批（两家环评实际/设计批量；中位275）",
    "representativeValueMin": 50,
    "representativeValueMax": 500,
    "evidenceGrade": "中：政府环评/竣工环保验收公开的批次产出或设计批量；两家企业规模差异约10倍，仅2来源",
    "notes": "中位数=(50+500)/2=275 kg/批（偶数来源取均值）。换算：按商品500g/罐，275 kg相当于550罐/批（理论值，不计损耗）。局限：只有两家，50 vs 500差异反映设备规模和产品系列不同；无全国行业平均批次统计，研发小试、连续式大产线不在口径内。",
    "sources": [
      {
        "title": "云锡新材料（苏州）新建生产电子专用材料及研发项目环境影响报告书公开节选（表3.1-5、表3.3-3/3.3-4）",
        "url": "http://www.szxc.gov.cn/szxcrmzf/tzgg/202507/295eb413559d416485a4269067119668/files/f4a78b9259e24cf896c632c568ad4c99.pdf",
        "accessedAt": "2026-12-24",
        "value": 500,
        "unit": "kg/批",
        "metricType": "site_eia_batch_quantity",
        "includedInMedian": true,
        "note": "报告书公开单批次生产量/物料平衡：主产品J系列锡膏约500 kg/批次，A系列约400 kg/批次（均为500g宽嘴聚乙烯罐包装）；取主力J系列500 kg/批作该企业代表值，另保留A系列400 kg/批作参考。"
      },
      {
        "title": "亿铖达焊锡制造（昆山）有限公司锡膏项目竣工环境保护验收监测报告（2018，公开节选）",
        "url": "https://www.ks.gov.cn/kss/ueditor/jsp/upload/file/20181109/1541746077476065462.pdf",
        "accessedAt": "2026-12-24",
        "value": 50,
        "unit": "kg/批",
        "metricType": "site_actual_batch_quantity",
        "includedInMedian": true,
        "note": "验收报告实际运行：2台真空搅拌机，每批生产能力50 kg/桶，平均每天生产3.5批，一年可产锡膏96 t/a（设计120 t/a）。取50 kg/批。属实际运行数据。"
      }
    ],
    "contextReferences": [
      {
        "title": "Kunshan TVOR 昆山泰威尔电子科技 — electronica China exhibitor profile（焊锡膏月产能超100吨）",
        "url": "https://onlinecatalogue.electronicachina.com.cn/journal/exhibitor/3635",
        "accessedAt": "2026-12-24"
      }
    ]
  },
  {
    "id": "bearings",
    "name": "轴承制造（深沟球/滚动轴承）",
    "medianBatchQty": 5760,
    "unit": "套/班（8小时，装配线/产线节拍产能代理）",
    "representativeValueRange": "2,520–9,600 套/班（参与计算的来源代表值2,520、5,760、9,600）",
    "representativeValueMin": 2520,
    "representativeValueMax": 9600,
    "evidenceGrade": "中低：公开产线节拍×8h；专利为滚针轴承装配设备、百科为二手企业介绍；属于设备产能，非实际批单或MOQ",
    "notes": "中位数=5,760套/班。重要局限：这是高速产线的节拍产能，不是轴承行业‘平均每批订单产量’；公开B2B报价常见6205定制MOQ约500–1,000只，说明实际接单/批次往往远低于满班产能。若用于低批量可疑标记，建议优先看相对同型号历史订单或MOQ，不宜将5,760套/班当硬门槛。",
    "sources": [
      {
        "title": "5秒！P5ZV3，洛轴再提‘球’产品质量标准！（洛阳LYC生产线报道转载，2019-08-07）",
        "url": "https://www.dyzv-bearing.com/newshyshow.php?titleid=89390&name=%e8%a1%8c%e4%b8%9a%e6%96%b0%e9%97%bb",
        "accessedAt": "2026-12-24",
        "value": 5760,
        "unit": "套/班",
        "metricType": "equipment_takt_capacity",
        "includedInMedian": true,
        "note": "两条磨装复式线（6204、6205系列高精度轴承）全线设计节拍5秒产出一套成品，年产量约600万套；8h=28,800s÷5=5,760套/班。直接覆盖6205系列，为设计节拍而非实际平均班产。"
      },
      {
        "title": "外圈双挡边滚针轴承的全自动装配设备（实用新型CN213053620U，万向钱潮/万向集团）",
        "url": "https://www.izhuanli.com/patentservice/CN201921909485.0.html",
        "accessedAt": "2026-12-24",
        "value": 2520,
        "unit": "套/班",
        "metricType": "equipment_takt_capacity",
        "includedInMedian": true,
        "note": "专利摘要：设备生产节拍10秒/件，每班可自动生产2,520个，年产226.8万个；按8h折算一致。零件为滚针轴承，不是6205深沟球，仅作轴承自动装配产能类比。"
      },
      {
        "title": "临清鸣鹤精密机械制造有限公司（百度百科企业条目）",
        "url": "https://baike.baidu.com/item/%E4%B8%B4%E6%B8%85%E9%B8%A3%E9%B9%A4%E7%B2%BE%E5%AF%86%E6%9C%BA%E6%A2%B0%E5%88%B6%E9%80%A0%E6%9C%89%E9%99%90%E5%85%AC%E5%8F%B8?bst=1791551321.ebe204e64f29f9eb",
        "accessedAt": "2026-12-24",
        "value": 9600,
        "unit": "套/班",
        "metricType": "equipment_takt_capacity",
        "includedInMedian": true,
        "note": "条目称该企业深沟球轴承自动化线每3秒生产1套成品，折算8h=9,600套/班。属百科二手资料（转述企业/媒体），非一手审计数据，可信度较低。"
      }
    ]
  },
  {
    "id": "fasteners",
    "name": "紧固件（螺栓冷镦）",
    "medianBatchQty": 43200,
    "unit": "只/班（8小时，冷镦机额定速度中值折算）",
    "representativeValueRange": "21,600–67,200 只/班（参与计算的来源代表值21,600、43,200、67,200）",
    "representativeValueMin": 21600,
    "representativeValueMax": 67200,
    "evidenceGrade": "低-中：冷镦/螺栓成型机设备额定产能×8h；未计换模、搓丝、热处理、表面处理、检验，非实际平均批次",
    "notes": "中位数=43,200只/班。按商品100只/盒折算约432盒/班（仅冷镦工序，未计后续搓丝/钝化/检验损耗）。B2B市场既有1,000只、10,000只等MOQ，与设备产能差异显著；该基线是‘设备满班能产多少’，不是‘通常一单下多少’。",
    "sources": [
      {
        "title": "Hex Flange Bolt Former Machine D10-220 Cold Forging Machine（Made-in-China，湖北腾丰机械）",
        "url": "https://www.madeinchina.com/mall/show-Hex-Flange-Bolt-Former-Machine-High-Quality-Screw-Making-Machine-Cold-Forging_317093.html",
        "accessedAt": "2026-12-24",
        "value": 21600,
        "unit": "只/班",
        "metricType": "equipment_rated_speed_times_shift",
        "includedInMedian": true,
        "note": "规格：40–50 PCS/Min（D10-220，适用外径/螺栓成型）；取中值45只/min×60×8=21,600只/班。仅冷镦成型工序产能。"
      },
      {
        "title": "Factory Price High Capacity Six-Station Cold Heading Machine for Hex Nuts/Bolts（Alibaba，广东宇海机械）",
        "url": "https://www.alibaba.com/product-detail/Factory-Price-High-Capacity-Six-Station_1601008549320.html",
        "accessedAt": "2026-12-24",
        "value": 67200,
        "unit": "只/班",
        "metricType": "equipment_rated_speed_times_shift",
        "includedInMedian": true,
        "note": "页面标题标120–160个/分钟高速六工位冷锻机，规格表另列TNF8B6S 160–200 pcs/min。取标题区间中值140只/min×60×8=67,200只/班（若用160–200则更高，中位数不受影响）。为供应商宣称产能。"
      },
      {
        "title": "Automatic Cold Bolt Forming Machine MF8-80B（Bossgoo，Guangdong youcheng供应商页）",
        "url": "https://www.bossgoo.com/product-detail/automatic-cold-bolt-forming-machine-3-66107633.html",
        "accessedAt": "2026-12-24",
        "value": 43200,
        "unit": "只/班",
        "metricType": "equipment_rated_speed_times_shift",
        "includedInMedian": true,
        "note": "规格：Model MF8-80B，Capacity 90 Pcs/Minute (Max.)；90×60×8=43,200只/班。为最大值而非持续平均值。"
      }
    ]
  },
  {
    "id": "stainless-strip",
    "name": "不锈钢冷轧卷/精密带材",
    "medianBatchQty": 6000,
    "unit": "kg/卷（冷轧不锈钢卷，按卷重作批次代理）",
    "representativeValueRange": "5,500–6,500 kg/卷（参与计算的来源代表值5,500、6,000、6,500；原始区间3–8 t/卷）",
    "representativeValueMin": 5500,
    "representativeValueMax": 6500,
    "evidenceGrade": "中低：钢企案例与供应商挂牌的卷重，贸易商样本；冷轧卷不等同于分条后精密小卷",
    "notes": "中位数=6,000 kg/卷。关键错配：本商品p-3001是0.2mm×300mm精密带材，商品描述支持‘卷重50–200kg按需分条’，是钢厂/贸易商大卷经分条后的下游小卷。此处6,000kg是冷轧钢卷的整卷重量代理；若按分条小卷下单，实际经济批量远小于此，不能直接拿6,000kg当零售/分条订单的最低合理量。",
    "sources": [
      {
        "title": "Germany Chemical Equipment Project – Successful Supply of AISI 316L Cold Rolled Stainless Steel Coils（ShanXi TaiGang案例页，2026-01-27）",
        "url": "https://www.tiscostainless-steel.com/cases/germany-chemical-equipment-project-successful-supply-of-aisi-316l-cold-rolled-stainless-steel-coils-46236.html",
        "accessedAt": "2026-12-24",
        "value": 6000,
        "unit": "kg/卷",
        "metricType": "vendor_coil_weight",
        "includedInMedian": true,
        "note": "案例规格：AISI 316L冷轧卷，厚度0.6–1.5 mm、宽1000/1250 mm，Coil Weight 5–7 MT；取中值6 MT=6,000 kg/卷。为供应商项目案例，非行业普查。"
      },
      {
        "title": "Direct Manufacturer Customized ASTM Hot Rolled Cold Rolled 304 Stainless Steel Coil（Alibaba供应商页）",
        "url": "https://www.alibaba.com/product-detail/Direct-Manufacturer-Customized-ASTM-Hot-Rolled_1600450811821.html",
        "accessedAt": "2026-12-24",
        "value": 5500,
        "unit": "kg/卷",
        "metricType": "vendor_coil_weight",
        "includedInMedian": true,
        "note": "属性：Thickness 0.12–1.0mm，Coil Weight 3–8 Tons，MOQ 5 Tons；取卷重区间中值5.5 t=5,500 kg/卷。挂牌覆盖304/316L等，贸易商宣称。"
      },
      {
        "title": "304/316 Stainless Steel Sheet Coil Manufacturer（EveryChina，供应商挂牌页）",
        "url": "https://rolledstainlesssteelsheet.sell.everychina.com/p-113224934-304-316-stainless-steel-sheet-coil-manufacturer.html",
        "accessedAt": "2026-12-24",
        "value": 6500,
        "unit": "kg/卷",
        "metricType": "vendor_coil_weight",
        "includedInMedian": true,
        "note": "属性：Coil weight 5–8 ton or as client requirement；取中值6.5 t=6,500 kg/卷。贸易商页面，可定制说明卷重是规格变量。"
      }
    ]
  },
  {
    "id": "aluminum-plate",
    "name": "铝板/铝中厚板",
    "medianBatchQty": 9000,
    "unit": "kg/单（铝板起订量MOQ代理）",
    "representativeValueRange": "8,000–10,000 kg/单（参与计算的来源代表值8,000、10,000）",
    "representativeValueMin": 8000,
    "representativeValueMax": 10000,
    "evidenceGrade": "低：仅两家官方站点MOQ口径（均明泰铝业），非行业平均批量；实际订单可远大于起订量",
    "notes": "中位数=(8,000+10,000)/2=9,000 kg/单。这是两家同公司官方口径的MOQ代理，不是平均每批产量。明泰其他官方文章称可承接3–2000吨或8–5000吨订单，反映实际订单批量跨度可达数千吨；故9,000kg应视为‘常见公开起订下限’，对大型直供订单显著偏低。另7075-T6航空铝板可能需要更严格认证与小炉批，公开数据未单独覆盖。",
    "sources": [
      {
        "title": "你们的起定量是多少，少于起定量怎么办？（河南明泰铝业官方问答，2017-03-21）",
        "url": "https://m.mt5052lb.com/problem/264.html",
        "accessedAt": "2026-12-24",
        "value": 8000,
        "unit": "kg/单",
        "metricType": "vendor_moq",
        "includedInMedian": true,
        "note": "明泰铝业答复：产品按重量计算，每次起订量8吨；小于8吨在1–3吨范围内可查官网现货商城。取8 t=8,000 kg/单作为MOQ代理。"
      },
      {
        "title": "明泰铝业｜6061-O态铝板 工厂直销（官方产品页，2026-06-10）",
        "url": "https://hngymt.cn/lvbananli/1860.html",
        "accessedAt": "2026-12-24",
        "value": 10000,
        "unit": "kg/单",
        "metricType": "vendor_moq",
        "includedInMedian": true,
        "note": "页面：起订量10吨起订，工厂直发；规格厚度0.3–500mm、宽500–2650mm；年产能160万吨。取10 t=10,000 kg/单。为6061-O铝板，不是本商品7075-T6航空板，仅作铝板行业代理。"
      }
    ]
  }
];

/**
 * 商品校准映射：每商品输出 { industryId, medianBatchQty(原始行业中位), medianUnit(原始单位), orderUnit:'件', conversionFactor(每件含多少个中位基准单位|null),
 *   calibrated, calibrationNote, confidence, baselineBatchQty(换算为订单单位「件」后的批基线；未校准=null), researchBaselineBatchQty(调研原值) }
 */
export const PRODUCT_INDUSTRY_MAP = {
  "p-1001": {
    "title": "智利车厘子 3J级 顺丰冷链",
    "sourceCategoryId": "cat-fresh",
    "industryId": "fresh-produce",
    "medianBatchQty": 50400,
    "medianUnit": "kg/班（8小时包装或分选量）",
    "researchBaselineBatchQty": 50400,
    "orderUnit": "件",
    "conversionFactor": 1,
    "calibrated": true,
    "calibrationNote": "规格「2斤装」字面可证：1 件 = 2斤 = 1 kg；行业 生鲜果蔬（车厘子/蓝莓/小番茄） 中位 50400 kg/班（8小时包装或分选量） ÷ 1 kg/件 ≈ 50400 件/批。规格校准：2斤装→50400 件(×1 kg)；5斤装→20160 件(×2.5 kg)",
    "confidence": "high",
    "baselineBatchQty": 50400,
    "unit": "kg/班（8小时包装或分选量）",
    "note": "继承生鲜果蔬行业中位数50,400 kg/班；包装规格2斤装=约1kg，5斤装=约2.5kg。计划批量若以盒/件计，应先按净重折算为kg再比较；该基线来自包装/分选线产能代理，非实际车厘子平均批次。"
  },
  "p-1002": {
    "title": "云南蓝莓 大果 125g×4 盒",
    "sourceCategoryId": "cat-fresh",
    "industryId": "fresh-produce",
    "medianBatchQty": 50400,
    "medianUnit": "kg/班（8小时包装或分选量）",
    "researchBaselineBatchQty": 50400,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位 50,400 kg/班 以质量计，商品规格只写「4 盒装 / 8 盒装」未在规格字段标注每件净重（标题提及 125g×4 盒但 8 盒装需外推），保守不校准，待运营校准。。规格校准：4 盒装→未校准；8 盒装→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "kg/班（8小时包装或分选量）",
    "note": "继承生鲜果蔬行业50,400 kg/班；本商品一件4盒×125g=0.5kg，理论约100,800件/班当量。基线来源包含蓝莓色选设备产能（5.4–7.2t/h），但未验证该商品产地实际批量。"
  },
  "p-1003": {
    "title": "有机小番茄 500g",
    "sourceCategoryId": "cat-fresh",
    "industryId": "fresh-produce",
    "medianBatchQty": 50400,
    "medianUnit": "kg/班（8小时包装或分选量）",
    "researchBaselineBatchQty": 50400,
    "orderUnit": "件",
    "conversionFactor": 0.5,
    "calibrated": true,
    "calibrationNote": "规格「500g」字面可证：1 件 = 500g = 0.5 kg；行业 生鲜果蔬（车厘子/蓝莓/小番茄） 中位 50400 kg/班（8小时包装或分选量） ÷ 0.5 kg/件 ≈ 100800 件/批。规格校准：500g→100800 件(×0.5 kg)；1kg→50400 件(×1 kg)",
    "confidence": "high",
    "baselineBatchQty": 100800,
    "unit": "kg/班（8小时包装或分选量）",
    "note": "继承生鲜果蔬行业50,400 kg/班；一件0.5kg，折约100,800件/班当量。来源主要是苹果包装线与蓝莓分选机，小番茄仅见于BBC设备适用品类，证据为类比代理。"
  },
  "p-1004": {
    "title": "五常大米 稻花香2号 当季新米",
    "sourceCategoryId": "cat-staple",
    "industryId": "rice-milling",
    "medianBatchQty": 200000,
    "medianUnit": "kg/日（成品大米）",
    "researchBaselineBatchQty": 200000,
    "orderUnit": "件",
    "conversionFactor": 5,
    "calibrated": true,
    "calibrationNote": "规格「5kg」字面可证：1 件 = 5kg = 5 kg；行业 大米加工（成品米） 中位 200000 kg/日（成品大米） ÷ 5 kg/件 ≈ 40000 件/批。规格校准：5kg→40000 件(×5 kg)；10kg→20000 件(×10 kg)",
    "confidence": "high",
    "baselineBatchQty": 40000,
    "unit": "kg/日（成品大米）",
    "note": "继承大米加工行业中位数200,000 kg成品米/日；对应5kg装约40,000袋/日当量（未计包装损耗）。来源为新建/既有米厂设计日产能，非单个五常品牌实测平均批产。"
  },
  "p-1005": {
    "title": "压榨一级花生油 5L",
    "sourceCategoryId": "cat-staple",
    "industryId": "edible-oil",
    "medianBatchQty": 10500,
    "medianUnit": "kg/日（精炼油，设备日处理量代理）",
    "researchBaselineBatchQty": 10500,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位以 kg/日 计（质量），商品规格为 5L / 5L×2 桶（体积）；kg 与 L 换算需油脂密度假设，不臆造，待运营校准。。规格校准：5L→未校准；5L×2 桶→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "kg/日（精炼油，设备日处理量代理）",
    "note": "继承食用油行业中位数10,500 kg/日；该行业按中小型精炼机组日产能代理，非单批次压榨/灌装产量。5L装按油脂密度约0.92kg/L折约4.6kg/桶，约为2,283桶/日当量；实际压榨与精炼批量不同，仅供参考。"
  },
  "p-1006": {
    "title": "手工挂面 900g×3 袋",
    "sourceCategoryId": "cat-staple",
    "industryId": "wheat-noodles",
    "medianBatchQty": 6350,
    "medianUnit": "kg/日（挂面成品，按12小时生产）",
    "researchBaselineBatchQty": 6350,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位 6,350 kg/日 以质量计，规格只写「3 袋 / 6 袋」未标单袋净重（标题含 900g×3 袋需外推 6 袋装），保守不校准，待运营校准。。规格校准：3 袋→未校准；6 袋→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "kg/日（挂面成品，按12小时生产）",
    "note": "继承挂面行业中位数6,350 kg/日（两个环评设计值6,000和6,700的均值）；一件2.7kg，约折2,352件/日当量。来源是县级工厂环评设计产能，样本小。"
  },
  "p-1007": {
    "title": "希腊风味酸奶 200g×12 盒",
    "sourceCategoryId": "cat-snack",
    "industryId": "yogurt-dairy",
    "medianBatchQty": 1500,
    "medianUnit": "L/批（发酵或批次处理罐有效容量代理）",
    "researchBaselineBatchQty": 1500,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位 1,500 L/批 是发酵罐容积（体积），商品规格为「12 盒 / 24 盒」且未标每盒净重；g→L 需密度且缺单件净重，不臆造，待运营校准。。规格校准：12 盒→未校准；24 盒→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "L/批（发酵或批次处理罐有效容量代理）",
    "note": "继承酸奶/乳品发酵行业1,500 L/批（罐批容量）；一件200g×12=2.4kg≈2.4L，约625件/批当量。设备容量不等于乳企实际投料或成品产出，仅作量级参考。"
  },
  "p-1008": {
    "title": "每日坚果 25g×30 包",
    "sourceCategoryId": "cat-snack",
    "industryId": "nuts-snacks",
    "medianBatchQty": 100,
    "medianUnit": "kg/批（熟制坚果，单锅/单批次）",
    "researchBaselineBatchQty": 100,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位 100 kg/批 以质量计，规格只写「30 包 / 60 包」未标单包净重，不能确证换算，待运营校准。。规格校准：30 包→未校准；60 包→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "kg/批（熟制坚果，单锅/单批次）",
    "note": "继承坚果炒货行业100 kg/批（烘烤设备单批容量）；一件25g×30=0.75kg，约133件/批当量。多种坚果需分别烘烤后混合包装，公开设备批量未覆盖混配包装批量。"
  },
  "p-1009": {
    "title": "手撕吐司面包 400g",
    "sourceCategoryId": "cat-snack",
    "industryId": "bakery",
    "medianBatchQty": 6000,
    "medianUnit": "kg面团/班（8小时，设备额定产能折算）",
    "researchBaselineBatchQty": 6000,
    "orderUnit": "件",
    "conversionFactor": 0.4,
    "calibrated": true,
    "calibrationNote": "规格「400g」字面可证：1 件 = 400g = 0.4 kg；行业 烘焙面包（工业面包线） 中位 6000 kg面团/班（8小时，设备额定产能折算） ÷ 0.4 kg/件 ≈ 15000 件/批。规格校准：400g→15000 件(×0.4 kg)；800g→7500 件(×0.8 kg)",
    "confidence": "high",
    "baselineBatchQty": 15000,
    "unit": "kg面团/班（8小时，设备额定产能折算）",
    "note": "继承烘焙面包行业6,000 kg面团/班（工业线额定产能×8h）。一件400g，理论约15,000件/班当量；未扣烘烤失水、冷却、包装损耗，小型烘焙坊不适用。"
  },
  "p-1010": {
    "title": "原木抽纸 3 层 100 抽 24 包",
    "sourceCategoryId": "cat-home",
    "industryId": "tissue-paper",
    "medianBatchQty": 10000,
    "medianUnit": "kg/日（卫生纸/生活用纸原纸）",
    "researchBaselineBatchQty": 10000,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位 10,000 kg/日 是原纸日产能代理（质量/日），规格只写「24 包 / 48 包」未标成品重量且原纸→成品有损耗，不校准，待运营校准。。规格校准：24 包→未校准；48 包→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "kg/日（卫生纸/生活用纸原纸）",
    "note": "继承生活用纸行业10,000 kg/日（造纸机日产能代理）；一件24包成品重量未在商品页精确披露，无法仅凭件数折算为原纸kg。原纸到抽纸加工会有分切、折叠、包装损耗，基线不直接等于成品箱数。"
  },
  "p-1011": {
    "title": "洗衣凝珠 8g×52 颗",
    "sourceCategoryId": "cat-home",
    "industryId": "laundry-pods",
    "medianBatchQty": 210000,
    "medianUnit": "颗/班（8小时，设备额定速度中值折算）",
    "researchBaselineBatchQty": 210000,
    "orderUnit": "件",
    "conversionFactor": 52,
    "calibrated": true,
    "calibrationNote": "规格「52 颗」字面可证：1 件含 52 颗；行业 洗衣凝珠 中位 210000 颗/班（8小时，设备额定速度中值折算） ÷ 52 颗/件 ≈ 4038 件/批。规格校准：52 颗→4038 件(×52 颗)；104 颗→2019 件(×104 颗)",
    "confidence": "high",
    "baselineBatchQty": 4038,
    "unit": "颗/班（8小时，设备额定速度中值折算）",
    "note": "继承洗衣凝珠行业210,000颗/班（两家设备速度中值×8h后取均值）；一件52颗，约4,038件/班当量。为设备标称满班产能，实际订单换色/换香会让有效批量更小。"
  },
  "p-1012": {
    "title": "厨房垃圾袋 加厚 150 只",
    "sourceCategoryId": "cat-home",
    "industryId": "plastic-bags",
    "medianBatchQty": 40800,
    "medianUnit": "只/班（8小时，制袋机速度中值折算）",
    "researchBaselineBatchQty": 40800,
    "orderUnit": "件",
    "conversionFactor": 150,
    "calibrated": true,
    "calibrationNote": "规格「150 只」字面可证：1 件含 150 只；行业 塑料垃圾袋/制袋 中位 40800 只/班（8小时，制袋机速度中值折算） ÷ 150 只/件 ≈ 272 件/批。规格校准：150 只→272 件(×150 只)；300 只→136 件(×300 只)",
    "confidence": "high",
    "baselineBatchQty": 272,
    "unit": "只/班（8小时，制袋机速度中值折算）",
    "note": "继承塑料垃圾袋行业40,800只/班（3款制袋机速度中值×8h的中位）；一件/卷150只，约272件/班当量。仅制袋工序，不含分卷、装箱、印刷损耗。"
  },
  "p-1013": {
    "title": "无线蓝牙耳机 半入耳式",
    "sourceCategoryId": "cat-digital",
    "industryId": "consumer-electronics",
    "medianBatchQty": 2368,
    "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
    "researchBaselineBatchQty": 2368,
    "orderUnit": "件",
    "conversionFactor": 1,
    "calibrated": true,
    "calibrationNote": "蓝牙耳机按「件」计，与消费电子行业中位单位「件/(线·日)」同量纲（1 件=1 件成品），无包装倍数；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批。规格校准：标准版→2368 件(×1 件)；降噪版→2368 件(×1 件)",
    "confidence": "medium",
    "baselineBatchQty": 2368,
    "unit": "件/(线·日)（单条成品组装线日产能代理）",
    "note": "继承消费电子行业2,368件/(线·日)（成品组装线日产出代理）；来源以TWS耳机组装厂为主，产品形态较接近。但非单张订单批量，半入耳式与ANC头戴式工艺复杂度不同。"
  },
  "p-1014": {
    "title": "主动降噪头戴式耳机",
    "sourceCategoryId": "cat-digital",
    "industryId": "consumer-electronics",
    "medianBatchQty": 2368,
    "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
    "researchBaselineBatchQty": 2368,
    "orderUnit": "件",
    "conversionFactor": 1,
    "calibrated": true,
    "calibrationNote": "头戴式耳机按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批。规格校准：曜石黑→2368 件(×1 件)；月光白→2368 件(×1 件)",
    "confidence": "medium",
    "baselineBatchQty": 2368,
    "unit": "件/(线·日)（单条成品组装线日产能代理）",
    "note": "继承消费电子行业2,368件/(线·日)；ANC头戴式结构更复杂，单线日产能可能低于TWS耳机，公开数据不足以单独建模。建议只作宽区间量级参考。"
  },
  "p-1015": {
    "title": "316 不锈钢保温杯 500ml",
    "sourceCategoryId": "cat-digital",
    "industryId": "vacuum-flasks",
    "medianBatchQty": 38334,
    "medianUnit": "只/日（企业级日产能代理）",
    "researchBaselineBatchQty": 38334,
    "orderUnit": "件",
    "conversionFactor": 1,
    "calibrated": true,
    "calibrationNote": "保温杯规格 500ml/750ml 是容量而非包装数量；1 件=1 只成品，与行业中位单位「只/日」同量纲；行业 不锈钢真空保温器皿（保温杯/壶） 中位 38334 只/日（企业级日产能代理） ÷ 1 只/件 ≈ 38334 件/批。规格校准：500ml→38334 件(×1 只)；750ml→38334 件(×1 只)",
    "confidence": "medium",
    "baselineBatchQty": 38334,
    "unit": "只/日（企业级日产能代理）",
    "note": "继承不锈钢真空保温器皿行业38,334只/日（企业级日产能中位）；其为公司产能代理，不是单批。若关注低批量订单，可同时参考公开MOQ约500–3,000只，后者远低于日产能。"
  },
  "p-1016": {
    "title": "轻量缓震跑步鞋",
    "sourceCategoryId": "cat-sport",
    "industryId": "footwear",
    "medianBatchQty": 750,
    "medianUnit": "双/(款·色)（新客定制MOQ代理）",
    "researchBaselineBatchQty": 750,
    "orderUnit": "件",
    "conversionFactor": 1,
    "calibrated": true,
    "calibrationNote": "跑鞋 1 件=1 双，与行业中位单位「双/(款·色)」同量纲（行业值为新锐定制 MOQ 代理）；行业 运动鞋服/鞋类定制（新锐品牌小批量段） 中位 750 双/(款·色)（新客定制MOQ代理） ÷ 1 双/件 ≈ 750 件/批。规格校准：40 码→750 件(×1 双)；42 码→750 件(×1 双)",
    "confidence": "medium",
    "baselineBatchQty": 750,
    "unit": "双/(款·色)（新客定制MOQ代理）",
    "note": "继承运动鞋服行业750双/(款·色)（新锐品牌小批量新开款MOQ代理）；一件=1双。MOQ不是平均实际订单量，也不适用于同款返单或大型品牌；服装与鞋类不可共用此数。"
  },
  "p-1017": {
    "title": "护眼台灯 国 AA 级",
    "sourceCategoryId": "cat-digital",
    "industryId": "consumer-electronics",
    "medianBatchQty": 2368,
    "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
    "researchBaselineBatchQty": 2368,
    "orderUnit": "件",
    "conversionFactor": 1,
    "calibrated": true,
    "calibrationNote": "护眼台灯按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品；调研提示照明产线产能可能高于中位）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批。规格校准：桌面款→2368 件(×1 件)；夹持款→2368 件(×1 件)",
    "confidence": "medium",
    "baselineBatchQty": 2368,
    "unit": "件/(线·日)（单条成品组装线日产能代理）",
    "note": "继承消费电子行业2,368件/(线·日)；行业样本含HELI高度自动化照明线（24,000只/线·日）与耳机/移动电源线，台灯专用组装线数据缺失。HELI说明照明行业可能显著高于此值。"
  },
  "p-1018": {
    "title": "20000mAh 移动电源",
    "sourceCategoryId": "cat-digital",
    "industryId": "consumer-electronics",
    "medianBatchQty": 2368,
    "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
    "researchBaselineBatchQty": 2368,
    "orderUnit": "件",
    "conversionFactor": 1,
    "calibrated": true,
    "calibrationNote": "移动电源按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批。规格校准：20000mAh→2368 件(×1 件)；30000mAh→2368 件(×1 件)",
    "confidence": "medium",
    "baselineBatchQty": 2368,
    "unit": "件/(线·日)（单条成品组装线日产能代理）",
    "note": "继承消费电子行业2,368件/(线·日)；公开样本华美兴泰移动电源线960台/(线·日)，本基线高于该企业单线产能，属跨品类宽口径；应按电源容量/产线自动化校准。"
  },
  "p-3001": {
    "title": "316L 不锈钢精密带材 0.2mm×300mm",
    "sourceCategoryId": "cat-industrial",
    "industryId": "stainless-strip",
    "medianBatchQty": 6000,
    "medianUnit": "kg/卷（冷轧不锈钢卷，按卷重作批次代理）",
    "researchBaselineBatchQty": 6000,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位 6,000 kg/卷 是整卷重量代理；本商品规格为 0.2mm 精密带材、可按小卷分条，规格未给出每卷净重，整卷基准不能直接当分条订单的「件」阈值。待运营校准。。规格校准：0.2×300mm 卷料→未校准；0.3×300mm 卷料→未校准；0.5×200mm 卷料→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "kg/卷（冷轧不锈钢卷，按卷重作批次代理）",
    "note": "继承不锈钢冷轧卷行业6,000 kg/卷（整卷重量代理）。但本商品为0.2mm精密带材且说明可按50–200kg小卷分条，整卷基线不等于分条小卷经济批量；对分条订单直接套6,000kg可能误伤正常小批。"
  },
  "p-3002": {
    "title": "7075-T6 航空铝板 5–50mm",
    "sourceCategoryId": "cat-industrial",
    "industryId": "aluminum-plate",
    "medianBatchQty": 9000,
    "medianUnit": "kg/单（铝板起订量MOQ代理）",
    "researchBaselineBatchQty": 9000,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位 9,000 kg/单 是普通铝板 MOQ 代理；规格为长宽厚尺寸，未给出单件净重（需密度/张数假设），不臆造换算。待运营校准。。规格校准：10×1250×2500mm→未校准；20×1250×2500mm→未校准；50×1250×2500mm→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "kg/单（铝板起订量MOQ代理）",
    "note": "继承铝板行业9,000 kg/单（明泰铝业6061-O等MOQ 8t与10t的均值）。这是普通铝板起订下限，不是平均批量，更非7075-T6航空认证板材的专有批量；实际订单可低至1–3t现货或高至千吨。"
  },
  "p-3003": {
    "title": "工业级无水乙醇 99.9%（200L/桶）",
    "sourceCategoryId": "cat-industrial",
    "industryId": "industrial-alcohols",
    "medianBatchQty": 550000,
    "medianUnit": "L/批（发酵液/发酵罐有效容积代理）",
    "researchBaselineBatchQty": 550000,
    "orderUnit": "件",
    "conversionFactor": null,
    "calibrated": false,
    "calibrationNote": "行业中位 550,000 L/批 是发酵液/发酵罐容积代理，不是成品无水乙醇产量；须按酒分/收率/脱水损耗折算，不能直接用 200L/桶 规格换算（调研明确警示）。待运营校准。。规格校准：200L 内涂钢桶→未校准；200L×4 桶托盘→未校准；25L 小桶→未校准",
    "confidence": "low",
    "baselineBatchQty": null,
    "unit": "L/批（发酵液/发酵罐有效容积代理）",
    "note": "继承工业乙醇行业550,000 L/批（500m³设计罐+600m³实际有效罐的均值）。这是发酵醪体积而非无水乙醇成品产量；若与200L桶订单比较，须先按酒分、收率、脱水损耗折算成品，否则口径错误。"
  },
  "p-3004": {
    "title": "PA66+30%玻纤增强尼龙颗粒（阻燃 V-0）",
    "sourceCategoryId": "cat-industrial",
    "industryId": "resins-plastics",
    "medianBatchQty": 8000,
    "medianUnit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
    "researchBaselineBatchQty": 8000,
    "orderUnit": "件",
    "conversionFactor": 25,
    "calibrated": true,
    "calibrationNote": "规格「25kg 袋装」字面可证：1 件 = 25kg = 25 kg；行业 合成树脂与工程塑料（环氧树脂/改性尼龙） 中位 8000 kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理） ÷ 25 kg/件 ≈ 320 件/批。规格校准：25kg 袋装→320 件(×25 kg)；500kg 吨袋→16 件(×500 kg)；25kg×40 袋 托盘→8 件(×1000 kg)",
    "confidence": "high",
    "baselineBatchQty": 320,
    "unit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
    "note": "继承合成树脂与工程塑料行业8,000 kg；该数主要来自环氧树脂环评批量6–10t，PA66改性造粒仅有Jwell设备产能（中位机型750kg/h×8h=6,000kg/班）代理。对PA66订单是跨工艺近似，严格应用需单独校准。"
  },
  "p-3005": {
    "title": "SUS304 外六角螺栓 M10×40 A2-70（100只/盒）",
    "sourceCategoryId": "cat-industrial",
    "industryId": "fasteners",
    "medianBatchQty": 43200,
    "medianUnit": "只/班（8小时，冷镦机额定速度中值折算）",
    "researchBaselineBatchQty": 43200,
    "orderUnit": "件",
    "conversionFactor": 100,
    "calibrated": true,
    "calibrationNote": "规格「M10×40 100只/盒」字面可证：1 件含 100 只（包装：盒）；行业 紧固件（螺栓冷镦） 中位 43200 只/班（8小时，冷镦机额定速度中值折算） ÷ 100 只/件 ≈ 432 件/批。规格校准：M10×40 100只/盒→432 件(×100 只)；M10×40 500只/箱→86 件(×500 只)；M12×50 100只/盒→432 件(×100 只)",
    "confidence": "high",
    "baselineBatchQty": 432,
    "unit": "只/班（8小时，冷镦机额定速度中值折算）",
    "note": "继承紧固件行业43,200只/班（三款冷镦机速度中值×8h的中位）；一件100只，约折432盒/班当量。仅冷镦成型产能，不含螺纹、钝化、检验和后道损耗；非订单MOQ。"
  },
  "p-3006": {
    "title": "SAC305 无铅锡膏 Type4 500g/罐",
    "sourceCategoryId": "cat-industrial",
    "industryId": "solder-paste",
    "medianBatchQty": 275,
    "medianUnit": "kg/批（成品锡膏）",
    "researchBaselineBatchQty": 275,
    "orderUnit": "件",
    "conversionFactor": 0.5,
    "calibrated": true,
    "calibrationNote": "规格「Type4 500g/罐」字面可证：1 件 = 500g = 0.5 kg；行业 无铅锡膏/电子焊接材料 中位 275 kg/批（成品锡膏） ÷ 0.5 kg/件 ≈ 550 件/批。规格校准：Type4 500g/罐→550 件(×0.5 kg)；Type4 1kg/罐→275 件(×1 kg)；Type3 500g/罐→550 件(×0.5 kg)",
    "confidence": "high",
    "baselineBatchQty": 550,
    "unit": "kg/批（成品锡膏）",
    "note": "继承锡膏行业275 kg/批（两家环评批量50kg与500kg的均值）；一件500g=0.5kg，约550罐/批当量。与SAC305/Type4同属电子锡膏，但两家规模差异大，基线不确定性高。"
  },
  "p-3007": {
    "title": "6205-2RS 深沟球轴承（双面橡胶密封）",
    "sourceCategoryId": "cat-industrial",
    "industryId": "bearings",
    "medianBatchQty": 5760,
    "medianUnit": "套/班（8小时，装配线/产线节拍产能代理）",
    "researchBaselineBatchQty": 5760,
    "orderUnit": "件",
    "conversionFactor": 1,
    "calibrated": true,
    "calibrationNote": "轴承 1 件=1 套（6205-2RS 等单套成品），与行业中位单位「套/班」同量纲；研究来源含 6205 产线节拍；行业 轴承制造（深沟球/滚动轴承） 中位 5760 套/班（8小时，装配线/产线节拍产能代理） ÷ 1 套/件 ≈ 5760 件/批。规格校准：6205-2RS 25×52×15→5760 件(×1 套)；6206-2RS 30×62×16→5760 件(×1 套)；6305-2RS 25×62×17→5760 件(×1 套)",
    "confidence": "high",
    "baselineBatchQty": 5760,
    "unit": "套/班（8小时，装配线/产线节拍产能代理）",
    "note": "继承轴承行业5,760套/班（三条公开产线/设备节拍×8h的中位）；其中LYC 6204/6205线设计节拍5秒/套直接相关。该数为设备额定产能代理，不是实际批量；公开6205定制MOQ常见500–1,000套，低于此并不意味着异常。"
  },
  "p-3008": {
    "title": "E-51 双酚A型环氧树脂（工业级）",
    "sourceCategoryId": "cat-industrial",
    "industryId": "resins-plastics",
    "medianBatchQty": 8000,
    "medianUnit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
    "researchBaselineBatchQty": 8000,
    "orderUnit": "件",
    "conversionFactor": 25,
    "calibrated": true,
    "calibrationNote": "规格「25kg 小桶」字面可证：1 件 = 25kg = 25 kg；行业 合成树脂与工程塑料（环氧树脂/改性尼龙） 中位 8000 kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理） ÷ 25 kg/件 ≈ 320 件/批。规格校准：25kg 小桶→320 件(×25 kg)；240kg 镀锌铁桶→33 件(×240 kg)；25kg×20 桶 托盘→16 件(×500 kg)",
    "confidence": "high",
    "baselineBatchQty": 320,
    "unit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
    "note": "继承合成树脂与工程塑料行业8,000 kg/批；与政府环评公开的环氧树脂批次产量6,000–10,000kg吻合。商品一件25kg，约320件的单批当量。"
  }
};

/** 规格级校准明细：SPEC_CALIBRATIONS[productId][specId] = { specId, specLabel, calibrated, conversionFactor, baselineBatchQty, confidence, calibrationNote, orderUnitSize, orderUnitBase, orderUnitAlias } */
export const SPEC_CALIBRATIONS = {
  "p-1001": {
    "s-2jin": {
      "specId": "s-2jin",
      "specLabel": "2斤装",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 50400,
      "confidence": "high",
      "calibrationNote": "规格「2斤装」字面可证：1 件 = 2斤 = 1 kg；行业 生鲜果蔬（车厘子/蓝莓/小番茄） 中位 50400 kg/班（8小时包装或分选量） ÷ 1 kg/件 ≈ 50400 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/班（8小时包装或分选量）",
      "medianBatchQty": 50400
    },
    "s-5jin": {
      "specId": "s-5jin",
      "specLabel": "5斤装",
      "calibrated": true,
      "conversionFactor": 2.5,
      "baselineBatchQty": 20160,
      "confidence": "high",
      "calibrationNote": "规格「5斤装」字面可证：1 件 = 5斤 = 2.5 kg；行业 生鲜果蔬（车厘子/蓝莓/小番茄） 中位 50400 kg/班（8小时包装或分选量） ÷ 2.5 kg/件 ≈ 20160 件/批",
      "orderUnit": "件",
      "orderUnitSize": 2.5,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/班（8小时包装或分选量）",
      "medianBatchQty": 50400
    }
  },
  "p-1002": {
    "s-4box": {
      "specId": "s-4box",
      "specLabel": "4 盒装",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 50,400 kg/班 以质量计，商品规格只写「4 盒装 / 8 盒装」未在规格字段标注每件净重（标题提及 125g×4 盒但 8 盒装需外推），保守不校准，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 4,
      "orderUnitBase": "盒",
      "orderUnitAlias": "",
      "medianUnit": "kg/班（8小时包装或分选量）",
      "medianBatchQty": 50400
    },
    "s-8box": {
      "specId": "s-8box",
      "specLabel": "8 盒装",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 50,400 kg/班 以质量计，商品规格只写「4 盒装 / 8 盒装」未在规格字段标注每件净重（标题提及 125g×4 盒但 8 盒装需外推），保守不校准，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 8,
      "orderUnitBase": "盒",
      "orderUnitAlias": "",
      "medianUnit": "kg/班（8小时包装或分选量）",
      "medianBatchQty": 50400
    }
  },
  "p-1003": {
    "s-500g": {
      "specId": "s-500g",
      "specLabel": "500g",
      "calibrated": true,
      "conversionFactor": 0.5,
      "baselineBatchQty": 100800,
      "confidence": "high",
      "calibrationNote": "规格「500g」字面可证：1 件 = 500g = 0.5 kg；行业 生鲜果蔬（车厘子/蓝莓/小番茄） 中位 50400 kg/班（8小时包装或分选量） ÷ 0.5 kg/件 ≈ 100800 件/批",
      "orderUnit": "件",
      "orderUnitSize": 0.5,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/班（8小时包装或分选量）",
      "medianBatchQty": 50400
    },
    "s-1kg": {
      "specId": "s-1kg",
      "specLabel": "1kg",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 50400,
      "confidence": "high",
      "calibrationNote": "规格「1kg」字面可证：1 件 = 1kg = 1 kg；行业 生鲜果蔬（车厘子/蓝莓/小番茄） 中位 50400 kg/班（8小时包装或分选量） ÷ 1 kg/件 ≈ 50400 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/班（8小时包装或分选量）",
      "medianBatchQty": 50400
    }
  },
  "p-1004": {
    "s-5kg": {
      "specId": "s-5kg",
      "specLabel": "5kg",
      "calibrated": true,
      "conversionFactor": 5,
      "baselineBatchQty": 40000,
      "confidence": "high",
      "calibrationNote": "规格「5kg」字面可证：1 件 = 5kg = 5 kg；行业 大米加工（成品米） 中位 200000 kg/日（成品大米） ÷ 5 kg/件 ≈ 40000 件/批",
      "orderUnit": "件",
      "orderUnitSize": 5,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/日（成品大米）",
      "medianBatchQty": 200000
    },
    "s-10kg": {
      "specId": "s-10kg",
      "specLabel": "10kg",
      "calibrated": true,
      "conversionFactor": 10,
      "baselineBatchQty": 20000,
      "confidence": "high",
      "calibrationNote": "规格「10kg」字面可证：1 件 = 10kg = 10 kg；行业 大米加工（成品米） 中位 200000 kg/日（成品大米） ÷ 10 kg/件 ≈ 20000 件/批",
      "orderUnit": "件",
      "orderUnitSize": 10,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/日（成品大米）",
      "medianBatchQty": 200000
    }
  },
  "p-1005": {
    "s-5l": {
      "specId": "s-5l",
      "specLabel": "5L",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位以 kg/日 计（质量），商品规格为 5L / 5L×2 桶（体积）；kg 与 L 换算需油脂密度假设，不臆造，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 5,
      "orderUnitBase": "L",
      "orderUnitAlias": "",
      "medianUnit": "kg/日（精炼油，设备日处理量代理）",
      "medianBatchQty": 10500
    },
    "s-2x5l": {
      "specId": "s-2x5l",
      "specLabel": "5L×2 桶",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位以 kg/日 计（质量），商品规格为 5L / 5L×2 桶（体积）；kg 与 L 换算需油脂密度假设，不臆造，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 10,
      "orderUnitBase": "L",
      "orderUnitAlias": "",
      "medianUnit": "kg/日（精炼油，设备日处理量代理）",
      "medianBatchQty": 10500
    }
  },
  "p-1006": {
    "s-3bag": {
      "specId": "s-3bag",
      "specLabel": "3 袋",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 6,350 kg/日 以质量计，规格只写「3 袋 / 6 袋」未标单袋净重（标题含 900g×3 袋需外推 6 袋装），保守不校准，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 3,
      "orderUnitBase": "袋",
      "orderUnitAlias": "",
      "medianUnit": "kg/日（挂面成品，按12小时生产）",
      "medianBatchQty": 6350
    },
    "s-6bag": {
      "specId": "s-6bag",
      "specLabel": "6 袋",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 6,350 kg/日 以质量计，规格只写「3 袋 / 6 袋」未标单袋净重（标题含 900g×3 袋需外推 6 袋装），保守不校准，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 6,
      "orderUnitBase": "袋",
      "orderUnitAlias": "",
      "medianUnit": "kg/日（挂面成品，按12小时生产）",
      "medianBatchQty": 6350
    }
  },
  "p-1007": {
    "s-12": {
      "specId": "s-12",
      "specLabel": "12 盒",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 1,500 L/批 是发酵罐容积（体积），商品规格为「12 盒 / 24 盒」且未标每盒净重；g→L 需密度且缺单件净重，不臆造，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 12,
      "orderUnitBase": "盒",
      "orderUnitAlias": "",
      "medianUnit": "L/批（发酵或批次处理罐有效容量代理）",
      "medianBatchQty": 1500
    },
    "s-24": {
      "specId": "s-24",
      "specLabel": "24 盒",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 1,500 L/批 是发酵罐容积（体积），商品规格为「12 盒 / 24 盒」且未标每盒净重；g→L 需密度且缺单件净重，不臆造，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 24,
      "orderUnitBase": "盒",
      "orderUnitAlias": "",
      "medianUnit": "L/批（发酵或批次处理罐有效容量代理）",
      "medianBatchQty": 1500
    }
  },
  "p-1008": {
    "s-30": {
      "specId": "s-30",
      "specLabel": "30 包",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 100 kg/批 以质量计，规格只写「30 包 / 60 包」未标单包净重，不能确证换算，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 30,
      "orderUnitBase": "包",
      "orderUnitAlias": "",
      "medianUnit": "kg/批（熟制坚果，单锅/单批次）",
      "medianBatchQty": 100
    },
    "s-60": {
      "specId": "s-60",
      "specLabel": "60 包",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 100 kg/批 以质量计，规格只写「30 包 / 60 包」未标单包净重，不能确证换算，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 60,
      "orderUnitBase": "包",
      "orderUnitAlias": "",
      "medianUnit": "kg/批（熟制坚果，单锅/单批次）",
      "medianBatchQty": 100
    }
  },
  "p-1009": {
    "s-400g": {
      "specId": "s-400g",
      "specLabel": "400g",
      "calibrated": true,
      "conversionFactor": 0.4,
      "baselineBatchQty": 15000,
      "confidence": "high",
      "calibrationNote": "规格「400g」字面可证：1 件 = 400g = 0.4 kg；行业 烘焙面包（工业面包线） 中位 6000 kg面团/班（8小时，设备额定产能折算） ÷ 0.4 kg/件 ≈ 15000 件/批",
      "orderUnit": "件",
      "orderUnitSize": 0.4,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg面团/班（8小时，设备额定产能折算）",
      "medianBatchQty": 6000
    },
    "s-800g": {
      "specId": "s-800g",
      "specLabel": "800g",
      "calibrated": true,
      "conversionFactor": 0.8,
      "baselineBatchQty": 7500,
      "confidence": "high",
      "calibrationNote": "规格「800g」字面可证：1 件 = 800g = 0.8 kg；行业 烘焙面包（工业面包线） 中位 6000 kg面团/班（8小时，设备额定产能折算） ÷ 0.8 kg/件 ≈ 7500 件/批",
      "orderUnit": "件",
      "orderUnitSize": 0.8,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg面团/班（8小时，设备额定产能折算）",
      "medianBatchQty": 6000
    }
  },
  "p-1010": {
    "s-24": {
      "specId": "s-24",
      "specLabel": "24 包",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 10,000 kg/日 是原纸日产能代理（质量/日），规格只写「24 包 / 48 包」未标成品重量且原纸→成品有损耗，不校准，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 24,
      "orderUnitBase": "包",
      "orderUnitAlias": "",
      "medianUnit": "kg/日（卫生纸/生活用纸原纸）",
      "medianBatchQty": 10000
    },
    "s-48": {
      "specId": "s-48",
      "specLabel": "48 包",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 10,000 kg/日 是原纸日产能代理（质量/日），规格只写「24 包 / 48 包」未标成品重量且原纸→成品有损耗，不校准，待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 48,
      "orderUnitBase": "包",
      "orderUnitAlias": "",
      "medianUnit": "kg/日（卫生纸/生活用纸原纸）",
      "medianBatchQty": 10000
    }
  },
  "p-1011": {
    "s-52": {
      "specId": "s-52",
      "specLabel": "52 颗",
      "calibrated": true,
      "conversionFactor": 52,
      "baselineBatchQty": 4038,
      "confidence": "high",
      "calibrationNote": "规格「52 颗」字面可证：1 件含 52 颗；行业 洗衣凝珠 中位 210000 颗/班（8小时，设备额定速度中值折算） ÷ 52 颗/件 ≈ 4038 件/批",
      "orderUnit": "件",
      "orderUnitSize": 52,
      "orderUnitBase": "颗",
      "orderUnitAlias": "",
      "medianUnit": "颗/班（8小时，设备额定速度中值折算）",
      "medianBatchQty": 210000
    },
    "s-104": {
      "specId": "s-104",
      "specLabel": "104 颗",
      "calibrated": true,
      "conversionFactor": 104,
      "baselineBatchQty": 2019,
      "confidence": "high",
      "calibrationNote": "规格「104 颗」字面可证：1 件含 104 颗；行业 洗衣凝珠 中位 210000 颗/班（8小时，设备额定速度中值折算） ÷ 104 颗/件 ≈ 2019 件/批",
      "orderUnit": "件",
      "orderUnitSize": 104,
      "orderUnitBase": "颗",
      "orderUnitAlias": "",
      "medianUnit": "颗/班（8小时，设备额定速度中值折算）",
      "medianBatchQty": 210000
    }
  },
  "p-1012": {
    "s-150": {
      "specId": "s-150",
      "specLabel": "150 只",
      "calibrated": true,
      "conversionFactor": 150,
      "baselineBatchQty": 272,
      "confidence": "high",
      "calibrationNote": "规格「150 只」字面可证：1 件含 150 只；行业 塑料垃圾袋/制袋 中位 40800 只/班（8小时，制袋机速度中值折算） ÷ 150 只/件 ≈ 272 件/批",
      "orderUnit": "件",
      "orderUnitSize": 150,
      "orderUnitBase": "只",
      "orderUnitAlias": "",
      "medianUnit": "只/班（8小时，制袋机速度中值折算）",
      "medianBatchQty": 40800
    },
    "s-300": {
      "specId": "s-300",
      "specLabel": "300 只",
      "calibrated": true,
      "conversionFactor": 300,
      "baselineBatchQty": 136,
      "confidence": "high",
      "calibrationNote": "规格「300 只」字面可证：1 件含 300 只；行业 塑料垃圾袋/制袋 中位 40800 只/班（8小时，制袋机速度中值折算） ÷ 300 只/件 ≈ 136 件/批",
      "orderUnit": "件",
      "orderUnitSize": 300,
      "orderUnitBase": "只",
      "orderUnitAlias": "",
      "medianUnit": "只/班（8小时，制袋机速度中值折算）",
      "medianBatchQty": 40800
    }
  },
  "p-1013": {
    "s-std": {
      "specId": "s-std",
      "specLabel": "标准版",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 2368,
      "confidence": "medium",
      "calibrationNote": "蓝牙耳机按「件」计，与消费电子行业中位单位「件/(线·日)」同量纲（1 件=1 件成品），无包装倍数；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "件",
      "orderUnitAlias": "",
      "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
      "medianBatchQty": 2368
    },
    "s-pro": {
      "specId": "s-pro",
      "specLabel": "降噪版",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 2368,
      "confidence": "medium",
      "calibrationNote": "蓝牙耳机按「件」计，与消费电子行业中位单位「件/(线·日)」同量纲（1 件=1 件成品），无包装倍数；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "件",
      "orderUnitAlias": "",
      "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
      "medianBatchQty": 2368
    }
  },
  "p-1014": {
    "s-black": {
      "specId": "s-black",
      "specLabel": "曜石黑",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 2368,
      "confidence": "medium",
      "calibrationNote": "头戴式耳机按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "件",
      "orderUnitAlias": "",
      "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
      "medianBatchQty": 2368
    },
    "s-white": {
      "specId": "s-white",
      "specLabel": "月光白",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 2368,
      "confidence": "medium",
      "calibrationNote": "头戴式耳机按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "件",
      "orderUnitAlias": "",
      "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
      "medianBatchQty": 2368
    }
  },
  "p-1015": {
    "s-500": {
      "specId": "s-500",
      "specLabel": "500ml",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 38334,
      "confidence": "medium",
      "calibrationNote": "保温杯规格 500ml/750ml 是容量而非包装数量；1 件=1 只成品，与行业中位单位「只/日」同量纲；行业 不锈钢真空保温器皿（保温杯/壶） 中位 38334 只/日（企业级日产能代理） ÷ 1 只/件 ≈ 38334 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "只",
      "orderUnitAlias": "",
      "medianUnit": "只/日（企业级日产能代理）",
      "medianBatchQty": 38334
    },
    "s-750": {
      "specId": "s-750",
      "specLabel": "750ml",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 38334,
      "confidence": "medium",
      "calibrationNote": "保温杯规格 500ml/750ml 是容量而非包装数量；1 件=1 只成品，与行业中位单位「只/日」同量纲；行业 不锈钢真空保温器皿（保温杯/壶） 中位 38334 只/日（企业级日产能代理） ÷ 1 只/件 ≈ 38334 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "只",
      "orderUnitAlias": "",
      "medianUnit": "只/日（企业级日产能代理）",
      "medianBatchQty": 38334
    }
  },
  "p-1016": {
    "s-40": {
      "specId": "s-40",
      "specLabel": "40 码",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 750,
      "confidence": "medium",
      "calibrationNote": "跑鞋 1 件=1 双，与行业中位单位「双/(款·色)」同量纲（行业值为新锐定制 MOQ 代理）；行业 运动鞋服/鞋类定制（新锐品牌小批量段） 中位 750 双/(款·色)（新客定制MOQ代理） ÷ 1 双/件 ≈ 750 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "双",
      "orderUnitAlias": "",
      "medianUnit": "双/(款·色)（新客定制MOQ代理）",
      "medianBatchQty": 750
    },
    "s-42": {
      "specId": "s-42",
      "specLabel": "42 码",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 750,
      "confidence": "medium",
      "calibrationNote": "跑鞋 1 件=1 双，与行业中位单位「双/(款·色)」同量纲（行业值为新锐定制 MOQ 代理）；行业 运动鞋服/鞋类定制（新锐品牌小批量段） 中位 750 双/(款·色)（新客定制MOQ代理） ÷ 1 双/件 ≈ 750 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "双",
      "orderUnitAlias": "",
      "medianUnit": "双/(款·色)（新客定制MOQ代理）",
      "medianBatchQty": 750
    }
  },
  "p-1017": {
    "s-desk": {
      "specId": "s-desk",
      "specLabel": "桌面款",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 2368,
      "confidence": "medium",
      "calibrationNote": "护眼台灯按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品；调研提示照明产线产能可能高于中位）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "件",
      "orderUnitAlias": "",
      "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
      "medianBatchQty": 2368
    },
    "s-clip": {
      "specId": "s-clip",
      "specLabel": "夹持款",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 2368,
      "confidence": "medium",
      "calibrationNote": "护眼台灯按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品；调研提示照明产线产能可能高于中位）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "件",
      "orderUnitAlias": "",
      "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
      "medianBatchQty": 2368
    }
  },
  "p-1018": {
    "s-20000": {
      "specId": "s-20000",
      "specLabel": "20000mAh",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 2368,
      "confidence": "medium",
      "calibrationNote": "移动电源按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "件",
      "orderUnitAlias": "",
      "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
      "medianBatchQty": 2368
    },
    "s-30000": {
      "specId": "s-30000",
      "specLabel": "30000mAh",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 2368,
      "confidence": "medium",
      "calibrationNote": "移动电源按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品）；行业 消费电子/小家电组装 中位 2368 件/(线·日)（单条成品组装线日产能代理） ÷ 1 件/件 ≈ 2368 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "件",
      "orderUnitAlias": "",
      "medianUnit": "件/(线·日)（单条成品组装线日产能代理）",
      "medianBatchQty": 2368
    }
  },
  "p-3001": {
    "s-02x300": {
      "specId": "s-02x300",
      "specLabel": "0.2×300mm 卷料",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 6,000 kg/卷 是整卷重量代理；本商品规格为 0.2mm 精密带材、可按小卷分条，规格未给出每卷净重，整卷基准不能直接当分条订单的「件」阈值。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": null,
      "orderUnitBase": null,
      "orderUnitAlias": "",
      "medianUnit": "kg/卷（冷轧不锈钢卷，按卷重作批次代理）",
      "medianBatchQty": 6000
    },
    "s-03x300": {
      "specId": "s-03x300",
      "specLabel": "0.3×300mm 卷料",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 6,000 kg/卷 是整卷重量代理；本商品规格为 0.2mm 精密带材、可按小卷分条，规格未给出每卷净重，整卷基准不能直接当分条订单的「件」阈值。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": null,
      "orderUnitBase": null,
      "orderUnitAlias": "",
      "medianUnit": "kg/卷（冷轧不锈钢卷，按卷重作批次代理）",
      "medianBatchQty": 6000
    },
    "s-05x200": {
      "specId": "s-05x200",
      "specLabel": "0.5×200mm 卷料",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 6,000 kg/卷 是整卷重量代理；本商品规格为 0.2mm 精密带材、可按小卷分条，规格未给出每卷净重，整卷基准不能直接当分条订单的「件」阈值。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": null,
      "orderUnitBase": null,
      "orderUnitAlias": "",
      "medianUnit": "kg/卷（冷轧不锈钢卷，按卷重作批次代理）",
      "medianBatchQty": 6000
    }
  },
  "p-3002": {
    "s-10x1250x2500": {
      "specId": "s-10x1250x2500",
      "specLabel": "10×1250×2500mm",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 9,000 kg/单 是普通铝板 MOQ 代理；规格为长宽厚尺寸，未给出单件净重（需密度/张数假设），不臆造换算。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": null,
      "orderUnitBase": null,
      "orderUnitAlias": "",
      "medianUnit": "kg/单（铝板起订量MOQ代理）",
      "medianBatchQty": 9000
    },
    "s-20x1250x2500": {
      "specId": "s-20x1250x2500",
      "specLabel": "20×1250×2500mm",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 9,000 kg/单 是普通铝板 MOQ 代理；规格为长宽厚尺寸，未给出单件净重（需密度/张数假设），不臆造换算。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": null,
      "orderUnitBase": null,
      "orderUnitAlias": "",
      "medianUnit": "kg/单（铝板起订量MOQ代理）",
      "medianBatchQty": 9000
    },
    "s-50x1250x2500": {
      "specId": "s-50x1250x2500",
      "specLabel": "50×1250×2500mm",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 9,000 kg/单 是普通铝板 MOQ 代理；规格为长宽厚尺寸，未给出单件净重（需密度/张数假设），不臆造换算。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": null,
      "orderUnitBase": null,
      "orderUnitAlias": "",
      "medianUnit": "kg/单（铝板起订量MOQ代理）",
      "medianBatchQty": 9000
    }
  },
  "p-3003": {
    "s-200l": {
      "specId": "s-200l",
      "specLabel": "200L 内涂钢桶",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 550,000 L/批 是发酵液/发酵罐容积代理，不是成品无水乙醇产量；须按酒分/收率/脱水损耗折算，不能直接用 200L/桶 规格换算（调研明确警示）。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 200,
      "orderUnitBase": "L",
      "orderUnitAlias": "",
      "medianUnit": "L/批（发酵液/发酵罐有效容积代理）",
      "medianBatchQty": 550000
    },
    "s-4x200l": {
      "specId": "s-4x200l",
      "specLabel": "200L×4 桶托盘",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 550,000 L/批 是发酵液/发酵罐容积代理，不是成品无水乙醇产量；须按酒分/收率/脱水损耗折算，不能直接用 200L/桶 规格换算（调研明确警示）。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 800,
      "orderUnitBase": "L",
      "orderUnitAlias": "",
      "medianUnit": "L/批（发酵液/发酵罐有效容积代理）",
      "medianBatchQty": 550000
    },
    "s-25l": {
      "specId": "s-25l",
      "specLabel": "25L 小桶",
      "calibrated": false,
      "conversionFactor": null,
      "baselineBatchQty": null,
      "confidence": "low",
      "calibrationNote": "行业中位 550,000 L/批 是发酵液/发酵罐容积代理，不是成品无水乙醇产量；须按酒分/收率/脱水损耗折算，不能直接用 200L/桶 规格换算（调研明确警示）。待运营校准。",
      "orderUnit": "件",
      "orderUnitSize": 25,
      "orderUnitBase": "L",
      "orderUnitAlias": "",
      "medianUnit": "L/批（发酵液/发酵罐有效容积代理）",
      "medianBatchQty": 550000
    }
  },
  "p-3004": {
    "s-25kg": {
      "specId": "s-25kg",
      "specLabel": "25kg 袋装",
      "calibrated": true,
      "conversionFactor": 25,
      "baselineBatchQty": 320,
      "confidence": "high",
      "calibrationNote": "规格「25kg 袋装」字面可证：1 件 = 25kg = 25 kg；行业 合成树脂与工程塑料（环氧树脂/改性尼龙） 中位 8000 kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理） ÷ 25 kg/件 ≈ 320 件/批",
      "orderUnit": "件",
      "orderUnitSize": 25,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
      "medianBatchQty": 8000
    },
    "s-500kg": {
      "specId": "s-500kg",
      "specLabel": "500kg 吨袋",
      "calibrated": true,
      "conversionFactor": 500,
      "baselineBatchQty": 16,
      "confidence": "high",
      "calibrationNote": "规格「500kg 吨袋」字面可证：1 件 = 500kg = 500 kg；行业 合成树脂与工程塑料（环氧树脂/改性尼龙） 中位 8000 kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理） ÷ 500 kg/件 ≈ 16 件/批",
      "orderUnit": "件",
      "orderUnitSize": 500,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
      "medianBatchQty": 8000
    },
    "s-25kgx40": {
      "specId": "s-25kgx40",
      "specLabel": "25kg×40 袋 托盘",
      "calibrated": true,
      "conversionFactor": 1000,
      "baselineBatchQty": 8,
      "confidence": "high",
      "calibrationNote": "规格「25kg×40 袋 托盘」字面可证：25kg × 40 = 1000 kg/件；行业 合成树脂与工程塑料（环氧树脂/改性尼龙） 中位 8000 kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理） ÷ 1000 kg/件 ≈ 8 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1000,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
      "medianBatchQty": 8000
    }
  },
  "p-3005": {
    "s-m10-100": {
      "specId": "s-m10-100",
      "specLabel": "M10×40 100只/盒",
      "calibrated": true,
      "conversionFactor": 100,
      "baselineBatchQty": 432,
      "confidence": "high",
      "calibrationNote": "规格「M10×40 100只/盒」字面可证：1 件含 100 只（包装：盒）；行业 紧固件（螺栓冷镦） 中位 43200 只/班（8小时，冷镦机额定速度中值折算） ÷ 100 只/件 ≈ 432 件/批",
      "orderUnit": "件",
      "orderUnitSize": 100,
      "orderUnitBase": "只",
      "orderUnitAlias": "盒",
      "medianUnit": "只/班（8小时，冷镦机额定速度中值折算）",
      "medianBatchQty": 43200
    },
    "s-m10-500": {
      "specId": "s-m10-500",
      "specLabel": "M10×40 500只/箱",
      "calibrated": true,
      "conversionFactor": 500,
      "baselineBatchQty": 86,
      "confidence": "high",
      "calibrationNote": "规格「M10×40 500只/箱」字面可证：1 件含 500 只（包装：箱）；行业 紧固件（螺栓冷镦） 中位 43200 只/班（8小时，冷镦机额定速度中值折算） ÷ 500 只/件 ≈ 86 件/批",
      "orderUnit": "件",
      "orderUnitSize": 500,
      "orderUnitBase": "只",
      "orderUnitAlias": "箱",
      "medianUnit": "只/班（8小时，冷镦机额定速度中值折算）",
      "medianBatchQty": 43200
    },
    "s-m12-100": {
      "specId": "s-m12-100",
      "specLabel": "M12×50 100只/盒",
      "calibrated": true,
      "conversionFactor": 100,
      "baselineBatchQty": 432,
      "confidence": "high",
      "calibrationNote": "规格「M12×50 100只/盒」字面可证：1 件含 100 只（包装：盒）；行业 紧固件（螺栓冷镦） 中位 43200 只/班（8小时，冷镦机额定速度中值折算） ÷ 100 只/件 ≈ 432 件/批",
      "orderUnit": "件",
      "orderUnitSize": 100,
      "orderUnitBase": "只",
      "orderUnitAlias": "盒",
      "medianUnit": "只/班（8小时，冷镦机额定速度中值折算）",
      "medianBatchQty": 43200
    }
  },
  "p-3006": {
    "s-t4-500": {
      "specId": "s-t4-500",
      "specLabel": "Type4 500g/罐",
      "calibrated": true,
      "conversionFactor": 0.5,
      "baselineBatchQty": 550,
      "confidence": "high",
      "calibrationNote": "规格「Type4 500g/罐」字面可证：1 件 = 500g = 0.5 kg；行业 无铅锡膏/电子焊接材料 中位 275 kg/批（成品锡膏） ÷ 0.5 kg/件 ≈ 550 件/批",
      "orderUnit": "件",
      "orderUnitSize": 0.5,
      "orderUnitBase": "kg",
      "orderUnitAlias": "罐",
      "medianUnit": "kg/批（成品锡膏）",
      "medianBatchQty": 275
    },
    "s-t4-1kg": {
      "specId": "s-t4-1kg",
      "specLabel": "Type4 1kg/罐",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 275,
      "confidence": "high",
      "calibrationNote": "规格「Type4 1kg/罐」字面可证：1 件 = 1kg = 1 kg；行业 无铅锡膏/电子焊接材料 中位 275 kg/批（成品锡膏） ÷ 1 kg/件 ≈ 275 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "kg",
      "orderUnitAlias": "罐",
      "medianUnit": "kg/批（成品锡膏）",
      "medianBatchQty": 275
    },
    "s-t3-500": {
      "specId": "s-t3-500",
      "specLabel": "Type3 500g/罐",
      "calibrated": true,
      "conversionFactor": 0.5,
      "baselineBatchQty": 550,
      "confidence": "high",
      "calibrationNote": "规格「Type3 500g/罐」字面可证：1 件 = 500g = 0.5 kg；行业 无铅锡膏/电子焊接材料 中位 275 kg/批（成品锡膏） ÷ 0.5 kg/件 ≈ 550 件/批",
      "orderUnit": "件",
      "orderUnitSize": 0.5,
      "orderUnitBase": "kg",
      "orderUnitAlias": "罐",
      "medianUnit": "kg/批（成品锡膏）",
      "medianBatchQty": 275
    }
  },
  "p-3007": {
    "s-6205": {
      "specId": "s-6205",
      "specLabel": "6205-2RS 25×52×15",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 5760,
      "confidence": "high",
      "calibrationNote": "轴承 1 件=1 套（6205-2RS 等单套成品），与行业中位单位「套/班」同量纲；研究来源含 6205 产线节拍；行业 轴承制造（深沟球/滚动轴承） 中位 5760 套/班（8小时，装配线/产线节拍产能代理） ÷ 1 套/件 ≈ 5760 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "套",
      "orderUnitAlias": "",
      "medianUnit": "套/班（8小时，装配线/产线节拍产能代理）",
      "medianBatchQty": 5760
    },
    "s-6206": {
      "specId": "s-6206",
      "specLabel": "6206-2RS 30×62×16",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 5760,
      "confidence": "high",
      "calibrationNote": "轴承 1 件=1 套（6205-2RS 等单套成品），与行业中位单位「套/班」同量纲；研究来源含 6205 产线节拍；行业 轴承制造（深沟球/滚动轴承） 中位 5760 套/班（8小时，装配线/产线节拍产能代理） ÷ 1 套/件 ≈ 5760 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "套",
      "orderUnitAlias": "",
      "medianUnit": "套/班（8小时，装配线/产线节拍产能代理）",
      "medianBatchQty": 5760
    },
    "s-6305": {
      "specId": "s-6305",
      "specLabel": "6305-2RS 25×62×17",
      "calibrated": true,
      "conversionFactor": 1,
      "baselineBatchQty": 5760,
      "confidence": "high",
      "calibrationNote": "轴承 1 件=1 套（6205-2RS 等单套成品），与行业中位单位「套/班」同量纲；研究来源含 6205 产线节拍；行业 轴承制造（深沟球/滚动轴承） 中位 5760 套/班（8小时，装配线/产线节拍产能代理） ÷ 1 套/件 ≈ 5760 件/批",
      "orderUnit": "件",
      "orderUnitSize": 1,
      "orderUnitBase": "套",
      "orderUnitAlias": "",
      "medianUnit": "套/班（8小时，装配线/产线节拍产能代理）",
      "medianBatchQty": 5760
    }
  },
  "p-3008": {
    "s-25kg": {
      "specId": "s-25kg",
      "specLabel": "25kg 小桶",
      "calibrated": true,
      "conversionFactor": 25,
      "baselineBatchQty": 320,
      "confidence": "high",
      "calibrationNote": "规格「25kg 小桶」字面可证：1 件 = 25kg = 25 kg；行业 合成树脂与工程塑料（环氧树脂/改性尼龙） 中位 8000 kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理） ÷ 25 kg/件 ≈ 320 件/批",
      "orderUnit": "件",
      "orderUnitSize": 25,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
      "medianBatchQty": 8000
    },
    "s-240kg": {
      "specId": "s-240kg",
      "specLabel": "240kg 镀锌铁桶",
      "calibrated": true,
      "conversionFactor": 240,
      "baselineBatchQty": 33,
      "confidence": "high",
      "calibrationNote": "规格「240kg 镀锌铁桶」字面可证：1 件 = 240kg = 240 kg；行业 合成树脂与工程塑料（环氧树脂/改性尼龙） 中位 8000 kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理） ÷ 240 kg/件 ≈ 33 件/批",
      "orderUnit": "件",
      "orderUnitSize": 240,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
      "medianBatchQty": 8000
    },
    "s-25kgx20": {
      "specId": "s-25kgx20",
      "specLabel": "25kg×20 桶 托盘",
      "calibrated": true,
      "conversionFactor": 500,
      "baselineBatchQty": 16,
      "confidence": "high",
      "calibrationNote": "规格「25kg×20 桶 托盘」字面可证：25kg × 20 = 500 kg/件；行业 合成树脂与工程塑料（环氧树脂/改性尼龙） 中位 8000 kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理） ÷ 500 kg/件 ≈ 16 件/批",
      "orderUnit": "件",
      "orderUnitSize": 500,
      "orderUnitBase": "kg",
      "orderUnitAlias": "",
      "medianUnit": "kg/批（环氧树脂间歇批量；工程塑料复配为kg/班代理）",
      "medianBatchQty": 8000
    }
  }
};

export const CATEGORY_DEFAULT_INDUSTRY = {
  "cat-fresh": "fresh-produce",
  "cat-staple": "rice-milling",
  "cat-snack": "nuts-snacks",
  "cat-home": "tissue-paper",
  "cat-digital": "consumer-electronics",
  "cat-sport": "footwear",
  "cat-industrial": "resins-plastics"
};

/** 无商品映射且无类目兜底时使用：全部行业中位数的中位数（由调研数据派生，非编造）；无规格依据 → 未校准 */
export const DEFAULT_INDUSTRY_BASELINE = {
  industryId: 'default-fallback',
  name: '默认兜底（全部调研行业中位数的中位数）',
  medianBatchQty: 8500,
  unit: '（依行业原始计量单位，仅作数量级观察）',
};

export const INDUSTRIES_BY_ID = Object.freeze(Object.fromEntries(INDUSTRY_BATCH_BASELINES.map((item) => [item.id, item])));

export const UNCALIBRATED_FLAG = 'BASELINE_UNCALIBRATED';
export const LOW_BATCH_WATCH_FLAG = 'LOW_BATCH_WATCH';
export const LOW_BATCH_SUSPECT_FLAG = 'LOW_BATCH_SUSPECT';

/**
 * 解析某商品（可到规格）适用的行业基线（纯函数）
 * @param {string} productId
 * @param {{categoryId?:string, override?:number|null, specId?:string}} [options]
 * @returns {{productId:string, specId:string, industryId:string, industryName:string, medianBatchQty:number, medianUnit:string, orderUnit:'件', conversionFactor:number|null, calibrated:boolean, calibrationNote:string, confidence:string, baselineBatchQty:number|null, unit:string, source:'override'|'product-map'|'category'|'default', mapped:boolean, evidenceGrade:string, flags:string[]}}
 */
export function baselineForProduct(productId, options = {}) {
  const pid = String(productId || '');
  const opts = options && typeof options === 'object' ? options : {};
  const specId = opts.specId === undefined || opts.specId === null ? '' : String(opts.specId);
  const override = Number(opts.override);
  if (Number.isFinite(override) && override > 0) {
    return {
      productId: pid, specId, industryId: 'scenario-override', industryName: '情景覆盖（仅试算/测试）',
      medianBatchQty: Math.round(override), medianUnit: '件', orderUnit: '件', conversionFactor: 1,
      calibrated: true, calibrationNote: '情景覆盖：直接以订单单位件给出基线（非调研默认值）', confidence: 'scenario',
      baselineBatchQty: Math.round(override), unit: '件', source: 'override', mapped: true, evidenceGrade: '', flags: [],
    };
  }
  const mapped = PRODUCT_INDUSTRY_MAP[pid];
  if (mapped) {
    const industry = INDUSTRIES_BY_ID[mapped.industryId];
    const specMap = SPEC_CALIBRATIONS[pid] || {};
    let spec = null;
    if (specId && specMap[specId]) spec = specMap[specId];
    else if (!specId) spec = specMap[(Object.keys(specMap)[0] || '')] || null;
    else spec = null; // 指定了未知规格 → 保守不沿用其他规格的换算
    const calibrated = spec ? spec.calibrated === true : mapped.calibrated === true && !specId;
    const conversionFactor = calibrated ? (spec ? spec.conversionFactor : mapped.conversionFactor) : null;
    const baselineBatchQty = calibrated ? (spec ? spec.baselineBatchQty : mapped.baselineBatchQty) : null;
    const calibrationNote = spec ? spec.calibrationNote : (specId ? '未知规格「' + specId + '」缺少换算依据 → 未校准，待运营校准。' : mapped.calibrationNote);
    const confidence = calibrated ? (spec ? spec.confidence : mapped.confidence) : 'low';
    return {
      productId: pid, specId,
      industryId: mapped.industryId,
      industryName: industry ? industry.name : mapped.industryId,
      medianBatchQty: mapped.medianBatchQty,
      medianUnit: mapped.medianUnit || (industry && industry.unit) || '',
      orderUnit: '件',
      conversionFactor,
      calibrated,
      calibrationNote,
      confidence,
      baselineBatchQty,
      unit: mapped.medianUnit || (industry && industry.unit) || '',
      source: 'product-map',
      mapped: true,
      evidenceGrade: (industry && industry.evidenceGrade) || '',
      flags: calibrated ? [] : [UNCALIBRATED_FLAG],
    };
  }
  const categoryIndustry = CATEGORY_DEFAULT_INDUSTRY[String(opts.categoryId || '')];
  const byCategory = categoryIndustry ? INDUSTRIES_BY_ID[categoryIndustry] : null;
  if (byCategory) {
    return {
      productId: pid, specId, industryId: byCategory.id, industryName: byCategory.name,
      medianBatchQty: byCategory.medianBatchQty, medianUnit: byCategory.unit || '', orderUnit: '件',
      conversionFactor: null, calibrated: false,
      calibrationNote: '无商品级映射：按类目兜底到行业「' + byCategory.name + '」的原始中位观察值，但缺少该商品规格的净含量/包装换算依据 → 未校准，不参与低批分级/不降 cap，待运营校准。',
      confidence: 'low', baselineBatchQty: null, unit: byCategory.unit || '', source: 'category', mapped: true,
      evidenceGrade: byCategory.evidenceGrade || '', flags: [UNCALIBRATED_FLAG],
    };
  }
  return {
    productId: pid, specId, industryId: DEFAULT_INDUSTRY_BASELINE.industryId, industryName: DEFAULT_INDUSTRY_BASELINE.name,
    medianBatchQty: DEFAULT_INDUSTRY_BASELINE.medianBatchQty, medianUnit: DEFAULT_INDUSTRY_BASELINE.unit, orderUnit: '件',
    conversionFactor: null, calibrated: false,
    calibrationNote: '无商品映射且无类目兜底：默认值仅为全部调研行业中位数的中位数，无规格换算依据 → 未校准，不参与低批分级/不降 cap，待运营校准。',
    confidence: 'low', baselineBatchQty: null, unit: DEFAULT_INDUSTRY_BASELINE.unit, source: 'default', mapped: false, evidenceGrade: '', flags: [UNCALIBRATED_FLAG],
  };
}

export function getIndustryBaseline(industryId) {
  return INDUSTRIES_BY_ID[String(industryId || '')] || null;
}

/** 某商品某规格的包装换算（用于证据数量/单位自动核对；与基线是否校准无关，只要有字面可证规格） */
export function specPackFor(productId, specId) {
  const specMap = SPEC_CALIBRATIONS[String(productId || '')] || {};
  const spec = specMap[String(specId || '')] || null;
  if (!spec || spec.orderUnitSize === null || spec.orderUnitSize === undefined || !spec.orderUnitBase) return null;
  return { specId: spec.specId, specLabel: spec.specLabel, orderUnitSize: spec.orderUnitSize, orderUnitBase: spec.orderUnitBase, orderUnitAlias: spec.orderUnitAlias || '', calibrated: spec.calibrated === true, conversionFactor: spec.conversionFactor, baselineBatchQty: spec.baselineBatchQty, calibrationNote: spec.calibrationNote, confidence: spec.confidence };
}

export function listIndustryBaselines() {
  return INDUSTRY_BATCH_BASELINES.map((item) => ({ id: item.id, name: item.name, medianBatchQty: item.medianBatchQty, unit: item.unit, sourceCount: (item.sources || []).length }));
}

export default { INDUSTRY_BASELINE_META, INDUSTRY_BATCH_BASELINES, PRODUCT_INDUSTRY_MAP, SPEC_CALIBRATIONS, CATEGORY_DEFAULT_INDUSTRY, DEFAULT_INDUSTRY_BASELINE, INDUSTRIES_BY_ID, UNCALIBRATED_FLAG, LOW_BATCH_WATCH_FLAG, LOW_BATCH_SUSPECT_FLAG, baselineForProduct, getIndustryBaseline, specPackFor, listIndustryBaselines };
