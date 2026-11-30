import { installDeviceStorageCryptoFixtures } from '../support/device-storage-crypto'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { encryptTemplateData, waitForGuestTemplateStorageWrites } from '@/src/shared/utils/template-device-storage'

const mockAuth = jest.fn()
const mockApply = jest.fn()
const mockSubscribe = jest.fn()
const mockBatch = jest.fn()
let mockAudience: 'medical' | 'patient' = 'medical'
jest.mock('@/src/application/providers/auth.provider', () => ({ useAuth: () => mockAuth() }))
jest.mock('@/src/application/providers/language.provider', () => ({ useLanguage: () => ({ locale: 'en' }) }))
jest.mock('@/src/application/providers/audience.provider', () => ({ useAudience: () => ({ audience: mockAudience }) }))
jest.mock('@/src/infrastructure/firebase/template-sync', () => ({
  subscribeToChatTemplates: (...args: unknown[]) => mockSubscribe(...args),
  applyChatTemplateChanges: (...args: unknown[]) => mockApply(...args),
  batchSaveChatTemplates: (...args: unknown[]) => mockBatch(...args),
}))
import { ChatTemplatesProvider, getDefaultChatTemplates, useChatTemplates, type ChatTemplate } from '@/src/application/providers/chat-templates.provider'
function wrapper({children}: {children: ReactNode}) { return <ChatTemplatesProvider>{children}</ChatTemplatesProvider> }
const custom: ChatTemplate = { id: 'mine', label: 'Mine', content: 'Custom prompt', shortcut: 'mine', order: 0, audience: 'medical' }
let account: ChatTemplate[]
installDeviceStorageCryptoFixtures()

beforeEach(() => {
  localStorage.clear()
  mockAudience = 'medical'
  jest.clearAllMocks()
  mockBatch.mockReset().mockResolvedValue(true)
  mockAuth.mockReturnValue({ user: { uid: 'account-1' } })
  account = [custom, ...getDefaultChatTemplates('en', 'patient')]
  mockSubscribe.mockImplementation((_uid, callback) => {
    callback(account.slice().sort((left, right) => left.order - right.order))
    return jest.fn()
  })
  mockApply.mockImplementation(async (_uid, upserts: ChatTemplate[], deleteIds: string[]) => {
    const replaced = new Set([...deleteIds, ...upserts.map(template => template.documentId ?? template.id)])
    account = [...account.filter(template => !replaced.has(template.documentId ?? template.id)), ...upserts]
    return true
  })
})

test('explicit apply saves only the current role and can recover complete custom templates', async () => {
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  const otherRole = account.filter(item => item.audience === 'patient')
  await act(async () => { expect(await result.current.applyTemplates(getDefaultChatTemplates('en', 'medical'))).toBe(true) })
  expect(account.filter(item => item.audience === 'patient')).toEqual(otherRole)
  await act(async () => { expect(await result.current.applyTemplates([custom])).toBe(true) })
  expect(result.current.templates).toEqual([custom])
  expect(account.filter(item => item.audience === 'patient')).toEqual(otherRole)
})

test('failed account writes report failure and preserve active content', async () => {
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  mockApply.mockResolvedValueOnce(false)
  await act(async () => { expect(await result.current.applyTemplates(getDefaultChatTemplates('en', 'medical'))).toBe(false) })
  expect(result.current.templates).toEqual([custom])
})

