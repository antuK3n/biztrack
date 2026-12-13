import { test, expect, type Page } from '@playwright/test'
import { mergedStorageState, sessionFor } from './helpers'

/*
 * What the two zoning screens say about City Ordinance No. 24-2018.
 *
 * Both used to carry a rule-by-rule checklist — every rule with its article,
 * page and a met / not met / CPDO checks status, and the questions those rules
 * needed answered. Ken removed it on 5 October 2026, from the applicant's
 * Location & Zoning step, from Review and from CPDO's review sheet. What is
 * left to prove in a browser is that it is gone, that a line of business the
 * zone under the pin clearly does not allow stops the owner (the box under the
 * map says so, on a new filing and on an amendment that moves), that CPDO
 * reads the zone at the pin instead, and that the note beside the map still
 * reads a trade against the ordinance's own words.
 *
 * Screenshots go to E2E_SHOTS_DIR when it is set, for review by eye.
 */

const SHOTS = process.env.E2E_SHOTS_DIR

async function shot(page: Page, name: string, target?: ReturnType<Page['locator']>) {
  if (!SHOTS) return
  if (target) await target.screenshot({ path: `${SHOTS}/${name}.png` })
  else await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
}

test.describe('the applicant', () => {
  test.use({ storageState: sessionFor('owner') })

  test.beforeEach(async ({ page }) => {
    // The address geocoder is a third-party service this spec has nothing to
    // say about; aborted, it behaves as the ordinary miss (see apply-wizard).
    await page.route('**://nominatim.openstreetmap.org/**', (route) => route.abort())
    await page.goto('/apply')
    await expect(page.getByText(/data privacy/i).first()).toBeVisible({ timeout: 30_000 })
  })

  test('Location & Zoning shows no rule checklist, under the map or on Review', async ({ page }) => {
    await page.getByRole('checkbox').first().check()
    await page.getByRole('button', { name: /next/i }).click()
    await expect(page.getByText(/part 2 of/i).first()).toBeVisible({ timeout: 20_000 })

    // A sari-sari store in Longos, which is where the checklist used to open.
    const search = page.getByLabel(/type your trade or describe your business/i)
    await search.click()
    await search.fill('sari-sari')
    await expect(page.getByText(/trades matching “sari-sari”/)).toBeVisible()
    await page.getByRole('radiogroup', { name: /line of business/i }).getByRole('radio').first().click()
    await page.getByLabel(/barangay name/i).selectOption({ label: 'Longos' })
    await expect(page.locator('.leaflet-biztrack-zoning-pane path').first()).toBeAttached({ timeout: 20_000 })

    await expect(page.getByTestId('zoning-rules-applicant')).toHaveCount(0)
    await expect(page.getByText('What the zoning rules say about this filing')).toHaveCount(0)
    await shot(page, 'applicant-location-zoning-step')
  })

  /*
   * Ken, 5 October 2026: a line of business the zone under the pin clearly
   * does not allow stops the owner on Location & Zoning. The box beside the
   * map says so, in red, and Next stays held; there is no popup. A pharmacy
   * at the middle of Acacia lands in its Industrial-2 zone, whose list has no
   * drugstore; at the middle of Baritan it lands where the list names one, and
   * the box names that zone.
   */
  test('a pin where the line of business is not allowed turns the box beside the map red and holds Next', async ({
    page,
  }) => {
    await page.getByRole('checkbox').first().check()
    await page.getByRole('button', { name: /next/i }).click()
    await expect(page.getByText(/part 2 of/i).first()).toBeVisible({ timeout: 20_000 })

    const search = page.getByLabel(/type your trade or describe your business/i)
    await search.click()
    await search.fill('pharmacy')
    await expect(page.getByText(/trades matching “pharmacy”/)).toBeVisible()
    await page.getByRole('radiogroup', { name: /line of business/i }).getByRole('radio').first().click()
    await page.getByRole('textbox', { name: /products \/ services/i }).first().fill('medicines')
    await page.getByLabel(/^street/i).fill('Rizal Street')
    await page.getByLabel(/emergency contact person/i).fill('Juan Dela Cruz')
    await page.getByLabel(/emergency contact number/i).fill('0917 123 4567')

    const barangay = page.getByLabel(/barangay name/i)
    const map = page.locator('.leaflet-container')
    const next = page.getByRole('button', { name: /^next$/i })
    const note = page.getByTestId('zoning-note')

    await barangay.selectOption({ label: 'Acacia' })
    await map.scrollIntoViewIfNeeded()
    await shot(page, 'applicant-zone-before-pin')
    await map.click()
    await expect(page.getByText(/pin placed/i)).toBeVisible()

    await expect(note).toHaveAttribute('data-verdict', 'refused', { timeout: 20_000 })
    await expect(note).toHaveText(
      "Retail sale of pharmaceutical goods (pharmacy) isn't allowed in the Industry zone where your pin is. To petition this, visit the Business Permits and Licensing Office (BPLO) at Malabon City Hall.",
    )
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(next).toBeDisabled()
    await shot(page, 'applicant-zone-not-allowed')

    // The same line in Baritan, where the list names a drugstore: the green
    // box, naming the zone the pin is in, and on.
    await barangay.selectOption({ label: 'Baritan' })
    await map.click()
    await expect(page.getByText(/pin placed/i)).toBeVisible()
    await expect(note).toHaveAttribute('data-verdict', 'listed', { timeout: 20_000 })
    await expect(note).toContainText('Your type of business is allowed in Baritan’s “Homes and apartments, some small shops” zone.')
    await expect(next).toBeEnabled({ timeout: 20_000 })
    await shot(page, 'applicant-zone-allowed-pin')
    await next.click()
    await expect(page.getByText(/part 3 of/i).first()).toBeVisible({ timeout: 20_000 })
  })

  /*
   * And on an amendment that moves the business: the same box under the
   * amendment's own map, for the new pin and the line it asks for, holding
   * Next the same way. The seeded owner's business 1 is a sari-sari store,
   * which passes anywhere, so the amendment also changes the line: a pharmacy
   * moved to the middle of Acacia is refused; a warehouse there is allowed.
   */
  test('an amendment that moves the business shows the same box under its map, and is held where it is not allowed', async ({
    page,
  }) => {
    await page.goto('/apply?type=amendment')
    const modal = page.getByRole('dialog')
    await expect(modal).toBeVisible({ timeout: 30_000 })
    await modal.getByLabel(/which business are you amending/i).selectOption({ value: '1' })
    await modal.getByRole('button', { name: /continue/i }).click()
    await expect(modal).toBeHidden({ timeout: 30_000 })

    await page.getByRole('checkbox').first().check()
    await page.getByRole('button', { name: /^next$/i }).click()

    // FO-003's boxes: "Other amendments" for the line, then the address —
    // once the draft has loaded its amendment rows, which redraw the boxes.
    await expect(page.getByText(/changes since last permit/i).first()).toBeVisible({ timeout: 30_000 })
    await page.waitForLoadState('networkidle')
    const tick = async (name: RegExp) => {
      const box = page.getByRole('checkbox', { name })
      await expect(async () => {
        await box.check()
        await expect(box).toBeChecked({ timeout: 2_000 })
      }).toPass({ timeout: 20_000 })
    }
    const pickLine = async (words: string, title: string) => {
      const search = page.getByLabel(/search for the trade you are changing to/i)
      await search.click()
      await search.fill(words)
      await page.getByRole('radio', { name: new RegExp(words, 'i') }).first().click()
      await expect(page.getByText(title).first()).toBeVisible()
    }
    await tick(/^Other amendments/)
    await pickLine('pharmacy', 'Retail sale of pharmaceutical goods (pharmacy)')
    await tick(/^I\. Change of address/)

    const map = page.locator('.leaflet-container')
    const next = page.getByRole('button', { name: /^next$/i })
    const note = page.getByTestId('zoning-note')

    await page.locator('#amend-address_barangay_id').selectOption({ label: 'Acacia' })
    await map.scrollIntoViewIfNeeded()
    await map.click()
    await expect(note).toHaveAttribute('data-verdict', 'refused', { timeout: 20_000 })
    await expect(note).toHaveText(
      "Retail sale of pharmaceutical goods (pharmacy) isn't allowed in the Industry zone where your pin is. To petition this, visit the Business Permits and Licensing Office (BPLO) at Malabon City Hall.",
    )
    await expect(next).toBeDisabled()
    await note.scrollIntoViewIfNeeded()
    await shot(page, 'amendment-zone-not-allowed-page')

    // The same pin for a warehouse, which Industrial-2 lists: green, and on.
    await page.getByRole('button', { name: 'Clear', exact: true }).first().click()
    await pickLine('warehousing', 'Warehousing and storage')
    await expect(note).toHaveAttribute('data-verdict', 'listed', { timeout: 20_000 })
    await expect(note).toContainText('Your type of business is allowed in Acacia’s “Industry” zone.')
    await expect(next).toBeEnabled({ timeout: 20_000 })
    await note.scrollIntoViewIfNeeded()
    await shot(page, 'amendment-zone-allowed-page')
  })

  /*
   * The trade is read against the ordinance's own words, never one shared
   * word. A veterinary clinic is not named anywhere, but sits beside
   * "medical, dental and similar clinics", which CPDO — not the screen —
   * decides it is like. (That one shared word never lists a trade — a gasoline
   * station beside "Water refilling Station" — is ZoningConformanceTest's.)
   */
  test('says a look-alike trade may be on the list, and never shows it as allowed', async ({ page }) => {
    await page.getByRole('checkbox').first().check()
    await page.getByRole('button', { name: /next/i }).click()
    await expect(page.getByText(/part 2 of/i).first()).toBeVisible({ timeout: 20_000 })

    const search = page.getByLabel(/type your trade or describe your business/i)
    const pick = async (words: string) => {
      await search.click()
      await search.fill(words)
      await expect(page.getByText(new RegExp(`trades matching “${words}”`))).toBeVisible()
      await page.getByRole('radiogroup', { name: /line of business/i }).getByRole('radio').first().click()
      // Products / Services opens the map; the note under it follows the pin.
      await page.getByRole('textbox', { name: /products \/ services/i }).first().fill('consultations')
    }
    // A veterinary clinic in Longos: no list names it; "medical, dental and
    // similar clinics" may take it in. The map opens on City Hall, in Longos.
    await pick('veterinary')
    await page.getByLabel(/barangay name/i).selectOption({ label: 'Longos' })
    const map = page.locator('.leaflet-container')
    await map.scrollIntoViewIfNeeded()
    await map.click()
    await expect(page.getByText(/pin placed/i)).toBeVisible()

    const note = page.getByTestId('zoning-note')
    await expect(note).toHaveAttribute('data-verdict', 'possible', { timeout: 20_000 })
    await expect(note).toContainText('May be on the zoning list')
    // The clause it was matched on is no longer quoted (Ken, 6 October 2026).
    await expect(note).not.toContainText(/similar clinic|the rules list/i)
    await expect(note).not.toContainText('Allowed here')
    await note.scrollIntoViewIfNeeded()
    await shot(page, 'applicant-possible-match')
    await shot(page, 'applicant-possible-match-note', note)
  })
})

