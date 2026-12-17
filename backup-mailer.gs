/**
 * Budget backup mailer (Google Apps Script)
 *
 * The budget app sends its backup code here whenever your data changes.
 * Once a week this script emails the latest code to your Google account.
 * Nothing is stored anywhere except this script's own private storage.
 *
 * Setup is in README.md under "Weekly backup email".
 */

const CHUNK = 8000;            // Script properties hold at most 9 KB per value
const SEND_DAY = ScriptApp.WeekDay.SUNDAY;
const SEND_HOUR = 9;           // 9 AM in this script's time zone

// Run this once from the editor. It asks for permission and turns on the weekly email.
function setup() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'sendBackup')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendBackup').timeBased().everyWeeks(1)
    .onWeekDay(SEND_DAY).atHour(SEND_HOUR).create();
  MailApp.getRemainingDailyQuota(); // makes the permission prompt include email
}

function doGet() {
  return ContentService.createTextOutput('Budget backup mailer is running.');
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const code = String(body.code || '').replace(/[\\\s]/g, '');
    const data = JSON.parse(Utilities.newBlob(Utilities.base64Decode(code)).getDataAsString());
    if (!data || !Array.isArray(data.entries)) throw new Error('Not a budget backup code');
    storeCode(code, data.savedAt || Date.now());
    let sent = false;
    if (body.sendNow) {
      const last = Number(PropertiesService.getScriptProperties().getProperty('lastNow') || 0);
      if (Date.now() - last > 60 * 1000) {
        PropertiesService.getScriptProperties().setProperty('lastNow', String(Date.now()));
        sent = sendBackup();
      }
    }
    return json({ ok: true, sent: sent });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  }
}

function storeCode(code, savedAt) {
  const props = PropertiesService.getScriptProperties();
  const keep = props.getProperties();
  const next = {};
  ['lastNow', 'lastSent'].forEach(k => { if (keep[k]) next[k] = keep[k]; });
  const n = Math.ceil(code.length / CHUNK);
  for (let i = 0; i < n; i++) next['code' + i] = code.slice(i * CHUNK, (i + 1) * CHUNK);
  next.n = String(n);
  next.savedAt = String(savedAt);
  props.setProperties(next, true);
}

function readCode() {
  const p = PropertiesService.getScriptProperties().getProperties();
  const n = Number(p.n || 0);
  let code = '';
  for (let i = 0; i < n; i++) code += p['code' + i] || '';
  return { code: code, savedAt: Number(p.savedAt || 0) };
}

// Runs weekly from the trigger, and right away when the app asks for a test email.
function sendBackup() {
  const { code, savedAt } = readCode();
  if (!code) return false;
  const tz = Session.getScriptTimeZone();
  const today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const changed = savedAt ? Utilities.formatDate(new Date(savedAt), tz, 'MMM d, yyyy h:mm a') : 'unknown';
  const to = Session.getEffectiveUser().getEmail();
  MailApp.sendEmail({
    to: to,
    subject: 'Budget backup code ' + today,
    body:
      'Your budget backup code is below and attached as a text file.\n' +
      'Last change in the app: ' + changed + '\n\n' +
      'To restore: open the budget app, tap "Restore from backup code" and paste it.\n\n' +
      code + '\n',
    attachments: [Utilities.newBlob(code, 'text/plain', 'budget-backup-' + today + '.txt')],
  });
  PropertiesService.getScriptProperties().setProperty('lastSent', String(Date.now()));
  return true;
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
