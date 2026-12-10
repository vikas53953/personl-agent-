# Moving your agent to a server

This moves the agent from your PC to a small rented Linux computer (a "server") that is always on. After this, the agent answers even when your PC is off. Your pairing, memory and reminders come along.

Each step says where you do it:

- **Phone**: on your phone.
- **PC**: on your Windows PC, in PowerShell (press Start, type PowerShell, open it).
- **Server**: in the window that is connected to the server (step 4 shows how).

Text in a grey box is typed exactly as shown, then Enter. Where it says `SERVER-ADDRESS` or `YOUR-LOGIN`, put in your own values instead.

It takes about an hour. Nothing on your PC is deleted, so you can go back (see the end).

## Before you start

- Your agent works on your PC today.
- On your PC, the agent folder is up to date (the same version you want on the server).
- You know your Claude account login (the one with your Claude subscription).

## Steps

1. **Phone or PC: rent the server.** At a hosting company of your choice, rent the smallest Linux server with:
   - Ubuntu 24.04 LTS
   - 2 GB of memory
   - a region in India (for example Mumbai)
   - log in with an "SSH key" (the next step makes one)

   Note down the server's address (four numbers with dots) and the login name the company gives you (often `root` or `ubuntu`). This is `SERVER-ADDRESS` and `YOUR-LOGIN` below.

2. **PC: make a key to log in with.** Type:

   ```
   ssh-keygen -t ed25519
   ```

   Press Enter at each question. Then show the public half of the key:

   ```
   Get-Content $HOME\.ssh\id_ed25519.pub
   ```

   Copy that one line and paste it into the hosting company's page where it asks for an SSH key. (If the server already exists, the company's help page says where to add a key.)

3. **PC: pack the agent to send.** Go to the agent folder and make one file of it:

   ```
   cd PATH-OF-YOUR-AGENT-FOLDER
   git archive -o agent.tar HEAD
   scp agent.tar YOUR-LOGIN@SERVER-ADDRESS:~/
   ```

   The first time, it asks "Are you sure you want to continue connecting". Type `yes`.

4. **PC: connect to the server.** Type:

   ```
   ssh YOUR-LOGIN@SERVER-ADDRESS
   ```

   The window now talks to the server. All **Server** steps are typed here. To leave the server later, type `exit`.

5. **Server: install Node.js 22.** Type these three lines:

   ```
   curl -fsSL https://deb.nodesource.com/setup_22.x -o nodesource_setup.sh
   sudo bash nodesource_setup.sh
   sudo apt-get install -y nodejs
   ```

   Then check:

   ```
   node --version
   ```

   It must show v22.13 or a higher number.

6. **Server: install Claude Code.** Type:

   ```
   sudo npm install -g @anthropic-ai/claude-code
   claude --version
   ```

   The version must be 2.1.318 or higher, so the agent can see when its sign-in ends.

