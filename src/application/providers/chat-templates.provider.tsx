"use client"

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, useRef, type ReactNode } from "react"
import { useLanguage } from "./language.provider"
import { useAudience, type Audience } from "./audience.provider"
import { useAuth } from "@/src/application/providers/auth.provider"
import {
  subscribeToChatTemplates,
  batchSaveChatTemplates,
  applyChatTemplateChanges,
} from "@/src/infrastructure/firebase/template-sync"
import { MAX_ATOMIC_WRITES } from "@/src/infrastructure/firebase/user-collection-sync"

import { findGalleryTemplate } from "@/src/shared/utils/gallery-template.utils"
import { encryptTemplateData, GUEST_TEMPLATES_STORAGE_KEY as STORAGE_KEY, readDeviceTemplateData, withGuestTemplateStorage } from "@/src/shared/utils/template-device-storage"

type ChatTemplate = {
  sourcePromptKey?: string
  sourcePromptFingerprint?: string
  sourcePromptVersion?: number
  id: string
  documentId?: string
  label: string
  content: string
  /** Optional "/shortcut" trigger keyword for the slash-template menu. */
  shortcut?: string
  order: number
  audience: Audience
}

type ChatTemplatesContextValue = {
  templates: ChatTemplate[]
  addTemplate: (initial?: Pick<ChatTemplate, "label" | "content" | "sourcePromptKey" | "sourcePromptFingerprint" | "sourcePromptVersion">) => string | null
  updateTemplate: (id: string, patch: Partial<Omit<ChatTemplate, "id" | "audience" | "documentId">>) => void
  removeTemplate: (id: string) => void
  moveTemplate: (fromIndex: number, toIndex: number) => void
  applyTemplates: (templates: ChatTemplate[]) => Promise<boolean>
  saveTemplates: () => Promise<void>
  maxTemplates: number
  isSaving: boolean
  isImporting: boolean
  saveFailed: boolean
  isLoading: boolean
}

// Default chat templates. Each carries a "/shortcut" for the slash menu.
// Drafted with the quality principles popular clinical prompt libraries
// converge on (problem-based, concise, flag-missing-don't-invent, and
// patient-facing notes always include warning signs / when to seek care).
const DEFAULT_TEMPLATES_EN_MEDICAL: Omit<ChatTemplate, "audience">[] = [
  {
    id: "summary",
    label: "Clinical summary",
    shortcut: "summary",
    content:
      "Provide a concise, high-yield summary from the patient's data: current status, key diagnoses and problem list, ongoing treatments, and pending follow-ups. Clearly flag urgent issues needing immediate action and the recommended next steps. Mark any missing data as [to confirm]; do not invent.",
    order: 0,
  },
  {
    id: "soap",
    label: "SOAP note",
    shortcut: "soap",
    content:
      "Produce a problem-based SOAP note from the patient's data. S: chief complaint, HPI, relevant history. O: vitals, exam, key labs and imaging. A: per-problem assessment and differential with brief clinical reasoning. P: per-problem workup, medications, monitoring, education, and follow-up. Keep it concise; mark missing inputs as [to confirm] and do not invent data.",
    order: 1,
  },
  {
    id: "admission",
    label: "Admission note (H&P)",
    shortcut: "admission",
    content:
      "Produce an admission H&P from the patient's data: chief complaint, HPI, past medical/surgical history, medications and allergies, family/social history, review of systems, physical exam, admitting diagnoses with a problem list, and an initial management plan. Mark missing items as [to confirm]; do not assume.",
    order: 2,
  },
  {
    id: "progress",
    label: "Progress note",
    shortcut: "progress",
    content:
      "Produce today's inpatient progress note: changes over the past 24 hours, current vitals and key lab trends, and an updated problem-based assessment and plan (with monitoring and anticipated discharge criteria). Use only the provided data; mark gaps as [to confirm].",
    order: 3,
  },
  {
    id: "discharge",
    label: "Discharge summary",
    shortcut: "discharge",
    content:
      "Produce a structured discharge summary from the patient's data: hospital course, discharge diagnoses, key test and procedure results, discharge medications (marking new / changed / stopped), follow-up arrangements, and return precautions (when to seek care immediately). Mark gaps as [to confirm].",
    order: 4,
  },
  {
    id: "consult",
    label: "Consult reply",
    shortcut: "consult",
    content:
      "As the consulting clinician, produce a consult note from the patient's data: reason for consult, pertinent history and findings, assessment, and specific recommendations (diagnosis, further workup, management, medications), with follow-up suggestions where appropriate.",
    order: 5,
  },
  {
    id: "ddx",
    label: "Differential diagnosis",
    shortcut: "ddx",
    content:
      "From the patient's current symptoms and findings, produce a likelihood-ordered differential diagnosis. Flag the \"do-not-miss\" dangerous diagnoses, and give one or two sentences per item on how to rule it in or out.",
    order: 6,
  },
  {
    id: "safety",
    label: "Safety check",
    shortcut: "safety",
    content:
      "Run a safety check over the patient's data and surface potential clinical safety issues: drug–drug interactions, drug–allergy conflicts, contraindications, duplicate therapy, critical lab values, doses needing renal/hepatic adjustment, high-risk medication monitoring (e.g. anticoagulants), and important follow-ups that appear missing or overdue. Order by severity with a brief recommendation each. Use only the provided data and state uncertainty explicitly.",
    order: 7,
  },
  {
    id: "edu",
    label: "Patient education handout",
    shortcut: "edu",
    content:
      "Produce a patient-facing education handout for this patient in plain, encouraging language: for their main diagnoses and medications, cover key points about the condition, medication precautions, lifestyle and diet advice, warning signs and when to seek care immediately, and follow-up reminders. Briefly explain medical terms in parentheses.",
    order: 8,
  },
]

