import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ResetForm } from './reset-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { isDemoModeEnabled } from '@/lib/demo-mode'

export const metadata = { title: 'Reset password', robots: { index: false } }

// Landing page for the emailed staff password-reset link. Neon Auth validates
// the link and redirects here with ?token=… (or ?error=INVALID_TOKEN).
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string }>
}) {
  if (isDemoModeEnabled()) redirect('/demo')

  const { token, error } = await searchParams
  const usable = Boolean(token) && !error

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-8">
      <Card className="w-full max-w-sm overflow-hidden">
        <div className="h-1 bg-primary" />
        <CardHeader className="text-center">
          <CardTitle className="text-2xl">Yourboats</CardTitle>
          <p className="text-sm font-medium text-muted-foreground">Reset your password</p>
        </CardHeader>
        <CardContent className="space-y-4">
          {usable ? (
            <ResetForm token={token!} />
          ) : (
            <div className="space-y-3">
              <p className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                This reset link is invalid or has expired. Request a new one from the sign-in page.
              </p>
              <Button asChild variant="outline" className="w-full">
                <Link href="/login">Back to sign in</Link>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
