#!/usr/bin/env bash
# Builds test-only files from ../app. Nothing here is deployed.
set -e
cd "$(dirname "$0")"
sed "s/OWNER@EXAMPLE.COM/owner@test.com/" ../app/firestore.rules > test.rules
cat > firebase.json <<'J'
{ "firestore": { "rules": "test.rules" }, "emulators": { "firestore": { "port": 8080 }, "auth": { "port": 9099 }, "ui": { "enabled": false } } }
J
# Copy of the app pointed at the local emulators, with a test hook for manager sign-in
rm -rf site && cp -r ../app site
echo 'export const firebaseConfig = { apiKey: "fake-key", authDomain: "localhost", projectId: "tc-test", appId: "1:1:web:1" };' > site/firebase-config.js
python3 - <<'P'
p='site/app.js'; s=open(p).read()
s=s.replace("import { getAuth, onAuthStateChanged,","import { connectAuthEmulator, signInWithCredential, getAuth, onAuthStateChanged,",1)
s=s.replace("import { getFirestore,","import { connectFirestoreEmulator, getFirestore,",1)
s=s.replace("const auth = getAuth(app), db = getFirestore(app);","""const auth = getAuth(app), db = getFirestore(app);
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', 8080);
window.__mgrLogin = (email) => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true })));""",1)
open(p,'w').write(s)
P
# Local copies of the CDN scripts (the browser test serves these instead of gstatic/cdnjs)
if [ ! -f sdk/package/firebase-app.js ] || [ ! -f sdk/package/qrcode.min.js ]; then
  mkdir -p sdk && (cd sdk && npm pack firebase@10.12.2 qrcodejs@1.0.0 >/dev/null && for f in *.tgz; do tar xzf "$f"; done)
fi
mkdir -p shots
