#!/usr/bin/env node
/*
 * Appendix 4 runner: the 54 manuscript test cases, TC001-TC054, in order,
 * against a freshly seeded stack (web/e2e/appendix4/stack.sh).
 *
 *   TC_DIR=<scratch> OUT_DIR=<results folder> RUN=1 \
 *     node web/e2e/appendix4/run-appendix4.mjs            # all 54
 *   ... run-appendix4.mjs TC001,TC002                     # a subset
 *
 * Each case follows the manuscript's Test Steps with its Input Data and is
 * judged against its Expected Result exactly as written. A case records the
 * checks it made; it passes only when every check holds. A failed case does
 * not stop the run: the next case carries on from whatever state is left.
 *
 * From Run 2, eight cases (TC009, TC013, TC015, TC016, TC017, TC031, TC040,
 * TC041) are judged against the revised Expected Result in Appendix 4: the
 * behaviour they described was changed on purpose after the manuscript was
 * written. Each such case notes what the manuscript's wording asked and why.
 *
 * Writes OUT_DIR/run-<RUN>-results.csv, OUT_DIR/run-<RUN>-results.json and
 * OUT_DIR/run-<RUN>-evidence/<case>-*.png|json|pdf|txt|csv. Session tokens
 * and passwords are never written to evidence.
 *
 * Plain Node + the repo's own Playwright (not the @playwright/test runner),
 * so the default `npm run e2e` suite never picks this file up.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))
const WEB = path.resolve(here, '../..')
const require = createRequire(import.meta.url)
const { chromium } = require(path.join(WEB, 'node_modules/playwright'))
const { make: makeFixtures } = require('./fixtures.cjs')

const must = (k) => {
  if (!process.env[k]) throw new Error(`Set ${k}`)
  return process.env[k]
}
const BASE = process.env.TC_BASE_URL ?? 'http://127.0.0.1:5197'
if (/:5173\b/.test(BASE)) throw new Error('Refusing :5173 (the live proxy).')
const TC_DIR = must('TC_DIR')
const OUT_DIR = must('OUT_DIR')
const RUN = process.env.RUN ?? '1'
const ONLY = process.argv[2] ? new Set(process.argv[2].split(',')) : null
// Boundary check only: the app clock frozen at this instant (see README).
const FAKE_NOW = process.env.TC_FAKE_NOW || null
const EVID = path.join(OUT_DIR, `run-${RUN}-evidence`)
const FILES = path.join(TC_DIR, 'files')
fs.mkdirSync(EVID, { recursive: true })

/* ── Clock and dates (Asia/Manila) ─────────────────────────────────────── */

const appNow = () => (FAKE_NOW ? new Date(FAKE_NOW) : new Date())
const manilaParts = (d) => {
  const s = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(d)
  const [date, time] = s.split(', ')
  return { date, time: time.replace(/^24/, '00') }
}
const longDate = (d) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', month: 'long', day: 'numeric', year: 'numeric' }).format(d)
const longDateTime = (d) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(d).replace(/\u202f/g, ' ').replace(' at ', ' ')
const TODAY_ISO = manilaParts(appNow()).date
const TODAY_LONG = longDate(appNow())

/* ── Browser: one context per account, all on Manila time ──────────────── */

const browser = await chromium.launch()
const ctxs = {}
let cur = null

async function P(who) {
  if (!ctxs[who]) {
    const context = await browser.newContext({
      baseURL: BASE, timezoneId: 'Asia/Manila', locale: 'en-PH',
      viewport: { width: 1440, height: 1000 }, acceptDownloads: true,
    })
    if (FAKE_NOW) await context.clock.setFixedTime(new Date(FAKE_NOW))
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    ctxs[who] = { context, page }
  }
  if (cur) cur.page = ctxs[who].page
  return ctxs[who].page
}
const CTX = (who) => ctxs[who].context

async function settle(p, ms = 1500) {
  await p.waitForLoadState('networkidle').catch(() => {})
  await p.waitForTimeout(ms)
}
// Owner screens raise notices as modals ("Business Permit suspended" ...).
async function dismiss(p) {
  for (let i = 0; i < 6; i++) {
    const b = p.getByRole('button', { name: 'I understand' })
    if ((await b.count()) && (await b.first().isVisible().catch(() => false))) {
      await b.first().click()
      await p.waitForTimeout(400)
    } else break
  }
}
async function go(p, url, ms = 1500) {
  await p.goto(url)
  await settle(p, ms)
  await dismiss(p)
}
const text = async (p, sel = 'main') => (await p.locator(sel).first().innerText().catch(() => '')) || ''
const flat = (s) => s.replace(/\s*\n+\s*/g, ' / ').trim()
const pathOf = (p) => new URL(p.url()).pathname
async function alerts(p) {
  const a = p.getByRole('alert')
  const out = []
  for (let i = 0; i < (await a.count()); i++) {
    const t = (await a.nth(i).innerText().catch(() => '')).trim()
    if (t) out.push(t.replace(/\s*\n+\s*/g, ' — '))
  }
  return out.join(' | ')
}
async function dialogs(p) {
  const d = p.getByRole('dialog').or(p.getByRole('alertdialog'))
  const out = []
  for (let i = 0; i < (await d.count()); i++) {
    if (await d.nth(i).isVisible().catch(() => false)) out.push(flat(await d.nth(i).innerText().catch(() => '')))
  }
  return out.join(' || ')
}
// The wizard's section pills, e.g. "4 / Business Operation / (complete)".
const stepList = async (p) => (await p.getByRole('list', { name: 'Application sections' }).getByRole('button').allInnerTexts()).map(flat)
// A dialog's words without its buttons.
const words = (s) => s.replace(/\s*\/\s*Cancel\b[\s\S]*$/, '')
const top = (p) => p.getByRole('dialog').or(p.getByRole('alertdialog')).last()
async function tokens(p) {
  return p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('biztrack.token.'))).catch(() => [])
}
async function trySignIn(p, door, email, password = 'biztrack1') {
  await p.goto(door)
  await settle(p, 500)
  await p.locator('input[name=email]').fill(email)
  await p.locator('input[name=password]').fill(password)
  await p.getByRole('button', { name: 'Sign In', exact: true }).click()
  await Promise.race([
    p.waitForURL((u) => !/\/login$/.test(new URL(u).pathname), { timeout: 15_000 }).catch(() => {}),
    p.getByRole('alert').first().waitFor({ timeout: 15_000 }).catch(() => {}),
  ])
  await settle(p, 1200)
}
async function signIn(who, door, email, password) {
  const p = await P(who)
  await trySignIn(p, door, email, password)
  return p
}
// Calls the API with this account's own session, from inside its page, so the
// token never leaves the browser.
async function api(who, method, url, body) {
  const p = await P(who)
  return p.evaluate(async ({ method, url, body }) => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('biztrack.token.'))
    const res = await fetch('/api/v1' + url, {
      method,
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json',
        ...(key ? { Authorization: 'Bearer ' + localStorage.getItem(key) } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch {}
    return { status: res.status, json }
  }, { method, url, body })
}
async function apiBytes(who, url) {
  const p = await P(who)
  const b64 = await p.evaluate(async (url) => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('biztrack.token.'))
    const res = await fetch('/api/v1' + url, { headers: { Authorization: 'Bearer ' + localStorage.getItem(key) } })
    const buf = new Uint8Array(await res.arrayBuffer())
    let s = ''
    for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i])
    return btoa(s)
  }, url)
  return Buffer.from(b64, 'base64')
}
// Click "Approve"/"Yes, ..." style confirmations when one is raised.
async function confirmIfAsked(p, name) {
  const d = top(p)
  if ((await d.count()) && (await d.isVisible().catch(() => false))) {
    const b = d.getByRole('button', { name })
    if (await b.count()) {
      const said = flat(await d.innerText())
      await b.first().click()
      await settle(p, 1200)
      return said
    }
  }
  return ''
}

/* ── Evidence ──────────────────────────────────────────────────────────── */

const SECRETS = ['Sanitary#2026', 'sanitary1', 'Sampaguita#2026', 'Ilang-Ilang#2027', 'biztrack1', 'wrongpass99']
const redact = (s) => SECRETS.reduce((acc, x) => acc.split(x).join('[password]'), String(s))
function scrub(o) {
  return JSON.parse(JSON.stringify(o, (k, v) => (/token|password|secret|api_key/i.test(k) ? '[removed]' : v)))
}
async function shot(p, suffix = 'result', opts = {}) {
  const f = `${cur.id}-${suffix}.png`
  await p.screenshot({ path: path.join(EVID, f), fullPage: true, ...opts }).catch(() => {})
  cur.evidence.push(f)
  return f
}
function save(suffix, content) {
  const f = `${cur.id}-${suffix}`
  const body = Buffer.isBuffer(content)
    ? content
    : typeof content === 'string' ? redact(content) : redact(JSON.stringify(scrub(content), null, 2))
  fs.writeFileSync(path.join(EVID, f), body)
  cur.evidence.push(f)
  return f
}
const check = (ok, what) => cur.checks.push({ ok: !!ok, what })
const note = (s) => cur.notes.push(s)

/* ── Cases ─────────────────────────────────────────────────────────────── */

const cases = []
const tc = (id, meta, fn) => cases.push({ id, ...meta, fn })
const SCRIPTED = 'Scripted'
const BY_EYE = 'Scripted; screenshot also checked by hand'
const S = {} // state carried between cases
const OWNER = 'owner@biztrack.local'
const firstMatch = (s, re) => (s.match(re) || [])[1] || ''

tc('TC001', { how: SCRIPTED }, async () => {
  const p = await signIn('owner', '/login', OWNER)
  const t = await text(p)
  const cards = ['New Business Permit', 'Renew Business Permit', 'Amendment Form', 'Other Requirements']
  const seen = cards.filter((c) => t.includes(c))
  check(pathOf(p) === '/dashboard', 'signed in and taken to the Home page')
  check(seen.length === 4, 'Home shows the start cards')
  await shot(p)
  return `Signed in and landed on ${pathOf(p)} showing the ${seen.length} start cards (${seen.join(', ')}).`
})

tc('TC002', { how: SCRIPTED }, async () => {
  const p = await signIn('anon-2', '/login', OWNER, 'wrongpass99')
  const a = await alerts(p)
  S.wrongPasswordAlert = a
  check(a, 'an error message is shown')
  check(pathOf(p) === '/login', 'the user stays on the sign-in page')
  check((await tokens(p)).length === 0, 'no session is created')
  await shot(p)
  return `Red alert "${a}"; page stays on ${pathOf(p)}.`
})

tc('TC003', { how: SCRIPTED }, async () => {
  const p = await P('rosa')
  await go(p, '/register')
  await p.locator('#reg-first').fill('Rosa')
  await p.locator('#reg-last').fill('Magbanua')
  await p.locator('#reg-gender').selectOption('F')
  await p.locator('#reg-home-street').fill('45 Sampaguita St.')
  await p.locator('#reg-home-barangay').selectOption({ label: 'Potrero' })
  await p.locator('#reg-home-postal-code').fill('1475')
  await p.locator('#reg-email').fill('rosa.magbanua@example.test')
  await p.locator('#reg-mobile').fill('09171112233')
  await p.locator('#reg-password').fill('Sampaguita#2026')
  await p.locator('#reg-confirm').fill('Sampaguita#2026')
  await p.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check()
  await p.getByRole('button', { name: 'Sign Up' }).click()
  await p.waitForURL(/\/dashboard/, { timeout: 20_000 }).catch(() => {})
  await settle(p, 1500)
  const landed = pathOf(p)
  await go(p, '/profile')
  const t = await text(p)
  const addr = '45 Sampaguita St., Brgy. Potrero, Malabon, Metro Manila 1475'
  check(landed === '/dashboard', 'account created and the owner is signed in')
  check(t.includes(addr), 'Profile shows the entered home address')
  await shot(p)
  const unverified = t.includes('Not verified yet')
  return `Account created and signed in straight to Home (${landed}); Profile shows "${addr}"${unverified ? ' and "Not verified yet" beside the email' : ''}.`
})

tc('TC004', { how: SCRIPTED }, async () => {
  const p = await signIn('anon-4', '/staff/login', OWNER)
  const a = await alerts(p)
  check(a, 'sign-in is refused with a message')
  check(pathOf(p) === '/staff/login', 'stays on the staff sign-in page')
  check(!(await tokens(p)).includes('biztrack.token.staff'), 'no staff session is created')
  check(a === S.wrongPasswordAlert, 'the message is the same as for a wrong password (does not reveal the password was right)')
  await shot(p)
  return `Refused with "${a}"; stays on ${pathOf(p)}; no staff session.`
})

tc('TC005', { how: SCRIPTED }, async () => {
  const p = await signIn('anon-5', '/admin/login', 'bplo@biztrack.local')
  const a = await alerts(p)
  check(a, 'sign-in is refused')
  check(pathOf(p) === '/admin/login', 'stays on the admin sign-in page')
  check(!(await tokens(p)).includes('biztrack.token.admin'), 'no admin session is created')
  await shot(p)
  return `Refused with "${a}"; stays on ${pathOf(p)}; no admin session.`
})

tc('TC006', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  const seen = []
  for (const u of ['/staff/admin/users', '/admin/users']) {
    await go(p, u)
    seen.push([u, pathOf(p), (await text(p, 'body')).slice(0, 200)])
  }
  await shot(p, 'admin-door')
  await go(p, '/dashboard')
  const home = pathOf(p)
  const r = await api('owner', 'GET', '/admin/users')
  save('api-admin-users.json', r)
  check(seen[0][1] === '/staff/login', '/staff/admin/users sends the owner to the staff sign-in')
  check(seen[1][1] === '/admin/login', '/admin/users sends the owner to the admin sign-in')
  check(seen.every(([, , b]) => !/Officer Assignment|@biztrack\.local/.test(b)), 'no staff or admin data is shown')
  check(r.status === 403, 'the admin API refuses the owner session')
  check(home === '/dashboard', "the owner's own Home still works")
  await shot(p)
  return `/staff/admin/users redirected to ${seen[0][1]} and /admin/users to ${seen[1][1]} with no data shown; the owner's own ${home} still works; GET /api/v1/admin/users with the owner's session answered ${r.status} "${r.json?.message ?? ''}".`
})