test('keeps account edits across subscription refreshes after a failed save and lets the owner retry', async () => {
  let publish: ((items: ChatTemplate[]) => void) | undefined
  mockSubscribe.mockImplementation((_uid, callback) => {
    publish = callback
    callback(account)
    return jest.fn()
  })
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  const edited = { ...custom, content: 'Unsaved local edit' }
  act(() => result.current.updateTemplate(custom.id, { content: edited.content }))
  act(() => publish?.([custom]))
  expect(result.current.templates).toEqual([edited])

  mockApply.mockResolvedValueOnce(false)
  await act(async () => { await result.current.saveTemplates() })
  expect(result.current.saveFailed).toBe(true)
  act(() => publish?.([custom]))
  expect(result.current.templates).toEqual([edited])

  await act(async () => { await result.current.saveTemplates() })
  expect(result.current.saveFailed).toBe(false)
  expect(mockApply).toHaveBeenLastCalledWith('account-1', [edited], [])
  expect(result.current.templates).toEqual([edited])
})

test('guest apply persists complete templates including shortcuts across reloads', async () => {
  mockAuth.mockReturnValue({ user: null })
  const first = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(first.result.current.isLoading).toBe(false))
  await act(async () => { expect(await first.result.current.applyTemplates([custom])).toBe(true) })
  const stored = localStorage.getItem('medical-chat-templates')
  expect(stored).toMatch(/^encrypted-template:v1:/)
  expect(stored).not.toContain(custom.content)
  first.unmount()
  const next = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(next.result.current.templates).toEqual([custom]))
})

test('collapses only unambiguous persisted duplicates and keeps intentional manual copies', async () => {
  const gallery = {
    ...custom,
    id: 'gallery-original',
    sourcePromptKey: 'shared:soap',
    label: 'SOAP from gallery',
  }
  account = [
    gallery,
    { ...gallery, id: 'gallery-race-copy', order: 1 },
    { ...custom, id: 'manual-copy-1', order: 2 },
    { ...custom, id: 'manual-copy-2', order: 3 },
    { ...custom, id: 'manual-copy-2', label: 'stale duplicate id', order: 4 },
    ...getDefaultChatTemplates('en', 'patient'),
  ]

  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))

  expect(result.current.templates.map(template => template.id)).toEqual([
    'gallery-original',
    'manual-copy-1',
    'manual-copy-2',
  ])
})

test('collapses a duplicated browser template list without merging audiences', async () => {
  mockAuth.mockReturnValue({ user: null })
  const firstFixture: ChatTemplate = { id: 'demo-template', label: 'Sample A', content: 'Sample text A', order: 0, audience: 'medical' }
  const secondFixture: ChatTemplate = { id: 'demo-template', label: 'Sample B', content: 'Sample text B', order: 0, audience: 'patient' }
  localStorage.setItem(
    'medical-chat-templates',
    JSON.stringify([firstFixture, secondFixture, firstFixture, secondFixture]),
  )

  const { result, rerender } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(result.current.templates).toEqual([firstFixture])
  mockAudience = 'patient'
  rerender()
  expect(result.current.templates).toEqual([secondFixture])
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(complete => { resolve = complete })
  return { promise, resolve }
}

test('does not expose or save a prior owner snapshot while the next account is loading', async () => {
  const callbacks = new Map<string, (templates: ChatTemplate[]) => void>()
  mockSubscribe.mockImplementation((uid, callback) => { callbacks.set(uid, callback); return jest.fn() })
  const { result, rerender } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(callbacks.has('account-1')).toBe(true))
  act(() => callbacks.get('account-1')?.([custom]))
  const previous = result.current

  mockAuth.mockReturnValue({ user: { uid: 'account-2' } })
  rerender()
  expect(result.current.isLoading).toBe(true)
  expect(result.current.templates).not.toContainEqual(custom)
  await act(async () => {
    await result.current.saveTemplates()
    await previous.saveTemplates()
    expect(result.current.addTemplate()).toBeNull()
    expect(await previous.applyTemplates([custom])).toBe(false)
    callbacks.get('account-1')?.([custom])
  })
  expect(mockApply).not.toHaveBeenCalled()
  expect(result.current.templates).not.toContainEqual(custom)

  await waitFor(() => expect(callbacks.has('account-2')).toBe(true))
  const next = { ...custom, id: 'second', content: 'Second account prompt' }
  act(() => callbacks.get('account-2')?.([next]))
  expect(result.current.templates).toEqual([next])
  const edited = { ...next, label: 'Second account saved edit' }
  act(() => result.current.updateTemplate(next.id, { label: edited.label }))
  await act(async () => result.current.saveTemplates())
  expect(mockApply).toHaveBeenCalledWith('account-2', [edited], [])
})