const DEFAULT_TEMPLATES_EN_PATIENT: Omit<ChatTemplate, "audience">[] = [
  {
    id: "my-summary",
    label: "My health summary",
    shortcut: "summary",
    content:
      "Using my imported records, write a concise, plain-language summary of my recent health status, ongoing conditions, current medications, and any lab values out of normal range. Briefly explain medical terms in parentheses. End by encouraging me to discuss anything unclear with my doctor.",
    order: 0,
  },
  {
    id: "lab-explain",
    label: "What does my lab report mean?",
    shortcut: "lab",
    content:
      "Pick my most recent lab report. For each test, explain in everyday language what it measures, whether mine is in the normal range, and what a high or low value could indicate. Do not diagnose; recommend I confirm with my doctor.",
    order: 1,
  },
  {
    id: "meds",
    label: "Explain my medications",
    shortcut: "meds",
    content:
      "Using my medication list, explain each medicine in plain language: what it's for, how to take it, and common precautions and side effects. Remind me not to stop any medication on my own and to ask my doctor or pharmacist if unsure.",
    order: 2,
  },
  {
    id: "safety",
    label: "Warning signs & when to seek care",
    shortcut: "safety",
    content:
      "Based on my conditions and medications, tell me the warning signs I should watch for and the situations in which I should seek care or go to the emergency room immediately. Use plain, bulleted language, and remind me this is not a diagnosis — see a doctor if concerned.",
    order: 3,
  },
  {
    id: "questions-for-doctor",
    label: "Questions to ask at my next visit",
    shortcut: "questions",
    content:
      "Based on my records, suggest a short list of questions to ask my doctor at the next visit, covering my medications, symptoms I may have mentioned, abnormal lab values, and any preventive care that seems overdue.",
    order: 4,
  },
  {
    id: "edu",
    label: "My self-care advice",
    shortcut: "edu",
    content:
      "Based on my records, give me personalized self-care advice for my chronic conditions and abnormal results, covering lifestyle, diet, exercise, and medication adherence, plus warning signs to watch for. Remind me that important decisions should still be discussed with my doctor.",
    order: 5,
  },
]

const DEFAULT_TEMPLATES_ZH_MEDICAL: Omit<ChatTemplate, "audience">[] = [
  {
    id: "summary",
    label: "病情摘要",
    shortcut: "summary",
    content:
      "依病人資料提供精簡、高效的病情摘要：目前狀況、主要診斷與問題清單、進行中的治療、待追蹤事項；明確標出需要立即處理的緊急問題與建議的下一步。資料不足處以〔待補〕標註，勿臆測。",
    order: 0,
  },
  {
    id: "soap",
    label: "SOAP 病歷",
    shortcut: "soap",
    content:
      "依病人資料產生 problem-based SOAP 病歷。S：主訴、現病史、相關病史；O：生命徵象、理學檢查、重要檢驗與影像結果；A：依各問題列出評估與鑑別診斷及簡要臨床推理；P：每個問題的檢查、用藥、監測、衛教與追蹤。精簡不灌水，缺項以〔待補〕標註，不要捏造未提供的資訊。",
    order: 1,
  },
  {
    id: "admission",
    label: "入院病摘（H&P）",
    shortcut: "admission",
    content:
      "依病人資料產生入院病摘（H&P）：主訴、現病史、過去病史與手術史、用藥與過敏、家族與社會史、系統回顧、理學檢查、入院診斷與問題清單，以及初步處置計畫。缺項以〔待補〕標註，勿臆測。",
    order: 2,
  },
  {
    id: "progress",
    label: "病程紀錄",
    shortcut: "progress",
    content:
      "產生今日住院病程紀錄：過去 24 小時的病情變化、目前生命徵象與重要檢驗趨勢，接續並更新 problem-based 評估與計畫（含監測與預期出院條件）。僅依提供的資料，缺項以〔待補〕標註。",
    order: 3,
  },
  {
    id: "discharge",
    label: "出院病摘",
    shortcut: "discharge",
    content:
      "依病人資料產生結構化出院病摘：住院經過摘要、出院診斷、重要檢查與處置結果、出院用藥（標明新增／變更／停用）、追蹤安排，以及返診與警訊（何時應立即就醫）衛教。缺項以〔待補〕標註。",
    order: 4,
  },
  {
    id: "consult",
    label: "會診回覆",
    shortcut: "consult",
    content:
      "以會診醫師角度，依病人資料產生會診回覆：會診目的、相關病史與檢查重點、評估，以及具體建議（診斷、進一步檢查、處置與用藥），必要時提出追蹤建議。",
    order: 5,
  },
  {
    id: "ddx",
    label: "鑑別診斷",
    shortcut: "ddx",
    content:
      "依病人目前的症狀與檢查結果，產生依可能性排序的鑑別診斷清單；標出「不可漏掉（do-not-miss）」的危急診斷；每項以一兩句說明如何進一步 rule in／rule out。",
    order: 6,
  },
  {
    id: "safety",
    label: "安全檢查",
    shortcut: "safety",
    content:
      "對病人資料做一次安全檢查，突顯潛在的臨床安全問題：藥物交互作用、藥物與過敏衝突、禁忌症、重複治療、危急檢驗值、需依腎／肝功能調整的劑量、高風險藥物（如抗凝劑）監測，以及看似遺漏或逾期的重要追蹤。依嚴重度排序，並對每項給簡要建議。僅依提供的資料，不確定處明確指出。",
    order: 7,
  },
  {
    id: "edu",
    label: "病人衛教單張",
    shortcut: "edu",
    content:
      "為這位病人產生一份可直接交給病人的衛教單張，使用白話、鼓勵的語氣：針對其主要診斷與用藥，說明疾病重點、用藥注意事項、生活與飲食建議、警訊與何時應立即就醫，以及回診提醒。醫療術語以括號簡短說明。",
    order: 8,
  },
]

