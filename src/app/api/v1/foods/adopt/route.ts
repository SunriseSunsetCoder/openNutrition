import { adoptTransientFood, foodDto } from '@/modules/foods/service'
import { withUser } from '@/server/api'
import { z } from 'zod'
import { body, json, limit, route } from '@/server/http'
import { LIMITS } from '@/server/ratelimit'

/** Fork: keep a live-only search result (fatsecret) as your own private food, so it can be logged. */
export const POST = route(async (req) => {
  const { db, user } = await withUser(req)
  limit('external-search', user.id, LIMITS.externalSearch)
  const food = await adoptTransientFood(db, user, await body(req, z.unknown()))
  return json({ food: foodDto(food) })
})
