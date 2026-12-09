# Jualokal Deployment Operations Runbook

Production runs on Google Cloud Run (`jualokal-prod` in `asia-southeast2`, project `jualokal-class-demo`) behind the `jualokal` Cloudflare Worker reverse proxy on `https://jualokal.com`. Staging runs on `jualokal-staging` in `asia-southeast2` backed by the isolated Firebase project `jualokal-staging`.

## GitHub Actions Configuration

Configure these non-secret GitHub Actions **Variables** (repository or `production` environment) and **Secret** before running `.github/workflows/deploy.yml`:

| Name | Scope | Type | Value |
| --- | --- | --- | --- |
| `GCP_PROJECT_ID` | Repository | Variable | `jualokal-class-demo` |
| `GAR_REPOSITORY` | Repository | Variable | Artifact Registry repo name in `asia-southeast2` |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Repository | Variable | Full WIF provider resource name |
| `GCP_DEPLOY_SERVICE_ACCOUNT` | Repository | Variable | GitHub Actions deployer service account email |
| `STAGING_RUNTIME_SERVICE_ACCOUNT` | Repository | Variable | Cloud Run runtime SA for `jualokal-staging` |
| `STAGING_VITE_FIREBASE_PROJECT_ID` | Repository | Variable | `jualokal-staging` |
| `STAGING_VITE_FIREBASE_API_KEY` | Repository | Variable | Staging Firebase web API key |
| `STAGING_VITE_FIREBASE_AUTH_DOMAIN` | Repository | Variable | Staging Firebase auth domain |
| `STAGING_VITE_FIREBASE_APP_ID` | Repository | Variable | Staging Firebase web app ID |
| `PROD_RUNTIME_SERVICE_ACCOUNT` | `production` env | Variable | Cloud Run runtime SA for `jualokal-prod` |
| `PROD_VITE_FIREBASE_PROJECT_ID` | `production` env | Variable | `jualokal-class-demo` |
| `PROD_VITE_FIREBASE_API_KEY` | `production` env | Variable | Production Firebase web API key |
| `PROD_VITE_FIREBASE_AUTH_DOMAIN` | `production` env | Variable | Production Firebase auth domain |
| `PROD_VITE_FIREBASE_APP_ID` | `production` env | Variable | Production Firebase web app ID |
| `CLOUDFLARE_ACCOUNT_ID` | `production` env | Variable | Cloudflare account ID |
| `CLOUDFLARE_API_TOKEN` | `production` env | Secret | Scoped token (`Workers Scripts: Edit`, `Account Settings: Read`) |

The `production` GitHub Environment must have a required reviewer so production deploys wait for manual approval.

---

## 1. Scheduled Overdue-Order Expiry (Cloud Scheduler)

Create the 5-minute Cloud Scheduler job targeting `jualokal-prod` directly (the server exempts `POST /api/orders-expiry` from `X-Jualokal-Proxy-Secret` and enforces `Authorization: Bearer <JUALOKAL_CRON_SECRET>`):

```bash
PROD_URL="$(gcloud run services describe jualokal-prod \
  --project jualokal-class-demo \
  --region asia-southeast2 \
  --format 'value(status.url)')"

CRON_SECRET="$(gcloud secrets versions access latest \
  --project jualokal-class-demo \
  --secret JUALOKAL_CRON_SECRET)"

gcloud scheduler jobs create http jualokal-orders-expiry \
  --project jualokal-class-demo \
  --location asia-southeast2 \
  --schedule "*/5 * * * *" \
  --uri "${PROD_URL}/api/orders-expiry" \
  --http-method POST \
  --headers "Authorization=Bearer ${CRON_SECRET}" \
  --attempt-deadline 30s

unset CRON_SECRET
```

Verify the job and auth guard:

