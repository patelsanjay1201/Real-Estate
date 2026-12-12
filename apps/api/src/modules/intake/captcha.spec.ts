import { NoCaptcha, TurnstileCaptcha } from './captcha';

const reply = (body: unknown) => jest.fn().mockResolvedValue({ json: () => Promise.resolve(body) }) as unknown as typeof fetch;

describe('CAPTCHA adapters', () => {
  it('reports "none" as not enabled, so the UI never claims a check that does not run', async () => {
    const c = new NoCaptcha();
    expect(c.enabled).toBe(false);
    expect(await c.verify()).toEqual({ ok: true });
  });

  it('passes a token Turnstile accepts, sending the secret and visitor address', async () => {
    const f = reply({ success: true });
    expect(await new TurnstileCaptcha('secret-x', f).verify('tok', '203.0.113.9')).toEqual({ ok: true });
    const body = (f as jest.Mock).mock.calls[0][1].body as URLSearchParams;
    expect(body.get('secret')).toBe('secret-x');
    expect(body.get('response')).toBe('tok');
    expect(body.get('remoteip')).toBe('203.0.113.9');
  });

  it('fails a missing or rejected token', async () => {
    const t = new TurnstileCaptcha('s', reply({ success: false, 'error-codes': ['invalid-input-response'] }));
    expect(await t.verify(undefined, undefined)).toEqual({ ok: false, reason: 'missing token' });
    expect(await t.verify('bad', undefined)).toEqual({ ok: false, reason: 'invalid-input-response' });
  });

  it('fails closed when Turnstile cannot be reached', async () => {
    const f = jest.fn().mockRejectedValue(new Error('network down')) as unknown as typeof fetch;
    expect(await new TurnstileCaptcha('s', f).verify('tok', undefined)).toEqual({ ok: false, reason: 'verification unavailable' });
  });
});
