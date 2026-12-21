// @ts-ignore
import Stripe from 'https://esm.sh/stripe@14.0.0?target=deno'
// @ts-ignore
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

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

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    status,
  })
}

/**
 * Turns a paid checkout session into an order.
 *
 * The browser calls this once Stripe reports the card payment as done. Nothing
 * the browser says is trusted: the PaymentIntent is fetched from Stripe and
 * must have succeeded, belong to this session and be for exactly the session's
 * total. Only then does `checkout_finalize` create the order, its lines and
 * the payment record, in one database transaction.
 *
 * If the stock hold ran out and the goods were sold meanwhile, the payment is
 * refunded and no order is created.
 *
 * Safe to call more than once — the Stripe webhook does the same job when the
 * buyer closes the tab before this request is made.
 */
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization') ?? ''

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    )

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) return json({ error: 'Unauthorized' }, 401)

    const { checkout_session_id } = await req.json()
    if (!checkout_session_id) return json({ error: 'checkout_session_id is required' }, 400)

    const { data: session } = await supabaseAdmin
      .from('checkout_sessions')
      .select('id, user_id, status, total, currency, payment_intent_id, order_id, order_number')
      .eq('id', checkout_session_id)
      .maybeSingle()

    if (!session || session.user_id !== user.id) {
      return json({ error: 'Checkout session not found' }, 404)
    }

    if (session.status === 'completed' && session.order_id) {
      return json({ order_id: session.order_id, order_number: session.order_number })
    }

    if (!session.payment_intent_id) {
      return json({ error: 'Payment has not been started for this checkout' }, 400)
    }

    const { data: settings } = await supabaseAdmin
      .from('payment_settings')
      .select('stripe_secret_key')
      .eq('id', 1)
      .single()

    const secretKey = settings?.stripe_secret_key || Deno.env.get('STRIPE_SECRET_KEY') || ''
    if (!secretKey) throw new Error('Stripe Secret Key is not configured')

    const stripe = new Stripe(secretKey, {
      httpClient: Stripe.createFetchHttpClient(),
      apiVersion: '2023-10-16',
    })

    const paymentIntent = await stripe.paymentIntents.retrieve(session.payment_intent_id)

    if (paymentIntent.metadata?.checkoutSessionId !== session.id) {
      return json({ error: 'Payment does not belong to this checkout' }, 400)
    }

    if (paymentIntent.status !== 'succeeded') {
      return json(
        { error: 'Payment has not been completed', payment_status: paymentIntent.status },
        402
      )
    }

    const expected = toMinorUnits(Number(session.total), session.currency)
    if (
      paymentIntent.amount_received !== expected ||
      String(paymentIntent.currency).toUpperCase() !== String(session.currency).toUpperCase()
    ) {
      console.error('Payment / checkout mismatch', {
        session: session.id,
        expected,
        received: paymentIntent.amount_received,
        currency: paymentIntent.currency,
      })
      return json({ error: 'Payment amount does not match this checkout' }, 400)
    }

    const { data: result, error: finalizeError } = await supabaseAdmin.rpc('checkout_finalize', {
      p_session_id: session.id,
      p_payment_intent_id: paymentIntent.id,
    })

    if (finalizeError) throw new Error(finalizeError.message)

    if (!result?.ok) {
      if (result?.code === 'OUT_OF_STOCK') {
        // Paid, but the goods are gone: give the money back, create no order.
        await stripe.refunds.create(
          { payment_intent: paymentIntent.id },
          { idempotencyKey: `refund-${session.id}` }
        )
        await supabaseAdmin
          .from('checkout_sessions')
          .update({ status: 'refunded' })
          .eq('id', session.id)
          .eq('status', 'failed')

        return json(
          {
            error:
              'Some items sold out while your payment was processing. Your payment has been refunded in full.',
            code: 'OUT_OF_STOCK',
            refunded: true,
          },
          409
        )
      }
      return json({ error: 'Could not complete this checkout', code: result?.code }, 400)
    }

    // Pay the suppliers their share. A problem here never undoes a paid order:
    // the split stays pending and an admin can release it.
    let transfersOk = true
    if (!result.already_completed) {
      try {
        const res = await fetch(
          `${Deno.env.get('SUPABASE_URL')}/functions/v1/process-order-transfers`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: authHeader,
              apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
            },
            body: JSON.stringify({
              order_id: result.order_id,
              payment_intent_id: paymentIntent.id,
            }),
          }
        )
        transfersOk = res.ok
        if (!res.ok) console.error('process-order-transfers failed:', await res.text())
      } catch (err) {
        transfersOk = false
        console.error('process-order-transfers could not be reached:', err)
      }
    }

    return json({
      order_id: result.order_id,
      order_number: result.order_number,
      transfers_ok: transfersOk,
    })
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    return json({ error: errorMessage }, 400)
  }
})