const DEFAULT_TEMPLATES_ZH_PATIENT: Omit<ChatTemplate, "audience">[] = [
  {
    id: "my-summary",
    label: "我的健康摘要",
    shortcut: "summary",
    content:
      "請用我匯入的健康資料，幫我整理一份白話、精簡的健康摘要：最近的身體狀況、慢性疾病、目前用藥，以及檢驗數值是否有超出正常範圍的項目。醫療術語請在括號中補充說明。最後提醒我若有疑慮應與醫師討論。",
    order: 0,
  },
  {
    id: "lab-explain",
    label: "這張化驗單在告訴我什麼？",
    shortcut: "lab",
    content:
      "請挑選我最近的一份檢驗報告，逐項用日常用語說明：這項檢查是在量什麼？我的數值是否在正常範圍？偏高或偏低可能代表什麼？請不要直接做診斷，提醒我向醫師確認。",
    order: 1,
  },
  {
    id: "meds",
    label: "我的用藥說明",
    shortcut: "meds",
    content:
      "請用我的用藥資料，逐項用白話說明：每個藥是做什麼用的、應該怎麼吃、常見的注意事項與可能的副作用。提醒我不要自行停藥，有疑問先問醫師或藥師。",
    order: 2,
  },
  {
    id: "safety",
    label: "警訊與何時就醫",
    shortcut: "safety",
    content:
      "根據我的疾病與用藥，告訴我有哪些「警訊」要特別注意，以及出現哪些情況時應該立即就醫或掛急診。請用白話、條列方式，並提醒我這不是診斷，有疑慮要找醫師。",
    order: 3,
  },
  {
    id: "questions-for-doctor",
    label: "我下次回診要問什麼",
    shortcut: "questions",
    content:
      "根據我的健康資料，幫我整理一份下次回診可以問醫師的問題清單，涵蓋目前用藥、可能提到的症狀、異常檢驗值，以及任何看起來該補做的預防性檢查或疫苗。",
    order: 4,
  },
  {
    id: "edu",
    label: "我的衛教建議",
    shortcut: "edu",
    content:
      "根據我的健康資料，給我個人化的自我照護建議：針對我的慢性病與異常檢驗，提供生活、飲食、運動與用藥順從性方面可行的建議，以及需要注意的警訊。提醒我重大決定仍須與醫師討論。",
    order: 5,
  },
]

// Sanity bound on the stored list (both audiences together). Never used to
// drop templates a user already has — see MAX_TEMPLATES_PER_AUDIENCE.
const MAX_TEMPLATES = 999
// Cap enforced when ADDING: each audience (醫療／民眾) keeps at most this many
// templates. Beyond it, addTemplate returns null and callers show the
// "over the limit" error.
const MAX_TEMPLATES_PER_AUDIENCE = 20

function generateTemplateId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID()
  }
  return `template_${Math.random().toString(36).slice(2, 10)}`
}

const ChatTemplatesContext = createContext<ChatTemplatesContextValue | null>(null)

export function getDefaultChatTemplates(language: 'en' | 'zh-TW', audience: Audience): ChatTemplate[] {
  let base: Omit<ChatTemplate, "audience">[]
  if (language === 'zh-TW') {
    base = audience === 'medical' ? DEFAULT_TEMPLATES_ZH_MEDICAL : DEFAULT_TEMPLATES_ZH_PATIENT
  } else {
    base = audience === 'medical' ? DEFAULT_TEMPLATES_EN_MEDICAL : DEFAULT_TEMPLATES_EN_PATIENT
  }
  return base.map((t) => ({ ...t, audience }))
}

/**
 * Keep the template list stable at persistence boundaries.
 *
 * A template id is only unique inside one audience because a few bundled
 * medical/patient defaults intentionally share ids. Gallery imports have a
 * stronger source key: one personal copy per source and audience is the
 * contract already enforced by addTemplate(). Older browser/account data can
 * predate that guard, so collapse only those two unambiguous duplicate cases.
 * Deliberately do not compare label/content; users may intentionally create
 * two similar manual templates.
 */