test('flushes the newest guest edit before sign-in and imports that snapshot only once', async () => {
  mockAuth.mockReturnValue({ user: null })
  const { result, rerender } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  await act(async () => { expect(await result.current.applyTemplates([custom])).toBe(true) })

  const encryption = deferred<void>()
  const migrate = deferred<boolean>()
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
  const blocked = jest.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
    await encryption.promise
    return encrypt(...args)
  })
  mockBatch.mockReturnValueOnce(migrate.promise)
  try {
    act(() => result.current.updateTemplate(custom.id, { content: 'Latest guest edit' }))
    await waitFor(() => expect(blocked).toHaveBeenCalled())
    let canNavigate = false
    const beforeNavigation = waitForGuestTemplateStorageWrites().then(() => { canNavigate = true })
    await Promise.resolve()
    expect(canNavigate).toBe(false)
    mockAuth.mockReturnValue({ user: { uid: 'account-1' } })
    rerender()
    expect(mockBatch).not.toHaveBeenCalled()
    await act(async () => { encryption.resolve(); await beforeNavigation })
    expect(canNavigate).toBe(true)
    await waitFor(() => expect(mockBatch).toHaveBeenCalledWith('account-1', [
      expect.objectContaining({ id: custom.id, content: 'Latest guest edit' }),
    ], expect.any(String)))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.isImporting).toBe(true)
    await act(async () => {
      expect(result.current.addTemplate()).toBeNull()
      result.current.updateTemplate(custom.id, { content: 'Edit during import' })
      expect(await result.current.applyTemplates([])).toBe(false)
      await result.current.saveTemplates()
    })
    expect(result.current.templates).toEqual([custom])
    expect(mockApply).not.toHaveBeenCalled()

    mockAuth.mockReturnValue({ user: { uid: 'account-2' } })
    rerender()
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(mockBatch).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('medical-chat-templates')).not.toBeNull()
    expect(result.current.isImporting).toBe(false)
    act(() => result.current.updateTemplate(custom.id, { content: 'B can edit' }))
    expect(result.current.templates[0]?.content).toBe('B can edit')

    mockAuth.mockReturnValue({ user: { uid: 'account-1' } })
    rerender()
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(mockBatch).toHaveBeenCalledTimes(1)

    await act(async () => { migrate.resolve(true) })
    await waitFor(() => expect(localStorage.getItem('medical-chat-templates')).toBeNull())
  } finally {
    encryption.resolve()
    migrate.resolve(true)
    blocked.mockRestore()
  }
})

test('keeps A’s unresolved claim out of a new guest draft and B’s migration', async () => {
  mockAuth.mockReturnValue({ user: null })
  const { result, rerender } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  await act(async () => { expect(await result.current.applyTemplates([custom])).toBe(true) })

  mockBatch.mockResolvedValueOnce(false)
  mockAuth.mockReturnValue({ user: { uid: 'account-1' } })
  rerender()
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  const id = mockBatch.mock.calls[0][2]
  const claim = localStorage.getItem('medical-chat-templates')
  expect(claim).toMatch(/^encrypted-template:v1:/)
  expect(claim).not.toContain(custom.content)

  mockAuth.mockReturnValue({ user: null })
  rerender()
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(result.current.templates).not.toContainEqual(custom)
  const nextDraft = { ...custom, id: 'new-draft', content: 'New independent guest draft' }
  await act(async () => { expect(await result.current.applyTemplates([nextDraft])).toBe(true) })

  mockAuth.mockReturnValue({ user: { uid: 'account-2' } })
  rerender()
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(mockBatch).toHaveBeenCalledTimes(2)
  expect(mockBatch).toHaveBeenLastCalledWith('account-2', [expect.objectContaining(nextDraft)], expect.any(String))

  mockAuth.mockReturnValue({ user: { uid: 'account-1' } })
  rerender()
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(mockBatch).toHaveBeenCalledTimes(3)
  expect(mockBatch).toHaveBeenLastCalledWith('account-1', [expect.objectContaining(custom)], id)
  await waitFor(() => expect(localStorage.getItem('medical-chat-templates')).toBeNull())
})

