# Xero Auth Feasibility Test — Setup Steps

Goal: prove (1) one refresh token spans multiple Xero organisations, and
(2) how access/refresh tokens behave for local automations.

## What you need to create

### 1. A Xero login with TWO organisations
You must have **2 orgs accessible under the same login** to prove the multi-tenant claim.
- Go to https://www.xero.com/ and sign up (free).
- Org #1: use the **Demo Company** (Settings → enable Demo Company) — counts as a tenant.
- Org #2: create a **free trial organisation** (or add another Demo/trial).
- Confirm both appear in your Xero org switcher (top-left dropdown) under the same login.

### 2. A Xero Developer app
1. Go to https://developer.xero.com/app/manage and sign in with the same login.
2. **New app** →
   - **App name**: `growtomation-auth-test` (anything)
   - **Integration type**: **Web app**
   - **Company or application URL**: `http://localhost:8080`
   - **Redirect URI**: `http://localhost:8080/callback`  ← must match EXACTLY
3. Create it, then open the app → **Configuration**:
   - Copy the **Client id**
   - **Generate a secret** → copy the **Client secret** (shown once)

> Scopes are requested by the script at runtime (`offline_access` etc.) — no
> scope config needed in the dashboard for the standard accounting API.

## Run the test

From this folder (`xero-auth-test/`):

```bash
# Option A: env vars (recommended — keeps secrets out of the file)
XERO_CLIENT_ID=xxxx XERO_CLIENT_SECRET=yyyy node test-xero-auth.js

# Option B: paste the values into test-xero-auth.js, then:
node test-xero-auth.js
```

1. The script prints an **authorize URL**. Open it in a browser.
2. Log in. On the consent screen, **tick BOTH organisations** (this is the
   whole point of the test).
3. Allow access. The browser redirects to localhost and the script continues.

## What proves what

| Step | What it proves |
|------|----------------|
| Step 3 `GET /connections` returns **2 tenants** | ONE token covers multiple orgs (Xero ≠ HubSpot) |
| Step 4 same token + different `Xero-tenant-id` header | how you target a specific org per API call |
| Step 5 `refresh_token` value **changes** after refresh | tokens rotate / are single-use → must persist the new one |

## Notes for the real automations
- **30-min** access token, **60-day** rotating refresh token.
- Persist tokens to shared storage; **only one process may refresh at a time**
  (concurrent refresh with the same token breaks the chain).
- New orgs added by the client **later** are NOT auto-included — re-consent needed.

`tokens.json` is written locally and is gitignored — it contains live secrets.