export function deduplicateChatTemplates(templates: ChatTemplate[]): ChatTemplate[] {
  const seenIds = new Set<string>()
  const seenSourceKeys = new Set<string>()

  return templates.filter((template) => {
    const idKey = `${template.audience}\u0000${template.id}`
    if (seenIds.has(idKey)) return false

    const sourcePromptKey = template.sourcePromptKey?.trim()
    const sourceKey = sourcePromptKey
      ? `${template.audience}\u0000${sourcePromptKey}`
      : null
    if (sourceKey && seenSourceKeys.has(sourceKey)) return false

    seenIds.add(idKey)
    if (sourceKey) seenSourceKeys.add(sourceKey)
    return true
  })
}

function getAllDefaults(language: 'en' | 'zh-TW'): ChatTemplate[] {
  return [
    ...getDefaultChatTemplates(language, 'medical'),
    ...getDefaultChatTemplates(language, 'patient'),
  ]
}

function sameTemplate(left: ChatTemplate, right: ChatTemplate) {
  return left.id === right.id && left.audience === right.audience && left.order === right.order &&
    left.label === right.label && left.content === right.content && left.shortcut === right.shortcut &&
    left.sourcePromptKey === right.sourcePromptKey &&
    left.sourcePromptFingerprint === right.sourcePromptFingerprint &&
    left.sourcePromptVersion === right.sourcePromptVersion
}

function templateDocumentId(template: ChatTemplate) {
  return template.documentId ?? template.id
}

function sameTemplateGroup(left: ChatTemplate, right: ChatTemplate) {
  const sourceKey = left.sourcePromptKey?.trim()
  return left.audience === right.audience && (left.id === right.id ||
    Boolean(sourceKey && sourceKey === right.sourcePromptKey?.trim()))
}

function chatTemplateChanges(
  persisted: ChatTemplate[],
  next: ChatTemplate[],
  audiences: ReadonlySet<Audience>,
  language: 'en' | 'zh-TW',
) {
  const upserts: ChatTemplate[] = []
  const deleteIds = new Set<string>()
  const shadowDeleteIds = new Set<string>()
  const applied = new Map<ChatTemplate, ChatTemplate>()
  const reservedIds = new Set(persisted.map(templateDocumentId))
  const visible = deduplicateChatTemplates(persisted).slice(0, MAX_TEMPLATES)
  const visibleIds = new Set(visible.map(templateDocumentId))
  for (const audience of audiences) {
    const existing = visible.filter(template => template.audience === audience)
    const intended = next.filter(template => template.audience === audience)
    const defaults = getDefaultChatTemplates(language, audience)
    if (existing.length === 0 && intended.length === defaults.length &&
        intended.every(template => defaults.some(defaultTemplate => sameTemplate(template, defaultTemplate)))) {
      continue
    }
    const removed = existing.filter(template => !intended.some(item => sameTemplateGroup(item, template)))
    for (const template of persisted) {
      // Remove known hidden duplicates of the removed visible group, even
      // if a stale duplicate also reused the ID of another visible template.
      if (removed.some(item => sameTemplateGroup(item, template))) {
        const documentId = templateDocumentId(template)
        if (!visibleIds.has(documentId)) shadowDeleteIds.add(documentId)
        deleteIds.add(documentId)
      }
    }
    const usedDocumentIds = new Set<string>()
    const movedGroups: { previous: ChatTemplate; nextOrder: number }[] = []
    for (const template of intended) {
      const available = (item: ChatTemplate) => !usedDocumentIds.has(templateDocumentId(item))
      const previous = existing.find(item => item.id === template.id && available(item)) ??
        existing.find(item => sameTemplateGroup(item, template) && available(item))
      const documentId = previous
        ? templateDocumentId(previous)
        : reservedIds.has(template.id) || defaults.some(item => item.id === template.id)
          ? `chat:${audience}:${encodeURIComponent(template.id)}`
          : template.id
      const stored = documentId === template.id && template.documentId === undefined
        ? template
        : { ...template, documentId }
      applied.set(template, stored)
      usedDocumentIds.add(documentId)
      if (previous && sameTemplate(template, previous)) continue
      if (previous && stored.order > previous.order) {
        movedGroups.push({ previous, nextOrder: stored.order })
      }
      reservedIds.add(documentId)
      deleteIds.delete(documentId)
      upserts.push(stored)
    }
    // A known shadow can become visible only when its representative moves
    // later and the shadow can rank before it or tie its new position.
    for (const template of persisted) {
      const documentId = templateDocumentId(template)
      if (!visibleIds.has(documentId) && !usedDocumentIds.has(documentId) && movedGroups.some(({ previous, nextOrder }) =>
        sameTemplateGroup(previous, template) && template.order <= nextOrder)) {
        shadowDeleteIds.add(documentId)
        deleteIds.add(documentId)
      }
    }
  }
  return { upserts, deleteIds: [...deleteIds], shadowDeleteIds: [...shadowDeleteIds],
    next: next.map(template => applied.get(template) ?? template) }
}