tc('TC007', { how: SCRIPTED }, async () => {
  const p = await signIn('anon-7', '/login', 'inactive@biztrack.local')
  const a = await alerts(p)
  check(/deactivated/i.test(a), 'the message says the account is deactivated')
  check(/Business Permits and Licensing Office/.test(a), 'the message says whom to contact')
  check(pathOf(p) === '/login', 'sign-in is refused')
  await shot(p)
  return `Red alert "${a}"; stays on ${pathOf(p)}.`
})

tc('TC008', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/dashboard')
  await p.getByRole('link', { name: 'New Business Permit', exact: true }).click()
  await settle(p, 2000)
  const next = p.getByRole('button', { name: 'Next', exact: true })
  const inactive = (await next.isDisabled()) || (await next.getAttribute('aria-disabled')) === 'true'
  const still = firstMatch(await text(p), /(Still needed on this part:[^\n]*)/)
  await shot(p, 'unticked')
  await p.getByRole('checkbox', { name: /I have read and agree/ }).check()
  await next.click()
  await settle(p, 2000)
  const step = flat(await p.locator('[aria-current=step]').first().innerText().catch(() => ''))
  check(inactive, 'without consent the application cannot continue')
  check(/Location/.test(step), 'once ticked the wizard moves to Part 2 (Location & Zoning)')
  await shot(p)
  return `"Next" stays inactive with "${still}"; after ticking, ${step.replace(' / ', ' ')} opens.`
})

tc('TC009', {
  how: BY_EYE,
  revised: 'The manuscript also asked for nearby-business insights; that panel was taken off the location step on 6 Oct 2026 (commit b0e25157, at Ken\'s request).',
}, async () => {
  const p = await P('owner')
  await p.locator('#psic-search').fill('carinderia')
  await p.waitForTimeout(1500)
  await p.getByRole('radio', { name: /Restaurants and carinderia/ }).first().click()
  await p.waitForTimeout(800)
  await p.getByRole('textbox', { name: 'Products / Services' }).fill('Home-cooked meals, rice toppings')
  await p.locator('#address-barangay').selectOption({ label: 'Potrero' })
  await p.waitForTimeout(3500)
  const shapes = await p.locator('.leaflet-overlay-pane path').count()
  const map = p.locator('.leaflet-container').first()
  const box = await map.boundingBox()
  await map.click({ position: { x: box.width / 2, y: box.height / 2 } })
  await p.waitForTimeout(4500)
  const t = await text(p)
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean)
  let i = lines.findIndex((l) => /Your type of business/.test(l))
  if (i < 0) i = lines.findIndex((l) => /zone\b/i.test(l) && /Potrero/.test(l))
  const verdict = i >= 0 ? `${lines[i - 1] ?? ''} — ${lines[i]}` : ''
  const insights = /similar business|within 500|nearby/i.test(t)
  await shot(p)
  check(shapes > 0, 'the map highlights the barangay and its zones')
  check(verdict, 'once the pin is dropped the zone and a zoning verdict are shown')
  // Part 2 fields the manuscript does not list, all required now.
  const street = p.getByRole('textbox', { name: /^Street/ })
  if (!(await street.inputValue().catch(() => ''))) await street.fill('Gov. Pascual Ave.')
  await p.getByRole('textbox', { name: /Emergency Contact Person/ }).fill('Pedro Dela Cruz')
  await p.getByRole('textbox', { name: /Emergency Contact Number/ }).fill('09171234568')
  await p.waitForTimeout(1500)
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2000)
  return `Potrero and its zones drawn (${shapes} map shapes); pin placed; card reads "${verdict}"; ${insights ? 'nearby-business insights are shown' : 'no nearby-business insights are shown'}.`
})

tc('TC010', { how: 'Scripted; the tax class is read on the BPLO sheet in TC017' }, async () => {
  const p = await P('owner')
  const vals0 = await p.locator('main input').evaluateAll((els) => els.map((e) => e.value))
  const snap0 = await p.locator('main').ariaSnapshot()
  await p.getByRole('radio', { name: 'Sole Proprietorship' }).click()
  await p.getByRole('textbox', { name: /Registration Number/ }).fill('DTI-04512378')
  await p.getByRole('textbox', { name: 'TIN, first three digits' }).click()
  await p.keyboard.type('301442718000')
  await p.getByRole('textbox', { name: /4\. Business Name/ }).fill("Nena's Carinderia")
  await p.getByRole('textbox', { name: /5\. Trade Name/ }).fill('Kusina ni Nena')
  await p.getByRole('combobox', { name: /16\. Citizenship/ }).selectOption({ label: 'Filipino' })
  await p.waitForTimeout(1500)
  const vals = await p.locator('main input').evaluateAll((els) =>
    els.map((e) => ({ v: e.value, ro: e.readOnly || e.disabled || e.getAttribute('aria-readonly') === 'true' || e.getAttribute('aria-disabled') === 'true' })))
  const t3 = await text(p)
  await shot(p, 'part3')
  const prefilled = vals0.includes('Nena') && vals0.includes('Dela Cruz') && vals0.includes(OWNER) && /"Female" \[(checked|pressed)\]/.test(snap0)
  const oic = vals.some((x) => x.v === 'Nena Dela Cruz' && x.ro) || /Nena Dela Cruz/.test(t3)
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2000)
  await p.getByRole('textbox', { name: /1\. Business Area/ }).fill('45')
  await p.getByRole('textbox', { name: /No\. of Storeys/ }).fill('1')
  await p.getByRole('textbox', { name: /2a\. No\. of Male/ }).fill('2')
  await p.getByRole('textbox', { name: /2b\. No\. of Female/ }).fill('3')
  await p.getByRole('textbox', { name: /3\. No\. of Employees Residing/ }).fill('4')
  await p.getByRole('radio', { name: 'Single Establishment' }).click()
  await p.getByRole('textbox', { name: /6\. Capital Investment/ }).fill('200000')
  await p.getByRole('textbox', { name: /6\. Capital Investment/ }).blur()
  await p.getByRole('checkbox', { name: /Has a signboard/ }).check()
  // Required once the box is ticked since the signage fee is billed by area
  // (1bd734f5); not in the manuscript's Input Data, which predates the field.
  await p.getByRole('textbox', { name: /Signboard area/ }).fill('2')
  await p.getByRole('checkbox', { name: /Staff need health certificates/ }).check()
  await p.waitForTimeout(3000)
  const t4 = await text(p, 'body')
  const title = await p.getByRole('textbox', { name: /Application title/ }).inputValue().catch(() => '')
  const saved = /All Changes Saved/.test(t4)
  const taxedShown = firstMatch(t4, /Taxed as\s*\n+\s*([^\n]+)/)
  await shot(p, 'part4')
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2000)
  const steps = (await stepList(p))[3] ?? ''
  S.draftId = firstMatch(p.url(), /draft=(\d+)/)
  check(prefilled, 'owner details are pre-filled from the account')
  check(oic, 'sole-proprietor fields are derived (officer in charge, capital share)')
  check(/complete/i.test(steps), 'Part 4 is marked complete')
  check(saved, 'autosave reports "All Changes Saved"')
  // The tax class is not shown to the applicant on a new filing since 20 Oct
  // 2026 (40c58ad9); TC017 reads it on the officer's side.
  S.taxClassShownToApplicant = taxedShown
  if (taxedShown) check(/Restaurant/.test(taxedShown), 'the Revenue Code tax class is worked out from the line of business')
  else S.tc010TaxClassPending = true
  await shot(p)
  return `Name, gender and email pre-filled; officer in charge "Nena Dela Cruz" derived once Citizenship = Filipino; title auto-renamed to "${title}"; ${saved ? '"All Changes Saved"' : 'autosave not confirmed'}; Part 4 shows "${steps}". ${taxedShown ? `"Taxed as ${taxedShown}" shown.` : 'No "Taxed as" line is shown to the applicant (the tax class is read on the officer side, TC017).'}`
})

tc('TC011', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  const up = async (re, f) => {
    await p.getByLabel(re).setInputFiles(path.join(FILES, f))
    await p.waitForTimeout(2500)
  }
  await up(/Proof of Business Registration/, 'dti-certificate.pdf')
  await up(/Sketch and photos of location/, 'location-sketch.pdf')
  await up(/Tax Declaration\/Transfer Certificate/, 'tax-declaration.pdf')
  await p.waitForTimeout(1500)
  const t = await text(p)
  const names = ['dti-certificate.pdf', 'location-sketch.pdf', 'tax-declaration.pdf'].filter((n) => t.includes(n))
  const uploaded = (t.match(/Uploaded/g) || []).length
  const actions = ['View', 'Download', 'Remove'].map((n) => [n, 0])
  for (const a of actions) a[1] = await p.locator('main').getByRole('button', { name: new RegExp(`^${a[0]}`) }).or(p.locator('main').getByRole('link', { name: new RegExp(`^${a[0]}`) })).count()
  await shot(p)
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2000)
  const step5 = (await stepList(p))[4] ?? ''
  check(names.length === 3 && uploaded >= 3, 'each file is attached to its requirement')
  check(actions.every(([, n]) => n >= 3), 'each shows View / Download / Remove')
  check(/complete/i.test(step5), 'Part 5 becomes complete')
  return `All three boxes show "Uploaded" with the file name (${names.join(', ')}) and View / Download / Remove; Part 5 reads "${step5}".`
})

tc('TC012', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/dashboard')
  await p.getByRole('link', { name: 'Drafts' }).first().click()
  await settle(p, 1500)
  const list = await text(p)
  const item = firstMatch(list, /(NEW PERMIT[\s\S]{0,120}?Last opened:[^\n]*)/)
  await shot(p, 'drafts')
  await p.getByText("Nena's Carinderia", { exact: true }).first().click()
  await settle(p, 2500)
  S.draftId = firstMatch(p.url(), /draft=(\d+)/) || S.draftId
  const stepBtns = await stepList(p)
  const complete = stepBtns.filter((s) => /complete/i.test(s)).length
  const current = flat(await p.locator('[aria-current=step]').first().innerText().catch(() => ''))
  const expand = p.getByRole('button', { name: 'Expand all' })
  if (await expand.count()) await expand.click()
  await p.waitForTimeout(800)
  const t = await text(p)
  const kept = ['45', 'DTI-04512378', 'Kusina ni Nena', 'dti-certificate.pdf', 'Home-cooked meals, rice toppings'].filter((x) => t.includes(x))
  check(/Started:/.test(list) && /Last opened:/.test(list) && list.includes("Nena's Carinderia"), 'the draft is listed with start and last-opened times')
  check(complete >= 5 && kept.length === 5, 'opening it restores every answer and uploaded file')
  await shot(p)
  return `Drafts lists "${flat(item)}"; opening it lands on ${current} with ${complete} parts ticked complete and every answer kept (${kept.join(', ')}).`
})

tc('TC013', {
  how: SCRIPTED,
  revised: 'The manuscript read the fees from "Estimated fees so far" on Review & Submit; a NEW filing has no estimate since 5 Oct 2026 (client, commit dc9845e9): fees are shown when the owner pays, after BPLO lists the other permits. The fees are read on the Tax Order in TC022.',
}, async () => {
  const p = await P('owner')
  const collapse = p.getByRole('button', { name: 'Collapse all' })
  const hadCollapse = (await collapse.count()) > 0
  if (hadCollapse) await collapse.click()
  await p.waitForTimeout(800)
  const t = await text(p)
  const estimate = /ESTIMATED FEES SO FAR/i.test(t)
  const sentence = firstMatch(t, /(Your fees are shown[^\n]*)/)
  check(!estimate && sentence, 'Review & Submit shows no fee estimate')
  S.tc013FeesPending = true
  await shot(p)
  note('The fees are read on the Tax Order in TC022, and this row is completed there.')
  return `No "Estimated fees so far" on Review & Submit; it reads "${sentence}"${hadCollapse ? '' : ' (sections are folded by default; the button reads "Expand all")'}.`
})

tc('TC014', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await p.getByRole('button', { name: 'Submit', exact: true }).click()
  await p.waitForTimeout(1000)
  const said = await dialogs(p)
  await top(p).getByRole('button', { name: /Yes, submit/ }).click()
  await settle(p, 3000)
  const t = await text(p, 'body')
  S.tracking = firstMatch(t, /(BIZ-\d{4}-\d{5})/)
  const r = await api('owner', 'GET', '/applications')
  S.appId = (r.json?.data ?? []).find((a) => a.tracking_id === S.tracking)?.id
  check(said, 'a confirmation dialog appears')
  check(/Application submitted/.test(t) && S.tracking, 'after confirming, a tracking ID is shown')
  await shot(p)
  return `Confirmation dialog "${said.slice(0, 200)}"; after "Yes, submit" the page showed "Application submitted" with tracking ID ${S.tracking}.`
})

