'use client'

import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useLanguage } from '@/src/application/providers/language.provider'
import { MEDICAL_ARCHIVE_MAX_FILE_BYTES, type MedicalArchiveRecord } from '@/src/shared/types/medical-archive'
import { canOpenArchivedRecord, useImportBundle } from '../hooks/useImportBundle'

const API = '/api/medical-records'

const messages = {
  en: {
    description: 'Upload FHIR Bundle or Health Bank SDK JSON files to encrypted server storage. Open them on any device signed in to your Google account.',
    choose: 'Choose a JSON file', upload: 'Upload and save', open: 'Open', remove: 'Delete',
    loading: 'Loading medical records…', working: 'Processing…', empty: 'No saved medical records.',
    retry: 'Reload list', confirmation: 'Delete this saved medical record?', cancel: 'Cancel',
    deleteDetails: 'This removes the server copy from your archive. A copy already open on this device and earlier backups may still exist.',
    saved: 'Medical record saved.', deleted: 'Medical record deleted.',
    archive_file_too_large: 'The file exceeds 32 MB.',
    archive_invalid_file: 'Choose a supported JSON file containing exactly one patient.',
    archive_sign_in: 'Sign in to Google again to access your medical records.',
    archive_forbidden: 'This Google account cannot access the archive.',
    archive_not_found: 'This record is no longer available. Reload the list.',
    archive_full: 'The archive has reached its storage limit. Delete a saved record before uploading.',
    archive_unavailable: 'The medical record archive is temporarily unavailable.',
    archive_open_failed: 'Could not open this file in the dashboard. Check the file format and try again.',
    archive_smart_active: 'A hospital chart is open in this tab. Open the app in a separate tab to view your saved medical record.',
  },
  'zh-TW': {
    description: '上傳 FHIR Bundle 或健康存摺 SDK JSON，檔案會加密存到伺服器。換裝置登入同一個 Google 帳號即可開啟。',
    choose: '選擇 JSON 檔案', upload: '上傳並儲存', open: '開啟', remove: '刪除',
    loading: '正在載入歷史病歷…', working: '處理中…', empty: '目前沒有已儲存的病歷。',
    retry: '重新載入清單', confirmation: '要刪除這份已儲存的病歷嗎？', cancel: '取消',
    deleteDetails: '會從病歷庫刪除伺服器上的這份病歷。此裝置已開啟的副本和既有備份可能仍會保留。',
    saved: '病歷已儲存。', deleted: '病歷已刪除。',
    archive_file_too_large: '檔案超過 32 MB。',
    archive_invalid_file: '請選擇支援的 JSON 檔案，內容須為一位病人。',
    archive_sign_in: '請重新登入 Google 以存取歷史病歷。',
    archive_forbidden: '這個 Google 帳號無法存取歷史病歷。',
    archive_not_found: '這份病歷已無法開啟，請重新載入清單。',
    archive_full: '病歷庫已達儲存上限，請先刪除已儲存的病歷。',
    archive_unavailable: '目前無法存取歷史病歷，請稍後再試。',
    archive_open_failed: '這份病歷無法在儀表板開啟，請確認檔案格式後再試。',
    archive_smart_active: '此分頁正在顯示院內病歷。請另開分頁進入應用程式，再開啟已儲存的病歷。',
  },
}

class ArchiveRequestError extends Error {}

