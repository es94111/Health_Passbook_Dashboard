import { act, renderHook, waitFor } from '@testing-library/react'
import { useTemplateSelector } from '@/features/medical-chat/hooks/useTemplateSelector'
import { readDeviceTemplateData } from '@/src/shared/utils/template-device-storage'
import { installDeviceStorageCryptoFixtures } from '../../support/device-storage-crypto'

const mockTemplates = [{ id: 'fixture-first' }, { id: 'fixture-second' }]
const storageKey = 'selected-template-id'

jest.mock('@/src/application/providers/chat-templates.provider', () => ({
  useChatTemplates: () => ({ templates: mockTemplates, isLoading: false }),
}))

installDeviceStorageCryptoFixtures()

beforeEach(() => localStorage.clear())

test('restores a legacy selection and migrates it to encrypted storage', async () => {
  const previous = mockTemplates[1].id
  localStorage.setItem(storageKey, previous)

  const { result } = renderHook(useTemplateSelector)

  await waitFor(() => expect(result.current.selectedTemplate?.id).toBe(previous))
  expect(localStorage.getItem(storageKey)).toMatch(/^encrypted-template:v1:/)
  await expect(readDeviceTemplateData(storageKey)).resolves.toMatchObject({ value: previous })
})

test('restores a newly remembered selection after remount', async () => {
  const chosen = mockTemplates[1].id
  const first = renderHook(useTemplateSelector)
  await waitFor(() => expect(first.result.current.selectedTemplateId).toBe(mockTemplates[0].id))

  act(() => first.result.current.setAsDefault(chosen))
  await waitFor(async () => {
    await expect(readDeviceTemplateData(storageKey)).resolves.toMatchObject({ value: chosen })
  })
  first.unmount()

  const next = renderHook(useTemplateSelector)
  await waitFor(() => expect(next.result.current.selectedTemplateId).toBe(chosen))
})
