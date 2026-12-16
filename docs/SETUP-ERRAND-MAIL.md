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

Your inbox stays clean, and no site learns your real address.

1. **[Computer]** In a private browser window, go to accounts.google.com/signup and make a new free Gmail account, for example `asha.jigri.helper@gmail.com`. Google may ask for a phone number; yours is fine.
2. **[Computer]** In the Google Cloud console of the app you made for Jigri (docs/SETUP-GOOGLE.md, Part 3), open **Audience** and add the new address under **Test users**. Without this step Google refuses the sign-in.
3. **[Phone]** Send `/connect errands` to Jigri. It answers with a link.
4. **[Computer or Phone]** Open the link in a private window (so your own account is not picked by mistake) and sign in with the **new** account. Google asks for one permission: read its mail. Allow it.
5. The browser lands on a page that cannot load. That is expected. Copy the whole address from the address bar and send it to Jigri within 10 minutes.
6. Jigri answers "Connected. I now use ... for sign-ups and bookings". From now on errands use the new address.

If you sign in with your own account by mistake, Jigri says so and keeps nothing: its whole inbox would otherwise count as Jigri's.

To go back to `+jigri` on your own Gmail: `/disconnect errands`. The sign-in is revoked at Google and deleted from the PC.

## What each way shows a site

| | "+jigri" on your Gmail | A mailbox of its own |
|---|---|---|
| The site sees | your real address with `+jigri` | only the new address |
| Its mail lands in | your inbox | the new account only |
| Jigri can read | only mail delivered to the `+jigri` address | all mail of the new account |

## Good to know

- Nothing is ever sent from this address. Jigri can only read it.
- Jigri looks for new mail there every 30 minutes and tells you in one line: `Mail at my address from {sender}: "{subject}".` At most 3 such lines a day, none from 22:00 to 07:00; more are counted ("And 4 more today."). Ask "what does it say?" and Jigri reads it.
- A mail there is written by strangers. Jigri never does what a mail tells it to (forward something, set a reminder, start an errand).
- `/errandmail off` stops it: errands get no address and Jigri does not look at that mail. `/errandmail on` starts it again.
- To switch it off for good on this PC, put `AGENT_ERRAND_MAIL=0` in the `.env` file and restart Jigri.
