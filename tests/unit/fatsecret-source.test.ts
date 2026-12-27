import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeFatsecretFood, parseDescription, resetFatsecretToken } from '@/modules/sources/fatsecret'

describe('fatsecret descriptions (fork)', () => {
  it('reads a per-serving restaurant item', () => {
    expect(parseDescription('Per 1 serving - Calories: 610kcal | Fat: 34.00g | Carbs: 42.00g | Protein: 34.00g')).toEqual({
      basis: { unit: 'serving', label: '1 serving' },
      nutrients: { energy: 610, fat: 34, carbohydrate: 42, protein: 34 },
    })
    expect(parseDescription('Per 1 burger - Calories: 460kcal | Fat: 32.00g | Carbs: 12.00g | Protein: 30.00g')?.basis.label).toBe('1 burger')
  })
  it('reads a per-100 g food as a gram basis, and refuses one without calories', () => {
    expect(parseDescription('Per 100g - Calories: 52kcal | Fat: 0.17g | Carbs: 13.81g | Protein: 0.26g')?.basis).toEqual({ unit: 'g', label: '100 g' })
    expect(parseDescription('Per 1 cup - Fat: 2g')).toBeNull()
    expect(parseDescription('')).toBeNull()
  })
  it('normalises a search item with brand, serving and attribution, never storable', () => {
    const f = normalizeFatsecretFood({ food_id: '123', food_name: 'Double-Double with Onion', brand_name: 'In-N-Out', food_type: 'Brand', food_url: 'https://www.fatsecret.com/x', food_description: 'Per 1 serving - Calories: 610kcal | Fat: 34.00g | Carbs: 42.00g | Protein: 34.00g' })!
    expect(f).toMatchObject({ source: 'fatsecret', sourceId: '123', brand: 'In-N-Out', basisUnit: 'serving', defaultServingId: 's1', attribution: 'Powered by fatsecret' })
    expect(f.servings).toEqual([{ id: 's1', label: '1 serving', quantity: 1, unit: 'serving' }])
    expect(normalizeFatsecretFood({ food_id: '1', food_name: 'x', food_description: 'nonsense' })).toBeNull()
  })
})

describe('fatsecret search (fork)', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); resetFatsecretToken() })
  it('gets a token with the client credentials, then searches once', async () => {
    vi.stubEnv('FATSECRET_CLIENT_ID', 'id'); vi.stubEnv('FATSECRET_CLIENT_SECRET', 'secret'); vi.stubEnv('FATSECRET_ENABLED', 'true')
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push(String(url))
      if (String(url).includes('oauth')) {
        expect((init.headers as Record<string, string>).Authorization).toBe('Basic ' + Buffer.from('id:secret').toString('base64'))
        return new Response(JSON.stringify({ access_token: 'tok', expires_in: 86400 }), { status: 200 })
      }
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
      return new Response(JSON.stringify({ foods: { food: { food_id: '9', food_name: 'Animal Fries', brand_name: 'In-N-Out', food_description: 'Per 1 order - Calories: 750kcal | Fat: 42.00g | Carbs: 54.00g | Protein: 19.00g' } } }), { status: 200 })
    }))
    const { fatsecretAdapter } = await import('@/modules/sources/fatsecret')
    const { resetConfig } = await import('@/server/config')
    resetConfig()
    const items = await fatsecretAdapter().search!('animal fries')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ name: 'Animal Fries', nutrients: { energy: 750 } })
    expect(calls[1]).toContain('method=foods.search')
    expect(calls[1]).toContain('search_expression=animal+fries')
  })
})
