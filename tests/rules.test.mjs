import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, serverTimestamp, Timestamp } from 'firebase/firestore';

const h = (emp, pin) => createHash('sha256').update(`tc:${emp}:${pin}`).digest('hex');
let env;
const anon = uid => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const google = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified, firebase: { sign_in_provider: 'google.com' } }).firestore();
const owner = () => google('owner', 'owner@test.com');
const seed = fn => env.withSecurityRulesDisabled(c => fn(c.firestore()));
const ago = min => Timestamp.fromMillis(Date.now() - min * 60000);

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'tc-test', firestore: { rules: readFileSync('test.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async db => {
    await setDoc(doc(db, 'config/main'), { locs: ['A','B','C','D','E','F','G'], ot: 40 });
    await setDoc(doc(db, 'config/managers'), { emails: ['mgr2@test.com'] });
    for (const [id, pin] of [['alice', '1234'], ['bob', '5678']]) {
      await setDoc(doc(db, 'employees', id), { name: id, role: 'x', loc: 0, active: true });
      await setDoc(doc(db, 'pins', id), { h: h(id, pin) });
      await setDoc(doc(db, 'balances', id), { pto: 40, sick: 24 });
    }
    await setDoc(doc(db, 'punches/bobP'), { emp: 'bob', loc: 0, inAt: ago(60), outAt: null });
    await setDoc(doc(db, 'leave/bobL'), { emp: 'bob', type: 'pto', date: '2026-12-20', hours: 8, note: '', status: 'pending', at: ago(1) });
    await setDoc(doc(db, 'shifts/s1'), { emp: 'alice', loc: 0, date: '2026-12-08', start: '08:00', end: '17:00' });
  });
});
const unlock = (db, uid, emp, pin) => setDoc(doc(db, 'unlocks', uid), { emp, h: h(emp, pin), at: serverTimestamp() });

// ---------- reads
test('anonymous can read config/main, employees, shifts', async () => {
  const db = anon('d1');
  await assertSucceeds(getDoc(doc(db, 'config/main')));
  await assertSucceeds(getDocs(collection(db, 'employees')));
  await assertSucceeds(getDocs(collection(db, 'shifts')));
});
test('anonymous cannot read pins, managers, punches, leave, balances, drafts', async () => {
  const db = anon('d1');
  await assertFails(getDoc(doc(db, 'pins/alice')));
  await assertFails(getDoc(doc(db, 'config/managers')));
  await assertFails(getDocs(collection(db, 'punches')));
  await assertFails(getDoc(doc(db, 'punches/bobP')));
  await assertFails(getDocs(collection(db, 'leave')));
  await assertFails(getDoc(doc(db, 'balances/alice')));
  await assertFails(getDocs(collection(db, 'drafts')));
});
test('unlocked staff reads own data but not other staff data', async () => {
  const db = anon('d1'); await assertSucceeds(unlock(db, 'd1', 'alice', '1234'));
  await assertSucceeds(getDoc(doc(db, 'balances/alice')));
  await assertFails(getDoc(doc(db, 'balances/bob')));
  await assertSucceeds(getDocs(query(collection(db, 'punches'), where('emp', '==', 'alice'))));
  await assertFails(getDocs(query(collection(db, 'punches'), where('emp', '==', 'bob'))));
  await assertFails(getDoc(doc(db, 'punches/bobP')));
  await assertSucceeds(getDocs(query(collection(db, 'leave'), where('emp', '==', 'alice'))));
  await assertFails(getDocs(query(collection(db, 'leave'), where('emp', '==', 'bob'))));
  await assertFails(getDoc(doc(db, 'pins/alice')));
});

// ---------- unlocks
test('unlock: wrong PIN rejected, right PIN accepted', async () => {
  const db = anon('d1');
  await assertFails(unlock(db, 'd1', 'alice', '0000'));
  await assertFails(unlock(db, 'd1', 'alice', '5678'));
  await assertFails(unlock(db, 'd1', 'nobody', '1234'));
  await assertSucceeds(unlock(db, 'd1', 'alice', '1234'));
});
test('unlock: cannot backdate, write another device, or read another device', async () => {
  const db = anon('d1');
  await assertFails(setDoc(doc(db, 'unlocks/d1'), { emp: 'alice', h: h('alice', '1234'), at: Timestamp.now() }));
  await assertFails(unlock(db, 'd2', 'alice', '1234'));
  await assertSucceeds(unlock(anon('d2'), 'd2', 'alice', '1234'));
  await assertFails(getDoc(doc(db, 'unlocks/d2')));
});

