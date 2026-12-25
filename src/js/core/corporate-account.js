/**
 * 对公银行账户（演示）· 纯校验与演示种子
 * ------------------------------------------------------------------
 * 边界：
 *   · 真实企业（账号）的对公账户由本人在「企业资料/认证」里填写，只存本机、只读展示给其订单买家；
 *   · 四个平台演示店铺（种子商品没有 sellerId）提供**演示账户**，明确标注「演示账户（非真实）」；
 *   · 未填写对公账户的真实企业一律视为未填写，绝不套用他人/平台账户，也不展示任何个人账户。
 *
 * 本模块顶层不访问 window / document / localStorage（Node 可直接 import）。
 */

export const CORPORATE_ACCOUNT_LIMITS = {
  NAME_MIN: 2,
  NAME_MAX: 60,
  BANK_MIN: 2,
  BANK_MAX: 60,
  ACCOUNT_DIGITS_MIN: 8,
  ACCOUNT_DIGITS_MAX: 32,
};

/** 去掉空格/横线（含全角）后只保留数字 */
export function normalizeAccountNo(raw) {
  return String(raw === null || raw === undefined ? '' : raw).replace(/[\s\-－—–]/g, '');
}

/** 对公账号展示格式：每 4 位一组（空串原样返回） */
export function formatAccountNo(raw) {
  const digits = normalizeAccountNo(raw);
  if (!digits) return '';
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

const textOf = (value) => String(value === null || value === undefined ? '' : value).trim();

/**
 * 校验并归一化对公银行账户。
 * @param {{ accountName?:string, bankName?:string, branchName?:string, accountNo?:string }} input
 * @returns {{ ok:true, account:{accountName:string,bankName:string,branchName:string,accountNo:string} }
 *          | { ok:false, field:string, errors:object, message:string }}
 */
export function validateCorporateAccount(input = {}) {
  const L = CORPORATE_ACCOUNT_LIMITS;
  const errors = {};
  const accountName = textOf(input.accountName);
  const bankName = textOf(input.bankName);
  const branchName = textOf(input.branchName);
  const accountNo = normalizeAccountNo(input.accountNo);
  if (accountName.length < L.NAME_MIN || accountName.length > L.NAME_MAX) {
    errors.accountName = '开户名（户名）需为 ' + L.NAME_MIN + '–' + L.NAME_MAX + ' 个字符';
  }
  if (bankName.length < L.BANK_MIN || bankName.length > L.BANK_MAX) {
    errors.bankName = '开户行需为 ' + L.BANK_MIN + '–' + L.BANK_MAX + ' 个字符';
  }
  if (branchName.length < L.BANK_MIN || branchName.length > L.BANK_MAX) {
    errors.branchName = '支行名称需为 ' + L.BANK_MIN + '–' + L.BANK_MAX + ' 个字符';
  }
  if (!/^\d+$/.test(accountNo) || accountNo.length < L.ACCOUNT_DIGITS_MIN || accountNo.length > L.ACCOUNT_DIGITS_MAX) {
    errors.accountNo = '对公账号需为 ' + L.ACCOUNT_DIGITS_MIN + '–' + L.ACCOUNT_DIGITS_MAX + ' 位数字（可含空格或横线）';
  }
  const fields = ['accountName', 'bankName', 'branchName', 'accountNo'];
  const first = fields.find((key) => errors[key]);
  if (first) return { ok: false, field: first, errors, message: errors[first] };
  return { ok: true, account: { accountName, bankName, branchName, accountNo } };
}

/** 校验单个字段（用于表单内联错误） */
export function validateCorporateAccountField(field, value, input = {}) {
  const merged = { ...input, [field]: value };
  const result = validateCorporateAccount(merged);
  if (result.ok) return '';
  return result.errors[field] || '';
}

/**
 * 种子商家演示对公账户（仅用于四个平台演示店铺的种子商品；全部标注 demo:true）。
 * 账号为明显无效的演示号（0000…），银行/支行为虚构名称 —— 不是真实银行账户。
 */
export const DEMO_SHOP_ACCOUNTS = {
  'shop-fresh': {
    shopId: 'shop-fresh',
    accountName: '周末鲜生（演示商户）',
    bankName: '演示对公银行（非真实机构）',
    branchName: '演示营业部',
    accountNo: '0000000000000001',
    demo: true,
    note: '演示账户：种子商家预置，非真实银行账户，请勿转账。',
  },
  'shop-market': {
    shopId: 'shop-market',
    accountName: '囤货超市（演示商户）',
    bankName: '演示对公银行（非真实机构）',
    branchName: '演示营业部',
    accountNo: '0000000000000002',
    demo: true,
    note: '演示账户：种子商家预置，非真实银行账户，请勿转账。',
  },
  'shop-clean': {
    shopId: 'shop-clean',
    accountName: '洁净生活馆（演示商户）',
    bankName: '演示对公银行（非真实机构）',
    branchName: '演示营业部',
    accountNo: '0000000000000003',
    demo: true,
    note: '演示账户：种子商家预置，非真实银行账户，请勿转账。',
  },
  'shop-digital': {
    shopId: 'shop-digital',
    accountName: '数码运动旗舰店（演示商户）',
    bankName: '演示对公银行（非真实机构）',
    branchName: '演示营业部',
    accountNo: '0000000000000004',
    demo: true,
    note: '演示账户：种子商家预置，非真实银行账户，请勿转账。',
  },
};

export default {
  CORPORATE_ACCOUNT_LIMITS,
  DEMO_SHOP_ACCOUNTS,
  normalizeAccountNo,
  formatAccountNo,
  validateCorporateAccount,
  validateCorporateAccountField,
};
