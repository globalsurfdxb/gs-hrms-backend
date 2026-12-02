import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const appKey = process.env['DROPBOX_APP_KEY'];
const appSecret = process.env['DROPBOX_APP_SECRET'];
if (!appKey || !appSecret) {
  throw new Error('Set DROPBOX_APP_KEY and DROPBOX_APP_SECRET in your ignored local .env before running this command.');
}

const scopes = ['files.content.read', 'files.content.write', 'files.metadata.read', 'files.metadata.write'];
const authorize = new URL('https://www.dropbox.com/oauth2/authorize');
authorize.search = new URLSearchParams({
  client_id: appKey,
  response_type: 'code',
  token_access_type: 'offline',
  scope: scopes.join(' '),
}).toString();

console.log('Open this URL while signed in to the Dropbox account that should own HRMS files:');
console.log(authorize.toString());
console.log('\nApprove access, copy the authorization code Dropbox displays, and paste it below.');

const terminal = createInterface({ input: stdin, output: stdout });
try {
  const code = (await terminal.question('Authorization code: ')).trim();
  if (!code) throw new Error('No authorization code was entered.');

  const response = await fetch('https://api.dropbox.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: appKey,
      client_secret: appSecret,
    }),
  });
  if (!response.ok)
    throw new Error(`Dropbox token exchange failed with HTTP ${response.status}. Check the code and app permissions.`);
  const result = (await response.json()) as { refresh_token?: string };
  if (!result.refresh_token)
    throw new Error('Dropbox did not return a refresh token. Re-run authorization and approve offline access.');

  console.log('\nRefresh token (treat as a secret; do not commit it):');
  console.log(result.refresh_token);
  console.log('\nAdd it to Render as DROPBOX_REFRESH_TOKEN. Do not add the short-lived access token.');
} finally {
  terminal.close();
}