/**
 * A filing that has reached CPDO: drafted, submitted, read and approved by
 * BPLO, paid, the zoning clearance applied for, its checklist of requirements
 * answered and its sheet handed in. Driven through the API from a
 * page holding the owner's and BPLO's sessions, the way clearances.spec.ts
 * builds its fixtures, and every call asserted — a fixture that fails quietly
 * reports itself as a broken screen.
 */
async function filingAtCpdo(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const owner = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${localStorage.getItem('biztrack.token.public')}`,
    }
    const bplo = { ...owner, Authorization: `Bearer ${localStorage.getItem('biztrack.token.staff')}` }
    const call = async (url: string, headers: Record<string, string>, init: RequestInit = {}) => {
      const res = await fetch(url, { headers, ...init })
      if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${url} answered ${res.status}: ${await res.text()}`)
      return (await res.json()).data
    }

    const barangays = await call('/api/v1/reference/barangays', owner)
    const psic = (await call('/api/v1/reference/psic-codes', owner)) as { id: number; code: string }[]
    const sariSari = psic.find((c) => c.code === '47111')!
    const types = (await call('/api/v1/reference/permit-types', owner)) as { id: number; code: string }[]
    const business = await call('/api/v1/businesses', owner, {
      method: 'POST',
      body: JSON.stringify({
        name: `E2E Zoning Rules ${Date.now()}`,
        registration_type: 'DTI',
        registration_number: 'DTI-E2E-ZR1',
        tin: '123-456-789-000',
        address: {
          line1: '3 Pampano St.',
          street: 'Pampano St.',
          barangay_id: barangays.find((b: { name: string }) => b.name === 'Longos').id,
          latitude: 14.6572,
          longitude: 120.9573,
        },
        emergency_contact_name: 'Ana Dela Cruz',
        emergency_contact_number: '0917 123 4567',
        economic_organization: 'single_establishment',
        capital_investment: 80000,
        lines: [{ psic_code_id: sariSari.id, capitalization: 80000, products_services: 'rice, canned goods' }],
      }),
    })
    const app = await call('/api/v1/applications', owner, {
      method: 'POST',
      body: JSON.stringify({
        business_id: business.id,
        application_type: 'new',
        permit_type_ids: [types.find((t) => t.code === 'BUSINESS')!.id],
        data_privacy_consent: true,
        fee_profile: {
          business_structure: 'sole_proprietorship',
          floor_area_sqm: 15,
          employees: 2,
          employees_in_lgu: 2,
          male_employees: 1,
          female_employees: 1,
          lines: [{ psic_code_id: sariSari.id, category: 'retailer', capitalization: 80000 }],
        },
      }),
    })
    await call(`/api/v1/applications/${app.id}/submit`, owner, { method: 'POST' })

    const queue = await call('/api/v1/assignments?application_status=for_approval&status=pending&per_page=100', bplo)
    const bploRow = (queue as { id: number; application: { id: number } | null }[]).find(
      (r) => r.application?.id === app.id,
    )
    if (!bploRow) throw new Error('the filing is not on BPLO’s queue')
    await call(`/api/v1/assignments/${bploRow.id}/classification`, bplo, {
      method: 'POST',
      body: JSON.stringify({ tier: 'simple' }),
    })
    // BPLO ticks the other permits at this approval since 5 October 2026; all five here.
    await call(`/api/v1/assignments/${bploRow.id}/approve`, bplo, {
      method: 'POST',
      body: JSON.stringify({
        permit_type_ids: types
          .filter((t) => ['SANITARY', 'FSIC', 'ZONING', 'OCCUPANCY', 'CEC'].includes(t.code))
          .map((t) => t.id),
      }),
    })
    await call(`/api/v1/applications/${app.id}/pay`, owner, {
      method: 'POST',
      body: JSON.stringify({ method: 'gcash' }),
    })
    await call(`/api/v1/applications/${app.id}/clearances/ZONING/apply`, owner, { method: 'POST' })

    // CPDD's checklist: a real PDF in every slot that blocks the submit.
    const forms = (await call(`/api/v1/applications/${app.id}/office-forms`, owner)) as {
      permit_type_code: string
      requirements?: { code: string | null; blocking: boolean; satisfied: boolean }[] | null
    }[]
    const zoningForm = forms.find((f) => f.permit_type_code === 'ZONING')
    const pdf = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'
    for (const row of zoningForm?.requirements ?? []) {
      if (!row.blocking || row.satisfied || row.code === null) continue
      const body = new FormData()
      body.append('file', new File([pdf], `${row.code}.pdf`, { type: 'application/pdf' }))
      const res = await fetch(`/api/v1/applications/${app.id}/office-forms/ZONING/requirements/${row.code}`, {
        method: 'POST',
        headers: { Accept: 'application/json', Authorization: owner.Authorization },
        body,
      })
      if (!res.ok) throw new Error(`uploading ${row.code} answered ${res.status}: ${await res.text()}`)
    }
    await call(`/api/v1/applications/${app.id}/office-forms/ZONING`, owner, {
      method: 'PUT',
      body: JSON.stringify({
        form_data: { zoning_home_address: '3 Pampano St., Longos, Malabon City, Metro Manila' },
        submit: true,
      }),
    })

    return app.id as number
  })
}