tc('TC015', {
  how: SCRIPTED,
  revised: 'The manuscript expected each LGU clearance to be listed already; since 5 Oct 2026 (client: "BPLO decides, no rules", commit d9802fd9) BPLO lists the other permits when it approves the form.',
}, async () => {
  const p = await P('owner')
  await go(p, '/dashboard')
  await p.getByRole('link', { name: 'Track' }).first().click()
  await settle(p, 1500)
  await dismiss(p)
  const card = p.getByRole('button', { name: "Nena's Carinderia", exact: true })
  if ((await card.getAttribute('aria-expanded')) !== 'true') await card.click()
  await p.waitForTimeout(1000)
  const t = await text(p)
  const progress = firstMatch(t, /(\d+ of \d+ approved)/)
  const clearances = ['Sanitary Permit', 'Fire Safety Inspection Certificate', 'Occupancy Permit', 'City Environmental Certificate', 'Zoning Clearance'].filter((c) => t.includes(c))
  check(progress, 'the filing is listed with its progress')
  check(/For Approval/.test(t) && /Mayor's \/ Business Permit/.test(t), 'the business permit shows "For Approval"')
  check(clearances.length === 0, 'no LGU clearance is listed before BPLO approves the form')
  await shot(p)
  return `Listed with "${progress}"; expanded, it shows Mayor's / Business Permit "For Approval" and ${clearances.length ? clearances.join(', ') : 'no LGU clearances'}.`
})

tc('TC016', {
  how: SCRIPTED,
  revised: 'The manuscript expected the tracking ID and the filing time; Manage Applications shows the Business Account Number instead since 21 Oct 2026 (commit 40c58ad9), and the Received column shows the date only.',
}, async () => {
  const p = await signIn('bplo', '/staff/login', 'bplo@biztrack.local')
  await p.getByRole('link', { name: /Manage Applications/ }).first().click()
  await settle(p, 2000)
  const row = p.locator('tbody tr', { hasText: "Nena's Carinderia" }).first()
  const r = flat(await row.innerText())
  const assign = await row.getByRole('button', { name: /Assign to Me/ }).count()
  check(/For Approval/.test(r), 'listed under "For Approval"')
  check(/\bBP-\d{4}-\d{4}\b/.test(r), 'with its Business Account Number')
  check(/NEW/.test(r), 'with the filing type')
  check(r.includes(TODAY_LONG), 'with the filing date')
  check(assign > 0, 'offers "Assign to Me"')
  await shot(p)
  return `Queue row: "${r}"${assign ? '' : ' (no Assign to Me)'}; ${r.includes(S.tracking) ? `the tracking ID ${S.tracking} is on the row` : `the tracking ID ${S.tracking} is not on the row (it is only in the buttons' accessible names)`}.`
})

tc('TC017', {
  how: BY_EYE,
  revised: 'The manuscript expected a progress flow chart, a status history and the office-use panel in View mode; client requests of 19 and 21 Oct 2026 (commits b2400f03, 40c58ad9) put a status chip in their place and the office-use card in Edit mode only. The office-use panel is read in Edit mode at the start of TC018.',
}, async () => {
  const p = await P('bplo')
  await p.getByRole('button', { name: new RegExp(`Assign to Me: ${S.tracking}`) }).click()
  await settle(p, 1200)
  await confirmIfAsked(p, /^(Yes|Assign)/)
  const row = flat(await p.locator('tbody tr', { hasText: "Nena's Carinderia" }).first().innerText())
  const open = p.getByRole('button', { name: new RegExp(`Open ${S.tracking}`) }).or(p.getByRole('link', { name: new RegExp(`Open ${S.tracking}`) }))
  if (await open.count()) await open.first().click()
  else await p.locator('tbody tr', { hasText: "Nena's Carinderia" }).first().getByRole('link').first().click()
  await settle(p, 2500)
  S.bploQ = pathOf(p)
  const t = await text(p)
  S.taxClassShownToBplo = firstMatch(t, /(Taxed as\s*\n*\s*[^\n]+)/)
  if (S.tc010TaxClassPending) {
    const r10 = results.find((r) => r.id === 'TC010')
    if (r10) {
      const ok = /Taxed as\s*\/?\s*Restaurant/.test(flat(S.taxClassShownToBplo))
      if (!ok) r10.unmet.push('the Revenue Code tax class is worked out from the line of business')
      r10.status = r10.status === 'Pass' && ok ? 'Pass' : 'Fail'
      r10.notes.push(`Tax class: not shown to the applicant on a new filing (client, 20 Oct 2026); read on the BPLO sheet in TC017 as "${flat(S.taxClassShownToBplo)}" (TC017-result.png).`)
      r10.evidence.push('TC017-result.png')
      writeOut()
    }
  }
  const sections = ['Location', 'A · Business', 'B · Operation', 'C · Documents'].filter((x) => t.includes(x))
  const docs = ['dti-certificate.pdf', 'location-sketch.pdf', 'tax-declaration.pdf'].filter((x) => t.includes(x))
  const progress = /Pending Payment/.test(t) && /Completed/.test(t)
  const history = /history/i.test(t)
  const officeUse = /office use/i.test(t)
  const a = await api('bplo', 'GET', `/applications/${S.appId}`)
  S.assessBefore = a.json?.data?.fee_assessment ?? null
  const chip = /For Approval/.test(t)
  const viewMode = (await p.getByRole('button', { name: 'Edit', exact: true }).count()) > 0
  check(/Liza Reyes/.test(row), 'Assign to Me makes Liza Reyes the officer')
  check(viewMode && chip, 'the filing opens in View mode with its status')
  check(sections.length === 4, 'every section the owner filed is shown')
  check(docs.length === 3, 'the uploaded documents are shown')
  S.tc017OfficeUsePending = true
  await shot(p)
  return `Opened ${S.bploQ} in View mode: status chip "${firstMatch(t, /\n(For Approval)\n/) || 'For Approval'}", sections ${sections.join(', ')}, ${docs.length} documents; ${progress ? '' : 'no progress flow chart, '}${history ? '' : 'no status history, '}${officeUse ? '' : 'no office-use panel until Edit, '}officer Liza Reyes. ${S.taxClassShownToBplo ? `"${flat(S.taxClassShownToBplo)}" shown.` : ''}`
})

tc('TC018', { how: SCRIPTED }, async () => {
  const p = await P('bplo')
  await p.getByRole('button', { name: 'Edit', exact: true }).click()
  // TC017 (revised): the BPLO office-use panel shows in Edit mode.
  const r17 = S.tc017OfficeUsePending && results.find((r) => r.id === 'TC017')
  if (r17) {
    await p.waitForTimeout(1000)
    const te = await text(p)
    const ok = /FOR OFFICE USE ONLY/i.test(te)
    const f = await shot(p, 'edit-office-use')
    if (!ok) r17.unmet.push('the BPLO office-use panel shows in Edit mode')
    r17.status = r17.status === 'Pass' && ok ? 'Pass' : 'Fail'
    r17.actual += ok ? ' In Edit mode the "For Office Use Only" panel shows (read at the start of TC018).' : ' No office-use panel in Edit mode either (read at the start of TC018).'
    r17.notes.push(`Office-use panel read in Edit mode at the start of TC018 (${f}).`)
    r17.evidence.push(f)
    S.tc017OfficeUsePending = false
    writeOut()
  }
  await p.getByRole('button', { name: 'Return with remarks' }).click()
  const d = p.getByRole('dialog')
  await d.getByRole('checkbox', { name: '1. Business Area (sq. m.)' }).check()
  await d.getByRole('checkbox', { name: 'Proof of Business Registration (DTI / SEC / CDA)' }).check()
  const ret = d.getByRole('button', { name: 'Return application' })
  const inactiveFirst = (await ret.getAttribute('aria-disabled')) === 'true' || (await ret.isDisabled())
  await d.getByRole('textbox', { name: 'What is wrong with 1. Business Area (sq. m.)' }).fill('The business area does not match the floor plan. Please measure again.')
  await d.getByRole('textbox', { name: 'What is wrong with Proof of Business Registration (DTI / SEC / CDA)' }).fill('The DTI certificate is cut off at the bottom. Please upload a complete copy.')
  await ret.click()
  await settle(p, 1500)
  await confirmIfAsked(p, /^(Yes|Return)/)
  await go(p, S.bploQ, 2000)
  const rh = p.getByRole('button', { name: /Return history/ })
  if ((await rh.count()) && (await rh.first().getAttribute('aria-expanded')) === 'false') await rh.first().click()
  await p.waitForTimeout(800)
  const t = await text(p)
  const hist = t.slice(t.indexOf('Return history'), t.indexOf('Return history') + 700)
  const a = await api('bplo', 'GET', `/applications/${S.appId}`)
  const sh = (a.json?.data?.status_history ?? []).find((h) => h.to_status === 'returned')
  save('status-history.json', a.json?.data?.status_history ?? [])
  check(/Returned/.test(t), 'the filing becomes "Returned"')
  check(sh && sh.changed_by?.name === 'Liza Reyes' && sh.created_at, 'the history records the officer and the time')
  check(/Business Area/.test(hist) && /floor plan/.test(hist) && /cut off/.test(hist), 'each field is recorded with its remark')
  note(`The officer's Return history shows the date only ("${firstMatch(hist, /(Returned by[^\n]*)/)}"); the clock time is held in the status history (${sh?.created_at ?? 'none'}).`)
  note(`"Return application" ${inactiveFirst ? 'stayed inactive' : 'was active'} until both remarks were written.`)
  await shot(p)
  return `Status "Returned"; Return history: "${flat(firstMatch(hist, /(Returned by[^\n]*)/))}" with both field remarks; status history entry Returned by ${sh?.changed_by?.name ?? '?'} at ${sh ? manilaParts(new Date(sh.created_at)).time : '?'} (Manila).`
})

tc('TC019', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/applications')
  await p.getByRole('button', { name: /Fix and resubmit the application for Nena's Carinderia/ }).click()
  await settle(p, 1500)
  const panel = await text(p)
  const listed = /What you need to correct/.test(panel) && /floor plan/.test(panel) && /cut off/.test(panel)
  await p.getByLabel('Re-upload Proof of Business Registration (DTI / SEC / CDA)').setInputFiles(path.join(FILES, 'corrected-dti.pdf'))
  await p.waitForTimeout(3000)
  await shot(p, 'panel')
  await p.getByRole('link', { name: 'Open the application form' }).click()
  await settle(p, 2500)
  const stepTexts = await stepList(p)
  const onlyReturned = stepTexts.length > 0 && !stepTexts.some((s) => /Consent|Location|Business Details|Documentary/.test(s))
  await p.getByRole('button', { name: 'Change 1. Business Area (sq. m.)' }).click()
  await p.getByRole('textbox', { name: /1\. Business Area/ }).fill('60')
  await p.getByRole('button', { name: 'Done editing' }).click()
  await p.waitForTimeout(2000)
  await p.getByRole('button', { name: 'Submit', exact: true }).click()
  await p.waitForTimeout(1000)
  await top(p).getByRole('button', { name: /Yes, submit/ }).click()
  await settle(p, 3000)
  const t = await text(p, 'body')
  const same = t.includes(S.tracking)
  const a = await api('owner', 'GET', `/applications/${S.appId}`)
  const status = a.json?.data?.status
  await shot(p)
  const b = await P('bplo')
  await go(b, S.bploQ, 2000)
  const rh = b.getByRole('button', { name: /Return history/ })
  if ((await rh.count()) && (await rh.first().getAttribute('aria-expanded')) === 'false') await rh.first().click()
  await b.waitForTimeout(800)
  const bt = await text(b)
  const areaChange = firstMatch(bt, /(45\s*→?\s*(?:changed to\s*)?60)/) ? 'Business Area 45 → 60' : ''
  const docChange = flat(firstMatch(bt, /((?:Replaced document|RE-UPLOADED)[\s\S]{0,40}corrected-dti\.pdf)/))
  const sees = /45\s*→?\s*(?:changed to\s*)?60/.test(bt) && /Replaced document:?\s*corrected-dti\.pdf/.test(bt)
  await shot(b, 'bplo-sees')
  check(listed, 'the "What you need to correct" panel lists both remarks')
  check(onlyReturned, 'only the returned items can be changed')
  check(status === 'for_approval' && same, 'after resubmitting, the filing is back "For Approval" with the same tracking ID')
  check(sees, 'BPLO sees what changed')
  return `Panel listed both remarks; the form opened with only these sections: ${stepTexts.join(', ')}; after resubmit the status is "${a.json?.data?.status_label ?? status}", still ${S.tracking}. BPLO's Return history shows "${areaChange}" and "${docChange}".`
})

tc('TC020', { how: SCRIPTED }, async () => {
  const p = await P('bplo')
  await go(p, S.bploQ, 2000)
  await p.getByRole('button', { name: 'Edit', exact: true }).click()
  await p.getByRole('textbox', { name: /Locational Group/ }).first().fill('Beside Potrero Barangay Hall')
  await p.getByRole('button', { name: /^Save changes/ }).first().click()
  await p.waitForTimeout(1000)
  const warn = await dialogs(p)
  await top(p).getByRole('textbox', { name: /Reason for the correction/ }).fill('The owner gave the landmark at the counter.')
  await top(p).getByRole('button', { name: 'Save changes' }).click()
  await settle(p, 2000)
  await go(p, S.bploQ, 2000)
  const kept = (await text(p)).includes('Beside Potrero Barangay Hall')
  await shot(p, 'filing')
  const ad = await signIn('admin', '/admin/login', 'admin@biztrack.local')
  await go(ad, '/admin/audit-logs', 2000)
  const row = ad.locator('tr', { hasText: 'application.fields_corrected_by_officer' }).first()
  const rowText = flat(await row.innerText())
  await row.getByRole('button', { name: /Details/ }).first().click()
  await ad.waitForTimeout(1000)
  const t = await text(ad)
  const det = t.slice(t.indexOf('fields_corrected_by_officer'), t.indexOf('fields_corrected_by_officer') + 900)
  check(/recorded against your account/i.test(warn), 'the officer is warned the change is recorded against their account')
  check(kept, 'after saving, the new value shows on the filing')
  check(/Liza Reyes/.test(rowText) && /BPLO/.test(det) && /address\.line2/.test(det) && /Beside Potrero Barangay Hall/.test(det) && /null|"from"/.test(det),
    'the audit log records officer, office, field, old and new value')
  note('A required "Reason for the correction" box was filled ("The owner gave the landmark at the counter."); it is not in the manuscript.')
  await shot(ad)
  return `Dialog "${warn.slice(0, 220)}"; value kept after reload; Audit Logs row "${rowText}" with details ${flat(det).slice(0, 260)}.`
})

tc('TC021', {
  how: SCRIPTED,
  questionable: 'The Revenue Code extract in the repo (docs/revenue-code-extract.md) gives a capital-investment rule for a newly started business only under Sec. 2E (printing) and 2F (franchise). Restaurants, Sec. 2J.02(h)(1), are taxed on the preceding year\'s gross sales, which a new business does not have. Whether a new restaurant pays business tax on its capital needs the City Treasurer\'s answer.',
}, async () => {
  const p = await P('bplo')
  await go(p, S.bploQ, 2000)
  await p.getByRole('button', { name: 'Show the Tax Order of Payment' }).click().catch(() => {})
  await p.waitForTimeout(1500)
  const t = await text(p)
  const a = await api('bplo', 'GET', `/applications/${S.appId}`)
  const fa = a.json?.data?.fee_assessment
  const prof = a.json?.data?.fee_profile
  save('tax-order.json', { fee_profile: prof, fee_assessment: fa, before_return: S.assessBefore })
  const lines = fa?.line_items ?? []
  const biz = lines.filter((l) => /^biztax\./.test(l.code))
  const alert = firstMatch(t, /(No business tax[^\n]*)/)
  check(biz.length > 0, 'the TOP includes the business tax on the declared capital')
  check(prof?.floor_area_sqm === 60, 'the TOP is worked from the corrected answers (area 60 sq. m.)')
  note(`Assessment before the return: ${S.assessBefore?.reference_number ?? '-'} ₱${S.assessBefore?.total_amount ?? '-'}; after: ${fa?.reference_number} ₱${fa?.total_amount}. The area-based fee did not change bracket between 45 and 60 sq. m., so a recompute is not visible in the total.`)
  await shot(p)
  return `Tax Order ${fa?.reference_number} ₱${Number(fa?.total_amount ?? 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}: ${lines.map((l) => `${l.label} ₱${l.amount}`).join('; ')}. ${biz.length ? `Business tax: ${biz.map((l) => `${l.label} ₱${l.amount}`).join('; ')}` : 'No business tax line'}${alert ? ` ("${alert}")` : ''}; capital ₱${prof?.capitalization?.toLocaleString?.('en-PH')} and area ${prof?.floor_area_sqm} sq. m. are on the profile.`
})

tc('TC022', { how: SCRIPTED }, async () => {
  const p = await P('bplo')
  await go(p, S.bploQ, 2000)
  await p.getByRole('button', { name: 'Edit', exact: true }).click()
  // Required since 5 Oct 2026: BPLO lists the other permits before approving.
  for (const n of ['Sanitary Permit', 'Fire Safety Inspection Certificate', 'Zoning / Locational Clearance', 'Occupancy Permit', 'City Environmental Certificate'])
    await p.getByRole('checkbox', { name: n, exact: true }).check()
  await p.getByRole('button', { name: 'Approve', exact: true }).click()
  await p.waitForTimeout(1000)
  const said = await dialogs(p)
  await top(p).getByRole('button', { name: 'Yes, approve' }).click()
  await settle(p, 2500)
  const after = await dialogs(p)
  await go(p, S.bploQ, 2000)
  const a = await api('bplo', 'GET', `/applications/${S.appId}`)
  S.assessment = a.json?.data?.fee_assessment
  save('tax-order.json', S.assessment)
  check(said, 'a confirmation is asked')
  check(a.json?.data?.status === 'pending_payment', 'the filing moves to "Pending Payment"')
  check(S.assessment?.reference_number, 'the Tax Order of Payment is issued')
  note('The five "Other permits this business needs" were ticked first; Approve refuses without them ("Tick the other permits this business needs.").')
  const signLines = (S.assessment?.line_items ?? []).filter((l) => /sign|billboard|advertis/i.test(`${l.code} ${l.label}`))
  const signTicked = (a.json?.data?.fee_profile?.flags ?? []).filter((x) => /sign/i.test(x))
  note(`Signage (TC013 follow-up): "Has a signboard" on the profile = ${signTicked.join(', ') || 'none'}, area ${a.json?.data?.fee_profile?.sign_billboard_sqm ?? 'none'} sq. m.; signage lines on the Tax Order = ${signLines.map((l) => `${l.label} ₱${l.amount}`).join('; ') || 'none'}.`)
  // TC013 (revised): only fees that apply, one signage fee, a correct total.
  const r13 = S.tc013FeesPending && results.find((r) => r.id === 'TC013')
  if (r13) {
    const items = S.assessment?.line_items ?? []
    const theatre = items.filter((l) => /movie|film|theat/i.test(`${l.code} ${l.label}`))
    const sum = items.reduce((acc, l) => acc + Number(l.amount), 0)
    const total = Number(S.assessment?.total_amount)
    const checks = [
      [signLines.length === 1, 'the Tax Order lists one signage fee for the signboard'],
      [theatre.length === 0, 'only fees that apply to a carinderia are listed (no movie-house fees)'],
      [items.length > 0 && Math.abs(sum - total) < 0.005, 'the total is the sum of the fee lines'],
    ]
    for (const [ok, what] of checks) if (!ok) r13.unmet.push(what)
    r13.status = r13.status === 'Pass' && checks.every(([ok]) => ok) ? 'Pass' : 'Fail'
    r13.actual += ` Tax Order ${S.assessment?.reference_number} (TC022): ${items.length} fee lines, ${signLines.map((l) => `"${l.label}" ₱${l.amount}`).join('; ') || 'no signage line'}, ${theatre.length ? `movie-house lines: ${theatre.map((l) => l.label).join('; ')}` : 'no movie-house fees'}, total ₱${S.assessment?.total_amount} (sum of lines ₱${sum.toFixed(2)}).`
    r13.notes.push('Fees read on the Tax Order in TC022 (TC022-tax-order.json).')
    r13.evidence.push('TC022-tax-order.json')
    S.tc013FeesPending = false
    writeOut()
  }
  await shot(p)
  return `Dialog "${said.slice(0, 200)}"; after "Yes, approve": "${after.slice(0, 120)}"; status "${a.json?.data?.status_label}", Tax Order ${S.assessment?.reference_number} ₱${S.assessment?.total_amount}.`
})

tc('TC023', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, `/applications/${S.appId}`, 2000)
  const t0 = await text(p)
  const pending = /Pending Payment/.test(t0)
  await p.getByRole('link', { name: /Pay online/i }).first().click()
  await settle(p, 2000)
  await p.getByRole('button', { name: 'GCash', exact: true }).click()
  await p.waitForTimeout(500)
  await p.getByRole('button', { name: 'Pay Online', exact: true }).click()
  await settle(p, 4000)
  const t = await text(p)
  S.payRef = firstMatch(t, /(PAY-\d{4}-\d{6})/)
  const amount = firstMatch(t, /(₱[\d,]+\.\d{2})/)
  const opens = /other permits are now open|Apply for LGU Clearances/i.test(t)
  const a = await api('owner', 'GET', `/applications/${S.appId}`)
  S.payment = (a.json?.data?.payments ?? []).find((x) => x.reference_number === S.payRef)
  check(pending, 'the filing showed the payment as pending')
  check(/Paid/.test(t) && S.payRef, 'payment is recorded as Paid with a reference number')
  check(opens, 'the LGU clearances open')
  note('Simulated gateway (PAYMENT_GATEWAY=simulated); no real charge.')
  await shot(p)
  return `Paid ${amount}, GCash, ${S.payRef}, ${firstMatch(t, /([A-Z][a-z]+ \d{1,2}, \d{4} at \d{1,2}:\d{2} [AP]M)/)}, ${S.tracking}; "${firstMatch(t, /(Your Business Permit is released[^\n]*)/)}".`
})

tc('TC024', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  const btn = p.getByRole('button', { name: /Apply for LGU Clearances/ }).or(p.getByRole('link', { name: /Apply for LGU Clearances/ }))
  if (await btn.count()) await btn.first().click()
  else await go(p, `/applications/${S.appId}/clearances`)
  await settle(p, 2000)
  await p.getByRole('button', { name: 'Apply for the Sanitary Permit' }).click()
  await settle(p, 2500)
  const fieldValues = async () => (await p.locator('main input, main select, main textarea').evaluateAll((els) =>
    els.map((e) => (e.tagName === 'SELECT' ? e.options[e.selectedIndex]?.text ?? '' : e.value)))).join(' | ')
  const t0 = (await text(p)) + ' | ' + (await fieldValues())
  const carried = ["Nena's Carinderia", 'Kusina ni Nena', 'Potrero', 'Restaurants and carinderia'].filter((x) => t0.includes(x))
  const cls = p.getByRole('combobox', { name: /Sanitary Classification/ })
  if (await cls.count()) {
    const v = await cls.evaluate((e) => e.options[e.selectedIndex]?.text ?? '')
    if (!/Food Establishment/.test(v)) await cls.selectOption({ label: 'Food Establishment' })
  }
  await p.getByRole('combobox', { name: /Water Source/ }).selectOption({ label: 'Level III (Waterworks)' })
  await p.getByRole('textbox', { name: /No\. of Toilets/ }).fill('1')
  await p.getByRole('combobox', { name: /Sewage Disposal/ }).selectOption({ label: 'Septic tank' })
  await p.getByRole('combobox', { name: /Solid Waste Disposal/ }).selectOption({ label: 'City garbage collection' })
  await p.waitForTimeout(1500)
  await p.getByRole('button', { name: 'Submit to this office' }).click()
  await p.waitForTimeout(1000)
  await top(p).getByRole('button', { name: /Yes, submit it/ }).click()
  await settle(p, 2500)
  const t = await text(p)
  const date = await p.locator('xpath=//*[normalize-space(text())="Date of Application"]/following::input[1]').first().inputValue().catch(() => '')
  const workers = await p.locator('xpath=//*[normalize-space(text())="No. of Workers Requiring Health Certificates"]/following::input[1]').first().inputValue().catch(() => '')
  check(carried.length === 4 && workers === '5', 'business details and worker count are carried over')
  check(/This is what you submitted to this office/.test(t), 'the form is sent to the City Health Office and becomes read-only')
  check(date === TODAY_LONG || date === TODAY_ISO, `the Date of Application is the filing date (${TODAY_LONG})`)
  note('Required now and not in the manuscript: No. of Toilets (1), Sewage Disposal (Septic tank), Solid Waste Disposal (City garbage collection).')
  await shot(p)
  return `Form carried over ${carried.join(', ')} and ${workers} workers needing health certificates; after "Yes, submit it" it shows "This is what you submitted to this office" read-only. Date of Application reads ${date}.`
})

