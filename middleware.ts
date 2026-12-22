import { NextResponse, type NextRequest } from 'next/server'
import { isDevAuthEnabled } from '@/lib/auth/dev-auth'

// Public paths that never require auth
const PUBLIC_PATHS = ['/login', '/reset-password', '/pick-user', '/demo', '/api/auth', '/api/mcp', '/ingest', '/quote', '/api/quote-requests', '/client']

function isPublic(pathname: string) {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))
}

// ── Dev-auth middleware ──────────────────────────────────────────────────────
function devAuthMiddleware(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl

  if (isPublic(pathname)) return NextResponse.next()

  const devUser = request.cookies.get('dev_user')?.value
  if (!devUser) {
    return NextResponse.redirect(new URL('/pick-user', request.url))
  }

  return NextResponse.next()
}

// ── Unified export ───────────────────────────────────────────────────────────
export function middleware(request: NextRequest) {
  if (isDevAuthEnabled()) {
    return devAuthMiddleware(request)
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
}
