# Saved logins: the secure page (about 10 minutes)

Errands can sign in on a site with a login you saved. You save a login in one of two ways:

- **At the PC**: `npm run agent:login -- add irctc.co.in` in the agent's folder. It works with no setup.
- **From your phone**: a button in Telegram opens a small page where you type the login. That page must be published once, as below. Until it is, the bot tells you to use the PC way.

## What the page can and cannot see

- The page is one static file, `docs/vault/index.html`. It loads nothing from anywhere: no Telegram script, no font, no picture. Its content security policy allows only its own script and style (by hash), and `connect-src`, `form-action`, `img-src`, `frame-src` and `base-uri` are all `'none'`. It keeps nothing in the browser.
- For each request the bot makes a fresh key pair and puts the public key, the site and a request id in the button's address. The page encrypts what you type on the phone (ECDH P-256, HKDF-SHA-256, AES-256-GCM), pads it to a fixed length, and hands only the encrypted block to Telegram ("send data to the bot"). The private key never leaves the bot's memory and is dropped after one use or 10 minutes.
- So Telegram and GitHub see only the encrypted block and the site's name. Neither can read the login.
- What you trust: that GitHub serves the file as published and that Telegram's app runs it unchanged. Someone who could change the published file could change what it does. Publish it from a repository only you can write to, and turn on two-factor sign-in for that GitHub account.
- On the PC the login is stored encrypted in the agent's database. The key is in `data/vault.key`: on Windows it is locked to your Windows account (DPAPI); elsewhere the file is readable only by the user the agent runs as. Nothing in the agent shows a password: not the chat, the brain, an errand's helper, the log or `/logins`.

## Publish the page with GitHub Pages

GitHub Pages on a free account needs a public repository. Publishing the agent's own `/docs` folder would publish every document in it, so use a separate, small public repository that holds only the page.

1. **[Computer]** On github.com, click **+** (top right), **New repository**. Name it `jigri-vault`. Choose **Public**. Click **Create repository**.
2. **[Computer]** Click **Add file**, **Upload files**. Upload `docs/vault/index.html` from the agent's folder (the file itself, not the folder). Click **Commit changes**.
3. **[Computer]** Open the repository's **Settings**, then **Pages** (left side).
4. Under **Build and deployment**, **Source**: **Deploy from a branch**. **Branch**: `main`, folder `/ (root)`. Click **Save**.
5. Wait a minute and reload. The page shows "Your site is live at `https://YOURNAME.github.io/jigri-vault/`".
6. Open that address in a browser. You see "This page needs a request from Jigri". That is right: it only works from the button.

(If your agent's repository is already public and you are happy for all of `docs` to be public, you can instead pick branch `main`, folder `/docs` in that repository's Pages settings. The address is then `https://YOURNAME.github.io/REPOSITORY/vault/`.)

When you update the agent and `docs/vault/index.html` has changed, upload it again (step 2).

## Tell the agent

1. **[PC]** Open `.env` in the agent's folder and add the address from step 5, ending in `/`:

   ```
   AGENT_VAULT_PAGE=https://YOURNAME.github.io/jigri-vault/
   ```

   It must start with `https://` and have no `?` or `#`. A wrong value stops the agent at start with a line that names `AGENT_VAULT_PAGE`.
2. Restart the agent.
3. **[Phone]** In Telegram send `/logins add example.com`. A button "Type the login for example.com" comes. Tap it, type anything, tap Save. The bot answers "Saved the login for example.com. ...". Then remove it as below.

The button works in the Telegram app on the phone. Telegram Desktop and Telegram Web have not been tried; if the button does nothing there, use the phone or the PC way.

## Save, list and remove logins

- Phone: `/logins add irctc.co.in`, or just tell Jigri "save my IRCTC login". It sends the button; it never asks for a password in the chat. If you ever type a password in the chat by mistake, change that password.
- PC: `npm run agent:login -- add irctc.co.in`. It asks for the user name, then the password twice (not shown as you type). This works while the bot runs.
- `/logins` (or `npm run agent:login -- list`) lists sites and user names, numbered. Never a password.
- `/logins remove 2` (or `npm run agent:login -- remove irctc.co.in`) deletes one.
- Use the site's name as it is in the address bar when you sign in (for example `irctc.co.in`, `www.` is dropped). A login is used only on that exact site, over https, and an errand that used it cannot open any other site afterwards.

To switch logins off completely, add `AGENT_LOGINS=0` to `.env` and restart. To delete all saved logins, stop the agent and delete `data/vault.key`: the saved passwords cannot be opened without it (remove each one with `/logins remove` first if you want the list empty too).
