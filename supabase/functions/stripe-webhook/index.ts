// @ts-ignore
import Stripe from 'https://esm.sh/stripe@14.0.0?target=deno'
// @ts-ignore
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

declare const Deno: any;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, stripe-signature',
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
 * Stripe Webhook handler.
 *
 *  - `account.updated`: keeps `suppliers.stripe_onboarding_complete` synced
 *    whenever Stripe activates or restricts a supplier's Express account.
 *  - `payment_intent.succeeded`: creates the order for a paid checkout session
 *    when the buyer's browser never got to ask for it (closed tab, lost
 *    connection). Does the same checks as `complete-checkout`.
 */
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const { data: settings } = await supabaseAdmin
      .from('payment_settings')
      .select('stripe_secret_key')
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

    const rawBody = await req.text()
    const signature = req.headers.get('stripe-signature')
    const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET') || ''

    let event: any
    if (webhookSecret && signature) {
      event = await stripe.webhooks.constructEventAsync(rawBody, signature, webhookSecret)
    } else {
      event = JSON.parse(rawBody)
    }

    if (event.type === 'account.updated') {
      const account = event.data?.object
      if (account?.id) {
        const transfersActive = account.capabilities?.transfers === 'active'
        const isComplete = Boolean(
          account.details_submitted && (transfersActive || account.payouts_enabled)
        )

        await supabaseAdmin
          .from('suppliers')
          .update({ stripe_onboarding_complete: isComplete })
          .eq('stripe_account_id', account.id)
      }
    }

    if (event.type === 'payment_intent.succeeded' && event.data?.object?.id) {
      // Never act on the event body alone (the signature check above is
      // skipped when no webhook secret is set): ask Stripe for the real thing.
      const paymentIntent = await stripe.paymentIntents.retrieve(event.data.object.id)
      const sessionId = paymentIntent.metadata?.checkoutSessionId

      if (sessionId && paymentIntent.status === 'succeeded') {
        const { data: session } = await supabaseAdmin
          .from('checkout_sessions')
          .select('id, status, total, currency, payment_intent_id')
          .eq('id', sessionId)
          .maybeSingle()

        const matches =
          session &&
          session.status !== 'completed' &&
          session.payment_intent_id === paymentIntent.id &&
          paymentIntent.amount_received === toMinorUnits(Number(session.total), session.currency) &&
          String(paymentIntent.currency).toUpperCase() === String(session.currency).toUpperCase()

        if (matches) {
          const { data: result, error: finalizeError } = await supabaseAdmin.rpc(
            'checkout_finalize',
            { p_session_id: session.id, p_payment_intent_id: paymentIntent.id }
          )

          if (finalizeError) throw new Error(finalizeError.message)

          if (result?.ok && !result.already_completed) {
            const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
            try {
              const res = await fetch(
                `${Deno.env.get('SUPABASE_URL')}/functions/v1/process-order-transfers`,
                {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${serviceKey}`,
                    apikey: serviceKey,
                  },
                  body: JSON.stringify({
                    order_id: result.order_id,
                    payment_intent_id: paymentIntent.id,
                  }),
                }
              )
              if (!res.ok) console.error('process-order-transfers failed:', await res.text())
            } catch (err) {
              console.error('process-order-transfers could not be reached:', err)
            }
          } else if (result?.code === 'OUT_OF_STOCK') {
            // Paid, but the goods are gone: refund, create no order.
            await stripe.refunds.create(
              { payment_intent: paymentIntent.id },
              { idempotencyKey: `refund-${session.id}` }
            )
            await supabaseAdmin
              .from('checkout_sessions')
              .update({ status: 'refunded' })
              .eq('id', session.id)
              .eq('status', 'failed')
          }
        }
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    return new Response(JSON.stringify({ error: errorMessage }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    })
  }
})
