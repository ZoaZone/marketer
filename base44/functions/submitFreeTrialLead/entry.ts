import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

// submitFreeTrialLead — notifies the team of a new Free Trial signup from
// the public FreeTrial page. That page is anonymous (visitors aren't signed
// in), so it can't call sendEmailFallback (which requires a session) — this
// is the equivalent unauthenticated path, modelled on submitBetaRequest:
// rate-limited by IP, fixed recipient (no open-relay risk), Resend/SendGrid
// rather than Base44's own SendEmail (which can't send to external
// addresses reliably and fails outright while integration credits are
// exhausted).
//
// Previously this page called base44.integrations.Core.SendEmail directly
// from the browser and swallowed any error — so every free-trial lead
// notification has been silently failing since the integration-credit pool
// ran out. Nothing alerted anyone to this.

// Copied from base44/_shared/rateLimit.block.ts — keep in sync by hand.
// ── BEGIN RATE LIMIT BLOCK ──────────────────────────────────────────────
function getClientIp(req: Request): string {
  const h = req.headers;
  return (
    h.get('cf-connecting-ip') ||
    h.get('x-real-ip') ||
    (h.get('x-forwarded-for') || '').split(',')[0].trim() ||
    'unknown'
  );
}

async function checkRateLimit(base44: any, bucket: string, limit: number, windowMs: number): Promise<boolean> {
  const windowIndex = Math.floor(Date.now() / windowMs);
  const key = `${bucket}:${windowIndex}`;
  try {
    const rows = await base44.asServiceRole.entities.RateLimitCounter.filter({ key });
    const row = rows?.[0];
    if (!row) {
      await base44.asServiceRole.entities.RateLimitCounter.create({ key, count: 1 });
      return true;
    }
    if (row.count >= limit) return false;
    await base44.asServiceRole.entities.RateLimitCounter.update(row.id, { count: row.count + 1 });
    return true;
  } catch (e) {
    console.warn('checkRateLimit: entity read/write failed, allowing request:', (e as Error).message);
    return true;
  }
}
// ── END RATE LIMIT BLOCK ────────────────────────────────────────────────

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const RECIPIENT = 'care@digitalstudios.app';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  try {
    const base44 = createClientFromRequest(req);
    const ip = getClientIp(req);

    // 10 submissions per IP per hour is plenty for a real signup flow and
    // useless as a spam/notification-flood vector.
    const allowed = await checkRateLimit(base44, `free-trial-lead:${ip}`, 10, 60 * 60 * 1000);
    if (!allowed) {
      return Response.json({ error: 'Too many submissions. Please try again later.' }, { status: 429, headers: CORS });
    }

    const profile = await req.json().catch(() => ({}));
    const business_name = String(profile?.business_name || '').trim();
    const email = String(profile?.email || '').trim();
    if (!business_name || !email) {
      return Response.json({ error: 'business_name and email are required' }, { status: 400, headers: CORS });
    }

    const subject = `New Free Trial Profile: ${business_name}`;
    const plainText = [
      `Business: ${business_name}`,
      `Owner: ${profile?.owner_name || ''}`,
      `Email: ${email}`,
      `Phone: ${profile?.phone || ''}`,
      `Industry: ${profile?.industry || ''}`,
      `Website: ${profile?.website || ''}`,
      `Tagline: ${profile?.tagline || ''}`,
      `Description: ${profile?.description || ''}`,
    ].join('\n');

    let sent = false;

    const resendKey = Deno.env.get('RESEND_API_KEY');
    if (resendKey) {
      const fromEmail = Deno.env.get('RESEND_FROM_EMAIL') || 'noreply@digitalstudios.app';
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + resendKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: `digitalstudios.app <${fromEmail}>`,
            to: [RECIPIENT],
            subject,
            text: plainText,
          }),
        });
        sent = res.ok;
        if (!sent) console.warn('[submitFreeTrialLead] Resend failed:', await res.text().catch(() => ''));
      } catch (e) {
        console.warn('[submitFreeTrialLead] Resend threw:', (e as Error)?.message);
      }
    }

    if (!sent) {
      const sgKey = Deno.env.get('SENDGRID_API_KEY');
      if (sgKey) {
        const sgFromEmail = Deno.env.get('SENDGRID_FROM_EMAIL') || 'noreply@digitalstudios.app';
        try {
          const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + sgKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              personalizations: [{ to: [{ email: RECIPIENT }] }],
              from: { email: sgFromEmail, name: 'digitalstudios.app' },
              subject,
              content: [{ type: 'text/plain', value: plainText }],
            }),
          });
          sent = res.ok;
          if (!sent) console.warn('[submitFreeTrialLead] SendGrid failed:', await res.text().catch(() => ''));
        } catch (e) {
          console.warn('[submitFreeTrialLead] SendGrid threw:', (e as Error)?.message);
        }
      }
    }

    if (!sent) {
      // Last resort: Base44 built-in. Spends integration credits and will
      // fail outright while the pool is exhausted, same as the old behaviour.
      try {
        await base44.asServiceRole.integrations.Core.SendEmail({ to: RECIPIENT, subject, body: plainText });
        sent = true;
      } catch (e) {
        console.warn('[submitFreeTrialLead] Base44 SendEmail also failed:', (e as Error)?.message);
      }
    }

    if (!sent) {
      return Response.json({ error: 'No email provider available or all providers failed.' }, { status: 502, headers: CORS });
    }

    return Response.json({ success: true }, { headers: CORS });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500, headers: CORS });
  }
});
