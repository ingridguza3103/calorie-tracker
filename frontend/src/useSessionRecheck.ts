import { useEffect } from 'react'
import { currentUser } from './api'

export function useSessionRecheck(userId: number | null, onExpired: () => void) {
  useEffect(() => {
    if (userId === null) return
    let active: AbortController | null = null
    function check() {
      if (document.visibilityState === 'hidden' || active) return
      const request = new AbortController()
      active = request
      void currentUser(request.signal).then((user) => {
        if (!request.signal.aborted && (user === null || user.id !== userId)) onExpired()
      }).catch(() => {
        // A temporary connection failure does not prove that the session expired.
      }).finally(() => {
        active = null
      })
    }
    window.addEventListener('focus', check)
    window.addEventListener('pageshow', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      active?.abort()
      window.removeEventListener('focus', check)
      window.removeEventListener('pageshow', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [userId, onExpired])
}