```bash
# Trigger one immediate run and inspect the last attempt status
gcloud scheduler jobs run jualokal-orders-expiry \
  --project jualokal-class-demo \
  --location asia-southeast2

gcloud scheduler jobs describe jualokal-orders-expiry \
  --project jualokal-class-demo \
  --location asia-southeast2 \
  --format "value(lastAttemptTime,status.code,status.message)"

# Confirm unauthenticated requests fail with HTTP 401
curl -i -X POST "${PROD_URL}/api/orders-expiry"
```

---

## 2. Uptime Monitoring and Email Alerts (Cloud Monitoring)

Create an HTTPS uptime check on `https://jualokal.com/api/health`:

```bash
gcloud monitoring uptime create jualokal-prod-health \
  --project jualokal-class-demo \
  --resource-type uptime-url \
  --resource-labels host=jualokal.com,project_id=jualokal-class-demo \
  --protocol https \
  --path /api/health \
  --period 5 \
  --timeout 10
```

Attach an email alert policy in Google Cloud Console:

1. Open **Monitoring -> Uptime checks** in project `jualokal-class-demo` and select `jualokal-prod-health`.
2. Click **Create alert policy**, select or add your email notification channel, and save.
3. Confirm the uptime check reports passing (`HTTP 200`).

---

## 3. One-Command Cloud Run Rollback

List recent revisions to find the previous healthy revision name:

```bash
gcloud run revisions list \
  --project jualokal-class-demo \
  --region asia-southeast2 \
  --service jualokal-prod \
  --limit 5
```

Route 100% of production traffic back to that revision in one command:

```bash
gcloud run services update-traffic jualokal-prod \
  --project jualokal-class-demo \
  --region asia-southeast2 \
  --to-revisions <PREVIOUS_REVISION_NAME>=100
```

Verify recovery:

```bash
curl -i https://jualokal.com/api/health
```

---

## 4. Demo-Day Warm Instance Switch

Keep one warm production instance running during the class presentation to eliminate cold-start delay:

```bash
gcloud run services update jualokal-prod \
  --project jualokal-class-demo \
  --region asia-southeast2 \
  --min-instances 1
```

Return to scale-to-zero immediately after the presentation to stay near 0 USD:

```bash
gcloud run services update jualokal-prod \
  --project jualokal-class-demo \
  --region asia-southeast2 \
  --min-instances 0
```

---

## 5. Turn Off Demo Presence Helper on Production

After the class demo, disable the handover presence demo helper without overwriting `JUALOKAL_PUBLIC_ORIGIN`:

```bash
gcloud run services update jualokal-prod \
  --project jualokal-class-demo \
  --region asia-southeast2 \
  --update-env-vars JUALOKAL_ALLOW_DEMO_PRESENCE_HELPER=false
```

(Note: update `.github/workflows/deploy.yml` as well before the next production deploy so future releases keep `JUALOKAL_ALLOW_DEMO_PRESENCE_HELPER=false`.)

---

## 6. Post-Class Teardown

When retiring the deployment after the class demo:

1. Pause or delete the scheduler job:
   ```bash
   gcloud scheduler jobs delete jualokal-orders-expiry \
     --project jualokal-class-demo \
     --location asia-southeast2 \
     --quiet
   ```
2. Delete the Cloud Monitoring uptime check and alert policy in **Monitoring -> Uptime checks** / **Alerting**.
3. Delete both Cloud Run services:
   ```bash
   gcloud run services delete jualokal-prod --project jualokal-class-demo --region asia-southeast2 --quiet
   gcloud run services delete jualokal-staging --project jualokal-class-demo --region asia-southeast2 --quiet
   ```
4. Delete the Artifact Registry Docker repository in `asia-southeast2` (removes all stored container images):
   ```bash
   gcloud artifacts repositories delete <GAR_REPOSITORY> \
     --project jualokal-class-demo \
     --location asia-southeast2 \
     --quiet
   ```
5. Optionally remove or pause the `jualokal` Cloudflare Worker route in the Cloudflare dashboard and revoke the GitHub Actions `CLOUDFLARE_API_TOKEN`.
6. Check **Billing** in Google Cloud Console to confirm no active paid resources remain.
