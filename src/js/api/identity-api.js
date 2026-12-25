/**
 * 身份（个人 / 企业）与企业认证（演示）· 网页端（task-75）
 * ------------------------------------------------------------------
 * 复用现有企业/供应商档案：role='factory'（生产经理）视为既有供货资质企业，预认证 + 一键切企业；
 * 普通账号填写演示企业认证表单后具备企业身份（采购认证不要求生产许可证）；
 * 可选勾选「演示供货资质」用于认领/供货（既有 factory 账号默认具备并可声明体系认证）。
 * 切换只改 user.identity + enterpriseProfile，不动任何商品/需求/订单/草稿/认领数据。
 * 存储：用户记录内 `identity` / `enterpriseProfile` 字段（sxg:users，由 mock-api 登录/用户管理读写，不改其结构契约）。
 */
import { STORAGE_KEYS } from '../core/constants.js';
import { local, session as sessionStore } from './storage.js';
import { registerEnterpriseIdentity } from './governance-api.js';
import { DEMO_SHOP_ACCOUNTS, formatAccountNo, validateCorporateAccount } from '../core/corporate-account.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const trim = (v) => String(v === null || v === undefined ? '' : v).trim();
const VALID_INVOICE = ['增值税专用发票', '增值税普通发票', '电子普通发票', '其他'];
const VALID_CERTS = ['ISO9001', 'ISO14001', 'ISO45001', 'industryLicense', 'other'];
const DEMO_FACTORY_CODE = '91310000MA1DEMO01X';

function readUsers() { const list = local.get(STORAGE_KEYS.users, []); return Array.isArray(list) ? list : []; }
function writeUsers(list) { return local.set(STORAGE_KEYS.users, list); }
/**
 * 会话读取与 mock-api 的 readSessionRecord/getSession 对齐：
 * 勾选「记住我」→ localStorage；未勾选（含注册后直接进入引导）→ sessionStorage。
 * 历史版本这里只读 localStorage，导致「注册后未重新登录即提交企业认证」误报未登录（P7）。
 */
function readSessionRecord() {
  const fromLocal = local.get(STORAGE_KEYS.session, null);
  if (fromLocal && typeof fromLocal === 'object' && (fromLocal.token || fromLocal.userId || fromLocal.uid)) return fromLocal;
  const fromSession = sessionStore.get(STORAGE_KEYS.session, null);
  if (fromSession && typeof fromSession === 'object' && (fromSession.token || fromSession.userId || fromSession.uid)) return fromSession;
  return null;
}
function sessionUserId() {
  const s = readSessionRecord();
  if (!s) return '';
  if (s.expiresAt && Number.isFinite(Number(s.expiresAt)) && Date.now() > Number(s.expiresAt)) return '';
  return String(s.userId || s.uid || '');
}
function rawUser(userId) { const id = String(userId || sessionUserId() || ''); return readUsers().find((u) => u && u.id === id) || null; }

/** 既有供货企业（role='factory'）的预认证演示档案；真实资质/工商认证待后端 */
export function legacySupplierProfile(user) {
  if (!user || user.role !== 'factory') return null;
  return {
    enterpriseName: trim(user.companyName || user.enterpriseName || '老周生产示范企业（演示）'),
    creditCode: trim(user.creditCode || DEMO_FACTORY_CODE),
    licenseName: '既有供应商资质档案（演示复用）', licenseType: 'text/plain', licenseSize: 0, licenseNote: '复用既有供货资质/企业档案（演示，不联网核验）',
    contactName: trim(user.nickname || '企业联系人'), contactPhone: trim(user.phone || ''),
    invoiceType: '增值税专用发票', taxRate: '13%', taxRateNote: '', taxNo: trim(user.taxNo || DEMO_FACTORY_CODE), bankInfo: '演示开户行 0000 0000 0000', region: trim(user.region || '上海市'),
    supplyQualified: true, certifications: ['ISO9001', 'ISO14001', 'ISO45001'],
    certified: true, certMode: 'legacy-supplier', certifiedAt: user.createdAt || Date.now(), demo: true,
  };
}

/** 当前账号的有效企业档案（已认证才返回 certified:true；否则仅保留已提交信息/默认空） */
export function effectiveEnterpriseProfile(userId) {
  const user = rawUser(userId);
  if (!user) return null;
  const stored = user.enterpriseProfile && typeof user.enterpriseProfile === 'object' ? user.enterpriseProfile : null;
  if (stored && stored.certified === true) return { ...stored, supplyQualified: stored.supplyQualified === true, certifications: Array.isArray(stored.certifications) ? stored.certifications : [] };
  const legacy = legacySupplierProfile(user);
  if (legacy) return legacy;
  return null;
}

