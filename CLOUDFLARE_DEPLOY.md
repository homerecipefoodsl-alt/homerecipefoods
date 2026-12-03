# Cloudflare Deployment Guide (Home Recipe Foods)

Home Recipe Foods compiles to a static React + Vite single-page application (`dist/`) paired with a lightweight Cloudflare Worker (`worker/index.ts`) for `/api/*` routes (AI concierge via Gemini API, R2 media endpoints `/api/media/*`, R2 catalog & CMS JSON store endpoints `/api/store/*` and `/api/admin/store/*`, `/api/auth/session-init`, `/api/admin/*`, `/api/health`, `/robots.txt`, `/sitemap.xml`) and SPA routing fallback.

All authentication and PII collections connect to Firebase project **`homerecipefoods`** (Firestore DB: `ai-studio-8e160dd1-e90f-4eac-89d5-fbd11fce8ac3`), while product & catalog images **and** non-PII catalog/CMS collections (`store-data/<collection>.json`) are persisted primarily in **Cloudflare R2** (`home-recipe-foods-images` via the `PRODUCT_IMAGES` Worker binding) with images served via **`https://images.homerecipefoods.com.bd`**.

---

## Architecture Overview

- **Frontend Build Output**: `dist/` (built via `npm run build` or `bun run build`)
- **Cloudflare Workers Static Assets**: Configured in `wrangler.jsonc` (`"name": "homerecipefoods"`) with `not_found_handling: "single-page-application"` so `/`, `/products`, `/outlets`, `/showrooms`, `/about`, `/contact`, `/complaint`, `/admin`, `/mahmud`, and `/mahmud/dashboard` all serve cleanly without `_redirects` infinite-loop errors.
- **Secret Isolation**: `FIREBASE_SERVICE_ACCOUNT_JSON` and `GEMINI_API_KEY` are stored **only** as Cloudflare Worker secrets (`wrangler secret put ...`) and never bundled into `dist/`.

---

## Option A: Deploy to Cloudflare Workers Static Assets (Recommended)

### 1. Public Firebase Web Config
`firebase-applet-config.json` is bundled automatically for **`homerecipefoods`** (`ai-studio-8e160dd1-e90f-4eac-89d5-fbd11fce8ac3`). Ensure Cloudflare Workers build settings do **not** contain stale `VITE_FIREBASE_*` overrides from any old project. Optional explicit overrides:

```env
VITE_FIREBASE_API_KEY="AIzaSyALirhFTopDUiKLdvdtsUN3iCsBe5wmqUg"
VITE_FIREBASE_AUTH_DOMAIN="homerecipefoods.firebaseapp.com"
VITE_FIREBASE_PROJECT_ID="homerecipefoods"
VITE_FIREBASE_MESSAGING_SENDER_ID="45658754633"
VITE_FIREBASE_APP_ID="1:45658754633:web:b68d9de55ba69079bc3998"
VITE_FIREBASE_FIRESTORE_DATABASE_ID="ai-studio-8e160dd1-e90f-4eac-89d5-fbd11fce8ac3"
```

### 2. Build & Deploy (Cloudflare Workers Builds / GitHub CI)
```bash
npm ci
npm run build
npx wrangler deploy
```
(Or with Bun: `bun install --frozen-lockfile && bun run build && npx wrangler deploy`.)
Verify that `dist/index.html` and `dist/assets/*` were generated cleanly (without `_redirects`).

### 3. Cloudflare D1 Database & R2 Media Bucket Bindings
`wrangler.jsonc` sets `"keep_vars": true` (which only preserves Variables/Secrets — **not** resource bindings unless listed in `wrangler.jsonc`).
1. **D1 Database (`DB`)**: Add your Cloudflare D1 database binding inside `wrangler.jsonc` so `wrangler deploy` never detaches Dashboard-added D1 bindings on deploy:
   ```jsonc
   "d1_databases": [
     {
       "binding": "DB",
       "database_name": "your-d1-database-name",
       "database_id": "your-d1-database-uuid"
     }
   ]
   ```
   Apply migrations once (`0001_initial_schema.sql`, `0002_indexes.sql`), and verify `https://homerecipefoods.com.bd/api/health` returns `"d1Bound": true`.
2. **R2 Bucket (`PRODUCT_IMAGES`)**: In **Cloudflare Dashboard → R2 Object Storage → `home-recipe-foods-images`** (APAC), connect custom domain **`images.homerecipefoods.com.bd`** (`*.r2.dev` disabled) and keep `PRODUCT_IMAGES` bound to `home-recipe-foods-images`.

### 4. Configure Secrets (One-Time)
Upload your `SESSION_SECRET` (random 32+ char string for HMAC-SHA256 admin cookies), Gemini API key, and optional Firebase Service Account JSON as Worker Secrets:

```bash
npx wrangler login
npx wrangler secret put SESSION_SECRET
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON
npx wrangler deploy
```

---

## Option B: Deploy Static Frontend via Cloudflare Pages

If deploying via Cloudflare Pages Git integration:
1. **Build command**: `npm run build`
2. **Build output directory**: `dist`
3. **Environment variables (Optional overrides)**:
   By default `firebase-applet-config.json` connects to `homerecipefoods`. If overriding per environment, add `VITE_FIREBASE_*` variables from `FIREBASE_SETUP.md`.
4. Route `/api/*` to the included `worker/index.ts` so `/api/media/*`, `/api/admin/*`, and AI Assistant endpoints remain protected and bound to `PRODUCT_IMAGES`.
5. Add your custom domains (`homerecipefoods.com.bd`, `www.homerecipefoods.com.bd`) to **Firebase Console → Authentication → Settings → Authorized domains**.

---

## Post-Deployment Verification Checklist

After deploying, verify the following URLs on your live Cloudflare domain (`https://homerecipefoods.com.bd`):

1. `GET /api/health` → Returns `{"ok":true,"brand":"Home Recipe Foods","runtime":"cloudflare-worker","firebaseProjectId":"homerecipefoods","r2MediaBound":true}`
2. `GET /api/media/health` → Returns `{"ok":true,"provider":"cloudflare-r2","bindingName":"PRODUCT_IMAGES","bucketName":"home-recipe-foods-images","bindingActive":true}`
3. `GET /` → Loads dynamic homepage storefront with Bengali + English content and zero console errors
4. `GET /products` & direct refresh (`F5`) → Resolves cleanly to the Products catalog
5. `GET /mahmud` → Displays **Home Recipe Foods — Admin & Manager Login** (Email/Username + Password only; no social login)
6. `GET /mahmud/dashboard` while logged out → Immediately redirects to `/mahmud`
7. `GET /admin` → Displays the branded 404 Not Found page
8. `GET /robots.txt` → Confirms `Disallow: /mahmud`