test('restores provenance-only edits to bundled templates after a guest reload', async () => {
  mockAuth.mockReturnValue({ user: null })
  const first = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(first.result.current.isLoading).toBe(false))
  const original = first.result.current.templates[0]
  const provenance = {
    sourcePromptKey: 'fixture:template',
    sourcePromptFingerprint: 'synthetic-fingerprint',
    sourcePromptVersion: 3,
  }
  act(() => first.result.current.updateTemplate(original.id, provenance))
  first.unmount()

  const next = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(next.result.current.isLoading).toBe(false))
  expect(next.result.current.templates[0]).toEqual({ ...original, ...provenance })
})

test('submits pending imports for one account in the order their drafts were saved', async () => {
  const oldImport = deferred<boolean>()
  const first = { ...custom, content: 'Earlier guest change' }
  const last = { ...custom, content: 'Later guest change' }
  const storageKey = 'medical-chat-templates'
  localStorage.setItem(storageKey, await encryptTemplateData(storageKey, {
    version: 2,
    draft: [],
    claims: [
      { id: 'earlier-fixture', owner: 'account-1', items: [first] },
      { id: 'later-fixture', owner: 'account-1', items: [last] },
    ],
  }))
  mockBatch.mockReturnValueOnce(oldImport.promise)

  try {
    const { result } = renderHook(useChatTemplates, { wrapper })
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(mockBatch).toHaveBeenCalledTimes(1)
    expect(mockBatch).toHaveBeenCalledWith('account-1', [expect.objectContaining(first)], 'earlier-fixture')

    await act(async () => { oldImport.resolve(true) })

    await waitFor(() => expect(mockBatch).toHaveBeenLastCalledWith(
      'account-1', [expect.objectContaining(last)], 'later-fixture',
    ))
    await waitFor(() => expect(localStorage.getItem(storageKey)).toBeNull())
  } finally {
    oldImport.resolve(true)
  }
})

test('saves only edited and removed baseline templates without deleting unseen remote additions', async () => {
  const untouched = { ...custom, id: 'untouched', content: 'Cloud value before editing', order: 2 }
  const removed = { ...custom, id: 'removed', order: 3 }
  account = [custom, untouched, removed]
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  const edited = { ...custom, content: 'Local edit' }
  act(() => {
    result.current.updateTemplate(custom.id, { content: edited.content })
    result.current.removeTemplate(removed.id)
  })

  const unseen = { ...custom, id: 'late-import', content: 'Recently imported in another session', order: 4 }
  const remoteUpdate = { ...untouched, content: 'Other-device edit' }
  account = [custom, remoteUpdate, removed, unseen]
  await act(async () => result.current.saveTemplates())

  expect(mockApply).toHaveBeenLastCalledWith('account-1', [edited], [removed.id])
  expect(account).toEqual(expect.arrayContaining([edited, remoteUpdate, unseen]))
  expect(account).not.toContainEqual(removed)
})

