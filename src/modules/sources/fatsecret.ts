// Fork: FatSecret Platform API as a live search source, for restaurant and branded foods
// (In-N-Out, Chick-fil-A, ...). Basic edition: OAuth 2.0 client credentials, US data, 5,000 calls a
// day, attribution required, no licence to store results. So the adapter is not persistable: search
// results are shown live, and only a food someone logs is kept, as that person's private copy
// (foods/service.ts adoptTransientFood). One search is one call: foods.search (v1) carries the
// calories and macros in its description, so no food.get call per result.
import { config } from '@/server/config'
import type { NutrientMap } from '@/lib/nutrients/registry'
import { fetchJson, ProviderThrottle } from './http'
import { LICENSES } from './licenses'
import type { FoodSourceAdapter, NormalizedFood } from './types'
import { ProviderError } from './types'

const NAME = 'fatsecret'
// 5,000 a day on Basic; a household never comes close, this only stops a runaway loop
const throttle = new ProviderThrottle(NAME, 60, 60_000)

let token: { value: string; until: number } | null = null

async function accessToken(signal?: AbortSignal): Promise<string> {
  const c = config()
  if (!c.FATSECRET_CLIENT_ID || !c.FATSECRET_CLIENT_SECRET) throw new ProviderError(NAME, 'not_configured', 'FATSECRET_CLIENT_ID and FATSECRET_CLIENT_SECRET are not set')
  if (token && token.until > Date.now() + 60_000) return token.value
  const basic = Buffer.from(`${c.FATSECRET_CLIENT_ID}:${c.FATSECRET_CLIENT_SECRET}`).toString('base64')
  const r = await fetchJson(NAME, c.FATSECRET_TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials&scope=basic',
    signal,
    timeoutMs: c.OFF_TIMEOUT_MS,
  })
  const d = r.data as { access_token?: string; expires_in?: number } | null
  if (!d?.access_token) throw new ProviderError(NAME, 'invalid_response', 'fatsecret gave no access token (check the keys and the whitelisted IP)')
  token = { value: d.access_token, until: Date.now() + (Number(d.expires_in) || 3600) * 1000 }
  return token.value
}

/** Clears the cached token (tests). */
export function resetFatsecretToken() { token = null }

/**
 * "Per 1 serving - Calories: 610kcal | Fat: 34.00g | Carbs: 42.00g | Protein: 34.00g"
 * → { basis: { quantity, unit, label }, nutrients } or null. "Per 100g" is a per-100 g basis.
 */
export function parseDescription(desc: string): { basis: { unit: 'g' | 'ml' | 'serving'; label: string }; nutrients: NutrientMap } | null {
  const m = /^Per\s+(.+?)\s+-\s+(.+)$/i.exec(String(desc || '').trim())
  if (!m) return null
  const per = m[1].trim()
  const n: NutrientMap = {}
  const take = (re: RegExp) => { const x = re.exec(m[2]); return x ? Number(x[1]) : undefined }
  const kcal = take(/Calories:\s*([\d.]+)\s*kcal/i)
  if (kcal === undefined || !Number.isFinite(kcal)) return null
  n.energy = kcal
  const fat = take(/Fat:\s*([\d.]+)\s*g/i); if (fat !== undefined) n.fat = fat
  const carbs = take(/Carbs:\s*([\d.]+)\s*g/i); if (carbs !== undefined) n.carbohydrate = carbs
  const protein = take(/Protein:\s*([\d.]+)\s*g/i); if (protein !== undefined) n.protein = protein
  if (/^100\s*g$/i.test(per)) return { basis: { unit: 'g', label: '100 g' }, nutrients: n }
  if (/^100\s*ml$/i.test(per)) return { basis: { unit: 'ml', label: '100 ml' }, nutrients: n }
  return { basis: { unit: 'serving', label: per }, nutrients: n }
}

/** One foods.search item into a NormalizedFood, or null when it carries no calories. */
export function normalizeFatsecretFood(f: any): NormalizedFood | null {
  if (!f?.food_id || !f?.food_name) return null
  const p = parseDescription(f.food_description)
  if (!p) return null
  const serving = p.basis.unit === 'serving'
  return {
    source: 'fatsecret',
    sourceId: String(f.food_id),
    name: String(f.food_name).trim(),
    brand: f.brand_name ? String(f.brand_name).trim() : null,
    category: null,
    barcode: null,
    barcodeAliases: [],
    basisUnit: p.basis.unit,
    nutrients: p.nutrients,
    nutrientFlags: {},
    density: null,
    servings: serving ? [{ id: 's1', label: p.basis.label, quantity: 1, unit: 'serving' }] : [],
    defaultServingId: serving ? 's1' : null,
    packageQuantity: null,
    packageUnit: null,
    ingredientsText: null,
    imageUrl: null,
    imageLicense: null,
    license: LICENSES.fatsecret.id,
    attribution: LICENSES.fatsecret.attribution,
    sourceUrl: f.food_url ? String(f.food_url) : null,
    language: 'en',
    qualityFlags: [],
    sourceUpdatedAt: null,
  }
}

export function fatsecretAdapter(): FoodSourceAdapter {
  const c = config()
  return {
    id: 'fatsecret',
    name: 'fatsecret',
    license: LICENSES.fatsecret,
    persistable: false,
    async search(query, opts = {}) {
      throttle.take()
      const bearer = await accessToken(opts.signal)
      const u = new URL(c.FATSECRET_BASE_URL)
      u.searchParams.set('method', 'foods.search')
      u.searchParams.set('search_expression', query)
      u.searchParams.set('max_results', String(Math.min(opts.pageSize ?? 20, 50)))
      u.searchParams.set('page_number', String(Math.max(0, (opts.page ?? 1) - 1)))
      u.searchParams.set('format', 'json')
      const r = await fetchJson(NAME, u.toString(), { headers: { Authorization: `Bearer ${bearer}` }, signal: opts.signal, timeoutMs: c.OFF_TIMEOUT_MS * 2 })
      const d = r.data as any
      if (d?.error) {
        if (Number(d.error.code) === 13 || Number(d.error.code) === 14) token = null // expired or invalid token: fetch a new one next time
        throw new ProviderError(NAME, Number(d.error.code) === 21 ? 'not_configured' : 'http', `fatsecret: ${d.error.message ?? 'error ' + d.error.code}${Number(d.error.code) === 21 ? ' (whitelist this server’s public IP in the fatsecret developer settings)' : ''}`)
      }
      const raw = d?.foods?.food
      const list = Array.isArray(raw) ? raw : raw ? [raw] : []
      return list.map(normalizeFatsecretFood).filter((x: NormalizedFood | null): x is NormalizedFood => x !== null)
    },
  }
}