/** 当前有效身份：显式 user.identity 优先；旧 factory 账号默认 enterprise；其余 personal */
export function activeIdentityOf(user) {
  const u = user || rawUser();
  if (!u) return 'personal';
  if (u.identity === 'enterprise' || u.identity === 'personal') return u.identity;
  // 既有 factory 供货账号默认企业身份（预认证演示）；普通账号提交企业认证后仍需显式切换，避免认证动作隐式改变发布身份
  return u.role === 'factory' ? 'enterprise' : 'personal';
}

export function isEnterpriseCertified(userId) { return Boolean(effectiveEnterpriseProfile(userId)); }
export function isEnterpriseSupply(userId) { const p = effectiveEnterpriseProfile(userId); return Boolean(p && p.supplyQualified === true); }

/** 身份状态与权限（页面/其他 API 用） */
export function getIdentity() {
  const user = rawUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const profile = effectiveEnterpriseProfile(user.id);
  const identity = activeIdentityOf(user);
  const certified = Boolean(profile);
  const supplyQualified = Boolean(profile && profile.supplyQualified === true);
  const enterprise = identity === 'enterprise';
  return ok({
    identity, label: identity === 'enterprise' ? '企业身份' : '个人身份',
    user: { id: user.id, nickname: user.nickname || '', phone: user.phone || '', role: user.role || 'shopper' },
    personal: { available: true, label: '个人' },
    enterprise: { certified, canSwitch: certified, label: '企业', supplyQualified, certifications: profile ? profile.certifications || [] : [], profile: profile || null },
    permissions: {
      canPublishIdle: identity === 'personal',
      canPublishPersonalDemand: identity === 'personal',
      canPublishEnterpriseDemand: enterprise && certified,
      canPublishEnterpriseProduct: enterprise && certified,
      canClaim: enterprise && certified && supplyQualified,
      canViewMyClaims: enterprise && certified && supplyQualified,
    },
    hints: {
      personal: '个人身份：可发布闲置与个人需求；不可发布企业需求/企业商品；个人不可认领需求',
      enterprise: '企业身份：可发布企业需求' + (certified ? '（已认证）' : '（需先认证）') + (supplyQualified ? '；具备供货资质，可认领需求并逐项响应' : '；采购认证不含供货资质，认领/供货需现有供货资质'),
    },
  });
}