async function request(path: string, signal: AbortSignal, options?: RequestInit): Promise<Response> {
  const response = await fetch(`${API}${path}`, { ...options, signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error' })
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null
    throw new ArchiveRequestError(payload?.error || (response.status === 413 ? 'archive_file_too_large' : 'archive_unavailable'))
  }
  return response
}

export function MedicalArchiveDialog({ onClose, restoreFocus }: { onClose: () => void; restoreFocus: () => void }) {
  const { locale } = useLanguage()
  const t = messages[locale === 'en' ? 'en' : 'zh-TW']
  const title = locale === 'en' ? 'Medical record history' : '歷史病歷'
  const { importFile } = useImportBundle()
  const input = useRef<HTMLInputElement>(null)
  const lifetime = useRef<AbortController | null>(null)
  const [records, setRecords] = useState<MedicalArchiveRecord[] | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [pendingUpload, setPendingUpload] = useState<{ id: string; file: File } | null>(null)
  const [toDelete, setToDelete] = useState<MedicalArchiveRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<'saved' | 'deleted' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    lifetime.current = controller
    void request('', signal)
      .then(response => response.json() as Promise<{ records: MedicalArchiveRecord[] }>)
      .then(({ records }) => { if (!signal.aborted) setRecords(records) })
      .catch((error: unknown) => {
        if (!signal.aborted) setError(error instanceof ArchiveRequestError ? error.message : 'archive_unavailable')
      })
    return () => controller.abort()
  }, [attempt])

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    setError(null)
    setMessage(null)
    setPendingUpload(null)
    if (!file) return
    if (!/\.json$/i.test(file.name) || !file.size || file.name.length > 255 || !globalThis.crypto?.randomUUID) {
      setError('archive_invalid_file')
    } else if (file.size > MEDICAL_ARCHIVE_MAX_FILE_BYTES) {
      setError('archive_file_too_large')
    } else {
      setPendingUpload({ file, id: crypto.randomUUID() })
    }
  }

  async function run(action: (signal: AbortSignal) => Promise<void>, fallback = 'archive_unavailable') {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted || busy) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await action(signal)
    } catch (error) {
      if (!signal.aborted) setError(error instanceof ArchiveRequestError ? error.message : fallback)
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function upload() {
    if (!pendingUpload) return
    const { file, id } = pendingUpload
    await run(async signal => {
      const response = await request(`/${id}`, signal, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Medical-Record-Name': encodeURIComponent(file.name) },
        body: file,
      })
      const { record } = await response.json() as { record: MedicalArchiveRecord }
      signal.throwIfAborted()
      setRecords(current => [record, ...(current ?? []).filter(item => item.id !== record.id)])
      setPendingUpload(null)
      if (input.current) input.current.value = ''
      setMessage('saved')
    })
  }

  async function open(record: MedicalArchiveRecord) {
    await run(async signal => {
      if (!canOpenArchivedRecord()) throw new ArchiveRequestError('archive_smart_active')
      const response = await request(`/${record.id}`, signal)
      const blob = await response.blob()
      signal.throwIfAborted()
      if (!canOpenArchivedRecord()) throw new ArchiveRequestError('archive_smart_active')
      await importFile(new File([blob], record.name, { type: 'application/json' }), { signal })
      signal.throwIfAborted()
      onClose()
    }, 'archive_open_failed')
  }

  async function remove(record: MedicalArchiveRecord) {
    setToDelete(null)
    await run(async signal => {
      await request(`/${record.id}`, signal, { method: 'DELETE' })
      signal.throwIfAborted()
      setRecords(current => current?.filter(item => item.id !== record.id) ?? null)
      setMessage('deleted')
    })
  }

  function refresh() {
    setRecords(null)
    setError(null)
    setAttempt(current => current + 1)
  }

  const errorText = error && Object.hasOwn(t, error) ? t[error as keyof typeof t] : t.archive_unavailable
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const size = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })

  return (
    <>
      <Dialog open onOpenChange={next => { if (!next) onClose() }}>
        <DialogContent className="sm:max-w-xl" onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
          <DialogHeader className="pr-12 text-left sm:pr-6">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{t.description}</DialogDescription>
          </DialogHeader>
          {records !== null && (
            <form className="grid gap-2" onSubmit={event => { event.preventDefault(); void upload() }}>
              <label htmlFor="medical-archive-file" className="text-sm font-medium">{t.choose}</label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input id="medical-archive-file" ref={input} type="file" accept=".json,application/json" onChange={chooseFile} disabled={busy}
                  className="min-h-[44px] min-w-0 flex-1 rounded-md border border-input p-2 text-sm focus-visible:outline-ring" />
                <Button className="min-h-[44px]" type="submit" disabled={busy || !pendingUpload}>{t.upload}</Button>
              </div>
            </form>
          )}
          {error ? <p role="alert" className="text-sm text-destructive">{errorText}</p> : null}
          <div role="status" className="text-sm text-muted-foreground" hidden={!busy && !message && (records !== null || !!error)}>
            {busy ? t.working : message ? t[message] : t.loading}
          </div>
          {error && (records === null || error === 'archive_not_found') && (
            <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={refresh}>{t.retry}</Button>
          )}
          {records?.length === 0 && <p className="text-sm text-muted-foreground">{t.empty}</p>}
          {records && records.length > 0 && (
            <ul className="divide-y border-y">
              {records.map(record => (
                <li key={record.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 sm:flex-nowrap">
                  <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                    <div className="wrap-anywhere text-sm font-medium">{record.name}</div>
                    <div className="text-xs text-muted-foreground">
                      <time dateTime={record.uploadedAt}>{date.format(new Date(record.uploadedAt))}</time>
                      {' · '}{size.format(record.sizeBytes / 1024)} KB
                    </div>
                  </div>
                  <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => void open(record)}>{t.open}</Button>
                  <Button variant="ghost" className="min-h-[44px] text-destructive" disabled={busy} onClick={() => setToDelete(record)}>{t.remove}</Button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={Boolean(toDelete)} onOpenChange={next => { if (!next) setToDelete(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.confirmation}</AlertDialogTitle>
            <AlertDialogDescription>{t.deleteDetails}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]">{t.cancel}</AlertDialogCancel>
            <AlertDialogAction className="min-h-[44px] bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (toDelete) void remove(toDelete) }}>
              {t.remove}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
