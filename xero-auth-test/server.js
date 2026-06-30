/**
 * Local test website for Xero multi-tenant invoice fetching.
 * ----------------------------------------------------------
 * Architecture (why a server exists at all):
 *   Browser  ->  THIS Node server  ->  Xero API
 *   The browser cannot call Xero directly (secret would leak + CORS blocked).
 *   This server is the ONLY thing that holds the token + secret. It:
 *     - reads/persists tokens.json
 *     - auto-refreshes the access token when it 401s (rotating refresh token)
 *     - attaches Authorization: Bearer + Xero-tenant-id on every Xero call
 *
 * Run:  node --env-file=.env server.js   then open http://localhost:8080
 *
 * The 5 buttons map to the 5 tenant IDs in TENANTS below (hard-coded, as asked).
 * Use /api/connections in the browser to discover tenant IDs after you connect
 * each org, then paste them into TENANTS.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const CLIENT_ID     = process.env.XERO_CLIENT_ID;
const CLIENT_SECRET = process.env.XERO_CLIENT_SECRET;
const PORT          = 8080;
const TOKEN_FILE    = path.join(__dirname, 'tokens.json');

// ---- HARD-CODED TENANTS (the 5 buttons) -----------------------------------
// Fill these in as you connect each org. id = tenantId from /api/connections.
// Buttons with an empty id just show "(not connected yet)".
const TENANTS = [
  { label: 'teesra',    id: '00dd4189-a775-439b-b508-e7a077854593' },
  { label: 'Again',     id: '459826f6-815b-4e70-8df7-7616747d2a13' },
  { label: 'Something', id: '8bd2ddb1-31f8-43ad-bbfe-9393c5070ffd' },
  { label: 'Chautha',   id: 'e299aa6f-1d10-4d6f-9b01-7ac1dad5cb12' },
];

// ---- Token manager --------------------------------------------------------
const basicAuth = () =>
  'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');

function loadTokens() {
  return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
}
function saveTokens(t) {
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2));
}

// Single-writer refresh guard: never run two refreshes at once (would break
// the rotating refresh-token chain). All callers await the same promise.
let refreshing = null;
async function refreshTokens() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const t = loadTokens();
    console.log('[token] refreshing access token...');
    const r = await fetch('https://identity.xero.com/connect/token', {
      method: 'POST',
      headers: { Authorization: basicAuth(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token }),
    });
    const nt = await r.json();
    if (!r.ok) throw new Error('refresh failed: ' + JSON.stringify(nt));
    saveTokens(nt);                       // persist the NEW (rotated) refresh token immediately
    console.log('[token] refreshed + persisted (refresh token rotated)');
    
    return nt;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// Call a Xero API path for a given tenant, auto-refreshing once on 401.
async function xeroGet(apiPath, tenantId) {
  let t = loadTokens();
  const doFetch = (accessToken) => fetch('https://api.xero.com' + apiPath, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Xero-tenant-id': tenantId,           // <-- selects WHICH org. The token is the same.
      Accept: 'application/json',
    },
  });

  let res = await doFetch(t.access_token);
  if (res.status === 401) {                 // access token expired -> refresh once and retry
    t = await refreshTokens();
    res = await doFetch(t.access_token);
  }
  const body = await res.json();
  return { status: res.status, body };
}

// ---- HTTP server ----------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // Serve the page
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(PAGE);
  }

  // List connected tenants (handy for discovering tenant IDs)
  if (url.pathname === '/api/connections') {
    try {
      const { status, body } = await xeroGet('/connections', '');
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: e.message }));
    }
  }

  // Fetch invoices for one tenant
  if (url.pathname === '/api/invoices') {
    const tenantId = url.searchParams.get('tenantId');
    if (!tenantId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'tenantId required (org not connected yet?)' }));
    }
    try {
      const { status, body } = await xeroGet('/api.xro/2.0/Invoices', tenantId);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: e.message }));
    }
  }

  res.writeHead(404); res.end('not found');
});

// /connections needs an empty tenant header; the helper above passes '' which
// Xero ignores for that endpoint. Fine.

server.listen(PORT, () =>
  console.log(`\nXero test site running:  http://localhost:${PORT}\n` +
              `(token auto-refreshes on expiry; buttons -> /api/invoices?tenantId=...)\n`));

// ---- Front-end (inlined so there are no extra files) ----------------------
const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Xero multi-tenant test</title>
<style>
  body{font-family:system-ui,Segoe UI,Arial;margin:2rem;max-width:1000px}
  h1{font-size:1.3rem}
  .btns{display:flex;gap:.5rem;flex-wrap:wrap;margin:1rem 0}
  button{padding:.6rem 1rem;font-size:1rem;border:1px solid #1976d2;background:#1976d2;
         color:#fff;border-radius:6px;cursor:pointer}
  button.alt{background:#fff;color:#1976d2}
  button:disabled{opacity:.4;cursor:not-allowed}
  #status{margin:.5rem 0;color:#555}
  table{border-collapse:collapse;width:100%;font-size:.9rem}
  th,td{border:1px solid #ddd;padding:.4rem .6rem;text-align:left}
  th{background:#f5f5f5}
  .muted{color:#888}
  pre{background:#f5f5f5;padding:1rem;overflow:auto}
</style></head>
<body>
  <h1>Xero multi-tenant invoice test</h1>
  <p class="muted">One token, 5 orgs. Each button sends the same Bearer token with a different
     <code>Xero-tenant-id</code> header.</p>
  <div class="btns" id="btns"></div>
  <button class="alt" onclick="loadConns()">Show connected tenants</button>
  <div id="status"></div>
  <div id="out"></div>
<script>
const TENANTS = ${JSON.stringify(TENANTS)};
const btns = document.getElementById('btns');
TENANTS.forEach(t => {
  const b = document.createElement('button');
  b.textContent = t.label + (t.id ? '' : ' (not connected)');
  b.disabled = !t.id;
  b.onclick = () => loadInvoices(t);
  btns.appendChild(b);
});
const status = m => document.getElementById('status').textContent = m;

async function loadInvoices(t){
  status('Fetching invoices for ' + t.label + ' ...');
  document.getElementById('out').innerHTML = '';
  const r = await fetch('/api/invoices?tenantId=' + encodeURIComponent(t.id));
  const data = await r.json();
  if(!r.ok){ status('Error: ' + (data.error || r.status)); return; }
  const invs = data.Invoices || [];
  status(t.label + ': ' + invs.length + ' invoice(s)  [HTTP ' + r.status + ']');
  if(!invs.length){ document.getElementById('out').innerHTML = '<p class=muted>No invoices in this org.</p>'; return; }
  const rows = invs.map(i => '<tr><td>'+(i.InvoiceNumber||'-')+'</td><td>'+(i.Type||'')+'</td><td>'+
     (i.Contact?.Name||'')+'</td><td>'+(i.Status||'')+'</td><td>'+(i.Total??'')+' '+(i.CurrencyCode||'')+
     '</td><td>'+(i.DateString||i.Date||'')+'</td></tr>').join('');
  document.getElementById('out').innerHTML =
    '<table><tr><th>Invoice #</th><th>Type</th><th>Contact</th><th>Status</th><th>Total</th><th>Date</th></tr>'+rows+'</table>';
}
async function loadConns(){
  status('Loading connected tenants...');
  const r = await fetch('/api/connections');
  const data = await r.json();
  document.getElementById('out').innerHTML = '<pre>'+JSON.stringify(data,null,2)+'</pre>';
  status('These are the tenantIds — paste them into TENANTS in server.js');
}
</script>
</body></html>`;