tc('TC025', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, `/applications/${S.appId}/clearances`, 2000)
  await p.getByRole('button', { name: 'Apply for the Occupancy Permit' }).click()
  await settle(p, 2500)
  await p.getByRole('radio', { name: 'Full' }).click()
  await p.locator('xpath=//*[normalize-space(text())="Building Permit No."]/following::input[1]').fill('BP-2026-0145')
  await p.getByRole('textbox', { name: /No\. of Units/ }).fill('1')
  const storeys = p.getByRole('textbox', { name: /No\. of Storeys/ })
  if ((await storeys.count()) && !(await storeys.inputValue())) await storeys.fill('1')
  await p.getByRole('textbox', { name: /Engineer \/ architect who signed/ }).fill('Jose Ramos')
  await p.getByRole('radio', { name: 'Civil Engineer' }).click()
  for (const re of [/^Certificate of Completion, notarised/, /^Building Permit and issued ancillary permits/, /^Approved building plans/, /^Owner.s copy of the Fire Safety Checklist/, /^Government-issued ID of the owner/]) {
    await p.getByLabel(re).setInputFiles(path.join(FILES, 'requirement.pdf'))
    await p.waitForTimeout(1500)
  }
  await p.waitForTimeout(1500)
  const t = await text(p)
  const project = await p.getByRole('textbox', { name: /Name of Project/ }).inputValue().catch(() => firstMatch(t, /Name of Project\s*\n+\s*([^\n]+)/))
  const missing = firstMatch(t, /will not receive the form until you fill in:([^\n]*)/)
  const sub = p.getByRole('button', { name: 'Submit to this office' })
  const enabled = !(await sub.isDisabled()) && (await sub.getAttribute('aria-disabled')) !== 'true'
  await shot(p, 'before-submit')
  await sub.click()
  await p.waitForTimeout(1000)
  await top(p).getByRole('button', { name: /Yes, submit it/ }).click().catch(() => {})
  await settle(p, 2500)
  const after = await text(p)
  check(project === "Nena's Carinderia" && !/Name of Project/.test(missing), 'the pre-filled required field counts as answered')
  check(enabled && /This is what you submitted to this office/.test(after), 'the form can be submitted')
  note('Required now and not in the manuscript: Building Permit No. (BP-2026-0145), the engineer who signed (Jose Ramos, Civil Engineer) and five documents. Date of Completion is filled by the system.')
  await shot(p)
  return `"Name of Project" shows "${project}" and is ${/Name of Project/.test(missing) ? '' : 'not '}listed as missing${missing ? ` (still missing: ${missing.trim()})` : ''}; "Submit to this office" ${enabled ? 'active' : 'inactive'}; after confirming: "${/This is what you submitted/.test(after) ? 'This is what you submitted to this office' : flat(after).slice(0, 80)}".`
})

// Not a manuscript case: the owner files the other three office forms so the
// offices in TC029-TC031 have something to decide.
tc('SETUP-CLEARANCES', { hidden: true }, async () => {
  const p = await P('owner')
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const done = []
  for (const code of ['ZONING', 'FSIC', 'CEC']) {
    await go(p, `/applications/${S.appId}/clearances/${code}`, 2000)
    const msg = await p.getByText(/will not receive the form until you fill in:/).innerText().catch(() => '')
    const missing = msg.split('fill in:')[1]?.replace(/\.$/, '').split(/,\s*(?=[A-Z])/).map((s) => s.trim()).filter(Boolean) ?? []
    for (const m of missing) {
      const lab = p.getByLabel(new RegExp('^' + esc(m)))
      if (await lab.count()) {
        await lab.first().setInputFiles(path.join(FILES, 'requirement.pdf'))
        await p.waitForTimeout(1500)
      }
    }
    await p.getByRole('button', { name: 'Submit to this office' }).click({ timeout: 8000 })
    await p.waitForTimeout(800)
    await top(p).getByRole('button', { name: /Yes, submit it/ }).click({ timeout: 8000 })
    await settle(p, 2000)
    done.push(`${code}: ${/This is what you submitted/.test(await text(p)) ? 'submitted' : 'NOT submitted'}`)
  }
  return done.join('; ')
})

