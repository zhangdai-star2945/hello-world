#!/usr/bin/env node
/**
 * 把行业调研产物 industry-batch-baselines.json 转成可被前端零依赖 import 的 ES 模块（R2 单位校准版）
 *   node tools/industry-baselines-build.mjs [jsonPath] [outPath]
 *
 * 原则（R2）：
 *   1) 原始调研中位数 / 单位 / 来源 / 生成日期原样保留（industries 不改数；products 保留 researchBaselineBatchQty / medianBatchQty / medianUnit）。
 *   2) 只有「订单单位 件 ↔ 行业计量单位」有确证换算依据（商品规格标签可证，如 5kg、500g/罐、100只/盒；
 *      1斤=0.5kg、1kg=1000g 等单位定义；同量纲 1:1 的件/只/双/套）才 calibrated=true，
 *      并换算 baselineBatchQty(件) = round(medianBatchQty / conversionFactor)，conversionFactor = 每 1 件对应的行业中位单位数。
 *   3) 无法确证（不同量纲 kg vs L 需密度、规格未标净重、整卷 vs 分条、发酵液 vs 成品等）一律 calibrated=false，
 *      baselineBatchQty=null、conversionFactor=null：不参与低批分级/不降 cap，由运营人工校准（BASELINE_UNCALIBRATED）。
 *   4) 不做任何臆造换算（例如不假设油脂密度 0.92kg/L、不把发酵罐容积当成品乙醇产量）。
 *
 * 来源：.dsh/artifacts/dingqigou-20261224-industry-benchmark/industry-batch-baselines.json（industry-research 产出）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_IN = path.resolve(ROOT, '..', '..', '..', '.dsh', 'artifacts', 'dingqigou-20261224-industry-benchmark', 'industry-batch-baselines.json');
const inPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_IN;
const outPath = process.argv[3] ? path.resolve(process.argv[3]) : path.join(ROOT, 'src', 'js', 'core', 'industry-batch-baselines.js');

const raw = JSON.parse(fs.readFileSync(inPath, 'utf8'));
if (!Array.isArray(raw.industries) || !raw.products || typeof raw.products !== 'object') {
  throw new Error('行业基线 JSON 结构不符：需要 industries[] 与 products{}');
}
const industries = raw.industries.map((item) => ({
  id: String(item.id),
  name: String(item.name || item.id),
  medianBatchQty: Math.round(Number(item.medianBatchQty)),
  unit: String(item.unit || ''),
  representativeValueRange: item.representativeValueRange || '',
  representativeValueMin: item.representativeValueMin ?? null,
  representativeValueMax: item.representativeValueMax ?? null,
  evidenceGrade: item.evidenceGrade || '',
  notes: item.notes || '',
  sources: Array.isArray(item.sources) ? item.sources : [],
  ...(Array.isArray(item.contextReferences) && item.contextReferences.length ? { contextReferences: item.contextReferences } : {}),
}));
for (const item of industries) {
  if (!(item.medianBatchQty > 0)) throw new Error('行业 ' + item.id + ' medianBatchQty 非正数');
}
const industryById = Object.fromEntries(industries.map((i) => [i.id, i]));

/** 读种子商品规格标签（只读；与目录同源，仅用于确证规格→订单单位换算） */
function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } };
}
globalThis.localStorage = fakeStorage();
globalThis.sessionStorage = fakeStorage();
const mockMod = await import('../src/js/api/mock-api.js');
const seedProducts = (mockMod.__seed && mockMod.__seed.SEED_PRODUCTS) || [];
const specsOf = (pid) => {
  const p = seedProducts.find((x) => x.id === pid);
  return p && Array.isArray(p.specs) ? p.specs.map((s) => ({ id: String(s.id), label: String(s.label || '') })) : [];
};

