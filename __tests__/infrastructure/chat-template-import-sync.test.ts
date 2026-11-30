import { batchSaveChatTemplates, type ChatTemplate } from '@/src/infrastructure/firebase/template-sync'

const mockApplyChanges = jest.fn()
jest.mock('@/src/infrastructure/firebase/user-collection-sync', () => ({
  MAX_ATOMIC_WRITES: 500,
  createUserCollectionSync: () => ({ applyChanges: (...args: unknown[]) => mockApplyChanges(...args) }),
}))

test('imports both editions as stable copies independent of the original gallery identity', async () => {
  mockApplyChanges.mockResolvedValue(true)
  const original: ChatTemplate = {
    id: 'same-entry', label: 'Synthetic source', content: 'First edit', audience: 'medical', order: 0,
    sourcePromptKey: 'fixture:gallery', sourcePromptFingerprint: 'synthetic-source', sourcePromptVersion: 2,
  }
  const later: ChatTemplate = { ...original, content: 'Second edit', audience: 'patient' }

  await expect(batchSaveChatTemplates('fixture-owner', [original, later], 'claim')).resolves.toBe(true)
  await expect(batchSaveChatTemplates('fixture-owner', [original, later], 'claim')).resolves.toBe(true)

  expect(mockApplyChanges.mock.calls[1]).toEqual(mockApplyChanges.mock.calls[0])
  expect(mockApplyChanges).toHaveBeenCalledWith('fixture-owner', [
    expect.objectContaining({ id: 'claim-1', content: 'First edit', audience: 'medical', sourcePromptKey: undefined }),
    expect.objectContaining({ id: 'claim-2', content: 'Second edit', audience: 'patient', sourcePromptKey: undefined }),
  ], [], 'claim')
})

test('reuses batch identities when a large legacy template list is retried', async () => {
  mockApplyChanges.mockClear().mockResolvedValue(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  const entries: ChatTemplate[] = Array.from({ length: 501 }, (_, order) => ({
    id: `fixture-${order}`, label: 'Synthetic prompt', content: 'Sample', audience: 'medical', order,
  }))

  await expect(batchSaveChatTemplates('fixture-owner', entries, 'large-claim')).resolves.toBe(false)
  await expect(batchSaveChatTemplates('fixture-owner', entries, 'large-claim')).resolves.toBe(true)

  expect(mockApplyChanges.mock.calls.map(([, copies, , claimId]) => [copies.length, claimId])).toEqual([
    [500, 'large-claim'], [1, 'large-claim-batch-500'],
    [500, 'large-claim'], [1, 'large-claim-batch-500'],
  ])
})
