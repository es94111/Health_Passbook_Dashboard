import { getAppUser } from '@/src/server/auth'
import { isDataKeyConfigured } from '@/src/server/encryption'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await getAppUser(request)
    return Response.json({ user, medicalArchiveAvailable: Boolean(user) && isDataKeyConfigured() }, {
      headers: { 'cache-control': 'no-store' },
    })
  } catch {
    return Response.json({ error: 'Session service is temporarily unavailable' }, {
      status: 503,
      headers: { 'cache-control': 'no-store' },
    })
  }
}