/** 从行业中位单位字符串判定量纲基准 */
function dimensionOfUnit(unitText) {
  const u = String(unitText || '');
  if (/kg/.test(u)) return { kind: 'mass', base: 'kg' };
  if (/(^|[^a-zA-Z])L(\/|（|\(|$|·)/.test(u) || /L\//.test(u) || /L（/.test(u)) return { kind: 'volume', base: 'L' };
  if (/颗/.test(u)) return { kind: 'count', base: '颗' };
  if (/只/.test(u)) return { kind: 'count', base: '只' };
  if (/双/.test(u)) return { kind: 'count', base: '双' };
  if (/套/.test(u)) return { kind: 'count', base: '套' };
  if (/件/.test(u)) return { kind: 'count', base: '件' };
  return { kind: 'unknown', base: '' };
}

/** 同量纲的 1 件 = 1 个行业基准计数单位（商品每个订单单位就是一只/一双/一套/一件成品；规格文字描述型号或容量而非包装数量） */
const ONE_TO_ONE = {
  'p-1013': { size: 1, base: '件', confidence: 'medium', why: '蓝牙耳机按「件」计，与消费电子行业中位单位「件/(线·日)」同量纲（1 件=1 件成品），无包装倍数' },
  'p-1014': { size: 1, base: '件', confidence: 'medium', why: '头戴式耳机按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品）' },
  'p-1017': { size: 1, base: '件', confidence: 'medium', why: '护眼台灯按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品；调研提示照明产线产能可能高于中位）' },
  'p-1018': { size: 1, base: '件', confidence: 'medium', why: '移动电源按「件」计，与行业中位单位「件/(线·日)」同量纲（1 件=1 件成品）' },
  'p-1015': { size: 1, base: '只', confidence: 'medium', why: '保温杯规格 500ml/750ml 是容量而非包装数量；1 件=1 只成品，与行业中位单位「只/日」同量纲' },
  'p-1016': { size: 1, base: '双', confidence: 'medium', why: '跑鞋 1 件=1 双，与行业中位单位「双/(款·色)」同量纲（行业值为新锐定制 MOQ 代理）' },
  'p-3007': { size: 1, base: '套', confidence: 'high', why: '轴承 1 件=1 套（6205-2RS 等单套成品），与行业中位单位「套/班」同量纲；研究来源含 6205 产线节拍' },
};
/** 明确不校准（研究/规格局限导致无法确证换算） */
const FORCE_UNCALIBRATED = {
  'p-3003': '行业中位 550,000 L/批 是发酵液/发酵罐容积代理，不是成品无水乙醇产量；须按酒分/收率/脱水损耗折算，不能直接用 200L/桶 规格换算（调研明确警示）。待运营校准。',
  'p-3001': '行业中位 6,000 kg/卷 是整卷重量代理；本商品规格为 0.2mm 精密带材、可按小卷分条，规格未给出每卷净重，整卷基准不能直接当分条订单的「件」阈值。待运营校准。',
  'p-3002': '行业中位 9,000 kg/单 是普通铝板 MOQ 代理；规格为长宽厚尺寸，未给出单件净重（需密度/张数假设），不臆造换算。待运营校准。',
  'p-1005': '行业中位以 kg/日 计（质量），商品规格为 5L / 5L×2 桶（体积）；kg 与 L 换算需油脂密度假设，不臆造，待运营校准。',
  'p-1007': '行业中位 1,500 L/批 是发酵罐容积（体积），商品规格为「12 盒 / 24 盒」且未标每盒净重；g→L 需密度且缺单件净重，不臆造，待运营校准。',
  'p-1002': '行业中位 50,400 kg/班 以质量计，商品规格只写「4 盒装 / 8 盒装」未在规格字段标注每件净重（标题提及 125g×4 盒但 8 盒装需外推），保守不校准，待运营校准。',
  'p-1006': '行业中位 6,350 kg/日 以质量计，规格只写「3 袋 / 6 袋」未标单袋净重（标题含 900g×3 袋需外推 6 袋装），保守不校准，待运营校准。',
  'p-1008': '行业中位 100 kg/批 以质量计，规格只写「30 包 / 60 包」未标单包净重，不能确证换算，待运营校准。',
  'p-1010': '行业中位 10,000 kg/日 是原纸日产能代理（质量/日），规格只写「24 包 / 48 包」未标成品重量且原纸→成品有损耗，不校准，待运营校准。',
};

const massToKg = (value, unit) => {
  const n = Number(value);
  if (unit === 'kg') return n;
  if (unit === 'g') return n / 1000;
  if (unit === '斤') return n * 0.5;
  if (unit === '吨' || unit === 't') return n * 1000;
  return null;
};
const volumeToL = (value, unit) => {
  const n = Number(value);
  if (unit === 'L' || unit === 'l') return n;
  if (unit === 'ml' || unit === 'mL') return n / 1000;
  return null;
};
const COUNT_UNITS = ['颗', '只', '套', '双', '件', '罐', '袋', '盒', '包', '瓶', '桶', '卷', '箱', '托', '枚'];

/** 从规格标签确证 1 件的大小（净含量或包装数量）。只做字面可证解析，不利用外部假设。 */
function parseSpecPack(label) {
  const text = String(label || '').trim();
  if (!text) return null;
  // 1) 「5L×2 桶」「25kg×40 袋」：单包净量 × 数量
  let m = text.match(/(\d+(?:\.\d+)?)\s*(kg|g|斤|L|mL|ml)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
  if (m) {
    const unit = m[2];
    const one = unit === 'L' || unit === 'mL' || unit === 'ml' ? volumeToL(1, unit) : massToKg(1, unit);
    const first = unit === 'L' || unit === 'mL' || unit === 'ml' ? volumeToL(Number(m[1]), unit) : massToKg(Number(m[1]), unit);
    if (first !== null && one !== null) {
      const total = first * Number(m[3]);
      const base = unit === 'L' || unit === 'mL' || unit === 'ml' ? 'L' : 'kg';
      return { size: total, base, confidence: 'high', why: '规格「' + text + '」字面可证：' + m[1] + unit + ' × ' + m[3] + ' = ' + total + ' ' + base + '/件' };
    }
  }
  // 2) 单一净含量（允许前缀型号文字，如「Type4 500g/罐」「25kg 袋装」「500kg 吨袋」「2斤装」）
  //    质量用 kg/g/斤 识别，不会误伤 mm 尺寸；「25kg×40 袋」已在上一步按乘法处理。
  m = text.match(/(\d+(?:\.\d+)?)\s*(kg|g|斤)(?![a-zA-Z])/);
  if (m) {
    const kg = massToKg(Number(m[1]), m[2]);
    const packSuffix = text.match(/[\/／]\s*([^\s\/]+)/);
    const alias = packSuffix ? String(packSuffix[1]).replace(/装$/, '').slice(0, 2) : '';
    if (kg !== null) return { size: kg, base: 'kg', alias, confidence: 'high', why: '规格「' + text + '」字面可证：1 件 = ' + m[1] + m[2] + ' = ' + kg + ' kg' };
  }
  // 「200L 内涂钢桶」：仅体积规格（p-3003 另行强制不校准；p-1015 保温杯由 ONE_TO_ONE 优先按只计）
  m = text.match(/(\d+(?:\.\d+)?)\s*(mL|ml|L)(?![a-zA-Z])/);
  if (m) {
    const l = volumeToL(Number(m[1]), m[2]);
    const packSuffix = text.match(/[\/／]\s*([^\s\/]+)/);
    const alias = packSuffix ? String(packSuffix[1]).replace(/装$/, '').slice(0, 2) : '';
    if (l !== null) return { size: l, base: 'L', alias, confidence: 'high', why: '规格「' + text + '」字面可证：1 件 = ' + m[1] + m[2] + ' = ' + l + ' L' };
  }
  // 3) 「100只/盒」「500只/箱」「25kg×40 袋 托盘」等：先看 xxx/单位 或 数字+计数单位
  m = text.match(/(\d+(?:\.\d+)?)\s*(颗|只|套|双|罐|袋|盒|包|瓶|桶|卷|枚)\s*(?:\/\s*(\S+))?/);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2];
    const alias = m[3] ? String(m[3]).replace(/装$/, '').slice(0, 2) : (/^(颗|只|套|双)$/.test(unit) ? unit : '');
    return { size: n, base: unit, alias: alias && alias !== unit ? alias : '', confidence: 'high', why: '规格「' + text + '」字面可证：1 件含 ' + n + ' ' + unit + (m[3] ? '（包装：' + m[3] + '）' : '') };
  }
  return null;
}

/** 为某商品的某规格计算订单单位换算 + 行业基线校准（保守） */
function calibrateSpec(pid, productIndustryId, spec) {
  const industry = industryById[productIndustryId];
  const dim = dimensionOfUnit(industry && industry.unit);
  const oneToOne = ONE_TO_ONE[pid] || null;
  let pack = null;
  let confidence = 'low';
  let note = '';
  if (FORCE_UNCALIBRATED[pid]) {
    // 基线不校准，但仍尽量提取规格字面包装信息，供 R3 凭证数量/单位自动核对（与基线校准解耦）
    const pk = oneToOne || parseSpecPack(spec.label);
    return {
      specId: spec.id, specLabel: spec.label, calibrated: false, conversionFactor: null, baselineBatchQty: null,
      confidence: 'low', calibrationNote: FORCE_UNCALIBRATED[pid],
      orderUnit: '件', orderUnitSize: pk ? pk.size : null, orderUnitBase: pk ? pk.base : null, orderUnitAlias: pk ? (pk.alias || '') : '', medianUnit: industry ? industry.unit : '', medianBatchQty: industry ? industry.medianBatchQty : null,
    };
  }
  if (oneToOne) {
    pack = { size: oneToOne.size, base: oneToOne.base, alias: '', confidence: oneToOne.confidence, why: oneToOne.why };
  } else {
    pack = parseSpecPack(spec.label);
  }
  if (!pack) {
    return {
      specId: spec.id, specLabel: spec.label, calibrated: false, conversionFactor: null, baselineBatchQty: null,
      confidence: 'low', calibrationNote: '规格「' + spec.label + '」未给出可确证的净含量/包装数量，无法换算为行业中位单位（' + (industry ? industry.unit : '—') + '），待运营校准。',
      orderUnit: '件', orderUnitSize: null, orderUnitBase: null, orderUnitAlias: '', medianUnit: industry ? industry.unit : '', medianBatchQty: industry ? industry.medianBatchQty : null,
    };
  }
  const packBase = pack.base === '颗' || pack.base === '只' ? pack.base : pack.base;
  // 「50 颗」等计数包装：size 是每件含多少个 base 单位；量纲基准 = base 本身
  const orderUnitSize = pack.size;
  const orderUnitBase = packBase;
  const dimensionMatches = dim.kind === 'mass' ? orderUnitBase === 'kg'
    : dim.kind === 'volume' ? orderUnitBase === 'L'
      : dim.kind === 'count' ? orderUnitBase === dim.base
        : false;
  if (!dimensionMatches) {
    return {
      specId: spec.id, specLabel: spec.label, calibrated: false, conversionFactor: null, baselineBatchQty: null,
      confidence: 'low', calibrationNote: '规格「' + spec.label + '」可证 1 件 = ' + orderUnitSize + ' ' + orderUnitBase + '，但行业中位单位「' + industry.unit + '」量纲不同（' + dim.kind + '），不臆造换算，待运营校准。',
      orderUnit: '件', orderUnitSize, orderUnitBase, orderUnitAlias: pack.alias || '', medianUnit: industry.unit, medianBatchQty: industry.medianBatchQty,
    };
  }
  // 1 件 = orderUnitSize 个行业中位基准单位 → conversionFactor = orderUnitSize；baselineBatchQty(件) = round(median / conversionFactor)
  const conversionFactor = orderUnitSize;
  const baseline = Math.max(1, Math.round(industry.medianBatchQty / conversionFactor));
  confidence = confidence === 'low' ? (pack.confidence || 'high') : confidence;
  note = pack.why + '；行业 ' + industry.name + ' 中位 ' + industry.medianBatchQty + ' ' + industry.unit + ' ÷ ' + conversionFactor + ' ' + orderUnitBase + '/件 ≈ ' + baseline + ' 件/批';
  return {
    specId: spec.id, specLabel: spec.label, calibrated: true, conversionFactor, baselineBatchQty: baseline,
    confidence, calibrationNote: note,
    orderUnit: '件', orderUnitSize, orderUnitBase, orderUnitAlias: pack.alias || '', medianUnit: industry.unit, medianBatchQty: industry.medianBatchQty,
  };
}

const products = {};
const SPEC_CALIBRATIONS = {};
let calibratedCount = 0; let calibratedSpecs = 0; let totalSpecs = 0;
for (const [pid, item] of Object.entries(raw.products)) {
  const industryId = String(item.industryId || '');
  const industry = industryById[industryId];
  if (!industry) throw new Error('商品 ' + pid + ' 指向未知行业 ' + industryId);
  const rawBaseline = Math.round(Number(item.baselineBatchQty));
  if (!(rawBaseline > 0)) throw new Error('商品 ' + pid + ' baselineBatchQty 非正数');
  const specs = specsOf(pid);
  const specMap = {};
  for (const spec of specs) {
    totalSpecs += 1;
    specMap[spec.id] = calibrateSpec(pid, industryId, spec);
    if (specMap[spec.id].calibrated) calibratedSpecs += 1;
  }
  // 规格字段缺失时退回「1 件=1 件」同量纲判断（仅当商品无规格表）
  if (!specs.length) specMap.default = calibrateSpec(pid, industryId, { id: 'default', label: '' });
  SPEC_CALIBRATIONS[pid] = specMap;
  const primary = specs.length ? specMap[specs[0].id] : specMap.default;
  const calibrated = primary.calibrated === true;
  if (calibrated) calibratedCount += 1;
  const perSpecNote = specs.length
    ? specs.map((s) => s.label + '→' + (specMap[s.id].calibrated ? specMap[s.id].baselineBatchQty + ' 件(×' + specMap[s.id].conversionFactor + ' ' + specMap[s.id].orderUnitBase + ')' : '未校准')).join('；')
    : '';
  products[pid] = {
    title: item.title || '',
    ...(item.sourceCategoryId ? { sourceCategoryId: item.sourceCategoryId } : {}),
    industryId,
    // 原始调研值（不改数）
    medianBatchQty: industry.medianBatchQty,
    medianUnit: industry.unit,
    researchBaselineBatchQty: rawBaseline,
    // R2 校准输出（订单单位 = 件）
    orderUnit: '件',
    conversionFactor: calibrated ? primary.conversionFactor : null,
    calibrated,
    calibrationNote: (calibrated ? primary.calibrationNote : primary.calibrationNote) + (perSpecNote ? '。规格校准：' + perSpecNote : ''),
    confidence: calibrated ? primary.confidence : 'low',
    baselineBatchQty: calibrated ? primary.baselineBatchQty : null,
    // 兼容/展示字段
    unit: industry.unit,
    note: item.note || '',
  };
}

/** 默认兜底：全部行业中位数的中位数（由真实调研数据派生，不另行编造）；未校准 */
const sortedMedians = industries.map((i) => i.medianBatchQty).sort((a, b) => a - b);
const mid = Math.floor(sortedMedians.length / 2);
const fallbackQty = Math.round(sortedMedians.length % 2 ? sortedMedians[mid] : (sortedMedians[mid - 1] + sortedMedians[mid]) / 2);
/** 类目兜底：商品未在 products 映射时，按 demo 目录的 cat-* 类目映射到最接近的调研行业（仅原始观察值；无规格换算 → 仍未校准） */
const CATEGORY_DEFAULT_INDUSTRY = {
  'cat-fresh': 'fresh-produce',
  'cat-staple': 'rice-milling',
  'cat-snack': 'nuts-snacks',
  'cat-home': 'tissue-paper',
  'cat-digital': 'consumer-electronics',
  'cat-sport': 'footwear',
  'cat-industrial': 'resins-plastics',
};

const meta = {
  sourceFile: 'industry-batch-baselines.json',
  sourceArtifact: '.dsh/artifacts/dingqigou-20261224-industry-benchmark/industry-batch-baselines.json',
  generatedAt: raw.generatedAt || '',
  accessedAt: raw.accessedAt || '',
  currency: raw.currency || 'qty',
  methodologyVersion: raw.methodologyVersion || '',
  baselineDefinition: raw.baselineDefinition || '',
  quantitySemantics: raw.quantitySemantics || '',
  rangeDefinition: raw.rangeDefinition || '',
  limitations: Array.isArray(raw.limitations) ? raw.limitations : [],
  calibrationVersion: 'r2-unit-calibration-1',
  calibratedProducts: calibratedCount,
  totalProducts: Object.keys(products).length,
  calibratedSpecs,
  totalSpecs,
  calibrationPrinciples: [
    '只有订单单位（件）与行业中位单位可确证换算才 calibrated=true：规格标签字面净含量/包装数量（如 5kg、500g/罐、100只/盒）或同量纲 1:1（1件=1只/双/套/件）。',
    '量纲不同（kg vs L 需密度）、规格未标净重、整卷 vs 分条、发酵液 vs 成品等一律 calibrated=false：baselineBatchQty=null，不参与低批分级、不降保底 cap，平台标 BASELINE_UNCALIBRATED 待运营校准。',
    '未校准不是放过拆单：仍做同商品同规格 7 天内多批的 SUSPECTED_SPLIT 观察（仅平台），但不据此降 cap。',
    '研究原始值只作公开代理观察信号，非违规认定；绝不自动阻断订单。',
  ],
  builtAt: new Date().toISOString(),
};

const out = `/**
 * 行业 0 点批次基线（R2 单位校准版；自动生成，请勿手改；改动请改 JSON / 校准规则后重跑 tools/industry-baselines-build.mjs）
 * 来源：${meta.sourceArtifact}
 * 生成时间：${meta.generatedAt} · 方法学 v${meta.methodologyVersion} · 访问日期 ${meta.accessedAt}
 *
 * ⚠ 公开代理数据局限（原文保留）：${meta.limitations[0] || ''}
 *   · ${meta.limitations[1] || ''}
 *   · ${meta.limitations[2] || ''}
 *
 * R2 校准口径：只有 orderUnit(件) 与行业中位单位有确证换算（商品规格字面可证）才 calibrated=true；
 * 其余 calibrated=false / baselineBatchQty=null（不参与低批可疑分级、不降保底 cap，仅平台显示 BASELINE_UNCALIBRATED）。
 * 原始调研中位数与来源完整保留在 INDUSTRY_BATCH_BASELINES / PRODUCT_INDUSTRY_MAP.medianBatchQty|medianUnit|researchBaselineBatchQty。
 */

export const INDUSTRY_BASELINE_META = ${JSON.stringify(meta, null, 2)};

/** 调研行业原样转写：[{ id, name, medianBatchQty, unit, representativeValueRange, evidenceGrade, notes, sources[], contextReferences? }] */
export const INDUSTRY_BATCH_BASELINES = ${JSON.stringify(industries, null, 2)};

/**
 * 商品校准映射：每商品输出 { industryId, medianBatchQty(原始行业中位), medianUnit(原始单位), orderUnit:'件', conversionFactor(每件含多少个中位基准单位|null),
 *   calibrated, calibrationNote, confidence, baselineBatchQty(换算为订单单位「件」后的批基线；未校准=null), researchBaselineBatchQty(调研原值) }
 */
export const PRODUCT_INDUSTRY_MAP = ${JSON.stringify(products, null, 2)};

/** 规格级校准明细：SPEC_CALIBRATIONS[productId][specId] = { specId, specLabel, calibrated, conversionFactor, baselineBatchQty, confidence, calibrationNote, orderUnitSize, orderUnitBase, orderUnitAlias } */
export const SPEC_CALIBRATIONS = ${JSON.stringify(SPEC_CALIBRATIONS, null, 2)};

export const CATEGORY_DEFAULT_INDUSTRY = ${JSON.stringify(CATEGORY_DEFAULT_INDUSTRY, null, 2)};

/** 无商品映射且无类目兜底时使用：全部行业中位数的中位数（由调研数据派生，非编造）；无规格依据 → 未校准 */
export const DEFAULT_INDUSTRY_BASELINE = {
  industryId: 'default-fallback',
  name: '默认兜底（全部调研行业中位数的中位数）',
  medianBatchQty: ${fallbackQty},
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
`;

fs.writeFileSync(outPath, out, 'utf8');
console.log('wrote ' + outPath + ' (' + out.length + ' chars, ' + industries.length + ' industries, ' + Object.keys(products).length + ' products, calibrated ' + calibratedCount + '/' + Object.keys(products).length + ', specs ' + calibratedSpecs + '/' + totalSpecs + ', default=' + fallbackQty + ')');
