# UDC-TIME: Staff Time Clock

Installable web app (PWA) for clocking in and out by QR code, timesheets, schedules, and PTO and sick leave. It runs on Firebase (Firestore + Auth) and is hosted on Netlify.

- `app/`: the app. This is what gets deployed. See `app/SETUP-GUIDE.txt`.
- `tests/`: security-rule tests and a full browser test, run against the local Firebase emulator.

## Deploy
Connect this repo to Netlify. `netlify.toml` publishes the `app/` folder, with no build step.
Before going live, fill in `app/firebase-config.js` and set the owner email in `app/firestore.rules`, then publish the rules in the Firebase console.

## Run the tests (needs Node 18+, Java 11+ and Python 3)
```bash
cd tests && npm install
npm run test:rules   # 21 security-rule tests
npm run test:e2e     # full manager + staff flow in headless Chromium (needs Playwright)
```
