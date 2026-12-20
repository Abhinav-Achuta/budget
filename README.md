# budget

## Weekly backup email

The app can email your backup code to you every Sunday at 9 AM. It uses a small Google Apps Script that runs in your own Google account, so your data only goes to you.

One-time setup (about 5 minutes, easiest on a computer):

1. Go to [script.google.com](https://script.google.com) and click **New project**.
2. Delete what's in the editor, paste in everything from [`backup-mailer.gs`](backup-mailer.gs), and click **Save**.
3. In the function menu at the top pick **setup**, then click **Run**. Allow the permissions it asks for (Google will warn that the app isn't verified because you wrote it: click **Advanced**, then **Go to project**).
4. Click **Deploy → New deployment**, pick **Web app** as the type, set **Execute as: Me** and **Who has access: Anyone**, then click **Deploy**. Copy the **Web app URL** (it ends in `/exec`).
5. Open the budget app, scroll to **Weekly backup email**, tap **Set up weekly email** and paste the URL. You should get a test email within a minute.

After that the app sends your latest data to the script whenever you change something, and the script emails the newest code every Sunday. **Email backup code now** sends one right away. Keep the URL private, since anyone with it could send you emails. To change the day or time, edit `SEND_DAY` and `SEND_HOUR` at the top of the script and run **setup** again.
