/**
 * 账号映射契约单测（2026-11-27）
 *
 * 事故背景：网页版注册用「用户名」，Supabase 实际存 `用户名@mhxy.example.com`；
 * 桌面端登录只认邮箱格式，用户填 `ceshi` 被前端挡回「请输入合法的邮箱和密码」，
 * 而他刚在网页版注册成功——两端规则漂移的直接后果。
 *
 * 这份测试盯住四件事：
 * 1. 用户名 → 内部邮箱，和网页版 AuthContext.usernameToEmail 逐字一致
 * 2. 完整邮箱原样通过（老用户不能因为这次修改登不上）
 * 3. 不合规输入给出能照着改的提示，而不是笼统报错
 * 4. 内部邮箱 → 用户名可反解，设置页不再把 `ceshi@mhxy.example.com` 直接摊给用户看
 */
import {
  ACCOUNT_EMAIL_DOMAIN,
  ACCOUNT_USERNAME_RE,
  emailToUsername,
  resolveLoginIdentifier,
  usernameToEmail
} from '../src/shared/account.ts'

let passed = 0
let failed = 0

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1
  } else {
    failed += 1
    console.log(`FAIL ${name}${detail ? ' :: ' + detail : ''}`)
  }
}

/* ---------- 1. 用户名 → 内部邮箱 ---------- */
check('域名与网页版一致', ACCOUNT_EMAIL_DOMAIN === 'mhxy.example.com', ACCOUNT_EMAIL_DOMAIN)
check('ceshi → ceshi@mhxy.example.com', usernameToEmail('ceshi') === 'ceshi@mhxy.example.com')
check('大写也转小写', usernameToEmail('CeShi') === 'ceshi@mhxy.example.com')
check('两侧空格被裁掉', usernameToEmail('  ceshi  ') === 'ceshi@mhxy.example.com')

/* ---------- 2. 用户名规则与网页版一致 ---------- */
check('2 位可通过', ACCOUNT_USERNAME_RE.test('ab'))
check('1 位拒绝', !ACCOUNT_USERNAME_RE.test('a'))
check('20 位可通过', ACCOUNT_USERNAME_RE.test('a'.repeat(20)))
check('21 位拒绝', !ACCOUNT_USERNAME_RE.test('a'.repeat(21)))
check('下划线可通过', ACCOUNT_USERNAME_RE.test('my_name'))
check('中文拒绝（网页版同样拒绝）', !ACCOUNT_USERNAME_RE.test('测试'))

/* ---------- 3. resolveLoginIdentifier 各分支 ---------- */
const byName = resolveLoginIdentifier('ceshi')
check('用户名解析成功', byName.ok === true)
check('映射到内部邮箱', byName.ok && byName.email === 'ceshi@mhxy.example.com')
check('标记为 viaUsername', byName.ok && byName.viaUsername === true)
check('username 为小写', byName.ok && byName.username === 'ceshi')

const byMail = resolveLoginIdentifier('laoban01@mhxy.example.com')
check('完整邮箱解析成功', byMail.ok === true)
check('邮箱原样（小写）', byMail.ok && byMail.email === 'laoban01@mhxy.example.com')
check('邮箱不是 viaUsername', byMail.ok && byMail.viaUsername === false)
check('内部邮箱反解出用户名', byMail.ok && byMail.username === 'laoban01')

const realMail = resolveLoginIdentifier('540706453@qq.com')
check('真实邮箱也放行', realMail.ok === true && realMail.email === '540706453@qq.com')
check('外部邮箱不反解成本产品用户名', realMail.ok && realMail.username === '540706453')

/* ---------- 4. 错误提示要能照着改 ---------- */
const empty = resolveLoginIdentifier('   ')
check('空输入拒绝', empty.ok === false)
check('空输入提示提到「用户名」或「邮箱」', empty.ok === false && /用户名|邮箱/.test(empty.reason))

const tooShort = resolveLoginIdentifier('a')
check('1 位用户名拒绝', tooShort.ok === false)
check('短用户名提示写了规则', tooShort.ok === false && /2[–\-]20/.test(tooShort.reason))

const badMail = resolveLoginIdentifier('ceshi@')
check('残缺邮箱拒绝', badMail.ok === false)
check('残缺邮箱提示提到格式', badMail.ok === false && /格式/.test(badMail.reason))

const chinese = resolveLoginIdentifier('测试')
check('中文用户名拒绝', chinese.ok === false)
check('中文提示写了规则', chinese.ok === false && /字母/.test(chinese.reason))

const tooLong = resolveLoginIdentifier('a'.repeat(300))
check('超长输入拒绝', tooLong.ok === false)

/* ---------- 5. 内部邮箱反解 ---------- */
check('内部邮箱反解', emailToUsername('Ceshi@mhxy.example.com') === 'ceshi')
check('外部邮箱不反解', emailToUsername('540706453@qq.com') === null)
check('无 @ 不反解', emailToUsername('ceshi') === null)
check('空串不反解', emailToUsername('@mhxy.example.com') === null)

console.log(`ACCOUNT_TEST_PASSED=${passed}  FAILED=${failed}`)
process.exit(failed === 0 ? 0 : 1)
