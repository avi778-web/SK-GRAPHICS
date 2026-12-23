# SK Graphics: QA & change report (2026-12-21)

Stack: Express + Mongoose + EJS on Vercel (not Next.js, so `next build`, TypeScript and hydration items do not apply).

## Verified here (automated)
| Check | Result |
|---|---|
| Unit tests (`npm test`) | 25 of 26 pass. The 1 failure (`order.model.test.js`, email casing) also fails on your original upload and was not touched. |
| Route audit, app booted locally | 31 of 31 pass: all pages 200, assets 200, gzip + cache headers, consent gates, webhook signature gate, admin 401s |
| ID Card page, jsdom click-through | 18 of 18 pass: +/- quantity and live total, Customize opens finish dialog, X closes, finish updates price, consent gating, links |
| Home page, jsdom | 10 of 10 pass: no promo bar, one image per card, logo badge on ID card, consent enables/disables submit |
| Secret scan | No sandbox- or live-shaped Razorpay key string, no key-shaped value, no pasted secret, no preview-domain string, no legacy database variable anywhere. Secrets named in no client file. |

## Re-check pass (2026-12-21, second run)
Found and fixed: (1) the home-page Submit button was enabled before the consent box was ticked (the server still refused it); it is now disabled until ticked, and the pay buttons in the UPI panel too. (2) Tracking showed "Payment confirmed" for cash-on-delivery orders; it now reads "Order confirmed (pay on delivery)". Added tests for ID Card already-paid banner restore, receipt link, dismiss, and initial button state (8 of 8 pass). `blob-client.js` and `blob-client-entry.js` are browser ES modules, so Node's syntax check flags them; that is expected, not a bug.

## NOT verified (needs you)
- No browser and no Lighthouse could run here: layout/mobile (360-430px) results, tap sizes and scores are by code review only. Run Lighthouse and test on a phone after deploy.
- No MongoDB, Razorpay, Vercel Blob or Cloudinary credentials here: DB writes (consent fields, tracking lookup, webhook, refunds) and real uploads are untested end to end.
- `vercel deploy` was not run.

## Bugs found and fixed
| Bug | File |
|---|---|
| **Finish picker always visible**: `.finish-dialog{display:flex}` overrode the closed state of the dialog, so "Choose your card finish" showed before Customize. Now `:not([open]){display:none}`; blur on the backdrop removed | views/id-card-lanyard.ejs |
| ID Card uploads would break if Cloudinary env vars were ever set (server forced the proxy path, client required direct upload) | src/app.js |
| Chat assistant told customers refunds were "case by case" and asked for phone in chat: now states the 24-hour rule and sends to /track-order | src/app.js |
| Test-key fallback: payments silently used test mode. Now no mode = disabled; `RAZORPAY_MODE=live` only in Vercel Production | src/payments/config.js |
| Promo bar, carousels, 5-item stack, side overflow, missing logo on ID card card/header | views/index.ejs, assets/product-media.js, views/id-card-lanyard.ejs |
| 17 MB of PNG product images (no dimensions): now 1 MB WebP, explicit width/height, lazy loading | assets/*.webp + references |

## Added
- `/privacy-policy`, `/terms-and-conditions` (English | हिंदी toggle, relative links only): src/policy.js, views/policy.ejs
- Consent checkbox (blue links, new tab) on main checkout and ID Card; server rejects orders without it and stores `policyAccepted`, `policyAcceptedAt` (server clock), `policyVersion` on all three order routes
- `/track-order` + `POST /api/orders/track`: needs BOTH Order ID and phone, same "No matching order found." answer otherwise
- Payment retry / "Already paid" banners on the ID Card page; shared receipt page
- Uploads: ZIP/RAR and up to 100 MB on all products, direct browser-to-Vercel-Blob, progress bar
- Assistant knowledge base: role limits, team, rate list, 24-hour rule, tracking, checkout steps

## Decisions you should know about
- **Cloudinary**: the site already uploads directly to a private Vercel Blob store (no serverless body limit). I did not add a second provider. Cloudinary remains only as the old base64 fallback, which is capped by Vercel at ~4.5 MB. Tell me if you want signed direct Cloudinary uploads instead.
- No "Zones" section exists in this codebase, so the 5 trust items became a 2-column grid on tablets/phones (2+2+1) and a single row on desktop.
- Order IDs are `SK-XXXXXX` (last 6 characters of the order id), not `SKG-2026-XXXX`.
- Tracking stages: Printing/Dispatched/Delivered need an order status set to `printing`, `dispatched` or `delivered`. There is no admin screen for that yet, so today orders show Paid until set in MongoDB.
- The no-refund-after-24-hours text is your policy as supplied. Consumer-law and Razorpay merchant requirements usually expect a clear refund/cancellation policy, so have it reviewed.

## Env variables to set manually in Vercel (Production)
`RAZORPAY_MODE=live`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `MONGODB_URI`, `BLOB_READ_WRITE_TOKEN` (private store) and the artwork signing secret you already use, `ADMIN_API_TOKEN` (+ optional `ADMIN_VIEWER_TOKEN`). Razorpay webhook URL: `<your domain>/api/payments/webhooks/razorpay` with events listed in PAYMENTS-SETUP.md.
