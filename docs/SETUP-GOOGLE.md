# Set up Google once (about 20 minutes)

This lets the agent read your Gmail and Google Calendar and, since Sprint 2, send a mail from your Gmail or add an event to your own calendar, but only after you tap Approve on a card that shows exactly what goes out. It can never delete or change a mail or an event. Only you can do this, because it happens in your own Google account.

**Already did this in Sprint 1?** Then skip to [Part 7. Sprint 2: allow sending mail and adding events](#part-7-sprint-2-allow-sending-mail-and-adding-events-about-10-minutes). It takes about 10 minutes.

Google moves its menus around often. The names below were right at the time of writing. If a name has changed, look for the nearest match, or send me a screenshot.

Where to do each step:

- **[Computer]** Do it on a computer. The Google Cloud website works on a phone, but it is cramped and easy to get wrong.
- **[PC]** Do it on the PC where the agent runs.
- **[Phone]** Do it on your phone in Telegram.

You will make your own small "app" in Google. It is only for you. Nobody else can use it.

## Part 1. Make a Google Cloud project

1. **[Computer]** Go to console.cloud.google.com and sign in with the Google account whose mail you want the agent to read.
   You see the Google Cloud console. If it is your first time, accept the terms. You do not need to add a card or start a free trial.
2. **[Computer]** At the top left, click the project picker (it may say "Select a project").
   A window opens with a list of projects.
3. **[Computer]** Click **New project**.
4. **[Computer]** Give it any name, for example `my agent`. Leave the rest as it is. Click **Create**.
   After a few seconds a notice says the project is ready.
5. **[Computer]** Open the project picker again and click your new project.
   Its name now shows at the top of the page. Every step below happens inside this project.

## Part 2. Turn on the Gmail and Calendar APIs

An API is the door a program uses to talk to Google. You turn on two doors: one for Gmail, one for Calendar.

6. **[Computer]** In the search bar at the top, type `Gmail API` and click the result with that name.
   You see a page about the Gmail API with an **Enable** button.
7. **[Computer]** Click **Enable**.
   The page changes to show the API's details. It is on.
8. **[Computer]** Search for `Google Calendar API`, open it and click **Enable**.
   Same as before: the details page shows.

## Part 3. Set up the sign-in screen

This is the screen Google shows when you sign in to your own app. Google now calls this area **Google Auth Platform**. Older guides call it **OAuth consent screen**.

9. **[Computer]** Open the menu (three lines, top left), then **APIs and services**, then **OAuth consent screen**. If you land on a page that says Google Auth Platform is not configured yet, click **Get started**.
   A short form opens in steps.
10. **[Computer]** **App information:** App name: anything, for example `my agent`. User support email: your own Gmail. Click **Next**.
11. **[Computer]** **Audience:** choose **External**. Click **Next**.
    External just means "an ordinary Google account". The app stays private because of the test-user step below.
12. **[Computer]** **Contact information:** your own Gmail. Click **Next**.
13. **[Computer]** Tick the box to agree to Google's policy. Click **Continue**, then **Create**.
    You land on the Google Auth Platform overview.
14. **[Computer]** In the left menu click **Audience**.
    You see "Publishing status: Testing". Leave it in Testing.
15. **[Computer]** Under **Test users**, click **Add users**, type your own Gmail address, and click **Save**.
    Your address shows in the test-user list. Only addresses on this list can sign in to your app.
16. **[Computer]** In the left menu click **Data access**, then **Add or remove scopes**.
    A panel opens with a long list. A scope is one kind of permission.
17. **[Computer]** In the panel's filter box, type `gmail.readonly`. Tick the row that ends in `/auth/gmail.readonly`.
18. **[Computer]** Clear the filter, type `calendar.readonly`, and tick the row that ends in `/auth/calendar.readonly`. For Sprint 2, also tick the two rows in Part 7, steps 39 and 40 (`gmail.send` and `calendar.events.owned`). Tick nothing else.
19. **[Computer]** Click **Update** at the bottom of the panel, then **Save** on the page.
    The scopes you ticked are listed: reading Gmail under "restricted scopes", the others under "sensitive scopes". That is normal for access to mail and calendar.

## Part 4. Make the sign-in client

20. **[Computer]** In the left menu click **Clients**, then **Create client**.
21. **[Computer]** Application type: **Desktop app**. Name: anything, for example `agent on my PC`. Click **Create**.
    A window shows a **Client ID** and a **Client secret**.
22. **[Computer]** Copy both now, or click **Download JSON** and keep that file somewhere private. Google may not show the secret again after you close this window. If you lose it, make a new client.

Keep these two out of chat, mail and the repository. The repository is public.

## Part 5. Put them on your PC

23. **[PC]** Open the agent's folder and open the file named `.env` with Notepad.
    You see lines like `TELEGRAM_BOT_TOKEN=` with your token after it.
24. **[PC]** Find these two lines near the bottom:
    `# GOOGLE_CLIENT_ID=`
    `# GOOGLE_CLIENT_SECRET=`
    Delete the `# ` at the start of each line. Without that, the agent ignores them.
25. **[PC]** Paste the client id right after `GOOGLE_CLIENT_ID=` and the secret right after `GOOGLE_CLIENT_SECRET=`. No spaces, no quote marks.
26. **[PC]** Check that the line `AGENT_BRAIN=plan` is still there. Mail and calendar work only with `plan`.
27. **[PC]** Save the file and close Notepad.
28. **[PC]** Restart the agent: click its window, press Ctrl+C, then type `npm start` and press Enter.
    You see "Paired. Listening for your messages." and "Agent is running. Press Ctrl+C to stop."

## Part 6. Connect from your phone

29. **[Phone]** In the chat with your bot, send `/connect google`.
    You get: "Open this link and sign in to Google. It asks for four permissions: read your mail, read your calendar, send mail, and add events to your own calendars. I send or add nothing until you tap Approve on a card:" then a long link, then a note about a page that cannot load.
30. **[Phone]** Tap the link. If it opens inside Telegram, use the menu to open it in your normal browser (Chrome or Safari). Copying the address is easier there.
31. **[Phone]** Choose your Google account.
    You see "Google hasn't verified this app". That is expected: it is your own app, and Google has not reviewed it because only you use it. Tap **Continue**. If you see only "Back to safety", tap **Advanced** first, then **Go to** your app's name.
32. **[Phone]** Google lists what the app wants: to read your mail, to send mail on your behalf, to view your calendars, and to create and change events on calendars you own. The words may differ a little. If there are tick boxes, tick all four (or **Select all**). Tap **Continue** or **Allow**.
    The browser tries to open a page and fails with something like "This site can't be reached". That is expected.
33. **[Phone]** Tap the address bar so the whole address shows. It starts with `http://127.0.0.1:1/`. Select all of it and copy it.
34. **[Phone]** Go back to Telegram and send that address to your bot, on its own, within 10 minutes of step 29. Put nothing before it.
    You get: "Google is connected. I can read your mail and calendar, and send a mail or add an event only when you tap Approve on a card. I cannot delete or change anything. To unlink, send /disconnect google."
35. **[Phone]** Send `what's on today?` to check it works.
    You get today's events from your calendar.

## Why the page cannot load, and why pasting the address is safe

The address `127.0.0.1` means "this same device", and nothing on your device answers there, on purpose, because the agent never opens a door that the internet could knock on. So the page fails, but Google has already put a one-time code in the address bar, and that is what you copy.

The code works once, for a few minutes, and only together with a secret that the agent made for this sign-in and keeps on your PC. Anyone who saw the address could not use it.

## Things to know

- **The 7-day limit.** While the app is in Testing, Google ends the sign-in after 7 days. Then mail and calendar questions say Google is not connected. Send `/connect google` and do steps 29 to 34 again (2 minutes). To stop this you would move the app from Testing to "In production" on the Audience page. Google may then ask to review the app because it reads Gmail. That has not been tried for this agent yet, so stay in Testing for now.
- **"Google hasn't verified this app"** shows every time you connect. That is normal for your own app.
- **If you get "I could not reach Google just now"** right after connecting, you may have left a tick box empty in step 32. Send `/disconnect google`, then `/connect google`, and tick all four boxes.
- **If you get "Google is not set up on this computer yet"**, the agent did not find the id and secret. Check steps 24 to 28, and check `AGENT_BRAIN=plan`.
- **If you get "That sign-in is no longer waiting"**, more than 10 minutes passed or the agent restarted. Send `/connect google` for a fresh link.
- **To unlink**, send `/disconnect google`. The agent revokes the sign-in at Google and deletes it from your PC. You can also check at myaccount.google.com/permissions.
- **Where the sign-in is kept:** in the agent's database file on your PC, in plain text. Anyone who can open files on your PC could read it. This is a known gap (see [PIPELINE.md](../PIPELINE.md)).

## Part 7. Sprint 2: allow sending mail and adding events (about 10 minutes)

**New in Sprint 2.** Do this once, if you set up Google in Sprint 1. If you are setting up Google for the first time and ticked all four scopes in step 18, skip this part: Part 6 already did it.

Sprint 2 lets the agent send a mail from your Gmail and add an event to your own calendar, each only after you tap Approve on a card. For that, your Google client needs two more permissions:

- `gmail.send`: send mail on your behalf. It cannot read drafts, delete or change mail.
- `calendar.events.owned`: create and change events on calendars you own. It does not touch calendars others share with you.

Google moves its menus around often. The names below were right at the time of writing, but they may have moved since. If a name has changed, look for the nearest match, or send me a screenshot.

36. **[Computer]** Go to console.cloud.google.com and sign in with the same Google account as before.
37. **[Computer]** Check that the project picker at the top shows your agent's project (for example `my agent`). If not, click it and choose that project.
38. **[Computer]** Open the menu (three lines, top left), then **APIs and services**, then **OAuth consent screen** (it may open as **Google Auth Platform**). In the left menu click **Data access**, then **Add or remove scopes**.
    The panel with the long list opens, as in step 16. Your two old scopes are already ticked. Leave them ticked.
39. **[Computer]** In the panel's filter box, type `gmail.send`. Tick the row that ends in `/auth/gmail.send`.
40. **[Computer]** Clear the filter, type `calendar.events.owned`, and tick the row that ends in `/auth/calendar.events.owned`. Do not tick the row that ends in just `/auth/calendar.events`: that one covers every calendar you can see, which is more than the agent needs.
    If you cannot find a row, the panel has a box near the bottom to add a scope by hand (it may be called **Manually add scopes**). Paste the full name, for example `https://www.googleapis.com/auth/calendar.events.owned`, and click **Add to table**.
41. **[Computer]** Click **Update** at the bottom of the panel, then **Save** on the page.
    Four scopes are listed now: the two from Sprint 1 and the two new ones. Nothing changes on your PC: the client id and secret stay the same, and the agent does not need a restart.
42. **[Phone]** In the chat with your bot, send `/connect google`.
    You get: "Google is already connected. To switch to another account, use this new link." then "Open this link and sign in to Google. It asks for four permissions: read your mail, read your calendar, send mail, and add events to your own calendars. I send or add nothing until you tap Approve on a card:" then a long link, then the note about the page that cannot load. (If Google is not connected right now, for example after the 7-day limit, the first line is left out.)
43. **[Phone]** Open the link in your normal browser and choose the same Google account. Tap past "Google hasn't verified this app" as in step 31.
44. **[Phone]** Google lists four things. If there are tick boxes, tick **all four** (or **Select all**). Tap **Continue** or **Allow**.
    The page then fails to load, as before. That is expected.
45. **[Phone]** Copy the whole address from the address bar and send it to your bot, on its own, within 10 minutes of step 42.
    You get: "Google is connected. I can read your mail and calendar, and send a mail or add an event only when you tap Approve on a card. I cannot delete or change anything. To unlink, send /disconnect google."
46. **[Phone]** To check, do row B5 of [TEST-SPRINT2.md](TEST-SPRINT2.md): ask it to mail your own second address. A card comes, and nothing is sent until you tap Approve.

**If you get "Google is connected, read-only"** after step 45, the full text is: "Google is connected, read-only: I can read your mail and calendar but not send mail or add events. To allow that, send /connect google again and allow all four boxes." One of the two new boxes was left empty, or steps 39 to 41 were not saved. Check them, then do steps 42 to 45 again.

**If you skip this part,** nothing breaks. Reading mail, the calendar and the morning brief keep working as in Sprint 1. When you ask it to send a mail or add an event, it does not show a card. It says: "To send mail and add events I need one more permission. Send /connect google and allow all four boxes."

The 7-day limit from "Things to know" still applies: after 7 days, do steps 42 to 45 again.