function templatesEqualDefaults(templates: ChatTemplate[], language: 'en' | 'zh-TW', audience: Audience): boolean {
  const defaults = getDefaultChatTemplates(language, audience)
  const current = templates.filter((t) => t.audience === audience).sort((a, b) => a.order - b.order)
  if (current.length !== defaults.length) return false
  return current.every((t, i) => {
    const d = defaults[i]
    return d && t.id === d.id && t.label === d.label && t.content === d.content &&
      t.shortcut === d.shortcut && t.sourcePromptKey === d.sourcePromptKey &&
      t.sourcePromptFingerprint === d.sourcePromptFingerprint &&
      t.sourcePromptVersion === d.sourcePromptVersion
  })
}

function customTemplates(templates: ChatTemplate[], lang: 'en' | 'zh-TW') {
  const medicalIsCustom = !templatesEqualDefaults(templates, lang, 'medical')
  const patientIsCustom = !templatesEqualDefaults(templates, lang, 'patient')
  return templates.filter(template => template.audience === 'medical' ? medicalIsCustom : patientIsCustom)
}

function mergeTemplateDefaults(templates: ChatTemplate[], lang: 'en' | 'zh-TW') {
  const merged = templates.slice(0, MAX_TEMPLATES)
  for (const audience of ['medical', 'patient'] as const) {
    if (!merged.some(template => template.audience === audience)) {
      merged.push(...getDefaultChatTemplates(lang, audience))
    }
  }
  return merged
}

type TemplateOwner = { uid: string | undefined }
type GuestMigrationClaim = { id: string; owner: string; items: ChatTemplate[] }
type GuestTemplateStorage = { version: 2; draft: ChatTemplate[]; claims: GuestMigrationClaim[] }

function sanitizeTemplates(values: unknown[]) {
  return deduplicateChatTemplates(values
    .map((entry, index): ChatTemplate | null => {
      if (!entry || typeof entry !== "object") return null
      const value = entry as Record<string, unknown>
      return {
        id: typeof value.id === "string" ? value.id : generateTemplateId(),
        sourcePromptFingerprint: typeof value.sourcePromptFingerprint === "string" ? value.sourcePromptFingerprint : undefined,
        sourcePromptKey: typeof value.sourcePromptKey === "string" ? value.sourcePromptKey : undefined,
        sourcePromptVersion: typeof value.sourcePromptVersion === "number" && Number.isSafeInteger(value.sourcePromptVersion) && value.sourcePromptVersion >= 1 ? value.sourcePromptVersion : undefined,
        label: typeof value.label === "string" ? value.label : "Untitled Template",
        content: typeof value.content === "string" ? value.content : "",
        shortcut: typeof value.shortcut === "string" ? value.shortcut : undefined,
        order: typeof value.order === "number" ? value.order : index,
        audience: value.audience === 'patient' ? 'patient' : 'medical',
      }
    })
    .filter((template): template is ChatTemplate => template !== null),
  ).slice(0, MAX_TEMPLATES)
}

async function readGuestStorage(): Promise<{ raw: string | null; state: GuestTemplateStorage }> {
  const stored = await readDeviceTemplateData(STORAGE_KEY)
  const value = stored?.value
  const state: GuestTemplateStorage = { version: 2, draft: [], claims: [] }
  if (value == null || Array.isArray(value)) {
    if (Array.isArray(value)) state.draft = sanitizeTemplates(value)
  } else if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (record.version === 1 && typeof record.owner === 'string' && Array.isArray(record.items)) {
      state.claims.push({ id: crypto.randomUUID(), owner: record.owner, items: sanitizeTemplates(record.items) })
      return { raw: await writeGuestStorage(state, stored?.raw ?? null), state }
    }
    if (record.version !== 2 || !Array.isArray(record.draft) || !Array.isArray(record.claims)) {
      throw new Error('Unsupported guest template storage')
    }
    state.draft = sanitizeTemplates(record.draft)
    state.claims = record.claims.map((entry: Partial<GuestMigrationClaim> | null): GuestMigrationClaim => {
      if (!entry || typeof entry.id !== 'string' || typeof entry.owner !== 'string' || !Array.isArray(entry.items)) {
        throw new Error('Invalid guest template migration claim')
      }
      return { id: entry.id, owner: entry.owner, items: sanitizeTemplates(entry.items) }
    })
  } else {
    throw new Error('Unsupported guest template storage')
  }
  return { raw: stored?.raw ?? null, state }
}

async function writeGuestStorage(state: GuestTemplateStorage, expected: string | null, canWrite = () => true): Promise<string | null> {
  const next = state.claims.length ? state : state.draft
  const encrypted = state.draft.length || state.claims.length
    ? await encryptTemplateData(STORAGE_KEY, next)
    : null
  if (!canWrite()) throw new DOMException('Template owner changed', 'AbortError')
  if (window.localStorage.getItem(STORAGE_KEY) !== expected) {
    throw new Error('Guest template storage changed before saving')
  }
  if (encrypted) window.localStorage.setItem(STORAGE_KEY, encrypted)
  else window.localStorage.removeItem(STORAGE_KEY)
  return encrypted
}

