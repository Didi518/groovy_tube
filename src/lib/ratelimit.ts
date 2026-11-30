import { Ratelimit } from '@upstash/ratelimit'

import { redis } from './redis'

export const ratelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '10s'),
})

export const robotsRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(5, '1d'),
  prefix: 'groovytube:robots',
})
