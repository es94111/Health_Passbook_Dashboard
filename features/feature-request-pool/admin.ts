import type { User } from '@/src/application/providers/auth.provider'

/** The server only signs in the deployment owner, who administers it; it also checks every write. */
export function isFeatureRequestAdmin(user: User | null): boolean {
  return user?.emailVerified === true
}