let pendingGuestDraft: ChatTemplate[] | undefined
const inFlightClaims = new Map<string, Promise<boolean>>()

async function persistGuestDraft(draft: ChatTemplate[]) {
  pendingGuestDraft = draft
  const { state, raw } = await readGuestStorage()
  await writeGuestStorage({ ...state, draft }, raw)
  pendingGuestDraft = undefined
}

function migrateGuestClaim(claim: GuestMigrationClaim): Promise<boolean> {
  const pending = inFlightClaims.get(claim.id)
  if (pending) return pending

  const upload = async () => {
    if (!await batchSaveChatTemplates(claim.owner, claim.items, claim.id)) return false
    await withGuestTemplateStorage(async () => {
      const { state, raw } = await readGuestStorage()
      const claims = state.claims.filter(entry => entry.id !== claim.id || entry.owner !== claim.owner)
      if (claims.length !== state.claims.length) await writeGuestStorage({ ...state, claims }, raw)
    })
    return true
  }
  const migration = upload().catch((error) => {
    console.warn("Failed to migrate local prompt templates", error)
    return false
  }).finally(() => { inFlightClaims.delete(claim.id) })
  inFlightClaims.set(claim.id, migration)
  return migration
}

async function migrateGuestClaims(claims: GuestMigrationClaim[], isCurrent: () => boolean) {
  for (const claim of claims) {
    if (!isCurrent() || !await migrateGuestClaim(claim)) return
  }
}