async function officerOpen(who, email) {
  const p = await signIn(who, '/staff/login', email)
  await p.getByRole('link', { name: /Manage Applications/ }).first().click()
  await settle(p, 2000)
  const a = p.getByRole('button', { name: new RegExp(`Assign to Me: ${S.tracking}`) })
  if (await a.count()) {
    await a.click()
    await settle(p, 1200)
    await confirmIfAsked(p, /^(Yes|Assign)/)
  }
  await p.getByRole('button', { name: new RegExp(`Open ${S.tracking}`) }).or(p.getByRole('link', { name: new RegExp(`Open ${S.tracking}`) })).first().click()
  await settle(p, 2500)
  return p
}
async function approveSheet(p) {
  await p.getByRole('button', { name: 'Edit', exact: true }).click()
  await p.getByRole('button', { name: 'Approve', exact: true }).click()
  await p.waitForTimeout(800)
  const said = words(await dialogs(p))
  await top(p).getByRole('button', { name: /Yes, approve/ }).click()
  await settle(p, 2500)
  await go(p, pathOf(p), 2000)
  return said
}
// The manuscript's visit dates (5 Oct 2026) are now past, and a result cannot
// be recorded before the booked day, so every visit is booked for the run day,
// inside the offices' 8:00 AM - 5:00 PM booking window.
const VISIT = `${TODAY_ISO}T09:30`
const REVISIT = `${TODAY_ISO}T14:00`
async function bookVisit(p, re = /^Date and time of the .* inspection$/, btn = /^Book the .* visit$/, when = VISIT) {
  await p.getByRole('textbox', { name: re }).first().fill(when)
  await p.waitForTimeout(500)
  await p.getByRole('button', { name: btn }).first().click()
  await settle(p, 2500)
}
async function passInspection(p) {
  await p.getByRole('button', { name: /^Approve the .* inspection$/ }).first().click()
  await p.waitForTimeout(1000)
  const d = top(p)
  const said = words(flat(await d.innerText()))
  const boxes = d.getByRole('textbox')
  // OBO's certificate needs nine signatory names; none is in the manuscript.
  for (let i = 0; i < (await boxes.count()); i++) await boxes.nth(i).fill(`OBO Test Signatory ${i + 1}`)
  await d.getByRole('button', { name: /Yes, approve|Confirm names and approve/ }).click()
  await settle(p, 2500)
  await go(p, pathOf(p), 2000)
  return said
}

tc('TC026', { how: SCRIPTED }, async () => {
  const p = await officerOpen('cho', 'sanitary@biztrack.local')
  S.choQ = pathOf(p)
  const t = await text(p)
  const deciding = /Sanitary Permit — the clearance you are deciding/.test(t)
  const answers = ['Food Establishment', 'Level III'].filter((x) => t.includes(x))
  const folded = await p.getByRole('button', { name: /Show the business permit application/ }).count()
  const others = ['Fire Safety Inspection Certificate — the clearance', 'Zoning Clearance — the clearance', 'Occupancy Permit — the clearance'].filter((x) => t.includes(x))
  check(deciding && others.length === 0, 'only the Sanitary Permit is shown as the clearance being decided')
  check(answers.length === 2, "the owner's sanitary answers are shown")
  check(folded > 0, 'the business permit filing is available read-only (folded)')
  note(`Date of Application on the sheet: ${firstMatch(t, /Date of Application\s*\n*\s*([^\n]+)/)}.`)
  await shot(p)
  return `Opened ${S.choQ}: "Sanitary Permit — the clearance you are deciding" with ${answers.join(', ')}; ${folded ? '"Show the business permit application" folded away, read-only' : 'no folded business permit application'}.`
})

tc('TC027', { how: SCRIPTED }, async () => {
  const p = await P('cho')
  const said = await approveSheet(p)
  const t1 = await text(p)
  await bookVisit(p, /Date and time of the Sanitary Permit inspection/, 'Book the Sanitary Permit visit')
  const t = await text(p)
  const booked = firstMatch(t, /(Sanitary Permit inspection booked for [^\n]*)/)
  check(/For Inspection/.test(t1) && /For Inspection/.test(t), 'the clearance moves to "For Inspection"')
  check(booked, 'the visit is booked')
  check(/applicant has been told/i.test(booked), 'the applicant is told the date')
  note(`Booked for the run day (${VISIT.replace('T', ' ')}) instead of 10/05/2026 09:30, which is now past; a result cannot be recorded before the booked day.`)
  await shot(p)
  return `Approve dialog "${said.slice(0, 120)}"; stage "For Inspection"; card shows "${firstMatch(t, /(Scheduled Date: [^\n]*)/)}" with Approve / Reject / Reschedule; message "${booked}".`
})

tc('TC028', { how: SCRIPTED }, async () => {
  const p = await P('cho')
  const said = await passInspection(p)
  const t = await text(p)
  check(/Inspection passed/.test(t), 'the inspection is recorded as passed')
  check(/\nApproved\n/.test(t), 'the Sanitary Permit becomes Approved')
  await shot(p)
  return `Confirmation "${said.slice(0, 120)}"; card reads "Inspection passed — ${firstMatch(t, /(Finished Date: [^\n]*)/)}"; status "${firstMatch(t, /\n(Approved[^\n]*)\n/)}".`
})

tc('TC029', { how: SCRIPTED }, async () => {
  const p = await officerOpen('bfp', 'fire@biztrack.local')
  S.bfpQ = pathOf(p)
  await approveSheet(p)
  await bookVisit(p, /Date and time of the Fire Safety Inspection Certificate inspection/, 'Book the Fire Safety Inspection Certificate visit')
  await p.getByRole('button', { name: /Reject the Bureau of Fire Protection inspection/ }).click()
  const d = top(p)
  await d.getByRole('textbox', { name: 'Complaint 1' }).fill('No fire extinguisher')
  await d.getByRole('textbox', { name: 'Description 1' }).fill('Kitchen has no ABC fire extinguisher.')
  await d.getByRole('textbox', { name: 'Complaint 2' }).fill('Blocked exit')
  await d.getByRole('textbox', { name: 'Description 2' }).fill('Rear exit is blocked by stacked LPG tanks.')
  await d.getByRole('button', { name: 'Proceed' }).click()
  await settle(p, 2500)
  await go(p, S.bfpQ, 2000)
  const t = await text(p)
  const findings = /No fire extinguisher: Kitchen has no ABC fire extinguisher/.test(t) && /Blocked exit: Rear exit is blocked/.test(t)
  const again = await p.getByRole('button', { name: /Schedule a re-inspection/ }).count()
  check(/Inspection failed/.test(t) && findings, 'the visit is recorded as failed with its findings')
  check(/For Inspection/.test(t) && !/\nApproved\n/.test(t), 'the clearance stays For Inspection (not approved)')
  check(again > 0, 'a re-inspection can be scheduled')
  await shot(p)
  return `Card shows "Inspection failed — ${firstMatch(t, /(Finished Date: [^\n]*)/)}", both findings and "Schedule re-inspection"; FSIC status "${firstMatch(t, /\n(For Inspection)\n/)}".`
})

tc('TC030', { how: BY_EYE }, async () => {
  const p = await P('owner')
  // Not go(): the notice the owner is shown on arrival is part of the result.
  await p.goto('/applications')
  await settle(p, 2500)
  const modal = await dialogs(p)
  await shot(p, 'notice')
  await dismiss(p)
  const card = p.getByRole('button', { name: "Nena's Carinderia", exact: true })
  if ((await card.getAttribute('aria-expanded')) !== 'true') await card.click()
  await p.waitForTimeout(1000)
  const track = await text(p)
  await shot(p, 'track')
  await p.goto(`/applications/${S.appId}`)
  await settle(p, 2500)
  await dismiss(p)
  const t = await text(p)
  const all = `${t}\n${modal}`
  const fsicRow = firstMatch(track, /\n([^\n]+)\nFire Safety Inspection Certificate\n/)
  check(/re-?inspect/i.test(all), 'the failed fire inspection is shown as needing a re-inspection')
  check(!/Next inspection/i.test(all), 'no stale upcoming visit')
  check(!/Every office has been|all \d+ other permits are approved/i.test(all), 'does not say every office is done')
  await shot(p)
  return `Filing page: status "${firstMatch(t, /APPLICATION STATUS\s*\n+\s*([^\n]+)/)}", "${firstMatch(t, /(Your Business Permit is issued[^\n]*)/)}"; notice "${modal.slice(0, 260)}". Track shows FSIC "${fsicRow}". ${/re-?inspect/i.test(all) ? 'The page says a re-inspection is coming.' : 'Nothing on the page or the notice says BFP will re-inspect.'}`
})

tc('TC031', { how: SCRIPTED,
  revised: 'The manuscript expected a "For Final Approval" stage that BPLO approves; since 5 Oct 2026 (client: "No, close it automatically", commit eb9dd11c) the filing is Completed on its own when the last clearance is issued.',
}, async () => {
  const log = []
  for (const [who, email] of [['cpdo', 'zoning@biztrack.local'], ['cenro', 'cenro@biztrack.local'], ['obo', 'obo@biztrack.local']]) {
    const p = await officerOpen(who, email)
    await approveSheet(p)
    await bookVisit(p)
    await passInspection(p)
    const t = await text(p)
    log.push(`${who.toUpperCase()}: ${/Inspection passed/.test(t) ? 'passed' : 'NOT passed'}`)
    await shot(p, who)
  }
  const f = await P('bfp')
  await go(f, S.bfpQ, 2000)
  await f.getByRole('button', { name: /Schedule a re-inspection/ }).click()
  await f.getByRole('textbox', { name: /Re-inspection date and time/ }).fill(REVISIT)
  await f.getByRole('button', { name: /Book the new Bureau of Fire Protection visit/ }).click()
  await settle(f, 2500)
  await passInspection(f)
  log.push(`BFP re-inspection: ${/Approved/.test(await text(f)) ? 'passed' : 'NOT passed'}`)
  await shot(f, 'bfp')
  const p = await P('bplo')
  await go(p, S.bploQ, 2500)
  const t = await text(p)
  const a = await api('bplo', 'GET', `/applications/${S.appId}`)
  const hist = (a.json?.data?.status_history ?? []).map((h) => h.to_status)
  const finalStep = hist.includes('for_final_approval') || (await p.getByRole('button', { name: 'Approve', exact: true }).count()) > 0
  check(/All 5 clearances are approved/.test(t), 'the filing shows all six offices complete')
  check(/\nCompleted\n/.test(t), 'the filing is "Completed"')
  check(!finalStep, 'it moves to Completed on its own, with no BPLO final approval')
  await shot(p)
  return `${log.join('; ')}. BPLO's view: "${firstMatch(t, /(Completed[^\n]*)/)}", "${firstMatch(t, /(All 5 clearances are approved[^\n]*)/)}"; ${finalStep ? 'BPLO had a final approval step' : 'no "For Final Approval" stage and no Approve for BPLO: the filing closed itself when the last clearance passed'}.`
})

