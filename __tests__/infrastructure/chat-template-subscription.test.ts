/** @jest-environment node */
import { subscribeToChatTemplates } from '@/src/infrastructure/firebase/template-sync'

const parentPath = 'users/account/chatTemplates'
const bodyPath = 'templateBodies/body'
const text = 'Synthetic template'

function mockDocumentRequests(loadChunk: () => Promise<Response>) {
  return jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
    const request = JSON.parse(String(options?.body))
    if (request.operation === 'query' && request.collectionPath === parentPath) {
      return Response.json({
        documents: [{
          id: 'template',
          path: parentPath + '/template',
          revision: 1,
          data: {
            label: 'Example',
            textBody: { id: 'body', chunks: 1, length: text.length },
          },
        }],
      })
    }

    switch (request.reference.path) {
      case bodyPath:
        return Response.json({
          document: {
            id: 'body',
            path: bodyPath,
            revision: 1,
            data: { ready: true, chunks: 1, length: text.length },
          },
        })
      case bodyPath + '/chunks/0':
        return loadChunk()
      default:
        throw new Error('Unexpected document request')
    }
  })
}

function chunkResponse() {
  return Response.json({
    document: {
      id: '0',
      path: bodyPath + '/chunks/0',
      revision: 1,
      data: { index: 0, text },
    },
  })
}

describe('chat template subscription polling', () => {
  beforeEach(() => jest.useFakeTimers())

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('retries decoding an unchanged parent revision until its template content is delivered', async () => {
    const reportError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const loadChunk = jest.fn<Promise<Response>, []>()
      .mockRejectedValueOnce(new Error('Temporary connection error'))
      .mockImplementation(async () => chunkResponse())
    mockDocumentRequests(loadChunk)
    const onUpdate = jest.fn()
    const unsubscribe = subscribeToChatTemplates('account', onUpdate)

    try {
      await jest.advanceTimersByTimeAsync(0)
      expect(loadChunk).toHaveBeenCalledTimes(1)
      expect(reportError).toHaveBeenCalledTimes(1)
      expect(onUpdate).not.toHaveBeenCalled()

      await jest.advanceTimersByTimeAsync(5000)
      expect(loadChunk).toHaveBeenCalledTimes(2)
      expect(onUpdate).toHaveBeenCalledTimes(1)
      expect(onUpdate).toHaveBeenCalledWith([expect.objectContaining({ id: 'template', content: text })])

      await jest.advanceTimersByTimeAsync(5000)
      expect(loadChunk).toHaveBeenCalledTimes(2)
      expect(onUpdate).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })

  it('does not overlap decoding or deliver content after unsubscribing', async () => {
    let resolveChunk!: (response: Response) => void
    const pendingChunk = new Promise<Response>(resolve => { resolveChunk = resolve })
    const loadChunk = jest.fn(() => pendingChunk)
    const fetch = mockDocumentRequests(loadChunk)
    const onUpdate = jest.fn()
    const unsubscribe = subscribeToChatTemplates('account', onUpdate)

    try {
      await jest.advanceTimersByTimeAsync(10_000)
      expect(loadChunk).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledTimes(3)

      unsubscribe()
      resolveChunk(chunkResponse())
      await jest.advanceTimersByTimeAsync(10_000)
      expect(fetch).toHaveBeenCalledTimes(3)
      expect(onUpdate).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })
})
