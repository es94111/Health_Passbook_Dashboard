import { handleMedicalArchive } from '@/src/server/medical-archive'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request: Request): Promise<Response> {
  return handleMedicalArchive(request)
}
