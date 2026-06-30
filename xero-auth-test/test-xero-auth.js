/**
 * Xero OAuth2 feasibility test — multi-tenant + token rotation
 * --------------------------------------------------------------
 * Proves two things empirically:
 *   1. ONE refresh token covers MULTIPLE organisations (tenants)
 *      under the same Xero login  -> GET /connections returns 2+ tenants.
 *   2. Refresh-token rotation works: refreshing returns a NEW refresh
 *      token (single-use), and the new one can refresh again.
 *
 * No npm install needed. Node 18+ (uses built-in fetch, http, crypto).
 *
 * SETUP (see SETUP.md):
 *   - Create a Xero "Web app" at https://developer.xero.com/app/manage
 *   - Redirect URI must be EXACTLY:  http://localhost:8080/
 *   - Put Client ID / Secret below (or via env vars).
 *
 * RUN:
 *   node test-xero-auth.js
 * Then open the printed URL, log in, and TICK BOTH ORGANISATIONS on the
 * consent screen. Tokens are saved to tokens.json (gitignore it).
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ---- Config ---------------------------------------------------------------
const CLIENT_ID     = process.env.XERO_CLIENT_ID     || 'PASTE_CLIENT_ID_HERE';
const CLIENT_SECRET = process.env.XERO_CLIENT_SECRET || 'PASTE_CLIENT_SECRET_HERE';
const REDIRECT_URI  = 'http://localhost:8080/callback';
const PORT          = 8080;

// Scopes: offline_access is REQUIRED to get a refresh token at all.
// Minimal scopes to get past auth + prove multi-tenant.
// /connections needs NO accounting scope — just a valid token.
// (Add accounting.* back once auth is confirmed working.)
const SCOPES = (process.env.XERO_SCOPES || [
  'openid', 'profile', 'email',
  'offline_access',
].join(' '));

const TOKEN_FILE = path.join(__dirname, 'tokens.json');

// ---- Helpers --------------------------------------------------------------
const basicAuth = () =>
  'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');

function saveTokens(t) {
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2));
  console.log(`  -> tokens saved to ${TOKEN_FILE}`);
}

function decodeJwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString());
    return payload.exp ? new Date(payload.exp * 1000).toISOString() : 'n/a';
  } catch { return 'n/a'; }
}

// ---- Step 1: build auth URL & catch the redirect --------------------------
function authorize() {
  const state = crypto.randomBytes(16).toString('hex');
  const authUrl = 'https://login.xero.com/identity/connect/authorize?' +
    new URLSearchParams({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: SCOPES,
      state,
    });

  console.log('\n=== STEP 1: AUTHORIZE ===');
  console.log('Open this URL in your browser, log in, and TICK BOTH ORGS:\n');
  console.log(authUrl + '\n');

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (!req.url.startsWith('/callback')) { res.end('waiting...'); return; }
      const url = new URL(req.url, REDIRECT_URI);
      const code = url.searchParams.get('code');
      const returnedState = url.searchParams.get('state');
      // Ignore STALE callbacks (old links replayed from browser history) instead
      // of dying — keep listening for the one matching THIS run's state.
      if (returnedState !== state) {
        console.log('  (ignored a stale/mismatched callback — open the CURRENT url)');
        res.end('<h2>Stale link — please open the latest URL from the terminal.</h2>');
        return;
      }
      if (!code) { res.end('No code.'); return; }
      res.end('<h2>Done. You can close this tab and return to the terminal.</h2>');
      server.close();
      resolve(code);
    }).listen(PORT, () => console.log(`Listening on ${REDIRECT_URI} ...`));
  });
}

// ---- Step 2: exchange code for tokens -------------------------------------
async function exchangeCode(code) {
  console.log('\n=== STEP 2: EXCHANGE CODE FOR TOKENS ===');
  const r = await fetch('https://identity.xero.com/connect/token', {
    method: 'POST',
    headers: {
      Authorization: basicAuth(),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
    }),
  });
  const t = await r.json();
  if (!r.ok) throw new Error('Token exchange failed: ' + JSON.stringify(t));
  console.log('  access_token expires in:', t.expires_in, 'sec (~30 min)');
  console.log('  refresh_token present  :', !!t.refresh_token);
  console.log('  id_token exp           :', decodeJwtExp(t.id_token));
  saveTokens(t);
  return t;
}

// ---- Step 3: THE KEY TEST — list tenants for this ONE token ---------------
async function listConnections(accessToken) {
  console.log('\n=== STEP 3: GET /connections  (the multi-tenant proof) ===');
  const r = await fetch('https://api.xero.com/connections', {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  const conns = await r.json();
  if (!r.ok) throw new Error('connections failed: ' + JSON.stringify(conns));
  console.log(`  >>> ${conns.length} tenant(s) returned for this single token:`);
  conns.forEach((c, i) =>
    console.log(`      [${i + 1}] ${c.tenantName}  (tenantId=${c.tenantId}, type=${c.tenantType})`));
  if (conns.length >= 2) {
    console.log('  ✅ CONFIRMED: one refresh token spans multiple orgs (NOT like HubSpot).');
  } else {
    console.log('  ⚠️  Only 1 tenant. Re-run auth and tick a 2nd org to fully prove it.');
  }
  return conns;
}

// ---- Step 4: prove tenant targeting via Xero-tenant-id header -------------
async function callPerTenant(accessToken, conns) {
  console.log('\n=== STEP 4: ONE API CALL PER TENANT (same token, different header) ===');
  for (const c of conns) {
    const r = await fetch('https://api.xero.com/api.xro/2.0/Organisation', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Xero-tenant-id': c.tenantId,
        Accept: 'application/json',
      },
    });
    const data = await r.json();
    const name = data?.Organisations?.[0]?.Name ?? '(unknown)';
    console.log(`  ${c.tenantName} -> Organisation API says: "${name}"  [HTTP ${r.status}]`);
  }
}

// ---- Step 5: prove refresh-token rotation ---------------------------------
async function refresh(refreshToken) {
  console.log('\n=== STEP 5: REFRESH (proves rotation / single-use) ===');
  const r = await fetch('https://identity.xero.com/connect/token', {
    method: 'POST',
    headers: {
      Authorization: basicAuth(),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });
  const t = await r.json();
  if (!r.ok) throw new Error('Refresh failed: ' + JSON.stringify(t));
  const rotated = t.refresh_token !== refreshToken;
  console.log('  new access_token issued :', !!t.access_token);
  console.log('  refresh_token ROTATED   :', rotated,
    rotated ? '✅ (old one is now dead — must persist the new one)' : '❌');
  saveTokens(t);
  return t;
}

// ---- Orchestration --------------------------------------------------------
(async () => {
  if (CLIENT_ID.startsWith('PASTE')) {
    console.error('Set XERO_CLIENT_ID / XERO_CLIENT_SECRET (env or in-file) first. See SETUP.md');
    process.exit(1);
  }
  try {
    let tokens;
    // XERO_ADD_ORG=1 forces re-authorization (to connect an ADDITIONAL org to the
    // same user/app grant). After picking a 2nd org, /connections shows BOTH.
    const forceAuth = process.env.XERO_ADD_ORG === '1';
    // Reuse saved tokens if present (lets you re-run just the refresh test).
    if (fs.existsSync(TOKEN_FILE) && !forceAuth) {
      console.log('Found existing tokens.json — refreshing instead of full re-auth.');
      tokens = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
      tokens = await refresh(tokens.refresh_token); // also gives a fresh access token
    } else {
      if (forceAuth) console.log('XERO_ADD_ORG=1 — re-authorizing to connect ANOTHER org...');
      const code = await authorize();
      tokens = await exchangeCode(code);
    }

    const conns = await listConnections(tokens.access_token);
    await callPerTenant(tokens.access_token, conns);
    await refresh(tokens.refresh_token); // demonstrate rotation explicitly

    console.log('\n=== SUMMARY ===');
    console.log('Tenants on one token :', conns.length);
    console.log('Token model          : 1 user-connection token -> N orgs via Xero-tenant-id header');
    console.log('Refresh model        : 30-min access token, 60-day single-use rotating refresh token');
    console.log('\nDelete tokens.json to run a full fresh auth again.');
  } catch (e) {
    console.error('\nERROR:', e.message);
    process.exit(1);
  }
})();
