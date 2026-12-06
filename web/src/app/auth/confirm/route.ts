import { NextResponse, type NextRequest } from 'next/server';
import type { EmailOtpType } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';

/**
 * Landing route for the links in Supabase auth emails: password recovery
 * (default `next` = /reset-password) and sign-up confirmation
 * (`next` = /login?confirmed=1, set by RegisterForm).
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const token_hash = searchParams.get('token_hash');
  const type = searchParams.get('type') as EmailOtpType | null;

  // Only same-site paths: `${origin}@evil.com` would otherwise be a redirect
  // to another host.
  const requestedNext = searchParams.get('next');
  const next =
    requestedNext && /^\/(?![/\\])/.test(requestedNext) ? requestedNext : '/reset-password';

  const supabase = await createClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  } else if (token_hash && type) {
    const { error } = await supabase.auth.verifyOtp({ type, token_hash });
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  // A sign-up link opened in a different browser cannot be exchanged for a
  // session here, but Supabase has already confirmed the email before
  // redirecting — so the visitor can simply sign in.
  if (next.startsWith('/login')) {
    return NextResponse.redirect(`${origin}${next}`);
  }

  return NextResponse.redirect(`${origin}/forgot-password?error=invalid-link`);
}