test.describe('the zoning officer', () => {
  test.use({ storageState: sessionFor('zoning') })

  /*
   * Ken, 5 October 2026: CPDD's sheet carries one line in place of the
   * checklist, the zone the traced map puts the pin in, named as the officer's
   * own map key names it. The filing is pinned at City Hall, in Longos, on
   * the area the sheet draws as R-2 Basic or R-2 Max.
   */
  test('reads the zone at the pin on the review sheet, and no rule checklist', async ({ page, browser }) => {
    // The filing, built from a second browser holding the owner's and BPLO's sessions.
    const builder = await browser.newContext({ storageState: mergedStorageState(['owner.json', 'bplo.json']) })
    const builderPage = await builder.newPage()
    await builderPage.goto('/')
    const appId = await filingAtCpdo(builderPage)
    await builder.close()

    await page.goto('/staff/queue')
    await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 30_000 })
    const assignmentId = await page.evaluate(async (id) => {
      const token = localStorage.getItem('biztrack.token.staff')
      const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
      const res = await fetch(
        '/api/v1/assignments?application_status=awaiting_other_permits&status=pending,in_progress&per_page=100',
        { headers },
      )
      const rows = (await res.json()).data as { id: number; application: { id: number } | null }[]
      return rows.find((r) => r.application?.id === id)?.id ?? null
    }, appId)
    expect(assignmentId, 'the filing reached CPDO’s queue').not.toBeNull()

    await page.goto(`/staff/queue/${assignmentId}`)
    // CPDD's own sheet is still there, with its checklist of requirements.
    await expect(page.getByText(/show the application as filed/i).first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('zoning-rules-officer')).toHaveCount(0)
    await expect(page.getByText('City Ordinance No. 24-2018')).toHaveCount(0)
    const line = page.getByText('Zone at the pin: Homes and apartments, some small shops (R-2 Basic or R-2 Max)', {
      exact: true,
    })
    await expect(line).toBeVisible()
    await line.scrollIntoViewIfNeeded()
    await shot(page, 'officer-review-zone-at-pin', line.locator('xpath=ancestor::section[1]'))
    await shot(page, 'officer-review-sheet')
  })
})