test('materializes remaining built-in templates when removing a virtual default', async () => {
  const otherAudience = { ...custom, id: 'safety', audience: 'patient' as const }
  account = [otherAudience]
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  const original = result.current.templates
  act(() => result.current.removeTemplate(original[0].id))
  await act(async () => result.current.saveTemplates())

  expect(mockApply).toHaveBeenCalledWith('account-1', expect.any(Array), [])
  const persisted = account.filter(template => template.audience === 'medical')
  expect(persisted.map(template => template.content)).toEqual(original.slice(1).map(template => template.content))
  expect(persisted.map(template => template.id)).toEqual(original.slice(1).map(template => template.id))
  expect(persisted.find(template => template.id === otherAudience.id)?.documentId).toBe('chat:medical:safety')
  expect(account).toContainEqual(otherAudience)
})

test('explicit restore changes its audience only and preserves a different audience’s unsaved edit', async () => {
  const other = { ...custom, id: 'other', audience: 'patient' as const }
  account = [custom, other]
  const { result, rerender } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  mockAudience = 'patient'
  rerender()
  const edited = { ...other, content: 'Unsaved in patient audience' }
  act(() => result.current.updateTemplate(other.id, { content: edited.content }))

  const unseen = { ...custom, id: 'not-yet-seen', order: 1 }
  account.push(unseen)
  mockAudience = 'medical'
  rerender()
  const replacement = { ...custom, content: 'Recovered in medical audience' }
  await act(async () => { expect(await result.current.applyTemplates([replacement])).toBe(true) })
  expect(mockApply).toHaveBeenLastCalledWith('account-1', [replacement], [])
  expect(account).toEqual(expect.arrayContaining([replacement, other, unseen]))

  mockAudience = 'patient'
  rerender()
  expect(result.current.templates).toEqual([edited])
  await act(async () => result.current.saveTemplates())
  expect(mockApply).toHaveBeenLastCalledWith('account-1', [edited], [])
})

test('materializes one stable physical document per built-in and preserves its logical selection ID', async () => {
  account = []
  const initial = renderHook(useChatTemplates, { wrapper })
  const parallel = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(initial.result.current.isLoading || parallel.result.current.isLoading).toBe(false))
  const chosen = initial.result.current.templates[1]
  act(() => initial.result.current.updateTemplate(chosen.id, { content: 'First session edit' }))
  act(() => parallel.result.current.updateTemplate(chosen.id, { content: 'Parallel session edit' }))
  await act(async () => {
    await initial.result.current.saveTemplates()
    await parallel.result.current.saveTemplates()
  })
  const first = mockApply.mock.calls[0][1] as ChatTemplate[]
  const second = mockApply.mock.calls[1][1] as ChatTemplate[]
  expect(second.map(template => template.documentId)).toEqual(first.map(template => template.documentId))
  expect(account).toHaveLength(first.length)
  expect(parallel.result.current.templates.find(template => template.id === chosen.id)).toMatchObject({
    id: chosen.id,
    documentId: `chat:medical:${chosen.id}`,
    content: 'Parallel session edit',
  })
})

test('repeated default restore is a no-op and an earlier custom backup is still recoverable', async () => {
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  const backup = result.current.templates
  const defaults = getDefaultChatTemplates('en', 'medical')
  await act(async () => { expect(await result.current.applyTemplates(defaults)).toBe(true) })
  expect(result.current.templates.map(template => template.id)).toEqual(defaults.map(template => template.id))
  const afterFirst = mockApply.mock.calls.length
  await act(async () => { expect(await result.current.applyTemplates(defaults)).toBe(true) })
  expect(mockApply).toHaveBeenCalledTimes(afterFirst)
  await act(async () => { expect(await result.current.applyTemplates(backup)).toBe(true) })
  expect(result.current.templates).toEqual([custom])
})