tc('TC032', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/dashboard')
  await p.getByRole('link', { name: 'My Permits' }).first().click()
  await settle(p, 2000)
  await dismiss(p)
  const card = p.getByRole('button', { name: /^Nena's Carinderia/ })
  if ((await card.getAttribute('aria-expanded')) !== 'true') await card.click()
  await p.waitForTimeout(800)
  const views = await p.getByRole('link', { name: /^View .* for Nena's Carinderia/ }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
  const pdfs = await p.getByRole('button', { name: /^Download .* for Nena's Carinderia .* as PDF$/ }).count()
  const numbers = views.map((v) => firstMatch(v, /\((M[A-Z]{2}-\d{4}-\d{6})\)/))
  S.bpNo = numbers.find((n) => n.startsWith('MCB')) || ''
  S.bpPermitId = (await p.getByRole('link', { name: /^View Mayor's \/ Business Permit for Nena's Carinderia/ }).getAttribute('href').catch(() => '')) || ''
  const t = await text(p)
  S.clearancesIssued = views.length - 1
  check(views.length === 6 && S.bpNo, 'the business permit and the five clearance certificates are listed')
  check(pdfs === 6, 'each has View and Download')
  await shot(p)
  return `Lists ${views.map((v) => v.replace(/^View /, '').replace(/ for Nena's Carinderia/, '')).join(', ')}, each with View and PDF download; card heading "${firstMatch(t, /(Expires soon · [^\n]*|Valid until [^\n]*)/)}".`
})

tc('TC033', { how: BY_EYE }, async () => {
  const p = await P('owner')
  await p.getByRole('link', { name: /^View Mayor's \/ Business Permit for Nena's Carinderia/ }).click()
  await settle(p, 3000)
  await dismiss(p)
  const t = await text(p)
  const issue = firstMatch(t, /DATE OF ISSUE\s*\n+\s*([^\n]+)/)
  const qr = await p.getByText('Scan to verify').evaluate((e) => {
    const svg = e.parentElement.querySelector('svg')
    if (!svg) return null
    const key = Object.keys(svg).find((k) => k.startsWith('__reactFiber'))
    let f = svg[key]
    for (let i = 0; i < 8 && f; i++) {
      if (f.memoizedProps && typeof f.memoizedProps.value === 'string') return f.memoizedProps.value
      f = f.return
    }
    return null
  }).catch(() => null)
  const has = ['Nena', "Nena's Carinderia", 'Gov. Pascual Ave.', 'Restaurants and carinderia', S.bpNo, 'WILL EXPIRE ON'].filter((x) => t.includes(x))
  const buttons = ['Print', 'Download PDF'].filter((n) => t.includes(n))
  check(has.length === 6, 'owner, business, address, line, permit number and validity are shown')
  check(issue === TODAY_LONG, `the date of issue is correct (${TODAY_LONG})`)
  check(qr && qr.endsWith(`/verify/${S.bpNo}`), 'a QR code links to the verification page')
  check(buttons.length === 2, 'Print and Download PDF are offered')
  await shot(p)
  return `Permit renders with QR "Scan to verify" (link ${qr ? new URL(qr).pathname : 'not found'}), owner, business, address, line, ${S.bpNo}, Date of Issue ${issue}, ${firstMatch(t, /\((THIS PERMIT WILL EXPIRE ON [^)]*)\)/)}, Print and Download PDF.`
})

tc('TC034', { how: SCRIPTED }, async () => {
  const p = await P('public')
  await go(p, `/verify/${S.bpNo}`, 2000)
  const t = await text(p, 'body')
  check(/\bValid\b/.test(t) && /in force today/.test(t), 'the page confirms the permit is valid')
  check(["Nena's Carinderia", 'Gov. Pascual Ave.', "Mayor's / Business Permit", 'VALID UNTIL'].every((x) => t.includes(x)), 'business name, address, permit type and validity are shown')
  check(!/Nena (Santos )?Dela Cruz|@biztrack|0917/.test(t), 'no personal data is shown')
  await shot(p)
  return `"${flat(t).slice(0, 300)}"`
})

tc('TC035', { how: SCRIPTED }, async () => {
  const p = await P('public')
  await go(p, '/verify/MCB-2026-999999', 2000)
  const t = await text(p, 'body')
  check(/not found|not on record/i.test(t), 'the page says the permit is not on record')
  check(!/Nena|Carinderia|VALID UNTIL/.test(t), 'no other details are shown')
  await shot(p)
  return `"${flat(t)}"`
})

tc('TC036', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/dashboard')
  await p.getByRole('link', { name: /Renew Business Permit/ }).click()
  await settle(p, 2500)
  const d = p.getByRole('dialog')
  await d.getByRole('combobox', { name: 'Which business are you renewing?' }).selectOption({ label: "Nena's Sari-Sari Store (1 due)" })
  await p.waitForTimeout(1200)
  const picker = flat(await d.innerText())
  await shot(p, 'picker')
  await d.getByRole('radio', { name: /MCB-2026-000002/ }).check()
  await d.getByRole('button', { name: 'Continue' }).click()
  await settle(p, 2500)
  await p.getByRole('checkbox', { name: /I have read and agree/ }).check()
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2500)
  await p.getByRole('textbox', { name: /1\. Business Area/ }).fill('30')
  await p.getByRole('textbox', { name: /No\. of Storeys/ }).fill('1')
  await p.getByRole('textbox', { name: /2a\. No\. of Male/ }).fill('1')
  await p.getByRole('textbox', { name: /2b\. No\. of Female/ }).fill('1')
  await p.getByRole('textbox', { name: /3\. No\. of Employees Residing/ }).fill('2')
  await p.getByRole('radiogroup', { name: 'Economic Organization' }).getByRole('radio', { name: 'Single Establishment' }).click()
  await p.getByRole('radiogroup', { name: 'Do you mainly sell essential commodities?' }).getByRole('radio', { name: 'No' }).click()
  const gs = p.getByRole('textbox', { name: /Gross Sales, Preceding Year/ })
  await gs.nth(0).fill('850000')
  await gs.nth(0).blur()
  await gs.nth(1).fill('320000')
  await gs.nth(1).blur()
  await p.waitForTimeout(2500)
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2000)
  for (const [re, f] of [[/Proof of Business Registration/, 'dti-certificate.pdf'], [/Sketch and photos of location/, 'location-sketch.pdf'], [/Previous Mayor's Permit/, 'previous-permit.pdf'], [/Tax Declaration\/Transfer Certificate/, 'tax-declaration.pdf']]) {
    await p.getByLabel(re).first().setInputFiles(path.join(FILES, f))
    await p.waitForTimeout(2500)
  }
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 3000)
  const t = await text(p)
  const est = t.slice(t.search(/ESTIMATED FEES SO FAR/i), t.search(/An estimate from your own answers/))
  const retail = firstMatch(est, /Tax on retailers[^\n]*\n+\s*(₱[\d,.]+)/)
  const resto = firstMatch(est, /Graduated tax on restaurants[^\n]*\n+\s*(₱[\d,.]+)/)
  const total = firstMatch(est, /Estimate\s*\n+\s*(₱[\d,.]+)/)
  const linked = firstMatch(t, /(Renewing Mayor's \/ Business Permit [^\n]+)/)
  await shot(p, 'review')
  await p.getByRole('button', { name: 'Submit', exact: true }).click()
  await p.waitForTimeout(1000)
  await top(p).getByRole('button', { name: /Yes, submit/ }).click()
  await settle(p, 3000)
  const done = await text(p, 'body')
  S.renewalTracking = firstMatch(done, /(BIZ-\d{4}-\d{5})/)
  check(/MCB-2026-000002/.test(picker) && /MCB-2026-000002/.test(linked), 'the renewal is linked to the chosen permit')
  check(retail && resto, 'business tax is computed from gross sales')
  check(/Application submitted/.test(done) && S.renewalTracking && S.renewalTracking !== S.tracking, 'the filing is submitted with a new tracking ID')
  await shot(p)
  return `Picker listed the expiring permit ("${firstMatch(picker, /(MCB-2026-000002[^/]*\/ [^/]*)/).trim()}"); estimate showed Tax on retailers ${retail} and restaurant graduated tax ${resto} (total ${total}); "${linked}"; "Application submitted" with ${S.renewalTracking}.`
})

tc('TC037', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/apply?type=amendment', 2500)
  const sel = p.getByRole('dialog').getByRole('combobox', { name: 'Which business are you amending?' })
  const label = await sel.evaluate((e) => [...e.options].map((o) => o.text).find((t) => t.startsWith("Nena's Carinderia")))
  await sel.selectOption({ label })
  await p.getByRole('dialog').getByRole('button', { name: 'Continue' }).click()
  await settle(p, 2500)
  await p.getByRole('checkbox', { name: /I have read and agree/ }).check()
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2500)
  await p.getByRole('checkbox', { name: /III\. Change of trade name/ }).check()
  await p.getByRole('textbox', { name: 'Trade name', exact: true }).fill('Kainan ni Nena')
  await p.getByRole('textbox', { name: 'Amendment of trade name details' }).fill('New signboard name registered with DTI.')
  await p.waitForTimeout(3000)
  const form = await text(p)
  const newValue = await p.getByRole('textbox', { name: 'Trade name', exact: true }).inputValue()
  const box = flat(form.slice(form.indexOf('III. CHANGE OF TRADE NAME'), form.indexOf('III. CHANGE OF TRADE NAME') + 140))
  await shot(p, 'form')
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2000)
  await p.getByLabel(/Proof of Business Registration/).first().setInputFiles(path.join(FILES, 'dti-certificate.pdf'))
  await p.waitForTimeout(2500)
  await p.getByLabel(/Affidavit requesting the amendment/).setInputFiles(path.join(FILES, 'affidavit.pdf'))
  await p.waitForTimeout(2500)
  await p.getByRole('button', { name: 'Next', exact: true }).click()
  await settle(p, 2500)
  const rv = await text(p)
  const change = flat(firstMatch(rv, /(Kusina ni Nena[\s\S]{0,40}Kainan ni Nena)/))
  S.amendNewValueShown = /Kainan ni Nena/.test(rv)
  await p.getByRole('button', { name: 'Submit', exact: true }).click()
  await p.waitForTimeout(1000)
  await top(p).getByRole('button', { name: /Yes, submit/ }).click()
  await settle(p, 3000)
  const done = await text(p, 'body')
  S.amendTracking = firstMatch(done, /(BIZ-\d{4}-\d{5})/)
  check(/CURRENT\s*\/\s*Kusina ni Nena/.test(box) && newValue === 'Kainan ni Nena', 'the current value is shown beside the new one')
  check(/Application submitted/.test(done) && S.amendTracking && ![S.tracking, S.renewalTracking].includes(S.amendTracking), 'the amendment is submitted to BPLO with its own tracking ID')
  await shot(p)
  return `Form showed "${box}" with the new name typed; review read "${change}"; after submit "Application submitted" with ${S.amendTracking}.`
})

tc('TC038', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/messages', 2000)
  await p.getByRole('button', { name: new RegExp(`^Nena's Carinderia .*${S.tracking}`) }).first().click()
  await settle(p, 1500)
  const group = p.getByRole('group', { name: 'Which office is this about?' })
  const defaulted = flat(await group.getByRole('button', { pressed: true }).first().innerText().catch(() => ''))
  await group.getByRole('button', { name: 'Business Permits and Licensing Office' }).click()
  const msg = `Good morning po. When can I pick up the printed copy of my business permit for ${S.tracking}?`
  await p.getByRole('textbox', { name: 'Message to Business Permits and Licensing Office' }).fill(msg)
  await p.getByRole('button', { name: 'Send', exact: true }).click()
  await settle(p, 2000)
  const b = await P('bplo')
  // Every thread list the BPLO screens load, in order; the first one that
  // carries this filing was read before the conversation was opened.
  const lists = []
  const h = async (r) => {
    if (/\/api\/v1\/message-threads/.test(r.url()) && r.request().method() === 'GET') lists.push(await r.json().catch(() => null))
  }
  b.on('response', h)
  await b.goto('/staff/dashboard')
  await settle(b, 1500)
  const navBadge = flat(await b.locator('nav').first().innerText().catch(() => ''))
  await b.getByRole('link', { name: /Messages/ }).first().click()
  await settle(b, 2500)
  b.off('response', h)
  const thread = lists.map((l) => (l?.data ?? []).find((th) => JSON.stringify(th).includes(S.tracking))).find(Boolean)
  save('bplo-inbox.json', { thread })
  await shot(b, 'bplo-inbox')
  await go(b, `/staff/messages?application=${S.appId}`, 2000)
  await b.getByRole('textbox', { name: /^Message to / }).fill('Good morning! You may pick it up at the BPLO window any weekday from 8 AM to 5 PM. Please bring a valid ID.')
  await b.getByRole('button', { name: 'Send', exact: true }).click()
  await settle(b, 2000)
  await go(p, `/messages?application=${S.appId}`, 2000)
  const t = await text(p)
  const reply = firstMatch(t, /(Liza Reyes[^\n]*)\n/)
  check(thread && thread.unread_count > 0, "the message reaches BPLO's inbox as unread")
  check(/Liza Reyes/.test(t) && /BPLO Officer/.test(t) && /pick it up at the BPLO window/.test(t), "BPLO's reply appears in the owner's conversation with the officer's name")
  await shot(p)
  return `Office picker defaulted to "${defaulted}"; BPLO inbox showed the message with ${thread?.unread_count ?? '?'} unread (nav "${navBadge.slice(0, 40)}"); the reply from "${flat(reply)}" appears under the owner's message, both at ${firstMatch(t, /at (\d{1,2}:\d{2} [AP]M)/)}.`
})

tc('TC039', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/dashboard', 2000)
  const bell = p.getByRole('button', { name: /^Notifications/ }).or(p.getByRole('link', { name: /^Notifications/ })).first()
  const before = (await bell.getAttribute('aria-label')) ?? ''
  await bell.click()
  await settle(p, 2000)
  const t = await text(p)
  const stamps = [...t.matchAll(/([A-Z][a-z]+ \d{1,2}, \d{4} at \d{1,2}:\d{2} [AP]M)/g)].map((m) => m[1])
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  const parsed = stamps.map((s) => {
    const m = s.match(/([A-Z][a-z]+) (\d{1,2}), (\d{4}) at (\d{1,2}):(\d{2}) ([AP])M/)
    const h = (Number(m[4]) % 12) + (m[6] === 'P' ? 12 : 0)
    return Date.UTC(Number(m[3]), MONTHS.indexOf(m[1]), Number(m[2]), h, Number(m[5]))
  })
  const newestFirst = parsed.every((v, i) => i === 0 || parsed[i - 1] >= v)
  const kinds = [...new Set([...t.matchAll(/\n(New message|Application update|Permit issued|Application approved|Business Permit [a-z]+)\n/g)].map((m) => m[1]))]
  await shot(p, 'list')
  await p.getByRole('button', { name: /Mark all as read/ }).click()
  await settle(p, 1500)
  const after = (await bell.getAttribute('aria-label')) ?? ''
  const left = ((await text(p)).match(/\(unread\)/g) || []).length
  check(stamps.length > 5 && newestFirst, 'every item is listed newest first with time')
  check(left === 0 && !/unread/.test(after), '"Mark all as read" clears the unread state and the bell badge')
  await shot(p)
  return `Bell "${before}"; list shows ${kinds.join(', ')}, each timed, newest first; after "Mark all as read" ${left} items unread and the bell reads "${after}".`
})

tc('TC040', { how: SCRIPTED, revised: 'The manuscript expected "View Receipt"; the Payment history buttons say "View Invoice" since 5 Oct 2026 (commit 71165f3b): only the City Treasurer issues an official receipt, so BizTrack prints an invoice.' }, async () => {
  const p = await P('owner')
  await go(p, '/dashboard')
  await p.getByRole('button', { name: 'Account menu' }).click()
  await p.getByRole('menuitem', { name: 'Profile' }).click()
  await settle(p, 2000)
  const acct = await text(p)
  await shot(p, 'account')
  await p.getByRole('tab', { name: 'Payment history' }).click()
  await settle(p, 1500)
  const panel = p.getByRole('tabpanel')
  const t = await panel.innerText()
  const refs = [...t.matchAll(/(PAY-\d{4}-\d{6})/g)].map((m) => m[1])
  const rows = [...t.matchAll(/Ref No\. : (PAY-\d{4}-\d{6})\s*\n+\s*Paid: ([^\n]+)\n+\s*(₱ ?[\d,.]+)/g)].map((m) => `${m[1]} (${m[2]}, ${m[3]})`)
  const receipts = await panel.getByRole('button', { name: 'View Receipt' }).count()
  const invoices = await panel.getByRole('button', { name: 'View Invoice' }).count()
  const saves = await panel.getByRole('button', { name: /^Save/ }).count()
  check(/Account details/.test(acct) && /Nena/.test(acct) && /owner@biztrack\.local/.test(acct), "the Account tab lists the owner's details")
  check(refs.length >= 3 && refs[0] === S.payRef, 'Payment history lists every payment with reference number, date and amount')
  check(invoices === refs.length && saves === refs.length, 'each payment has "View Invoice" and "Save"')
  await shot(p)
  return `Account tab lists name, email, mobile, home address and status. Payment history lists ${rows.join(', ')}, newest first, each with "${invoices ? 'View Invoice' : 'View Receipt'}" and "Save".`
})

