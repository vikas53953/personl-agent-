# Jigri's own mail address (Sprint 6)

When an errand signs you up somewhere or books something, the site wants a mail address. Jigri gives it one of its own, and reads only the mail that comes to that address: the code or the link a sign-up sends, a booking confirmation. Nothing is ever sent from this address.

Send `/errandmail` in Telegram to see the address in use, which way it works, whether it is on, and when Jigri last looked for new mail there.

## What works at once: "+jigri" on your own Gmail

Once Google is connected (docs/SETUP-GOOGLE.md), nothing else is needed. Jigri reads your own address from Google and puts `+jigri` before the @: `asha.verma+jigri@gmail.com`. Gmail delivers that mail to your own inbox.

- Jigri reads only mail Gmail delivered to exactly that address. Your other mail is never given to the helper that works the browser.
- Your inbox is not kept clean: that mail lands there too.
- A site sees your real address (the part before `+jigri` is yours), and can strip the `+jigri` off.
- Some sites refuse an address with a `+`. An errand there may not get through; a mailbox of its own (below) avoids that.

## Better: a free Gmail account just for Jigri (about 10 minutes)

Your inbox stays clean, and no site learns your real address. Your own Google must be connected first (docs/SETUP-GOOGLE.md): Jigri checks the new mailbox against it.

Which account does which step:

| Step | Signed in as |
|---|---|
| 1. Make the new Gmail account | nobody (a private window) |
| 2. Add it as a test user in the Google Cloud console | **your own** account (the one that owns Jigri's Google app) |
| 4. Open the link from `/connect errands` and allow | the **new** account, in a private window |

1. **[Computer]** In a private browser window, go to accounts.google.com/signup and make a new free Gmail account, for example `asha.jigri.helper@gmail.com`. Google may ask for a phone number; yours is fine.
2. **[Computer]** Signed in as **your own** account (the one you made Jigri's Google app with), open the Google Cloud console of that app (docs/SETUP-GOOGLE.md, Part 3), open **Audience** and add the new address under **Test users**. Without this step Google refuses the sign-in with "Access blocked".
3. **[Phone]** Send `/connect errands` to Jigri. It answers with a link.
4. **[Phone or Computer]** Open the link in a private window, so your own account is not picked by mistake:
   - Phone, Chrome: tap the link and hold, choose **Open in Incognito tab**. Or copy it, open Chrome's menu (three dots), **New Incognito tab**, and paste it.
   - Phone, Safari: copy the link, tap the tabs button, choose **Private**, open a new tab and paste it.
   - Computer: copy the link, open a private window (Ctrl+Shift+N in Chrome and Edge) and paste it.

   Sign in with the **new** account.
5. Google shows "Google hasn't verified this app". That is expected: it is your own app, which only you use. Tap **Continue** (or **Advanced**, then **Go to** your app's name). Google asks for one permission: read its mail. Allow it.
6. The browser lands on a page that cannot load. That is expected. Copy the whole address from the address bar and send it to Jigri within 10 minutes.
7. Jigri answers "Connected. I now use ... for sign-ups and bookings". From now on errands use the new address.

If you sign in with your own account by mistake, Jigri says so and does not use it: its whole inbox would otherwise count as Jigri's. It deletes that sign-in from the PC only; it is not revoked at Google, because it is yours. If your own Google is not connected yet, Jigri says it cannot check the new mailbox and gives errands no address until you send `/connect google`; then it checks and tells you.

To go back to `+jigri` on your own Gmail: `/disconnect errands`. The sign-in is revoked at Google and deleted from the PC.

### The 7-day limit

While your Google app is in Testing (docs/SETUP-GOOGLE.md), Google ends this sign-in after 7 days, as it does your own. Jigri then says once: "My mailbox's sign-in ended. Send /connect errands to renew it, or /disconnect errands to use your own address with +jigri." Until you do one of the two, errands get no mail address (Jigri does not fall back to your inbox on its own), and `/errandmail` shows the same line. Renewing is steps 3 to 7 again, about 2 minutes.

## What each way shows a site

| | "+jigri" on your Gmail | A mailbox of its own |
|---|---|---|
| The site sees | your real address with `+jigri` | only the new address |
| Its mail lands in | your inbox | the new account only |
| Jigri can read | only mail delivered to the `+jigri` address | all mail of the new account |

## Good to know

- Nothing is ever sent from this address. Jigri can only read it.
- Jigri looks for new mail there every 30 minutes and tells you in one line: `Mail at my address from {sender}: "{subject}".` At most 3 such lines a day, none from 22:00 to 07:00; more are counted ("And 4 more today."). Mail an errand already read (a sign-up code) is not told again.
- Ask "what does it say?" and Jigri reads it to you: who sent it, when, the subject and the text, up to about 1,500 characters a mail. Long links are listed under "Links:" at the end; parts a mail hides from view are left out. With `+jigri` on your own Gmail it is the same mail you can see in your inbox.
- Mail Gmail puts in **Spam** is read too (a sign-up code often lands there). Mail in **Trash** is not.
- If the last look failed (Google could not be reached), `/errandmail` says so and when; Jigri tries again every 30 minutes.
- A mail there is written by strangers. Jigri never does what a mail tells it to (forward something, set a reminder, start an errand).
- `/errandmail off` stops it: errands get no address and Jigri does not look at that mail. `/errandmail on` starts it again.
- It is off unless `AGENT_ERRAND_MAIL=1` is in the `.env` file (since 25 Dec 2026). Take the line out and restart Jigri to switch it off again.