// ---------- punches
const punchIn = (db, emp, extra = {}) => setDoc(doc(collection(db, 'punches')), { emp, loc: 2, inAt: serverTimestamp(), outAt: null, ...extra });
test('punch create: needs fresh unlock for same emp, server time, outAt null', async () => {
  const db = anon('d1');
  await assertFails(punchIn(db, 'alice'));                       // no unlock
  await unlock(db, 'd1', 'alice', '1234');
  await assertSucceeds(punchIn(db, 'alice'));
  await assertFails(punchIn(db, 'bob'));                         // other emp
  await assertFails(punchIn(db, 'alice', { inAt: ago(120) }));   // backdated
  await assertFails(punchIn(db, 'alice', { outAt: serverTimestamp() }));
  await assertFails(punchIn(db, 'alice', { loc: '2' }));
  await assertFails(punchIn(db, 'alice', { extra: 1 }));
});
test('punch create: stale unlock (>5 min) rejected', async () => {
  await seed(db => setDoc(doc(db, 'unlocks/d1'), { emp: 'alice', h: h('alice', '1234'), at: ago(6) }));
  await assertFails(punchIn(anon('d1'), 'alice'));
});
test('punch update: staff can only set outAt to server time on own open punch', async () => {
  const db = anon('d1'); await unlock(db, 'd1', 'bob', '5678');
  await assertFails(updateDoc(doc(db, 'punches/bobP'), { inAt: ago(10) }));
  await assertFails(updateDoc(doc(db, 'punches/bobP'), { outAt: Timestamp.now() }));
  await assertFails(updateDoc(doc(db, 'punches/bobP'), { outAt: serverTimestamp(), loc: 5 }));
  await assertSucceeds(updateDoc(doc(db, 'punches/bobP'), { outAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(db, 'punches/bobP'), { outAt: serverTimestamp() })); // already closed
  await assertFails(deleteDoc(doc(db, 'punches/bobP')));
});
test('punch update: other employee cannot clock someone out', async () => {
  const db = anon('d1'); await unlock(db, 'd1', 'alice', '1234');
  await assertFails(updateDoc(doc(db, 'punches/bobP'), { outAt: serverTimestamp() }));
});
test('app query: open punch for unlocked employee', async () => {
  const db = anon('d1'); await unlock(db, 'd1', 'bob', '5678');
  const r = await assertSucceeds(getDocs(query(collection(db, 'punches'), where('emp', '==', 'bob'), where('outAt', '==', null))));
  if (r.size !== 1) throw new Error('expected 1 open punch, got ' + r.size);
});
test('shared kiosk: a second unlock replaces the first', async () => {
  const db = anon('kiosk'); await unlock(db, 'kiosk', 'alice', '1234'); await unlock(db, 'kiosk', 'bob', '5678');
  await assertFails(getDoc(doc(db, 'balances/alice')));
  await assertSucceeds(getDoc(doc(db, 'balances/bob')));
});

// ---------- staff cannot write manager data
test('staff cannot write shifts, drafts, employees, balances, pins, config', async () => {
  const db = anon('d1'); await unlock(db, 'd1', 'alice', '1234');
  await assertFails(setDoc(doc(db, 'shifts/x'), { emp: 'alice' }));
  await assertFails(setDoc(doc(db, 'drafts/x'), { emp: 'alice' }));
  await assertFails(setDoc(doc(db, 'employees/alice'), { name: 'hax' }));
  await assertFails(setDoc(doc(db, 'balances/alice'), { pto: 999, sick: 999 }));
  await assertFails(setDoc(doc(db, 'pins/bob'), { h: h('bob', '0000') }));
  await assertFails(setDoc(doc(db, 'config/main'), { locs: [], ot: 1 }));
  await assertFails(setDoc(doc(db, 'config/managers'), { emails: ['me@x.com'] }));
});

// ---------- leave
const req = (db, extra = {}) => setDoc(doc(collection(db, 'leave')), { emp: 'alice', type: 'pto', date: '2026-12-24', hours: 8, note: 'hi', status: 'pending', at: serverTimestamp(), ...extra });
test('leave: staff can request pending only, cannot approve', async () => {
  const db = anon('d1');
  await assertFails(req(db));
  await unlock(db, 'd1', 'alice', '1234');
  await assertSucceeds(req(db));
  await assertFails(req(db, { status: 'approved' }));
  await assertFails(req(db, { emp: 'bob' }));
  await assertFails(req(db, { hours: 30 }));
  await assertFails(req(db, { type: 'vacation' }));
  await assertFails(req(db, { date: '' }));
  await assertFails(updateDoc(doc(db, 'leave/bobL'), { status: 'approved' }));
});
test('leave: unlock older than 120 min rejected, 60 min ok', async () => {
  await seed(db => setDoc(doc(db, 'unlocks/d1'), { emp: 'alice', h: h('alice', '1234'), at: ago(121) }));
  await assertFails(req(anon('d1')));
  await seed(db => setDoc(doc(db, 'unlocks/d1'), { emp: 'alice', h: h('alice', '1234'), at: ago(60) }));
  await assertSucceeds(req(anon('d1')));
});

// ---------- managers
test('non-manager Google account is treated like staff', async () => {
  const db = google('g1', 'random@gmail.com');
  await assertFails(getDoc(doc(db, 'config/managers')));
  await assertFails(getDoc(doc(db, 'pins/alice')));
  await assertFails(setDoc(doc(db, 'shifts/x'), { emp: 'alice' }));
  await assertSucceeds(getDocs(collection(db, 'employees')));
});
test('owner email with email_verified=false is not a manager', async () => {
  await assertFails(getDoc(doc(google('o2', 'owner@test.com', false), 'config/managers')));
});
test('owner email check is case-insensitive', async () => {
  await assertSucceeds(getDoc(doc(google('o3', 'Owner@Test.com'), 'config/managers')));
});
for (const [label, mk] of [['owner', owner], ['listed manager', () => google('m2', 'mgr2@test.com')]]) {
  test(`${label} has full access`, async () => {
    const db = mk();
    await assertSucceeds(getDoc(doc(db, 'config/managers')));
    await assertSucceeds(getDoc(doc(db, 'pins/alice')));
    await assertSucceeds(getDocs(collection(db, 'punches')));
    await assertSucceeds(getDocs(query(collection(db, 'punches'), where('outAt', '==', null))));
    await assertSucceeds(setDoc(doc(db, 'punches/new'), { emp: 'alice', loc: 1, inAt: ago(500), outAt: ago(10) }));
    await assertSucceeds(updateDoc(doc(db, 'punches/bobP'), { inAt: ago(90) }));
    await assertSucceeds(deleteDoc(doc(db, 'punches/new')));
    await assertSucceeds(setDoc(doc(db, 'drafts/d'), { emp: 'alice', loc: 0, date: '2026-12-09', start: '08:00', end: '12:00' }));
    await assertSucceeds(setDoc(doc(db, 'shifts/d'), { emp: 'alice', loc: 0, date: '2026-12-09', start: '08:00', end: '12:00' }));
    await assertSucceeds(updateDoc(doc(db, 'leave/bobL'), { status: 'approved' }));
    await assertSucceeds(setDoc(doc(db, 'balances/bob'), { pto: 80, sick: 40 }));
    await assertSucceeds(setDoc(doc(db, 'config/main'), { locs: ['A','B','C','D','E','F','G'], ot: 40 }));
  });
}
test('owner works on a fresh project (no config docs yet)', async () => {
  await env.clearFirestore();
  const db = owner();
  await assertSucceeds(getDoc(doc(db, 'config/managers')));
  await assertSucceeds(setDoc(doc(db, 'config/main'), { locs: ['A'], ot: 40 }));
  await assertFails(getDoc(doc(google('m2', 'mgr2@test.com'), 'config/managers')));
});
test('removed manager loses access', async () => {
  await seed(db => setDoc(doc(db, 'config/managers'), { emails: [] }));
  await assertFails(getDoc(doc(google('m2', 'mgr2@test.com'), 'pins/alice')));
});