test('deletes all accepted physical IDs for a removed gallery group and preserves an unseen copy', async () => {
  const gallery = {
    ...custom,
    id: 'gallery',
    documentId: 'canonical-document',
    sourcePromptKey: 'fixture:gallery',
    order: 1,
  }
  const duplicate = { ...gallery, id: 'legacy-copy', documentId: 'duplicate-document', order: 2 }
  const sameLogicalId = { ...gallery, documentId: 'same-logical-document', order: 3 }
  account = [custom, gallery, duplicate, sameLogicalId]
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(result.current.templates).toEqual([custom, gallery])
  act(() => result.current.removeTemplate(gallery.id))
  const unseen = { ...gallery, id: 'unseen-copy', documentId: 'unseen-document' }
  account.push(unseen)
  await act(async () => result.current.saveTemplates())
  expect(mockApply).toHaveBeenLastCalledWith('account-1', [], [
    gallery.documentId, duplicate.documentId, sameLogicalId.documentId,
  ])
  expect(account).toEqual([custom, unseen])
})

test('a reordered gallery template stays canonical after the account reloads', async () => {
  const canonical = {
    ...custom, id: 'gallery-canonical', content: 'Current edit', sourcePromptKey: 'fixture:gallery', order: 0,
  }
  const duplicate = {
    ...canonical, id: 'gallery-shadow', content: 'Old draft', order: 1,
  }
  const first = { ...custom, id: 'independent-first', order: 1 }
  const second = { ...custom, id: 'independent-second', order: 2 }
  const later = { ...duplicate, id: 'later-shadow', order: 3 }
  account = [canonical, duplicate, first, second, later]

  const initial = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(initial.result.current.isLoading).toBe(false))
  expect(initial.result.current.templates.map(template => template.id)).toEqual([
    'gallery-canonical', 'independent-first', 'independent-second',
  ])

  act(() => initial.result.current.moveTemplate(0, 2))
  await act(async () => initial.result.current.saveTemplates())

  expect(mockApply).toHaveBeenCalledWith('account-1', expect.arrayContaining([
    expect.objectContaining({ ...canonical, order: 2 }),
  ]), ['gallery-shadow'])
  expect(account).toContainEqual(later)
  initial.unmount()

  const reloaded = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(reloaded.result.current.isLoading).toBe(false))
  expect(reloaded.result.current.templates.at(-1)).toMatchObject({ ...canonical, order: 2 })
})

test('saves a content-only edit without deleting any of 501 known gallery shadows', async () => {
  const canonical = { ...custom, id: 'primary', sourcePromptKey: 'fixture:many-shadows' }
  const shadows = Array.from({ length: 501 }, (_, index) => ({
    ...canonical, id: `shadow-${index}`, order: 1,
  }))
  account = [canonical, ...shadows]
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  const edited = { ...canonical, content: 'Content update only' }
  act(() => result.current.updateTemplate(edited.id, { content: edited.content }))
  await act(async () => result.current.saveTemplates())

  expect(mockApply).toHaveBeenCalledTimes(1)
  expect(mockApply).toHaveBeenCalledWith('account-1', [edited], [])
  expect(account).toHaveLength(shadows.length + 1)
})

test('precleans only excess hidden shadows and keeps an over-cap reorder atomic and retryable', async () => {
  const canonical = { ...custom, id: 'primary', sourcePromptKey: 'fixture:many-shadows' }
  const independent = { ...custom, id: 'independent', order: 1 }
  const shadows = Array.from({ length: 1002 }, (_, index) => ({
    ...canonical, id: `shadow-${index}`, order: 1,
  }))
  account = [canonical, independent, ...shadows]
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  act(() => result.current.moveTemplate(0, 1))

  const apply = mockApply.getMockImplementation()!
  mockApply.mockImplementation(async (...args: Parameters<typeof apply>) => {
    if (mockApply.mock.calls.length === 3) return false
    return apply(...args)
  })
  await act(async () => result.current.saveTemplates())
  expect(result.current.saveFailed).toBe(true)
  expect(mockApply).toHaveBeenCalledTimes(3)
  const [first, second, visible] = mockApply.mock.calls
  expect(first[1]).toEqual([])
  expect(first[2]).toHaveLength(500)
  expect(second[1]).toEqual([])
  expect(second[2]).toHaveLength(4)
  expect(visible[1]).toHaveLength(2)
  expect(visible[2]).toHaveLength(498)
  expect(account.find(template => template.id === canonical.id)?.order).toBe(0)
  expect(account.find(template => template.id === independent.id)?.order).toBe(1)

  await act(async () => result.current.saveTemplates())
  expect(result.current.saveFailed).toBe(false)
  expect(mockApply).toHaveBeenCalledTimes(4)
  expect(mockApply.mock.calls[3]).toEqual(visible)
  expect(account).toHaveLength(2)
  expect(account).toEqual(expect.arrayContaining([
    { ...independent, order: 0 },
    { ...canonical, order: 1 },
  ]))
})