7. **Server: unpack the agent and run the install script.** Type:

   ```
   mkdir -p ~/agent
   tar -xf ~/agent.tar -C ~/agent
   cd ~/agent
   sudo bash scripts/install-linux.sh
   ```

   It takes a minute or two. It ends with:

   ```
   Installed. Next: sign in Claude Code as saathi.
   ```

   The script made a user called `saathi` that runs the agent, built the agent as that user and put it in `/opt/saathi`, made the data folder `/var/lib/saathi` and an empty settings file `/etc/saathi/env`. It did not start the agent yet. Running it again is safe. (WhatsApp's parts are not installed now; see "WhatsApp on the server" below if you use it.)

8. **Server, then Phone or PC: sign Claude Code in with your subscription.** On the server type:

   ```
   sudo -iu saathi
   claude auth login
   ```

   It shows a long web link. Open that link on your phone or PC, sign in with your Claude account (the one with your subscription), and press Authorize. The page shows a code. Copy the code, paste it into the server window, and press Enter. Then check:

   ```
   claude auth status --text
   exit
   ```

   It should say you are logged in, and may show a line `Sign-in ends:` with a date. The agent warns you in Telegram 10 days before that date. The `exit` takes you back from `saathi` to your own login.

9. **PC: stop the PC copy.** Two copies on one bot fight over your messages. In the agent folder on your PC type:

   ```
   npm run agent:stop
   npm run agent:uninstall
   ```

   The second line stops the PC from starting the agent again every 5 minutes. If you started it by hand in a window, close that window too.

10. **PC: send your settings and your data file to the server.** Still in the agent folder on your PC:

    ```
    scp .env YOUR-LOGIN@SERVER-ADDRESS:~/agent.env
    scp data\agent.sqlite YOUR-LOGIN@SERVER-ADDRESS:~/agent.sqlite
    ```

    Do this only after step 9, so nothing changes in the file while it is copied.

11. **Server: put them in place.** Connect again if needed (step 4), then type:

    ```
    sudo install -m 0600 -o root -g root ~/agent.env /etc/saathi/env
    sudo install -m 0600 -o saathi -g saathi ~/agent.sqlite /var/lib/saathi/agent.sqlite
    rm ~/agent.env ~/agent.sqlite
    ```

12. **Server: give the server a name, and remove two old lines.** Open the settings file:

    ```
    sudo nano /etc/saathi/env
    ```

    - If you see a line starting with `AGENT_DB=` or `AGENT_DATA_DIR=`, delete that line. The server has its own data folder (the agent ignores those lines there anyway, but they only confuse).
    - Add a line with your own short name for this server, for example `AGENT_HOST_LABEL=myserver`. Any word you like.
    - Check the form of every line: `NAME=value` and nothing else. No `export ` at the start of a line, and no `# comment` after a value on the same line. The server reads this file differently from the PC, so such a line can mean something else there. A comment goes on its own line starting with `#`.
    - If Claude Code is somewhere unusual (not in `/usr/bin` or `/home/saathi/.local/bin`), add `CLAUDE_BIN=` and its full path.

    Save with Ctrl+O, Enter, then close with Ctrl+X.

13. **Server: start the agent.** Type:

    ```
    sudo systemctl start saathi
    sudo systemctl status saathi --no-pager
    ```

    It should say `active (running)`. To see its last lines:

    ```
    sudo journalctl -u saathi -n 30 --no-pager
    ```

    It should say `Paired. Listening for your messages.` From now on it starts by itself when the server starts, and comes back within 10 seconds if it crashes.

14. **Phone: check it in Telegram.** Send `/status`. It names your server (the word from step 12) and says `Brain signed in: yes`. Send `hi`; it answers. Send `/memory` and `/reminders`; they show the same as on your PC.

15. **Server: check that it opens no door to the internet (optional).** Type:

    ```
    sudo ss -ltnp
    ```

    No line should mention `node` or `saathi`.

16. **Phone or PC: a warning when the whole server is down (optional).** The agent cannot tell you it is down when the server itself is off. A free uptime check service can. Sign up at one that gives you a "ping URL" starting with `https://`, set it to expect a ping every 5 minutes, then on the server add a line to the settings file (step 12) like `AGENT_DEADMAN_URL=https://the-address-they-gave-you` and type `sudo systemctl restart saathi`. If the pings stop, the service mails or texts you. Without that line, nothing is sent.

## WhatsApp on the server (only if you use it)

The WhatsApp link (the spare number's login) is a folder next to the database. Step 10 did not copy it, on purpose: it is the key to the spare number. Re-make it on the server; that is the safe way.

1. **Phone, before step 9 (or now, if the PC copy still runs):** in Telegram send `/disconnect whatsapp`. The PC logs the spare number out and deletes its login. If the agent says the link was down, also remove the device on the spare phone: WhatsApp, **Settings**, **Linked devices**, tap the agent's device, **Log out**.
2. **Server:** make sure `/etc/saathi/env` has the two lines `WHATSAPP_ENABLED=1` and `WHATSAPP_NUMBER=...` (step 12 shows how to open it). Then install WhatsApp's parts and restart:

   ```
   cd ~/agent
   sudo bash scripts/install-linux.sh
   sudo systemctl restart saathi
   ```

3. **Phone and spare phone:** in Telegram send `/link whatsapp` and `/pair whatsapp`, and follow docs/SETUP-WHATSAPP.md from step 10.

Moving the folder instead (only if you cannot re-link): stop the PC copy first (step 9), copy `data\whatsapp` from the PC to `/var/lib/saathi/whatsapp`, then on the server `sudo chown -R saathi:saathi /var/lib/saathi/whatsapp` and `sudo chmod 0700 /var/lib/saathi/whatsapp`, delete every other copy of the folder (on the PC and in your home folder on the server), and do step 2 above. Never run both copies with the link: WhatsApp then stops one of them.

## Later

- **Sign-in about to end.** When Telegram says "My brain's sign-in ends on ...", repeat step 8.
- **Brain not signed in.** When Telegram says "My brain is not signed in on the server", repeat step 8, then type `sudo systemctl restart saathi`.
- **"Another copy of me is running somewhere else."** The PC copy is running again. Do step 9 on the PC.
- **Turning WhatsApp on or off on the server.** Change `WHATSAPP_ENABLED` in `/etc/saathi/env`, then run the install script again (`cd ~/agent && sudo bash scripts/install-linux.sh`) and `sudo systemctl restart saathi`. The script installs WhatsApp's parts only when that line says 1.
- **A new version of the agent.** Repeat step 3 on the PC, then on the server: `rm -rf ~/agent && mkdir -p ~/agent && tar -xf ~/agent.tar -C ~/agent && cd ~/agent && sudo bash scripts/install-linux.sh && sudo systemctl restart saathi`.
- **Stop it for a while:** `sudo systemctl stop saathi`. Start again: `sudo systemctl start saathi`.

## Going back to the PC

1. **Server:** `sudo systemctl stop saathi` and `sudo systemctl disable saathi`.
2. **PC:** if you want the newest memory and reminders, copy the file back first: `scp YOUR-LOGIN@SERVER-ADDRESS:~/agent.sqlite data\agent.sqlite` after you ran `sudo install -m 0600 -o YOUR-LOGIN /var/lib/saathi/agent.sqlite ~/agent.sqlite` on the server.
3. **PC:** `npm run agent:install`.
