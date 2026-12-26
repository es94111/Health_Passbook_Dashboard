const MIB = 1024 * 1024

export const MEDICAL_ARCHIVE_MAX_FILE_MB = 256
export const MEDICAL_ARCHIVE_MAX_FILE_BYTES = MEDICAL_ARCHIVE_MAX_FILE_MB * MIB
/** Every part but the last has exactly this size, so the server never holds a whole file. */
export const MEDICAL_ARCHIVE_PART_BYTES = 4 * MIB

export interface MedicalArchiveRecord {
  id: string
  name: string
  uploadedAt: string
  sizeBytes: number
}
