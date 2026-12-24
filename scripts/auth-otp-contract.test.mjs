import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [backend, indexHtml, main, confirmationTemplate, recoveryTemplate, supabaseConfig] = await Promise.all([
  readFile(new URL('../www/src/backend.js', import.meta.url), 'utf8'),
  readFile(new URL('../www/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../www/src/main.js', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/templates/confirmation.html', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/templates/recovery.html', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/config.toml', import.meta.url), 'utf8')
]);

test('signup uses Supabase email signup and a six-digit signup OTP only', () => {
  assert.match(backend, /supabase\.auth\.signUp\(/);
  assert.match(backend, /supabase\.auth\.verifyOtp\([\s\S]*?type:\s*'signup'/);
  assert.ok(backend.includes(String.raw`if (!/^\d{6}$/.test(cleanToken))`));
  assert.match(backend, /supabase\.auth\.resend\(\{[\s\S]*?type:\s*'signup'[\s\S]*?emailRedirectTo: AUTH_REDIRECT_URL/);
  assert.match(confirmationTemplate, /\{\{\s*\.Token\s*\}\}/);
  assert.doesNotMatch(confirmationTemplate, /\{\{\s*\.ConfirmationURL\s*\}\}/);
  assert.match(supabaseConfig, /\[auth\.email\]/);
  assert.match(supabaseConfig, /otp_length = 6/);
  assert.match(supabaseConfig, /otp_expiry = 3600/);
  assert.match(supabaseConfig, /\[auth\.email\.template\.confirmation\]/);
  assert.match(indexHtml, /id="signup-otp-input"[^>]*maxlength="6"[^>]*minlength="6"/);
  assert.match(indexHtml, /id="signup-otp-input"[^>]*inputmode="numeric"/);
  assert.match(indexHtml, /replace\(\/\[\^0-9\]\/g, ''\)\.slice\(0, 6\)/);
  assert.match(indexHtml, /Enter the complete 6-digit code/);
  assert.match(indexHtml, /window\.FaceHUB\.api\.verifySignupOtp\(/);
  assert.match(indexHtml, /window\.FaceHUB\.api\.resendSignupOtp\(/);
});

test('password recovery verifies a six-digit recovery OTP before updating password', () => {
  assert.match(backend, /supabase\.auth\.resetPasswordForEmail\(/);
  assert.match(backend, /redirectTo: AUTH_REDIRECT_URL/);
  assert.match(indexHtml, /id="recovery-resend-otp-btn"/);
  assert.match(indexHtml, /async function resendPasswordResetCode\(\)/);
  assert.match(backend, /supabase\.auth\.verifyOtp\([\s\S]*?type:\s*'recovery'/);
  assert.ok(backend.includes(String.raw`if (!/^\d{6}$/.test(cleanToken))`));
  assert.match(backend, /supabase\.auth\.updateUser\(\{\s*password:/);
  assert.match(backend, /verifiedRecoveryUserId/);
  assert.match(backend, /export async function sendPasswordReset\(email\) \{\s*\/\/[\s\S]*?verifiedRecoveryUserId = null;\s*const normalizedEmail/);
  assert.match(backend, /export async function verifyPasswordResetOtp\(email, token\) \{\s*\/\/[\s\S]*?verifiedRecoveryUserId = null;\s*const normalizedEmail/);
  assert.match(backend, /verifiedRecoveryUserId = null;\s*const \{ error \} = await supabase\.auth\.updateUser\(\{ password: cleanPassword \}\)/);
  assert.match(backend, /export async function signIn\(\{ email, password \}\) \{\s*\/\/[\s\S]*?verifiedRecoveryUserId = null;/);
  assert.match(backend, /sessionData\.session\?\.user\?\.id !== verifiedRecoveryUserId/);
  assert.match(recoveryTemplate, /\{\{\s*\.Token\s*\}\}/);
  assert.doesNotMatch(recoveryTemplate, /\{\{\s*\.ConfirmationURL\s*\}\}/);
  assert.match(supabaseConfig, /\[auth\.email\.template\.recovery\]/);
  assert.match(indexHtml, /verifyButton\.textContent = 'Verifying\.\.\.'/);
  assert.match(indexHtml, /id="recovery-otp-input"[^>]*maxlength="6"[^>]*minlength="6"/);
  assert.match(indexHtml, /id="recovery-otp-input"[^>]*inputmode="numeric"/);
  assert.match(indexHtml, /Enter the complete 6-digit reset code/);
  assert.match(indexHtml, /window\.FaceHUB\.api\.verifyPasswordResetOtp\(/);
  assert.match(indexHtml, /if\s*\(!passwordResetVerified\)/);
  assert.match(indexHtml, /window\.FaceHUB\.api\.updatePassword\(password\)/);
});

test('login remains on the existing Supabase password-login path', () => {
  assert.match(backend, /export async function signIn\(\{ email, password \}\)/);
  assert.match(backend, /supabase\.auth\.signInWithPassword\(/);
  assert.match(indexHtml, /window\.FaceHUB\.api\.signIn\(\{ email, password \}\)/);
});

test('the targeted auth implementation does not import or call Firebase Auth', () => {
  for (const [name, source] of [['backend', backend], ['login UI', indexHtml]]) {
    assert.doesNotMatch(source, /firebase\/auth|firebase\.auth\(|getAuth\(|signInWithPopup\(|createUserWithEmailAndPassword\(|sendPasswordResetEmail\(/i, name);
  }
  // Firebase messaging/native push integration remains present and untouched in the app entrypoint.
  assert.match(main, /initializePushListeners/);
  assert.match(main, /syncPushRegistration/);
});
