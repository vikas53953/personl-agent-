# Set up WhatsApp (about 20 minutes)

This lets you talk to your agent on WhatsApp as well as on Telegram. Same agent, same memory, same reminders. Nobody else can talk to it there.

Where to do each step:

- **[Phone]** Your own phone, the one you use every day.
- **[Spare phone]** A second phone with the spare SIM in it.
- **[PC]** The computer (or server) where the agent runs.

## First, the risk, said plainly

- WhatsApp does not allow programs like this one. Its terms forbid using WhatsApp "through automated or other means" and "auto-messaging". WhatsApp can ban the spare number at any time, without warning, and getting it back is not in your hands.
- That is why it runs on a **spare number**, never on your own number. If the spare number is banned, you lose nothing but that SIM. Your own WhatsApp is not touched.
- The agent only ever writes to you. It never writes to anyone else, never joins groups, and never answers strangers. That keeps the risk low, but not zero.
- The agent keeps the spare number's login in a folder on the PC. Anyone who copies that folder can read and send as the spare number. Keep the PC locked.
- WhatsApp changes often. Some day WhatsApp on the agent may stop working until it is updated. Telegram keeps working when that happens.

If you are not fine with this, stop here. Telegram alone is enough.

## Part 1. The spare number

1. **[Spare phone]** Put a spare SIM in a spare phone. A cheap prepaid SIM is fine.
2. **[Spare phone]** Install WhatsApp (the normal app, not WhatsApp Business) and set it up on the spare number, as you would on any new phone.
3. **[Spare phone]** Give it a name you will recognise, for example "My Agent".
4. **[Spare phone]** Keep this phone charged and switch it on now and then, at least once a week. If it stays off for about two weeks, WhatsApp may unlink the agent.
5. **[Phone]** Save the spare number in your own contacts, so you can find the chat later.

## Part 2. Tell the agent about it

6. **[PC]** Stop the agent if it is running.
7. **[PC]** In the agent's folder, run `npm install`. This fetches the WhatsApp part, which is only used when you turn it on. It is the package named exactly `baileys`, at a fixed version. Do not install any other package with a similar name: fake copies have stolen WhatsApp accounts.
8. **[PC]** Open the `.env` file in the agent's folder and add these two lines. Use the spare number with its country code, digits only. For an Indian number, 91 and then the 10 digits:

   ```
   WHATSAPP_ENABLED=1
   WHATSAPP_NUMBER=919876543210
   ```

9. **[PC]** Save the file and start the agent again.

## Part 3. Link the spare number to the agent

10. **[Phone]** In Telegram, send `/link whatsapp` to your agent.
    It answers with an 8-character code and tells you where to type it.
11. **[Spare phone]** Open WhatsApp. Go to **Settings**, then **Linked devices**, then **Link a device**. When the camera opens, tap **Link with phone number instead**. Type the 8-character code.
    The code works for a few minutes. If it runs out, send `/link whatsapp` again for a new one.
12. **[Phone]** Wait for Telegram to say: "WhatsApp is linked to the spare number."
    On the spare phone, Linked devices now shows one more device.

## Part 4. Pair your own WhatsApp

This tells the agent which WhatsApp is yours. Only that chat will ever get answers.

13. **[Phone]** In Telegram, send `/pair whatsapp`.
    It answers with a 6-digit code. The code works for 10 minutes.
14. **[Phone]** Open WhatsApp on your own phone, open the chat with the spare number, and send just those 6 digits.
15. **[Phone]** WhatsApp answers: "Paired. Only you can talk to me here now." Telegram also tells you it is paired.
    If a wrong code comes in, Telegram tells you once. Each chat gets three tries; after ten wrong codes in all, the code stops working. Send `/pair whatsapp` again for a fresh code.

## Part 5. Use it

16. **[Phone]** Write to the spare number on WhatsApp the way you write on Telegram. It is the same agent: it remembers what you told it on either app.
17. **[Phone]** When the agent asks before doing something (a card), WhatsApp has no buttons. The card ends with a line like "Nothing is sent until you reply ok 4821". To go ahead, reply `ok 4821` with that card's own number. To cancel, reply `no 4821`. Words like "yes" or "haan" do nothing on their own. The number works once, and only for 15 minutes.
18. **[Phone]** Reminders and the morning brief come on Telegram. To get them on WhatsApp instead, send `/here` in WhatsApp. To move them back, send `/here` in Telegram. If WhatsApp is down, they come on Telegram anyway.
19. **[Phone]** Photos and PDFs on WhatsApp are not read yet. Send them on Telegram for now.

## Unlink

20. **[Phone]** To unlink, send `/disconnect whatsapp` in Telegram. The agent logs the spare number out, deletes its login from the PC, and forgets which WhatsApp is yours. If the link was down at that moment, it says so: then also remove the agent's device on the spare phone (step 21). To use WhatsApp again, start from step 10.
21. **[Spare phone]** You can also unlink from the spare phone: **Settings**, **Linked devices**, tap the agent's device, **Log out**. Telegram then tells you: "WhatsApp unlinked the spare number. Send /link whatsapp to link it again."
22. **[PC]** To turn WhatsApp off completely, remove the two lines from `.env` (or set `WHATSAPP_ENABLED=0`) and restart the agent.

## If something goes wrong

- **Telegram says WhatsApp support is not installed.** Run `npm install` in the agent's folder on the PC and restart it.
- **Telegram says WHATSAPP_NUMBER is missing or wrong.** Check the line in `.env`: country code and digits only, no spaces needed.
- **No code comes back after /link whatsapp.** Wait a few minutes and try again. WhatsApp limits how often codes can be asked for.
- **Telegram says another copy opened the WhatsApp link.** The agent is running twice, perhaps on the PC and on a server. Stop one, then restart the other.
- **The spare number was banned.** Nothing on your own WhatsApp changes. Send `/disconnect whatsapp` in Telegram. You can try again with another spare SIM, or stay on Telegram.