test('keeps the canonical ID across consecutive saves before an account refresh', async () => {
  const canonical = { ...custom, id: 'current', sourcePromptKey: 'fixture:sequence', order: 0 }
  const independent = { ...custom, id: 'independent', order: 1 }
  const shadow = { ...canonical, id: 'old-shadow', content: 'Old version', order: 3 }
  account = [canonical, independent, shadow]
  let initial = true
  mockSubscribe.mockImplementation((_uid, callback) => {
    if (initial) { initial = false; callback(account) }
    return jest.fn()
  })

  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  act(() => result.current.updateTemplate(canonical.id, { content: 'Saved current content' }))
  await act(async () => result.current.saveTemplates())
  act(() => result.current.moveTemplate(0, 1))
  await act(async () => result.current.saveTemplates())

  expect(mockApply).toHaveBeenLastCalledWith('account-1', expect.arrayContaining([
    expect.objectContaining({ id: canonical.id, content: 'Saved current content', order: 1 }),
  ]), [])
  expect(account.find(template => template.id === canonical.id)).toMatchObject({ order: 1 })
  expect(account.find(template => template.id === shadow.id)).toEqual(shadow)
})

test('cleans excess hidden records before atomically removing the visible group', async () => {
  const canonical = { ...custom, id: 'primary', sourcePromptKey: 'fixture:remove-large-group' }
  const other = { ...custom, id: 'retain-this', order: 1 }
  const shadows = Array.from({ length: 501 }, (_, index) => ({
    ...canonical, id: `deleted-shadow-${index}`, order: 2,
  }))
  account = [canonical, other, ...shadows]
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))

  act(() => result.current.removeTemplate(canonical.id))
  await act(async () => result.current.saveTemplates())

  expect(mockApply).toHaveBeenCalledTimes(2)
  expect(mockApply.mock.calls[0][2]).toHaveLength(2)
  expect(mockApply.mock.calls[0][2]).not.toContain(canonical.id)
  expect(mockApply.mock.calls[1][2]).toHaveLength(500)
  expect(mockApply.mock.calls[1][2]).toContain(canonical.id)
  expect(account).toEqual([other])
})

test('removing a gallery source clears a known duplicate that reused another template ID', async () => {
  const removed = { ...custom, id: 'shown-for-x', documentId: 'doc-x', sourcePromptKey: 'fixture:x', order: 0 }
  const shadow = { ...custom, id: 'shown-for-y', documentId: 'shadow-x', sourcePromptKey: 'fixture:x', order: 1 }
  const retained = { ...custom, id: 'shown-for-y', documentId: 'doc-y', sourcePromptKey: 'fixture:y', order: 2 }
  account = [removed, shadow, retained]
  const { result } = renderHook(useChatTemplates, { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(result.current.templates).toEqual([removed, retained])

  act(() => result.current.removeTemplate(removed.id))
  await act(async () => result.current.saveTemplates())

  expect(mockApply).toHaveBeenLastCalledWith('account-1', [], ['doc-x', 'shadow-x'])
  expect(account).toEqual([retained])
  expect(result.current.templates).toEqual([retained])
})
