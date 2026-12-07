export const MAIL_VARS = { RESEND_API_KEY: 're_test_not_a_real_key', MAIL_FROM: 'Rukoo test <codes@example.com>' };

export class FakeResend {
  sent = [];
  keys = [];
  failOnce = false;

  async handle(request) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/emails') return new Response(null, { status: 404 });
    if (request.headers.get('authorization') !== `Bearer ${MAIL_VARS.RESEND_API_KEY}`) return new Response(null, { status: 401 });
    const body = await request.json();
    if (!Array.isArray(body.to) || body.to.length !== 1 || !['from', 'subject', 'text', 'html'].every(k => typeof body[k] === 'string')) {
      return Response.json({ name: 'validation_error' }, { status: 422 });
    }
    this.keys.push(request.headers.get('idempotency-key'));
    if (this.failOnce) {
      this.failOnce = false;
      return Response.json({ name: 'rate_limit_exceeded' }, { status: 429, headers: { 'retry-after': '0' } });
    }
    this.sent.push(body);
    return Response.json({ id: crypto.randomUUID() });
  }

  lastText(email) { return this.sent.filter(message => message.to.includes(email)).at(-1)?.text; }
  code(email) { return this.lastText(email)?.match(/^\d{6}$/m)?.[0]; }
  token(email) { return this.lastText(email)?.match(/^[A-Za-z0-9_-]{43}$/m)?.[0]; }
}

// Intercept only the mail transport. Worker and Durable Object calls still run through the test runtime.
export function installFakeResend(fake) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input;
    return new URL(url).origin === 'https://api.resend.com' ? fake.handle(new Request(input, init)) : real(input, init);
  };
  return () => { globalThis.fetch = real; };
}
