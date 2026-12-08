const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const SDK = path.join(__dirname, 'sdk/package');
const URL = 'http://localhost:5000/';
const errors = [], results = [];
const ok = (name, cond, info = '') => { results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${info ? ' — ' + info : ''}`); };
async function ctxPage(browser, label) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.route(/gstatic\.com\/firebasejs\/10\.12\.2\/(.+)$/, r => r.fulfill({ path: path.join(SDK, r.request().url().split('/').pop()), contentType: 'text/javascript' }));
  await ctx.route(/cdnjs\.cloudflare\.com.*qrcode\.min\.js$/, r => r.fulfill({ path: path.join(SDK, 'qrcode.min.js'), contentType: 'text/javascript' }));
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(`[${label}] pageerror: ${e.message}`));
  p.on('console', m => { if (m.type() === 'error' && !/fonts|ERR_FAILED/.test(m.text())) errors.push(`[${label}] console: ${m.text()}`); });
  return p;
}
const text = (p, sel) => p.locator(sel).innerText();
const waitText = (p, sel, re, timeout = 8000) => p.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s)?.innerText || ''), [sel, re.source], { timeout });

(async () => {
  const browser = await chromium.launch();
  const m = await ctxPage(browser, 'mgr');
  try {
    // ---------- setup
    await m.goto(URL + '#manage');
    await m.waitForFunction(() => window.__mgrLogin);
    await m.waitForTimeout(1500);
    await m.evaluate(() => window.__mgrLogin('owner@test.com'));
    await m.waitForSelector('#v-setup:not([hidden])', { timeout: 8000 });
    ok('first manager visit shows Setup', true);
    const names = ['Downtown', 'Northside', 'Eastgate', 'Westfield', 'Southpark', 'Lakeview', 'Hillcrest'];
    for (let i = 0; i < 7; i++) await m.fill('#su' + i, names[i]);
    await m.click('#suForm button');
    await m.waitForSelector('#adOut:not([hidden])', { timeout: 8000 });
    ok('setup saves and opens Manager view', true);

    // ---------- add staff
    await m.click('#mNav a[data-t="st"]');
    const addStaff = async (name, role, loc, pin, pto, sick) => {
      await m.fill('#stName', name); await m.fill('#stRole', role); await m.selectOption('#stLoc', String(loc));
      await m.fill('#stPin', pin); await m.fill('#stPto', String(pto)); await m.fill('#stSick', String(sick));
      await m.click('#stForm button:not([type])'); await waitText(m, '#stMsg', new RegExp(name + ' saved'));
    };
    await addStaff('Alice Adams', 'Hygienist', 2, '1234', 40, 24);
    await addStaff('Bob Brown', 'Assistant', 0, '5678', 80, 16);
    await waitText(m, '#stOut', /Alice Adams[\s\S]*Bob Brown/);
    ok('add two staff', true, (await text(m, '#stOut')).replace(/\s+/g, ' ').slice(0, 160));

    // ---------- staff device clock in via QR deep link
    const s = await ctxPage(browser, 'staff');
    await s.goto(URL + '#punch-3');
    await s.waitForFunction(() => document.querySelectorAll('#cEmp option').length > 2, null, { timeout: 8000 });
    ok('#punch-3 preselects location 3', await s.$eval('#cLoc', e => e.value) === '2', await text(s, '#locName'));
    const empId = await s.$eval('#cEmp', e => [...e.options].find(o => o.text === 'Alice Adams').value);
    await s.selectOption('#cEmp', empId); await s.fill('#cPin', '9999'); await s.click('#cBtn');
    await waitText(s, '#cMsg', /PIN does not match/); ok('wrong PIN rejected', true);
    await s.selectOption('#cEmp', empId); await s.fill('#cPin', '1234'); await s.click('#cBtn');
    await waitText(s, '#cMsg', /clocked IN|Could not/); const inMsg = await text(s, '#cMsg');
    ok('clock in', /clocked IN.*Eastgate/.test(inMsg), inMsg);

    // manager sees who's in on clock view
    await m.goto(URL + '#punch-3'); await m.waitForTimeout(800);
    await waitText(m, '#whoIn', /Alice/); ok("manager sees who's clocked in", true);

    await s.waitForTimeout(1500);
    await s.selectOption('#cEmp', empId); await s.fill('#cPin', '1234'); await s.click('#cBtn');
    await waitText(s, '#cMsg', /clocked OUT|Could not/); const outMsg = await text(s, '#cMsg');
    ok('clock out', /clocked OUT/.test(outMsg), outMsg);

    // ---------- timesheet + edit punch
    await m.goto(URL + '#manage'); await m.click('#mNav a[data-t="ts"]');
    await waitText(m, '#tOut', /Alice Adams/); ok('timesheet lists Alice', true);
    await m.click('#tOut button[data-act="tsemp"]');
    await m.waitForSelector('#tDetL button[data-act="pedit"]');
    await m.click('#tDetL button[data-act="pedit"]');
    const inVal = await m.$eval('#pIn', e => e.value);
    const d = new Date(inVal); d.setHours(d.getHours() - 8);
    const pad = n => String(n).padStart(2, '0');
    await m.fill('#pIn', `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
    await m.click('#pForm button:not([type])'); await waitText(m, '#pMsg', /saved|Not allowed|Out must/);
    await m.waitForTimeout(800);
    const ts = (await text(m, '#tOut')).replace(/\s+/g, ' ');
    ok('edit punch updates hours (~8h)', /\b(7\.\d\d|8\.\d\d)\b/.test(ts), ts.slice(0, 200));

    // missed punch
    await m.click('button[data-act="padd"]'); await m.click('#pForm button:not([type])'); await waitText(m, '#pMsg', /saved|Not allowed|Out must/);
    ok('add missed punch', /saved/.test(await text(m, '#pMsg')), await text(m, '#pMsg'));

    // ---------- schedule drafts + publish
    await m.goto(URL + '#schedule'); await m.waitForSelector('#sAdd:not([hidden])');
    const today = new Date(), ymd = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const tomorrow = new Date(Date.now() + 864e5); const ymd2 = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
    await m.selectOption('#shEmp', empId); await m.selectOption('#shLoc', '2'); await m.fill('#shDate', ymd2);
    await m.click('#shForm button'); await waitText(m, '#shMsg', /Draft shift added|Not allowed/);
    // a draft today too, so it's in this week (tomorrow might be next week)
    await m.fill('#shDate', ymd); await m.click('#shForm button'); await m.waitForTimeout(600);
    await waitText(m, '#sOut', /Draft/); ok('draft shows for manager', true);
    await s.goto(URL + '#schedule'); await s.waitForTimeout(1200);
    ok('staff cannot see drafts', !/Alice/.test(await text(s, '#sOut')), (await text(s, '#sOut')).slice(0, 80));
    await m.click('button[data-act="pubWeek"]'); await waitText(m, '#shMsg', /Published|No draft|Could/);
    ok('publish week', /Published/.test(await text(m, '#shMsg')), await text(m, '#shMsg'));
    await waitText(s, '#sOut', /Alice Adams/); ok('staff sees published shift', true);

    // ---------- My time + PTO request
    await s.goto(URL + '#me'); await s.waitForSelector('#meLogin:not([hidden])');
    await s.selectOption('#meEmp', empId); await s.fill('#mePin', '1234'); await s.click('#meLogin button');
    await s.waitForSelector('#meOut:not([hidden])', { timeout: 8000 });
    await waitText(s, '#meStats', /PTO left\s*40\.00/);
    ok('My time shows PTO 40 / sick 24', /Sick leave left\s*24\.00/.test(await text(s, '#meStats')), (await text(s, '#meStats')).replace(/\s+/g, ' '));
    await waitText(s, '#mePunches', /Eastgate/); ok('My time shows punches', true);
    ok('My time shows upcoming shift', /Eastgate|Downtown/.test(await text(s, '#meShifts')), (await text(s, '#meShifts')).replace(/\s+/g, ' ').slice(0, 100));
    const lvDate = `${today.getFullYear()}-12-28`;
    await s.fill('#lvDate', lvDate); await s.fill('#lvHrs', '8'); await s.fill('#lvNote', 'family');
    await s.click('#lvForm button'); await waitText(s, '#lvMsg', /sent|expired|Not/);
    ok('PTO request sent', /sent/.test(await text(s, '#lvMsg')), await text(s, '#lvMsg'));
    await waitText(s, '#meLeave', /Pending/);

    await m.goto(URL + '#manage'); await m.click('#mNav a[data-t="lv"]');
    await waitText(m, '#lvOut', /Alice Adams/); await m.click('#lvOut button[data-act="lvok"]');
    await waitText(m, '#lvOut', /Approved/); ok('manager approves PTO', true);
    await waitText(s, '#meStats', /PTO left\s*32\.00/); ok('balance updates to 32', true);
    await waitText(s, '#meLeave', /Approved/); ok('staff sees Approved', true);

    // ---------- QR + settings + CSV
    await m.click('#mNav a[data-t="qr"]'); await m.waitForTimeout(500);
    const qrs = await m.$$eval('#qrOut .q', qs => qs.filter(q => q.querySelector('canvas,img')).length);
    ok('7 QR codes render', qrs === 7, String(qrs));
    await m.click('#mNav a[data-t="cf"]'); await m.fill('#mgEmail', 'second@test.com'); await m.click('#mgForm button');
    await waitText(m, '#mgList', /second@test\.com/); ok('add second manager', true);
    await m.click('#mNav a[data-t="ts"]'); await m.click('button[data-act="csv"]'); await m.waitForTimeout(400);
    ok('CSV export produced', /Copied|Copy this text/.test(await text(m, '#csvBox')));

    // second manager can sign in
    const m2 = await ctxPage(browser, 'mgr2'); await m2.goto(URL + '#manage');
    await m2.waitForFunction(() => window.__mgrLogin); await m2.waitForTimeout(1200);
    await m2.evaluate(() => window.__mgrLogin('second@test.com'));
    await m2.waitForSelector('#adOut:not([hidden])', { timeout: 8000 }); ok('second manager gets Manager view', true);
    const m3 = await ctxPage(browser, 'rando'); await m3.goto(URL + '#manage');
    await m3.waitForFunction(() => window.__mgrLogin); await m3.waitForTimeout(1200);
    await m3.evaluate(() => window.__mgrLogin('random@gmail.com')); await waitText(m3, '#adMsg', /not a manager/);
    ok('non-manager Google account refused', true);

    // phone screenshots
    await s.setViewportSize({ width: 390, height: 844 }); await s.goto(URL + '#punch-1'); await s.waitForTimeout(800);
    await s.screenshot({ path: 'shots/phone-clock.png', fullPage: true });
    await s.goto(URL + '#me'); await s.waitForTimeout(800); await s.screenshot({ path: 'shots/phone-me.png', fullPage: true });
    await m.click('#mNav a[data-t="ts"]'); await m.waitForTimeout(500); await m.screenshot({ path: 'shots/mgr-timesheet.png', fullPage: true });
    await m.goto(URL + '#schedule'); await m.waitForTimeout(800); await m.screenshot({ path: 'shots/mgr-schedule.png', fullPage: true });
  } catch (e) {
    results.push('FAIL (exception) ' + e.message.split('\n')[0]);
    await m.screenshot({ path: 'shots/fail.png', fullPage: true }).catch(() => {});
  }
  console.log(results.join('\n'));
  console.log('\nBrowser errors:\n' + (errors.length ? [...new Set(errors)].join('\n') : '(none)'));
  await browser.close();
})();