/** 提交演示企业认证（不自动切换身份；通过后由页面/用户调用 switchIdentity('enterprise')） */
export function submitEnterpriseCertification(form = {}) {
  const user = rawUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const enterpriseName = trim(form.enterpriseName);
  const creditCode = trim(form.creditCode).toUpperCase();
  const contactName = trim(form.contactName);
  const contactPhone = trim(form.contactPhone);
  const invoiceType = trim(form.invoiceType);
  const taxRate = trim(form.taxRate || '13%');
  const taxRateNote = trim(form.taxRateNote);
  const licenseNote = trim(form.licenseNote);
  const licenseFile = form.licenseFile && typeof form.licenseFile === 'object' ? form.licenseFile : null;
  const licenseName = trim(form.licenseName || (licenseFile && licenseFile.name) || '');
  if (enterpriseName.length < 2 || enterpriseName.length > 80) return fail('IDENTITY_CERT_INVALID', '企业名称需为 2–80 字', { field: 'enterpriseName' });
  if (!/^[0-9A-Z]{18}$/.test(creditCode)) return fail('IDENTITY_CERT_INVALID', '统一社会信用代码需为 18 位数字/大写字母（演示格式校验，不联网核验）', { field: 'creditCode' });
  if (!licenseName && !licenseNote) return fail('IDENTITY_CERT_INVALID', '请提供营业执照本地文件/图片或填写执照说明（演示）', { field: 'license' });
  if (licenseNote.length > 200) return fail('IDENTITY_CERT_INVALID', '营业执照说明不超过 200 字', { field: 'licenseNote' });
  if (contactName.length < 1 || contactName.length > 30) return fail('IDENTITY_CERT_INVALID', '企业联系人需为 1–30 字', { field: 'contactName' });
  if (!/^(1[3-9]\d{9}|0\d{2,3}-?\d{7,8})$/.test(contactPhone)) return fail('IDENTITY_CERT_INVALID', '联系电话需为 11 位手机或含区号座机', { field: 'contactPhone' });
  if (VALID_INVOICE.indexOf(invoiceType) < 0) return fail('IDENTITY_CERT_INVALID', '请选择开票发票类型', { field: 'invoiceType' });
  if (form.taxNo && trim(form.taxNo).length > 30) return fail('IDENTITY_CERT_INVALID', '开票税号不超过 30 字', { field: 'taxNo' });
  if (form.bankInfo && trim(form.bankInfo).length > 100) return fail('IDENTITY_CERT_INVALID', '开户信息不超过 100 字', { field: 'bankInfo' });
  const supplyQualified = form.supplyQualified === true;
  const certsInput = Array.isArray(form.certifications) ? form.certifications.map(String) : [];
  if (certsInput.some((c) => VALID_CERTS.indexOf(c) < 0)) return fail('IDENTITY_CERT_INVALID', '体系/行业认证取值不合法', { field: 'certifications' });
  const now = Date.now();
  const prev = user.enterpriseProfile && typeof user.enterpriseProfile === 'object' ? user.enterpriseProfile : {};
  const profile = {
    enterpriseName, creditCode, licenseName: licenseName || '营业执照说明（演示）', licenseType: licenseFile ? trim(licenseFile.type) : 'text/plain', licenseSize: licenseFile ? Number(licenseFile.size) || 0 : 0,
    licenseNote, contactName, contactPhone, invoiceType, taxRate, taxRateNote, taxNo: trim(form.taxNo), bankInfo: trim(form.bankInfo), region: trim(form.region || prev.region || ''),
    supplyQualified, certifications: supplyQualified ? certsInput : [], certified: true, certMode: 'demo-form', certifiedAt: now, demo: true,
    note: '演示企业认证：仅本机记录，不联网核验工商/征信/许可证；采购认证不要求生产许可证，供货资格需现有供货资质（演示勾选）',
  };
  const list = readUsers().map((u) => (u && u.id === user.id ? { ...u, enterpriseProfile: profile } : u));
  writeUsers(list);
  // §1.5 企业认证同步做重名/同主体提醒与关联企业组标记（治理 sidecar；不影响认证成功）
  let relatedNotice = null;
  try {
    const related = registerEnterpriseIdentity(user.id, {
      enterpriseName, creditCode, legalName: contactName, contactName, address: profile.region || '', region: profile.region || '', contactPhone, certifiedAt: now,
    });
    if (related.ok) relatedNotice = { warnings: related.data.warnings || [], relatedGroupId: related.data.groupId || '', suspectedSameController: related.data.suspectedSameController === true, relatedEnterprises: related.data.relatedEnterprises || [] };
  } catch (error) { /* 关联识别旁路，不影响认证主流程 */ }
  return ok({
    profile, certified: true, identity: activeIdentityOf({ ...user, enterpriseProfile: profile }),
    ...(relatedNotice ? {
      relatedWarning: relatedNotice.warnings.length ? ('首次提醒：' + relatedNotice.warnings.join('；')) : '',
      relatedWarnings: relatedNotice.warnings, relatedGroupId: relatedNotice.relatedGroupId,
      suspectedSameController: relatedNotice.suspectedSameController, relatedEnterprises: relatedNotice.relatedEnterprises,
    } : {}),
  });
}

/** 切换当前身份：personal / enterprise；企业需已认证；不动业务数据 */
export function switchIdentity(target) {
  const user = rawUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const next = target === 'enterprise' ? 'enterprise' : (target === 'personal' ? 'personal' : '');
  if (!next) return fail('IDENTITY_INVALID', '身份只能是 personal（个人）或 enterprise（企业）', { field: 'target' });
  if (next === 'enterprise' && !effectiveEnterpriseProfile(user.id)) {
    return fail('IDENTITY_ENTERPRISE_NOT_CERTIFIED', '请先完成企业认证（演示）再切换为企业身份（采购认证不要求生产许可证）');
  }
  const changed = activeIdentityOf(user) !== next || user.identity !== next;
  const list = readUsers().map((u) => (u && u.id === user.id ? { ...u, identity: next } : u));
  writeUsers(list);
  const updated = rawUser(user.id);
  const idData = getIdentity().data;
  return ok({ identity: next, switched: changed, user: idData.user, permissions: idData.permissions, enterprise: idData.enterprise });
}

export function listEnterpriseProfiles() { return readUsers().filter((u) => u && effectiveEnterpriseProfile(u.id)).map((u) => ({ userId: u.id, ...effectiveEnterpriseProfile(u.id) })); }

/* ------------------------------------------------------------------ *
 * 对公银行账户（演示）：按企业账号独立保存，只读解析给支付页
 * ------------------------------------------------------------------ */

/** 独立的对公账户表（不写进企业档案/用户公开视图，避免 listEnterpriseProfiles 等把账户回显给他人） */
export const CORPORATE_ACCOUNTS_KEY = 'sxg:corporate-accounts';

