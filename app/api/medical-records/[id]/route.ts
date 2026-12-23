import { handleMedicalArchive } from '@/src/server/medical-archive'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ id: string }> }

async function handleRecord(request: Request, context: Context): Promise<Response> {
  return handleMedicalArchive(request, (await context.params).id)
}

export { handleRecord as GET, handleRecord as PUT, handleRecord as DELETE }
