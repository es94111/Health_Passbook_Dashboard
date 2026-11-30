import { useEffect, useMemo, useState } from "react"
import { useChatTemplates } from "@/src/application/providers/chat-templates.provider"
import { encryptTemplateData, readDeviceTemplateData } from "@/src/shared/utils/template-device-storage"

const STORAGE_KEY = "selected-template-id"

export function useTemplateSelector() {
  const { templates, isLoading } = useChatTemplates()
  // SSR-safe: start empty so the first client render matches the prerendered
  // (static-export) HTML, which has no localStorage → templates[0]. Reading
  // localStorage in the useState initializer made the client's first render
  // diverge (saved template vs default) → React hydration mismatch.
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("")
  const [hasInitialized, setHasInitialized] = useState(false)

  const selectedTemplate = useMemo(() => {
    if (!templates.length) {
      return undefined
    }
    const fallback = templates[0]
    if (!selectedTemplateId) {
      return fallback
    }
    return templates.find((template) => template.id === selectedTemplateId) ?? fallback
  }, [selectedTemplateId, templates])

  // Keep the remembered selection in the same encrypted storage as custom templates.
  useEffect(() => {
    if (isLoading || !hasInitialized || !selectedTemplateId) return
    let active = true
    void encryptTemplateData(STORAGE_KEY, selectedTemplateId).then((value) => {
      if (active) localStorage.setItem(STORAGE_KEY, value)
    }).catch(() => {
      // The selection still works in memory when the browser denies storage.
    })
    return () => { active = false }
  }, [selectedTemplateId, hasInitialized, isLoading])

  // Read the preference after hydration, including plain IDs stored by older builds.
  useEffect(() => {
    if (isLoading || hasInitialized || !templates.length) return
    let active = true
    const initialize = async () => {
      const stored = await readDeviceTemplateData(STORAGE_KEY, (raw) => raw).catch(() => null)
      if (!active) return
      const preferred = templates.find((template) => template.id === stored?.value) ?? templates[0]
      setSelectedTemplateId((current) => current || preferred.id)
      setHasInitialized(true)
    }
    void initialize()
    return () => { active = false }
  }, [templates, isLoading, hasInitialized])

  const setAsDefault = (templateId: string) => {
    setSelectedTemplateId(templateId)
  }

  return {
    templates,
    selectedTemplate,
    selectedTemplateId,
    setSelectedTemplateId,
    setAsDefault,
  }
}