export function ChatTemplatesProvider({ children }: { children: ReactNode }) {
  const { locale } = useLanguage()
  const { audience } = useAudience()
  const { user } = useAuth()
  const currentLang: 'en' | 'zh-TW' = locale === 'zh-TW' ? 'zh-TW' : 'en'
  const uid = user?.uid
  const owner = useMemo<TemplateOwner>(() => ({ uid }), [uid])
  const activeOwner = useRef<TemplateOwner | undefined>(owner)
  const readyOwner = useRef<TemplateOwner | undefined>(undefined)
  const [snapshotOwner, setSnapshotOwner] = useState<TemplateOwner>()
  const [loadedOwner, setLoadedOwner] = useState<TemplateOwner>()
  const [savingOwner, setSavingOwner] = useState<TemplateOwner>()
  const savingOwnerRef = useRef<TemplateOwner | undefined>(undefined)
  const importingOwnerRef = useRef<TemplateOwner | undefined>(undefined)
  const [importingOwner, setImportingOwner] = useState<TemplateOwner>()
  const dirtyAudiences = useRef(new Set<Audience>())
  const cloudBaseline = useRef<ChatTemplate[]>([])
  const [failedSaveOwner, setFailedSaveOwner] = useState<TemplateOwner>()
  const [allTemplates, setAllTemplates] = useState<ChatTemplate[]>(() => getAllDefaults(currentLang))
  const allTemplatesRef = useRef(allTemplates)
  const defaultsLanguageRef = useRef(currentLang)
  const hasLoadedFromStorage = loadedOwner === owner
  const isLoading = snapshotOwner !== owner
  const isSaving = savingOwner === owner
  const isImporting = importingOwner === owner

  useLayoutEffect(() => {
    activeOwner.current = owner
    dirtyAudiences.current.clear()
    cloudBaseline.current = []
    return () => {
      activeOwner.current = undefined
      readyOwner.current = undefined
    }
  }, [owner])

  // Wait for earlier local writes before reading the guest draft. Claiming a
  // draft and removing it from guest access are one encrypted storage write.
  // Remote requests run outside the storage lock.
  useEffect(() => {
    if (hasLoadedFromStorage) return
    let cancelled = false
    const isCurrent = () => !cancelled && activeOwner.current === owner
    const loadTemplates = async () => {
      let draft: ChatTemplate[] = []
      let claims: GuestMigrationClaim[] = []
      try {
        await withGuestTemplateStorage(async () => {
          if (!isCurrent()) return
          if (pendingGuestDraft) await persistGuestDraft(pendingGuestDraft)
          const { state, raw } = await readGuestStorage()
          if (!isCurrent()) return
          const destination = owner.uid
          if (!destination) {
            draft = state.draft
            return
          }
          if (state.draft.length > 0) {
            const claim = { id: crypto.randomUUID(), owner: destination, items: state.draft }
            const next = { ...state, draft: [], claims: [...state.claims, claim] }
            if (!isCurrent()) return
            await writeGuestStorage(next, raw, isCurrent)
            claims = next.claims.filter(entry => entry.owner === destination)
          } else {
            claims = state.claims.filter(entry => entry.owner === destination)
          }
        })
      } catch (error) {
        if (isCurrent()) console.warn("Failed to load local prompt templates", error)
      }
      if (!isCurrent()) return
      if (!owner.uid) {
        defaultsLanguageRef.current = currentLang
        const merged = mergeTemplateDefaults(draft, currentLang)
        allTemplatesRef.current = merged
        setAllTemplates(merged)
        readyOwner.current = owner
        setSnapshotOwner(owner)
      }
      if (claims.length > 0) {
        importingOwnerRef.current = owner
        setImportingOwner(owner)
        void migrateGuestClaims(claims, () => activeOwner.current === owner).finally(() => {
          if (importingOwnerRef.current === owner) {
            importingOwnerRef.current = undefined
            setImportingOwner(undefined)
          }
        })
      }
      setLoadedOwner(owner)
    }
    void loadTemplates()
    return () => { cancelled = true }
  }, [hasLoadedFromStorage, owner, currentLang])

  useEffect(() => {
    if (!owner.uid || !hasLoadedFromStorage || isSaving) return
    let subscribed = true
    const unsubscribe = subscribeToChatTemplates(owner.uid, (updated: ChatTemplate[]) => {
      if (!subscribed || activeOwner.current !== owner ||
          savingOwnerRef.current === owner || dirtyAudiences.current.size > 0) return
      const accepted = deduplicateChatTemplates(updated).slice(0, MAX_TEMPLATES)
      cloudBaseline.current = updated.map(template => ({ ...template }))
      const merged = mergeTemplateDefaults(accepted, currentLang)
      defaultsLanguageRef.current = currentLang
      allTemplatesRef.current = merged
      setAllTemplates(merged)
      readyOwner.current = owner
      setSnapshotOwner(owner)
    })
    return () => { subscribed = false; unsubscribe() }
  }, [owner, hasLoadedFromStorage, isSaving, currentLang])

  useEffect(() => {
    if (isLoading || defaultsLanguageRef.current === currentLang) return
    const previousLang = defaultsLanguageRef.current
    defaultsLanguageRef.current = currentLang
    const next = mergeTemplateDefaults(customTemplates(allTemplatesRef.current, previousLang), currentLang)
    allTemplatesRef.current = next
    setAllTemplates(next)
  }, [currentLang, isLoading])

  const templates = useMemo(
    () => (isLoading ? getDefaultChatTemplates(currentLang, audience) : allTemplates
      .filter((template) => template.audience === audience)
      .sort((a, b) => a.order - b.order)),
    [allTemplates, audience, currentLang, isLoading],
  )

  const canEdit = () => activeOwner.current === owner && readyOwner.current === owner &&
    savingOwnerRef.current !== owner && importingOwnerRef.current !== owner && !isLoading

  const updateSnapshot = (next: ChatTemplate[]) => {
    allTemplatesRef.current = next
    setAllTemplates(next)
  }

  const editSnapshot = (next: ChatTemplate[]) => {
    updateSnapshot(next)
    if (owner.uid) {
      dirtyAudiences.current.add(audience)
    } else {
      const draft = customTemplates(next, currentLang)
      void withGuestTemplateStorage(() => persistGuestDraft(draft)).catch(error => {
        console.warn("Failed to persist prompt templates", error)
      })
    }
  }

  const addTemplate = (initial?: Pick<ChatTemplate, "label" | "content" | "sourcePromptKey" | "sourcePromptFingerprint" | "sourcePromptVersion">) => {
    if (!canEdit()) return null
    const current = allTemplatesRef.current
    const audienceTemplates = current.filter(t => t.audience === audience)
    if (initial?.sourcePromptKey) {
      const existing = findGalleryTemplate(audienceTemplates, initial.sourcePromptKey,
        t => t.label === initial.label && t.content === initial.content)
      if (existing) {
        const next = current.map(t => t === existing ? { ...t, sourcePromptKey: initial.sourcePromptKey, sourcePromptFingerprint: existing.sourcePromptFingerprint ?? initial.sourcePromptFingerprint, sourcePromptVersion: existing.sourcePromptVersion ?? initial.sourcePromptVersion } : t)
        editSnapshot(next)
        return existing.id
      }
    }
    const audienceCount = audienceTemplates.length
    if (audienceCount >= MAX_TEMPLATES_PER_AUDIENCE) return null
    const nextOrder = Math.max(-1, ...audienceTemplates.map(template => template.order)) + 1
    const newTemplate: ChatTemplate = {
      id: generateTemplateId(),
      label: initial?.label ?? "New Prompt Template",
      content: initial?.content ?? "",
      sourcePromptKey: initial?.sourcePromptKey,
      sourcePromptFingerprint: initial?.sourcePromptFingerprint,
      sourcePromptVersion: initial?.sourcePromptVersion,
      order: nextOrder,
      audience,
    }
    editSnapshot([...current, newTemplate])
    return newTemplate.id
  }

  const updateTemplate = (id: string, patch: Partial<Omit<ChatTemplate, "id" | "audience" | "documentId">>) => {
    if (!canEdit()) return
    editSnapshot(allTemplatesRef.current.map(template => template.id === id && template.audience === audience
      ? { ...template, ...patch, id, audience } : template))
  }

  const removeTemplate = (id: string) => {
    if (!canEdit()) return
    const previous = allTemplatesRef.current
    if (previous.filter(template => template.audience === audience).length <= 1) return
    editSnapshot(previous.filter(template => template.id !== id || template.audience !== audience))
  }

  const moveTemplate = (fromIndex: number, toIndex: number) => {
    if (!canEdit()) return
    const previous = allTemplatesRef.current
    const reordered = previous.filter(template => template.audience === audience).sort((a, b) => a.order - b.order)
    if (fromIndex < 0 || toIndex < 0 || fromIndex >= reordered.length || toIndex >= reordered.length) return
    const [moved] = reordered.splice(fromIndex, 1)
    reordered.splice(toIndex, 0, moved)
    const orderById = new Map(reordered.map((template, order) => [template.id, order]))
    editSnapshot(previous.map(template => template.audience === audience
      ? { ...template, order: orderById.get(template.id) ?? template.order }
      : template))
  }

  const beginSave = () => {
    savingOwnerRef.current = owner
    setSavingOwner(owner)
  }

  const finishSave = () => {
    if (savingOwnerRef.current === owner) {
      savingOwnerRef.current = undefined
      setSavingOwner(undefined)
    }
  }

  const saveCloudChanges = async (userId: string, next: ChatTemplate[], audiences: ReadonlySet<Audience>) => {
    const changes = chatTemplateChanges(cloudBaseline.current, next, audiences, currentLang)
    const excess = Math.max(0, changes.upserts.length + changes.deleteIds.length - MAX_ATOMIC_WRITES)
    const preclean = changes.shadowDeleteIds.filter(id => changes.deleteIds.includes(id)).slice(0, excess)
    if (preclean.length < excess) return false
    // Only duplicates already hidden by the unchanged canonical position may
    // be committed separately. Keep the visible changes in one final write.
    for (let offset = 0; offset < preclean.length; offset += MAX_ATOMIC_WRITES) {
      const batch = preclean.slice(offset, offset + MAX_ATOMIC_WRITES)
      if (activeOwner.current !== owner || !await applyChatTemplateChanges(userId, [], batch) ||
          activeOwner.current !== owner) return false
      const removed = new Set(batch)
      cloudBaseline.current = cloudBaseline.current.filter(template => !removed.has(templateDocumentId(template)))
    }

    const precleaned = new Set(preclean)
    const finalDeletes = changes.deleteIds.filter(id => !precleaned.has(id))
    if ((changes.upserts.length || finalDeletes.length) &&
        !await applyChatTemplateChanges(userId, changes.upserts, finalDeletes)) return false
    if (activeOwner.current !== owner) return false

    const deleted = new Set(finalDeletes)
    const pendingUpserts = new Map(changes.upserts.map(template => [templateDocumentId(template), template]))
    const merged = cloudBaseline.current.flatMap(template => {
      const documentId = templateDocumentId(template)
      if (deleted.has(documentId)) return []
      const updated = pendingUpserts.get(documentId)
      pendingUpserts.delete(documentId)
      return [updated ?? template]
    })
    // Preserve the accepted snapshot's tie order when replacing an existing row.
    cloudBaseline.current = [...merged, ...pendingUpserts.values()].sort((a, b) => a.order - b.order)
    for (const audience of audiences) dirtyAudiences.current.delete(audience)
    updateSnapshot(changes.next)
    return true
  }

  // Called after restore confirmation or an explicit recovery action.
  const applyTemplates = async (replacement: ChatTemplate[]): Promise<boolean> => {
    if (!canEdit()) return false
    const next = deduplicateChatTemplates([
      ...allTemplatesRef.current.filter(template => template.audience !== audience),
      ...replacement.map((template, order) => ({ ...template, audience, order })),
    ])
    beginSave()
    try {
      if (owner.uid) {
        const saved = await saveCloudChanges(owner.uid, next, new Set([audience]))
        if (saved && dirtyAudiences.current.size === 0) setFailedSaveOwner(undefined)
        return saved
      } else {
        const draft = customTemplates(next, currentLang)
        await withGuestTemplateStorage(async () => {
          const previousDraft = pendingGuestDraft
          try {
            await persistGuestDraft(draft)
          } catch (error) {
            pendingGuestDraft = previousDraft
            throw error
          }
        })
      }
      if (activeOwner.current !== owner) return false
      setFailedSaveOwner(undefined)
      updateSnapshot(next)
      return true
    } catch {
      return false
    } finally {
      finishSave()
    }
  }

  const saveTemplates = async () => {
    if (!owner.uid || !canEdit()) return
    beginSave()
    setFailedSaveOwner(undefined)
    try {
      const current = deduplicateChatTemplates(allTemplatesRef.current)
      if (!await saveCloudChanges(owner.uid, current, new Set(dirtyAudiences.current)) &&
          activeOwner.current === owner) setFailedSaveOwner(owner)
    } catch (error) {
      if (activeOwner.current === owner) setFailedSaveOwner(owner)
      console.error('[Chat Templates] Save failed:', error)
    } finally {
      finishSave()
    }
  }

  const value = {
    templates,
    addTemplate,
    updateTemplate,
    removeTemplate,
    moveTemplate,
    applyTemplates,
    saveTemplates,
    maxTemplates: MAX_TEMPLATES_PER_AUDIENCE,
    isSaving,
    isImporting,
    saveFailed: failedSaveOwner === owner,
    isLoading,
  }

  return <ChatTemplatesContext.Provider value={value}>{children}</ChatTemplatesContext.Provider>
}

export function useChatTemplates() {
  const context = useContext(ChatTemplatesContext)
  if (!context) {
    throw new Error("useChatTemplates must be used within ChatTemplatesProvider")
  }
  return context
}

export type { ChatTemplate }
