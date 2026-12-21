// @ts-ignore
import Stripe from 'https://esm.sh/stripe@14.0.0?target=deno'
// @ts-ignore
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Declare Deno locally to prevent TypeScript errors in the editor
declare const Deno: any;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const ZERO_DECIMAL = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV',
  'XAF', 'XOF', 'XPF',
])
const THREE_DECIMAL = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND'])

/** An amount in major units -> the integer Stripe expects for that currency. */
function toMinorUnits(amount: number, currency: string): number {
  const code = currency.toUpperCase()
  if (ZERO_DECIMAL.has(code)) return Math.round(amount)
  if (THREE_DECIMAL.has(code)) return Math.round(amount * 100) * 10
  return Math.round(amount * 100)
}

/**
 * Creates a Stripe PaymentIntent on the Platform account using Stripe Connect's
 * Separate Charges and Transfers pattern (`transfer_group`).
 *
 * Why Separate Charges and Transfers instead of Destination Charges:
 *  - Supports BOTH single-supplier AND multi-supplier carts seamlessly
 *  - Keeps Platform Commission (default 11% retail / 6% B2B, or Super Admin custom rate)
 *    + VAT safely on the Platform account
 *  - Transfers each supplier's exact (Items Net + Shipping Fee) immediately after
 *    payment confirmation via `process-order-transfers` using `source_transaction`
 *  - Never blocks checkout if a supplier hasn't finished Stripe Connect onboarding
 *    yet (records their split as pending for 1-click Admin release once connected).
 *
 * Two ways in:
 *  - `checkout_session_id` (current): the amount, currency and order number are
 *    read from the server's own checkout session (see `checkout_begin`), so the
 *    browser cannot influence what is charged.
 *  - `amount` + `currency` (legacy): what app versions released before the
 *    server-side checkout still send. Kept only until those versions are retired.
 */
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      {
        global: { headers: { Authorization: req.headers.get('Authorization')! } },
      }
    )

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const { data: settings } = await supabaseAdmin
      .from('payment_settings')
      .select('stripe_secret_key, retail_commission_rate, b2b_commission_rate')
      .eq('id', 1)
      .single()

    const secretKey = settings?.stripe_secret_key || Deno.env.get('STRIPE_SECRET_KEY') || ''

    if (!secretKey) {
      throw new Error('Stripe Secret Key is not configured')
    }

    const stripe = new Stripe(secretKey, {
      httpClient: Stripe.createFetchHttpClient(),
      apiVersion: '2023-10-16',
    })

    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 401,
      })
    }

    const body = await req.json()

    // ── Server-priced checkout ────────────────────────────────────────────
    if (body.checkout_session_id) {
      const { data: session } = await supabaseAdmin
        .from('checkout_sessions')
        .select('id, user_id, status, total, currency, order_number, payment_intent_id, expires_at')
        .eq('id', body.checkout_session_id)
        .maybeSingle()

      if (!session || session.user_id !== user.id) {
        return new Response(JSON.stringify({ error: 'Checkout session not found' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 404,
        })
      }

      if (session.status !== 'open' || new Date(session.expires_at).getTime() <= Date.now()) {
        return new Response(
          JSON.stringify({
            error: 'This checkout has expired. Please review your cart and try again.',
            code: 'SESSION_EXPIRED',
          }),
          {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 409,
          }
        )
      }

      const sessionAmount = toMinorUnits(Number(session.total), session.currency)
      if (!Number.isFinite(sessionAmount) || sessionAmount <= 0) {
        throw new Error('Invalid checkout total')
      }

      // A retry (for example after a declined card) reuses the same intent.
      let intent: any = null
      if (session.payment_intent_id) {
        const existing = await stripe.paymentIntents.retrieve(session.payment_intent_id)
        if (
          existing.amount === sessionAmount &&
          ['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(
            existing.status
          )
        ) {
          intent = existing
        }
      }

      if (!intent) {
        intent = await stripe.paymentIntents.create(
          {
            amount: sessionAmount,
            currency: String(session.currency).toLowerCase(),
            payment_method_types: ['card'],
            transfer_group: session.order_number,
            metadata: {
              userId: user.id,
              orderNumber: session.order_number,
              checkoutSessionId: session.id,
            },
          },
          { idempotencyKey: `checkout-${session.id}-${session.payment_intent_id ?? 'first'}` }
        )

        // Give the buyer time to finish paying (3-D Secure and so on).
        await supabaseAdmin
          .from('checkout_sessions')
          .update({
            payment_intent_id: intent.id,
            expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          })
          .eq('id', session.id)
          .eq('status', 'open')
      }

      return new Response(
        JSON.stringify({
          clientSecret: intent.client_secret,
          paymentIntentId: intent.id,
          transferGroup: session.order_number,
        }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 200,
        }
      )
    }

    // ── Legacy: amount supplied by the app ────────────────────────────────
    // Switched off with the DISABLE_LEGACY_CHECKOUT secret once no app version
    // that needs it is in use (see supabase/manual/lockdown_legacy_checkout.sql).
    if (Deno.env.get('DISABLE_LEGACY_CHECKOUT') === 'true') {
      return new Response(
        JSON.stringify({
          error: 'This version of the app can no longer place orders. Please update the app.',
          code: 'UPDATE_REQUIRED',
        }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 426,
        }
      )
    }

    const { amount, currency, supplier_id, is_b2b, order_number } = body

    if (!amount || !currency) {
      return new Response(JSON.stringify({ error: 'Amount and currency are required' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400,
      })
    }

    const amountCents = toMinorUnits(Number(amount), String(currency))
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      return new Response(JSON.stringify({ error: 'Invalid payment amount' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400,
      })
    }

    let isWholesale = Boolean(is_b2b)
    if (is_b2b === undefined) {
      const { data: userProfile } = await supabaseAdmin
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .maybeSingle()
      isWholesale = userProfile?.role === 'b2b'
    }

    const defaultRetailPct = Number(settings?.retail_commission_rate ?? 11)
    const defaultB2bPct = Number(settings?.b2b_commission_rate ?? 6)
    const platformPct = isWholesale ? defaultB2bPct : defaultRetailPct
    const transferGroup =
      typeof order_number === 'string' && order_number.trim()
        ? order_number.trim()
        : `ORD-${Date.now()}`

    const paymentIntent = await stripe.paymentIntents.create({
      amount: amountCents,
      currency: String(currency).toLowerCase(),
      payment_method_types: ['card'],
      transfer_group: transferGroup,
      metadata: {
        userId: user.id,
        orderNumber: transferGroup,
        supplierId: supplier_id || 'multi_or_platform',
        orderType: isWholesale ? 'wholesale' : 'retail',
        defaultPlatformFeeRate: `${platformPct}%`,
      },
    })

    return new Response(
      JSON.stringify({
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        transferGroup,
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      }
    )
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    return new Response(JSON.stringify({ error: errorMessage }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    })
  }
})