tc('TC041', { how: BY_EYE, revised: 'The manuscript expected a receipt ("View Receipt"); the document is an invoice since 5 Oct 2026 (commit 71165f3b): only the City Treasurer issues an official receipt.' }, async () => {
  const p = await P('owner')
  const pop = CTX('owner').waitForEvent('page', { timeout: 10_000 }).catch(() => null)
  await p.getByRole('tabpanel').getByRole('button', { name: /View (Invoice|Receipt)/ }).first().click()
  const tab = await pop
  if (tab) await tab.waitForLoadState().catch(() => {})
  const pdf = await apiBytes('owner', `/payments/${S.payment?.id}/receipt`)
  save('document.pdf', pdf)
  let txt = ''
  let pages = ''
  try {
    txt = execFileSync('pdftotext', ['-layout', path.join(EVID, `${cur.id}-document.pdf`), '-'], { encoding: 'utf8' })
    pages = firstMatch(execFileSync('pdfinfo', [path.join(EVID, `${cur.id}-document.pdf`)], { encoding: 'utf8' }), /Pages:\s+(\d+)/)
  } catch { note('pdftotext not available; the PDF was checked by hand.') }
  if (txt) save('document.txt', txt)
  const paidAt = flat(firstMatch(txt, /Paid At\s+([^\n]+)/))
  const want = S.payment ? longDateTime(new Date(S.payment.paid_at)) : ''
  // The invoice prints each label without its bracketed note.
  const lines = (S.assessment?.line_items ?? []).filter((l) => txt.includes(String(l.label).replace(/\s*\(.*$/, '').slice(0, 18))).length
  check(tab, 'the document opens (new tab)')
  check([S.payRef, S.tracking, "Nena's Carinderia", 'GCASH'].every((x) => txt.includes(x)), 'it shows reference no., tracking ID, business and method')
  check(paidAt === want, `it shows the time it was paid (${want}, Manila)`)
  check(lines === (S.assessment?.line_items ?? []).length && lines > 0, 'it lists each fee line')
  check(/INVOICE/i.test(txt.split('\n').slice(0, 6).join(' ')), 'the document is an invoice')
  await shot(tab ?? p)
  return `PDF ${tab ? 'opens in a new tab' : 'did not open in a new tab'}, titled "${flat(firstMatch(txt, /\n\s*(INVOICE|RECEIPT|OFFICIAL RECEIPT)\s*\n/))}" with ${S.payRef}, ${S.tracking}, Nena's Carinderia, GCASH, ${lines} fee lines and "Paid At: ${paidAt}"; ${pages} page(s).`
})

tc('TC042', { how: SCRIPTED }, async () => {
  const p = await P('owner')
  await go(p, '/dashboard')
  await p.getByRole('button', { name: 'Account menu' }).click()
  await p.getByRole('menuitem', { name: 'Settings' }).click()
  await settle(p, 1500)
  await p.getByRole('button', { name: 'Edit Profile' }).click()
  const d = p.getByRole('dialog')
  const emailRo = await d.getByLabel('Email').evaluate((e) => e.readOnly || e.disabled)
  const emailNote = firstMatch(await d.innerText(), /(Your email is your sign-in ID[^\n]*)/)
  await d.getByLabel('Middle Name').fill('Santos')
  await d.getByLabel(/Mobile Number/).fill('09175550123')
  await d.getByRole('button', { name: 'Save Changes' }).click()
  await p.waitForTimeout(1200)
  const toast = firstMatch(await text(p, 'body'), /(Profile changes saved\.?)/)
  await shot(p, 'saved')
  await go(p, '/profile')
  const t = await text(p)
  check(toast, 'changes are saved with a confirmation')
  check(/Nena Santos Dela Cruz/.test(t) && /09175550123/.test(t), 'the changes appear on the Profile')
  check(emailRo, 'the email cannot be changed here')
  await shot(p)
  return `"${toast}" shown; Profile now reads "Nena Santos Dela Cruz" and mobile 09175550123; email field is read-only ("${emailNote}").`
})

tc('TC043', { how: SCRIPTED }, async () => {
  const p = await P('rosa')
  await go(p, '/settings')
  await p.getByRole('button', { name: 'Reset Password' }).click()
  const d = p.getByRole('dialog')
  await d.locator('#settings-current').fill('Sampaguita#2026')
  await d.locator('#settings-password').fill('Ilang-Ilang#2027')
  await d.locator('#settings-confirm').fill('Ilang-Ilang#2027')
  await d.getByRole('button', { name: 'Save Changes' }).click()
  await p.waitForTimeout(1500)
  const toast = firstMatch(await text(p, 'body'), /(Password updated[^\n]*)/)
  await shot(p, 'changed')
  const q = await signIn('rosa-2', '/login', 'rosa.magbanua@example.test', 'Sampaguita#2026')
  const oldA = await alerts(q)
  const oldPath = pathOf(q)
  await shot(q, 'old-password')
  await trySignIn(q, '/login', 'rosa.magbanua@example.test', 'Ilang-Ilang#2027')
  check(toast, 'the password is changed with a confirmation')
  check(oldPath === '/login' && oldA, 'the old password no longer works')
  check(pathOf(q) === '/dashboard', 'the new one does')
  await shot(q)
  return `"${toast}"; old password refused ("${oldA}"); new password signs in to ${pathOf(q)}.`
})

tc('TC044', { how: SCRIPTED }, async () => {
  const p = await P('rosa')
  await go(p, '/dashboard')
  await p.getByRole('button', { name: 'Account menu' }).click()
  await p.getByRole('menuitem', { name: 'Log Out' }).click()
  await p.waitForTimeout(800)
  const said = await dialogs(p)
  await shot(p, 'confirm')
  await top(p).getByRole('button', { name: 'Yes' }).click()
  await settle(p, 2000)
  const after = pathOf(p)
  await go(p, '/dashboard')
  check(said, 'a confirmation is asked')
  check(after === '/login', 'after confirming the user is signed out to the sign-in page')
  check(pathOf(p) === '/login' && (await tokens(p)).length === 0, 'protected pages are no longer reachable')
  await shot(p)
  return `Dialog "${said}"; after "Yes" the page is ${after}, and opening /dashboard redirects back to ${pathOf(p)}.`
})

async function addOfficerDialog(p, password) {
  await go(p, '/admin/users', 2000)
  await p.getByRole('button', { name: /Add officer/i }).click()
  const d = p.getByRole('dialog')
  await d.getByLabel(/Given name/).fill('Josefina')
  await d.getByLabel(/Surname/).fill('Aquino')
  await d.getByLabel(/^Sex/).selectOption('F')
  await d.getByLabel(/Mobile number/).fill('09281234567')
  await d.getByLabel(/Email address/).fill('j.aquino@biztrack.local')
  await d.getByLabel(/^Office/).selectOption({ label: 'CHO — City Health Office' })
  const role = d.getByRole('combobox', { name: /^Role/ })
  await role.click()
  await p.locator(`[id="${await role.getAttribute('aria-controls')}"]`).getByRole('option', { name: /^Sanitary Officer/ }).click()
  await d.getByLabel(/Temporary password/).fill(password)
  await p.waitForTimeout(800)
  return d
}

tc('TC045', { how: SCRIPTED }, async () => {
  const p = await P('admin')
  const d = await addOfficerDialog(p, 'sanitary1')
  const t = flat(await d.innerText())
  const chips = firstMatch(t, /(6\+ characters[\s\S]*?!@# \/ — [a-z ]+)/)
  const rv = d.getByRole('button', { name: 'Review account' })
  const inactive = (await rv.getAttribute('aria-disabled')) === 'true' || (await rv.isDisabled())
  await rv.click({ force: true }).catch(() => {})
  await p.waitForTimeout(800)
  const reviewed = /Create this account\?/.test(await dialogs(p))
  check(/still needed/.test(chips) && /does not meet all four requirements/.test(t), 'the staff password rules are checked')
  check(inactive && !reviewed, 'the account cannot be reviewed or created until all are met')
  await shot(p)
  await d.getByRole('button', { name: 'Cancel' }).click().catch(() => {})
  return `Rule chips: "${chips}"; "${firstMatch(t, /(The password does not meet[^/]*)/).trim()}"; "Review account" ${inactive ? 'stays inactive' : 'is active'}${reviewed ? ' and opened the review' : ''}.`
})

tc('TC046', { how: SCRIPTED }, async () => {
  const p = await P('admin')
  const d = await addOfficerDialog(p, 'Sanitary#2026')
  await d.getByRole('button', { name: 'Review account' }).click()
  await p.waitForTimeout(1000)
  const review = redact(await dialogs(p))
  await shot(p, 'review', { mask: [p.getByText(/copy it now/)] })
  await top(p).getByRole('button', { name: 'Create account' }).click()
  await settle(p, 2000)
  const toast = firstMatch(await text(p, 'body'), /(Josefina Aquino can now sign in[^\n]*)/)
  const row = flat(await p.locator('tr', { hasText: 'Josefina Aquino' }).innerText())
  await shot(p, 'list')
  const j = await signIn('josefina', '/staff/login', 'j.aquino@biztrack.local', 'Sanitary#2026')
  check(/Create this account\?/.test(review) && /Sanitary Officer/.test(review), 'a review step shows the details')
  check(toast && /Sanitary Officer/.test(row) && /CHO/.test(row) && /Active/.test(row), 'after creating, the officer appears in the list as Active')
  check(pathOf(j) === '/staff/dashboard', 'the officer can sign in to the staff portal')
  await shot(j)
  return `"${review.slice(0, 200)}" summary shown; after "Create account": "${toast}"; row "${row}"; staff sign-in reached ${pathOf(j)}.`
})

tc('TC047', { how: SCRIPTED }, async () => {
  const p = await P('admin')
  await go(p, '/admin/users', 2000)
  await p.locator('tr', { hasText: 'Josefina Aquino' }).getByRole('button', { name: 'Edit' }).click()
  await p.waitForTimeout(800)
  const d = p.getByRole('dialog')
  const rv = d.getByRole('button', { name: /Review changes/ })
  const inactiveFirst = (await rv.getAttribute('aria-disabled')) === 'true' || (await rv.isDisabled())
  await d.getByLabel(/Mobile number/).fill('09289876543')
  await rv.click()
  await p.waitForTimeout(1000)
  const confirm = await dialogs(p)
  await shot(p, 'confirm')
  await top(p).getByRole('button', { name: 'Save changes' }).click()
  await settle(p, 1500)
  const toast = firstMatch(await text(p, 'body'), /(Saved Josefina Aquino\.?)/)
  check(/One field will change/.test(confirm) && /09281234567→09289876543/.test(confirm), 'a confirmation lists exactly what will change before saving')
  check(toast, 'after saving a confirmation message appears')
  note(`"Review changes" ${inactiveFirst ? 'stayed inactive' : 'was active'} until something changed.`)
  await shot(p)
  return `"${confirm}"; after "Save changes": "${toast}".`
})

tc('TC048', { how: SCRIPTED }, async () => {
  const p = await P('admin')
  await go(p, '/admin/users', 2000)
  await p.locator('tr', { hasText: 'Josefina Aquino' }).getByRole('button', { name: 'Deactivate' }).click()
  await p.waitForTimeout(800)
  const said = await dialogs(p)
  await shot(p, 'confirm')
  await top(p).getByRole('button', { name: /Deactivate account/ }).click()
  await settle(p, 1500)
  const toast = firstMatch(await text(p, 'body'), /(Josefina Aquino is now inactive\.?)/)
  const row = flat(await p.locator('tr', { hasText: 'Josefina Aquino' }).innerText())
  const j = await P('josefina')
  await go(j, '/staff/queue', 2500)
  const sent = pathOf(j)
  await trySignIn(j, '/staff/login', 'j.aquino@biztrack.local', 'Sanitary#2026')
  const a = await alerts(j)
  check(/Deactivate Josefina Aquino\?/.test(said), 'a confirmation explains the effect')
  check(toast && /Inactive/.test(row), 'after confirming the account is Inactive')
  check(sent === '/staff/login', 'the open session ends')
  check(/deactivated/i.test(a), 'sign-in is refused')
  await shot(j)
  return `Dialog "${said}"; then "${toast}" (row "${row}"); her open session was sent to ${sent} and sign-in shows "${a}".`
})

// TC049 and TC050, step 2: the manuscript clicks "Review this change". Builds
// from 7f7c32b9 (5 Oct 2026) until the review step was restored have only
// "Save status", which writes at once; the run then records that.
async function reviewOrSave(d) {
  const review = d.getByRole('button', { name: 'Review this change' })
  await ((await review.count()) ? review : d.getByRole('button', { name: 'Save status' })).click()
}

tc('TC049', { how: SCRIPTED }, async () => {
  const p = await P('admin')
  await go(p, '/admin/owners', 2000)
  await p.getByRole('button', { name: 'Change the status of Juan Ramos' }).click()
  await p.waitForTimeout(800)
  const d = top(p)
  const first = flat(await d.innerText())
  await d.locator('textarea').fill('Falsified / misrepresented documents')
  await shot(p, 'dialog')
  await reviewOrSave(d)
  await p.waitForTimeout(1500)
  const second = await dialogs(p)
  const confirmStep = /Blacklist|barred|Are you sure|Review/i.test(second) && second !== first
  if (confirmStep) {
    await shot(p, 'confirm')
    await confirmIfAsked(p, /Blacklist|Yes|Confirm/)
  }
  await settle(p, 1500)
  const row = flat(await p.locator('tr', { hasText: 'Juan Ramos' }).innerText())
  await shot(p, 'list')
  const j = await signIn('juan', '/login', 'juan@biztrack.local')
  const notice = await dialogs(j)
  const msgLink = await j.getByRole('alertdialog').getByRole('link', { name: /Message the City BPLO/ }).count()
  check(confirmStep, 'a confirmation warns that the owner (all businesses) is barred')
  check(/Blacklisted/.test(row), 'the row shows Blacklisted')
  check(/Account Blacklisted/.test(notice) && msgLink > 0, 'on sign-in the owner sees a blocking "Account Blacklisted" notice with a way to message BPLO')
  await shot(j)
  return `Change-status dialog "${first.slice(0, 260)}"; ${confirmStep ? `confirmation shown: "${second.slice(0, 200)}"` : '"Save status" saved at once with no confirmation step'}; row "${row}"; Juan's sign-in shows the "${firstMatch(notice, /(Account Blacklisted)/)}" alertdialog with "Understood" and "Message the City BPLO" (landed on ${pathOf(j)}).`
})

tc('TC050', { how: SCRIPTED }, async () => {
  const p = await P('admin')
  await go(p, '/admin/owners', 2000)
  await p.locator('tr', { hasText: 'Nena' }).getByRole('button', { name: /2 businesses/ }).click()
  await p.waitForTimeout(600)
  await p.getByRole('button', { name: "Change the status of Nena's Carinderia" }).click()
  await p.waitForTimeout(800)
  const d = top(p)
  await d.getByRole('radio', { name: /Suspended/ }).check()
  await d.locator('textarea').fill('Verified complaints from the public')
  await p.waitForTimeout(400)
  const first = flat(await d.innerText())
  await shot(p, 'dialog')
  await reviewOrSave(d)
  await p.waitForTimeout(1500)
  const second = await dialogs(p)
  const confirmStep = second && second !== first
  if (confirmStep) {
    await shot(p, 'confirm')
    await confirmIfAsked(p, /Suspend|Yes|Confirm/)
  }
  await settle(p, 1500)
  await p.getByRole('button', { name: "Status history of Nena's Carinderia" }).click()
  await p.waitForTimeout(1500)
  const hist = await dialogs(p)
  check(confirmStep, 'a confirmation explains the effect before the change')
  check(/Suspended/.test(hist) && /Ramon Santos/.test(hist) && /\d{1,2}:\d{2} [AP]M/.test(hist) && /Verified complaints from the public/.test(hist), 'the status history records who, when, reason and details')
  await shot(p)
  return `Change-status dialog "${first.slice(0, 220)}"; ${confirmStep ? `confirmation shown: "${second.slice(0, 200)}"` : '"Save status" saved at once with no confirmation step'}; Status History: "${hist.slice(0, 260)}".`
})

tc('TC051', { how: SCRIPTED }, async () => {
  const p = await P('public')
  await go(p, `/verify/${S.bpNo}`, 2000)
  const t = await text(p, 'body')
  check(/Suspended/.test(t) && /Not valid|not valid/.test(t), 'the page clearly says the permit is suspended and not valid')
  await shot(p)
  return `"${flat(t).slice(0, 260)}"`
})

tc('TC052', { how: SCRIPTED }, async () => {
  const p = await P('admin')
  await go(p, '/admin/audit-logs', 2000)
  const rows = await p.locator('tbody tr').allInnerTexts()
  const want = ['user.created', 'user.toggle_active', 'owner.blacklisted', 'business.status_changed', 'permit.suspended']
  const found = want.filter((w) => rows.some((r) => r.includes(w)))
  const removed = [...new Set(rows.filter((r) => /Removed/.test(r)).map((r) => firstMatch(r, /([a-z_]+\.[a-z_]+)Removed/)))].filter(Boolean)
  const listed = rows.slice(0, 6).every((r) => /\d{1,2}:\d{2} [AP]M/.test(r) && /#\d+/.test(r))
  await shot(p, 'list')
  const row = p.locator('tbody tr', { hasText: 'business.status_changed' }).first()
  await row.getByRole('button').first().click()
  await p.waitForTimeout(1000)
  const t = await text(p)
  const det = t.slice(t.indexOf('"from"'), t.indexOf('"from"') + 700)
  check(found.length === want.length && listed, 'each action is listed with when, action, user and target')
  const removedHeading = /The record as it stood before it was removed/.test(t)
  check(/"to": "suspended"/.test(det) && /Verified complaints/.test(det) && !removedHeading && removed.length === 0,
    'its details describe the change that was made')
  await shot(p)
  return `Entries listed with time, action, user and target (${found.join(', ')}); the business status change details read ${flat(det.slice(0, det.indexOf('}') + 1))}.${removed.length ? ` But ${removed.join(', ')} entries are tagged "Removed"` : ''}${removedHeading ? ' and the record is headed "The record as it stood before it was removed", though nothing was deleted' : ''}.`
})

tc('TC053', { how: BY_EYE }, async () => {
  const p = await P('admin')
  await go(p, '/admin/analytics', 2500)
  await p.getByRole('button', { name: /Refresh now/ }).first().click()
  await settle(p, 5000)
  const t = await text(p)
  const kpi = (label) => Number(firstMatch(t, new RegExp(`\\n([\\d,.]+%?)\\n+\\s*${label}`)).replace(/[,%]/g, ''))
  const active = kpi('Active Businesses')
  const apps = kpi('Applications \\(all time\\)')
  const month = kpi('This Month')
  const comp = firstMatch(t, /\n(\d+%)\n+\s*Compliance Rate/)
  const catTotal = Number(firstMatch(t, /Shares are of the (\d+) active businesses with a category/))
  const brgyTotal = Number(firstMatch(t, /Shares are of the (\d+) active businesses with a barangay/))
  const tables = await p.locator('main table').count()
  const tio = firstMatch(t, /Time in Office[\s\S]*?From the day an office receives[^\n]*\n+\s*([^\n]+)/)
  save('page.txt', t)
  const contradictions = []
  if (catTotal && catTotal !== active) contradictions.push(`Top Five Business Categories says "${catTotal} active businesses" while the Active Businesses card says ${active}`)
  if (brgyTotal && brgyTotal !== active) contradictions.push(`Top Five Barangays counts ${brgyTotal} active businesses against ${active}`)
  if (/No review was finished|No office issued or refused/.test(tio) && S.clearancesIssued > 0) contradictions.push(`Time in Office says "${tio}" although ${S.clearancesIssued} clearances were issued today`)
  check(active >= 0 && apps > 0 && tables >= 8, 'KPI cards and charts load, each with a data table')
  check(contradictions.length === 0, 'no panel contradicts the register')
  await shot(p)
  return `Cards: ${active} active business, ${apps} applications, ${month} this month, ${comp} compliance; ${tables} data tables; Time in Office: "${tio}". ${contradictions.length ? 'But ' + contradictions.join('; ') + '.' : 'No panel contradicts the register.'}`
})

tc('TC054', { how: SCRIPTED }, async () => {
  const p = await P('admin')
  await go(p, '/admin/analytics', 2000)
  await p.getByRole('link', { name: 'Generate Report' }).first().click()
  await settle(p, 2000)
  await p.locator('#report-key').selectOption('collections')
  await p.getByRole('button', { name: 'This month' }).click().catch(() => {})
  await settle(p, 2500)
  const t = await text(p)
  const sheet = t.slice(t.indexOf('Republic of the Philippines'), t.indexOf('Build your own report'))
  save('sheet.txt', sheet)
  const byOffice = Object.fromEntries([...sheet.matchAll(/\n([A-Z][A-Za-z/ ]+(?:Office|Protection|Official))\t\d+\t([\d,]+\.\d{2})/g)].map((m) => [m[1], Number(m[2].replace(/,/g, ''))]))
  const OFF = { BPLO: 'Business Permits and Licensing Office', CHO: 'City Health Office', BFP: 'Bureau of Fire Protection', CPDO: 'Planning/Zoning Office', OBO: 'Office of the Local Building Official', CENRO: 'City Environmental and Natural Resources Office' }
  const paid = {}
  for (const l of S.assessment?.line_items ?? []) paid[OFF[l.office] ?? l.office] = (paid[OFF[l.office] ?? l.office] ?? 0) + Number(l.amount)
  const matches = Object.entries(paid).every(([o, v]) => Math.abs((byOffice[o] ?? -1) - v) < 0.005)
  const [dl] = await Promise.all([
    p.waitForEvent('download', { timeout: 15_000 }),
    p.getByRole('button', { name: 'Download CSV' }).or(p.getByRole('link', { name: 'Download CSV' })).first().click(),
  ])
  const csvPath = path.join(EVID, `${cur.id}-${dl.suggestedFilename()}`)
  await dl.saveAs(csvPath)
  cur.evidence.push(path.basename(csvPath))
  const csv = fs.readFileSync(csvPath, 'utf8')
  const csvOffice = Object.fromEntries([...csv.matchAll(/\n"([^"]+)",\d+,([\d.]+)/g)].map((m) => [m[1], Number(m[2])]))
  const sameCsv = Object.entries(byOffice).every(([o, v]) => Math.abs((csvOffice[o] ?? -1) - v) < 0.005)
  const total = firstMatch(sheet, /\nTotal\t\t([\d,]+\.\d{2})/)
  check(/COLLECTIONS BY NATURE OF FEE/.test(sheet) && /BY NATURE OF COLLECTION/.test(sheet) && /CITY OF MALABON/.test(sheet), 'a printable City of Malabon report shows collections by office and by nature of fee')
  check(matches, `the office figures match the payment made (${S.payRef})`)
  check(sameCsv && csv.includes(total.replace(/,/g, '')), 'the CSV holds the same figures')
  await shot(p)
  return `Printable sheet: ${Object.entries(byOffice).map(([o, v]) => `${o} ${v.toFixed(2)}`).join(', ')}, total ${total}, plus by-nature table; CSV "${dl.suggestedFilename()}" has the same rows and total.`
})

/* ── Run ───────────────────────────────────────────────────────────────── */

await makeFixtures(FILES)
const results = []
const setup = []
const runStarted = manilaParts(new Date())
console.log(`Appendix 4 run ${RUN} against ${BASE}; app day ${TODAY_LONG}${FAKE_NOW ? ` (clock frozen at ${FAKE_NOW})` : ''}`)

for (const c of cases) {
  if (ONLY && !ONLY.has(c.id) && !c.hidden) continue
  cur = { id: c.id, evidence: [], checks: [], notes: [], page: null }
  const when = manilaParts(new Date())
  let actual = ''
  let status = 'Fail'
  try {
    actual = await c.fn()
    status = cur.checks.length > 0 && cur.checks.every((x) => x.ok) ? 'Pass' : 'Fail'
  } catch (e) {
    actual = `Could not complete the steps: ${String(e.message).split('\n')[0]}`
    if (cur.page) await shot(cur.page, 'error')
  }
  if (c.hidden) {
    setup.push({ id: c.id, when, result: redact(actual) })
    console.log(`  (${c.id}) ${actual}`)
    continue
  }
  const unmet = cur.checks.filter((x) => !x.ok).map((x) => x.what)
  results.push({
    id: c.id, run: RUN, date: when.date, time: when.time,
    actual: redact(actual), status,
    questionable: c.questionable ? `Yes: ${c.questionable}` : 'No',
    unmet,
    notes: [...(c.revised ? [`Judged against the revised Expected Result (Appendix 4, after Run 1). ${c.revised}`] : []), ...cur.notes].map(redact),
    how: c.how, evidence: cur.evidence,
    clock: FAKE_NOW ? `app clock frozen at ${FAKE_NOW}` : 'real time',
  })
  console.log(`${c.id} ${status.padEnd(4)} ${redact(actual).slice(0, 150)}`)
  writeOut()
}

function csvCell(s) {
  return `"${String(s ?? '').replace(/"/g, '""')}"`
}
function writeOut() {
  const head = ['Test Case ID', 'Run', 'Date (Asia/Manila)', 'Time (Asia/Manila)', 'Actual Result', 'Status', 'Expected result questionable', 'Expected-result checks not met', 'Notes', 'How checked', 'Evidence']
  const rows = results.map((r) => [r.id, r.run, r.date, r.time, r.actual, r.status, r.questionable, r.unmet.join('; '), r.notes.join(' '), r.how, r.evidence.join('; ')])
  fs.writeFileSync(path.join(OUT_DIR, `run-${RUN}-results.csv`), '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n')
  fs.writeFileSync(path.join(OUT_DIR, `run-${RUN}-results.json`), JSON.stringify({ run: RUN, base: BASE, started: runStarted, appDay: TODAY_LONG, fakeNow: FAKE_NOW, setup, results, state: { tracking: S.tracking, appId: S.appId, payRef: S.payRef, bpNo: S.bpNo, renewal: S.renewalTracking, amendment: S.amendTracking } }, null, 2))
}
// A revised check that a later case completes counts as not met if that case
// never reached it.
for (const [flag, id, what] of [['tc013FeesPending', 'TC013', 'the Tax Order fees were not read (TC022 did not reach them)'], ['tc017OfficeUsePending', 'TC017', 'the office-use panel was not read (TC018 did not reach it)']]) {
  const r = S[flag] && results.find((x) => x.id === id)
  if (r) { r.unmet.push(what); r.status = 'Fail' }
}
writeOut()
const pass = results.filter((r) => r.status === 'Pass').length
console.log(`\nRun ${RUN}: ${pass} Pass, ${results.length - pass} Fail, ${results.filter((r) => r.questionable !== 'No').length} with a questionable expected result.`)
await browser.close()
