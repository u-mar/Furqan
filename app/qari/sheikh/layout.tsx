import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { IMITATE_ON } from '@/lib/sheikhs'

/** While Imitate is switched off (lib/sheikhs.ts), a sheikh's page goes back to Qari, even when typed in. */
export default function SheikhLayout({ children }: { children: ReactNode }) {
  if (!IMITATE_ON) redirect('/qari')
  return children
}