function readCorporateAccounts() {
  const raw = local.get(CORPORATE_ACCOUNTS_KEY, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function cleanCorporateAccount(record) {
  if (!record || typeof record !== 'object') return null;
  const accountNo = String(record.accountNo || '');
  return {
    accountName: String(record.accountName || ''),
    bankName: String(record.bankName || ''),
    branchName: String(record.branchName || ''),
    accountNo,
    formattedAccountNo: formatAccountNo(accountNo),
    demo: record.demo === true,
    updatedAt: Number(record.updatedAt) || 0,
  };
}

const enterpriseAccountKey = (userId) => 'enterprise:' + String(userId || '');

/** 读取当前登录账号自己企业的对公账户（绝不返回其他企业的账户） */
export function getCorporateAccount() {
  const user = rawUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const certified = Boolean(effectiveEnterpriseProfile(user.id));
  const record = readCorporateAccounts()[enterpriseAccountKey(user.id)] || null;
  return ok({ certified, canEdit: certified, account: cleanCorporateAccount(record) });
}

/** 保存当前登录账号自己企业的对公账户（须已完成企业认证；演示仅保存于本机） */
export function saveCorporateAccount(input = {}) {
  const user = rawUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  if (!effectiveEnterpriseProfile(user.id)) {
    return fail('IDENTITY_ENTERPRISE_NOT_CERTIFIED', '请先完成企业认证（演示）后再填写对公账户', { field: 'certified' });
  }
  const checked = validateCorporateAccount(input || {});
  if (!checked.ok) return fail('CORPORATE_ACCOUNT_INVALID', checked.message, { field: checked.field, errors: checked.errors });
  const map = readCorporateAccounts();
  const record = { ...checked.account, demo: false, updatedAt: Date.now() };
  map[enterpriseAccountKey(user.id)] = record;
  const written = local.set(CORPORATE_ACCOUNTS_KEY, map);
  if (written === false && local.persistent) {
    return fail('QUOTA_EXCEEDED', '本机存储空间不足，对公账户未能保存；请清理演示数据后重试', { field: 'corporateAccount' });
  }
  return ok({ account: cleanCorporateAccount(record) });
}

/** 清空当前登录账号自己企业的对公账户（清空后其商品买家会看到「尚未填写」） */
export function clearCorporateAccount() {
  const user = rawUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const map = readCorporateAccounts();
  delete map[enterpriseAccountKey(user.id)];
  local.set(CORPORATE_ACCOUNTS_KEY, map);
  return ok({ account: null });
}

/**
 * 支付页只读解析：按订单卖家的 key 取展示名与预填对公账户。
 *   · 'enterprise:<userId>' → 该企业自己填写的账户；未填写 → account:null, missing:true（绝不套用他人账户）；
 *   · 'shop:<shopId>' → 四个种子演示店铺的**演示账户**（demo:true，明显非真实账号）。
 * 不提供任何「列出全部账户」的接口。
 */
export function getSellerCheckout(sellerKeyInput) {
  const key = String(sellerKeyInput || '').trim();
  if (key.indexOf('shop:') === 0) {
    const shopId = key.slice(5);
    const demo = DEMO_SHOP_ACCOUNTS[shopId] || null;
    if (!demo) return ok({ sellerKey: key, kind: 'shop', sellerName: '平台商家', account: null, demo: false, missing: true });
    return ok({
      sellerKey: key,
      kind: 'shop',
      sellerName: String(demo.accountName || '').replace(/（演示商户）$/, ''),
      account: cleanCorporateAccount({ ...demo, updatedAt: 0 }),
      demo: true,
      missing: false,
    });
  }
  if (key.indexOf('enterprise:') === 0) {
    const uid = key.slice('enterprise:'.length);
    const target = rawUser(uid);
    const profile = target ? effectiveEnterpriseProfile(uid) : null;
    const sellerName = String((profile && profile.enterpriseName) || (target && target.nickname) || '企业商家');
    const record = readCorporateAccounts()[key] || null;
    return ok({
      sellerKey: key,
      kind: 'enterprise',
      sellerName,
      account: cleanCorporateAccount(record),
      demo: false,
      missing: !record,
    });
  }
  return fail('CORPORATE_SELLER_INVALID', '未知的卖家标识');
}

export default {
  getIdentity, switchIdentity, submitEnterpriseCertification, isEnterpriseCertified, isEnterpriseSupply, effectiveEnterpriseProfile, activeIdentityOf, legacySupplierProfile, listEnterpriseProfiles,
  getCorporateAccount, saveCorporateAccount, clearCorporateAccount, getSellerCheckout,
};
