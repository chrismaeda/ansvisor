import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../messages/en.json';

/**
 * Forgot password: the reset email leads to the page where a new password is
 * chosen. /auth/confirm verifies the email's link and then sends the person
 * to `redirectTo`, so `redirectTo` is that page itself. Set to /auth/confirm,
 * the second hop arrives without the token and ends on sign-in.
 */

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const auth = vi.hoisted(() => ({
  resetPasswordForEmail: vi.fn(async (email: string, options: unknown) => {
    void email;
    void options;
    return { data: {}, error: null };
  }),
}));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth }) }));

const { ForgotPasswordForm } = await import('./forgot-password-form');

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com/');
  auth.resetPasswordForEmail.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
});

describe('ForgotPasswordForm', () => {
  it('sends the reset email on to /reset-password', async () => {
    act(() =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <ForgotPasswordForm />
        </NextIntlClientProvider>,
      ),
    );
    const input = container.querySelector<HTMLInputElement>('#email')!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      set.call(input, 'ada@example.com');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('ada@example.com', {
      redirectTo: 'https://app.example.com/reset-password',
    });
  });
});
