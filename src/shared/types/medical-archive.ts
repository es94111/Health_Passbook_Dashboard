export const MEDICAL_ARCHIVE_MAX_FILE_BYTES = 32 * 1024 * 1024

export interface MedicalArchiveRecord {
  id: string
  name: string
  uploadedAt: string
  sizeBytes: number
}
