// Chat Template Sync with Firestore
import { Timestamp, type Unsubscribe } from './firestore-client'
import { createUserCollectionSync, MAX_ATOMIC_WRITES } from './user-collection-sync'

export type TemplateAudience = 'medical' | 'patient'

export interface ChatTemplate {
  id: string
  /** Account document identity when it differs from the template selection ID. */
  documentId?: string
  sourcePromptKey?: string
  sourcePromptFingerprint?: string
  sourcePromptVersion?: number
  label: string
  content: string
  /** Optional "/shortcut" trigger keyword for the slash-template menu. */
  shortcut?: string
  order: number
  audience: TemplateAudience
  createdAt?: Date
  updatedAt?: Date
}

interface FirestoreChatTemplate {
  id: string
  sourcePromptKey?: string
  sourcePromptFingerprint?: string
  sourcePromptVersion?: number
  label: string
  content: string
  shortcut?: string | null
  order: number
  audience?: TemplateAudience
  createdAt: Timestamp
  updatedAt: Timestamp
}

const templateSync = createUserCollectionSync<ChatTemplate, FirestoreChatTemplate>({
  collectionName: 'chatTemplates',
  largeTextField: 'content',
  logLabel: 'Template Sync',
  nounSingular: 'template',
  nounPlural: 'templates',
  getId: template => template.documentId ?? template.id,
  fromDoc: (id, data) => ({
    id: typeof data.id === 'string' && data.id ? data.id : id,
    ...(typeof data.id === 'string' && data.id && data.id !== id ? { documentId: id } : {}),
    sourcePromptFingerprint: typeof data.sourcePromptFingerprint === "string" ? data.sourcePromptFingerprint : undefined,
    sourcePromptKey: typeof data.sourcePromptKey === "string" ? data.sourcePromptKey : undefined,
    sourcePromptVersion: Number.isSafeInteger(data.sourcePromptVersion) && (data.sourcePromptVersion as number) >= 1 ? data.sourcePromptVersion : undefined,
    label: data.label,
    content: data.content,
    order: data.order || 0,
    audience: data.audience ?? 'medical',
    shortcut: data.shortcut ?? undefined,
    createdAt: data.createdAt?.toDate(),
    updatedAt: data.updatedAt?.toDate(),
  }),
  toDoc: (template, now) => ({
    id: template.id,
    ...(template.sourcePromptFingerprint ? { sourcePromptFingerprint: template.sourcePromptFingerprint } : {}),
    ...(template.sourcePromptKey ? { sourcePromptKey: template.sourcePromptKey } : {}),
    ...(template.sourcePromptVersion ? { sourcePromptVersion: template.sourcePromptVersion } : {}),
    label: template.label,
    content: template.content,
    order: template.order,
    audience: template.audience ?? 'medical',
    shortcut: template.shortcut ?? null,
    createdAt: template.createdAt ? Timestamp.fromDate(template.createdAt) : now,
    updatedAt: now,
  }),
  // Don't use orderBy in Firestore - sort in memory to avoid index issues
  subscribeOrdering: { mode: 'memory', compare: (a, b) => a.order - b.order },
})

/**
 * Get all chat templates for a user
 */
export async function getUserChatTemplates(userId: string): Promise<ChatTemplate[]> {
  return templateSync.getAll(userId)
}

/**
 * Save or update a chat template
 */
export async function saveChatTemplate(
  userId: string,
  template: ChatTemplate
): Promise<boolean> {
  return templateSync.save(userId, template)
}

/**
 * Delete a chat template
 */
export async function deleteChatTemplate(
  userId: string,
  templateId: string
): Promise<boolean> {
  return templateSync.remove(userId, templateId)
}

/**
 * Subscribe to real-time chat template updates
 */
export function subscribeToChatTemplates(
  userId: string,
  onUpdate: (templates: ChatTemplate[]) => void
): Unsubscribe {
  return templateSync.subscribe(userId, onUpdate)
}

/** Import guest templates as copies with stable IDs across retries. */
export async function batchSaveChatTemplates(
  userId: string,
  templates: ChatTemplate[],
  migrationId: string,
): Promise<boolean> {
  const copies = templates.map((template, index) => ({
    ...template,
    id: `${migrationId}-${index + 1}`,
    documentId: undefined,
    // These are new copies, like the gallery's Save as copy action. A copy
    // must not take over the identity of the account's existing gallery item.
    sourcePromptKey: undefined,
    sourcePromptFingerprint: undefined,
    sourcePromptVersion: undefined,
  }))
  const encoder = new TextEncoder()
  const send = (start: number, end: number) => templateSync.applyChanges(
    userId, copies.slice(start, end), [], start === 0 ? migrationId : `${migrationId}-batch-${start}`,
  )
  let start = 0
  let bytes = 0
  for (const [index, copy] of copies.entries()) {
    const length = encoder.encode(JSON.stringify(copy)).byteLength
    // Leave space below the API's 2 MB limit for paths, timestamps and framing.
    if (index > start && (index - start === MAX_ATOMIC_WRITES || bytes + length > 1_500_000)) {
      if (!await send(start, index)) return false
      start = index
      bytes = 0
    }
    bytes += length
  }
  return copies.length === 0 || send(start, copies.length)
}

export async function applyChatTemplateChanges(
  userId: string,
  upserts: ChatTemplate[],
  deleteIds: string[],
): Promise<boolean> {
  return templateSync.applyChanges(userId, upserts, deleteIds)
}
