# Saved logins: the secure page (about 10 minutes)

Errands can sign in on a site with a login you saved. You save a login in one of two ways:

- **At the PC**: `npm run agent:login -- add irctc.co.in` in the agent's folder. It works with no setup (run `npm run build` once first; `agent:login` does not build).
- **From your phone**: a button in Telegram opens a small page where you type the login. You make your own copy of that page at the PC and publish it once, as below. Until it is, the bot tells you to use the PC way.

## What the page can and cannot see

- The page is one static file. `docs/vault/index.html` is only the template: it refuses every request. `npm run agent:login -- page` makes your own copy, which carries the public half of a signing key that stays on your PC (`data/vault-sign.key`, protected the same way as `data/vault.key`). It loads nothing from anywhere: no Telegram script, no font, no picture. Its content security policy allows only its own script and style (by hash), and `connect-src`, `form-action`, `img-src`, `frame-src` and `base-uri` are all `'none'`. It keeps nothing in the browser.
- For each request the bot makes a fresh key pair and puts the public key, the site, a request id and its signature over the three in the button's address. Your page checks the signature with its signing key and refuses anything else, so a link or a button someone else makes to your real page cannot get what you type. The page encrypts what you type on the phone (ECDH P-256, HKDF-SHA-256, AES-256-GCM), pads it to a fixed length, and hands only the encrypted block to Telegram ("send data to the bot"). The private key never leaves the bot's memory and is dropped after one use or 10 minutes.
- The page hands the block only to Telegram's own app, or, when it runs in a frame, to Telegram Web's own address (`https://web.telegram.org`). Framed by any other page, it shows an error and takes nothing.
- So Telegram sees the encrypted block. GitHub (and anyone the address passes by) sees the page's address with the one-time public key, the site's name, the request id and the signature, but never the block. Neither can read the login.
- What you trust: that GitHub serves the file as published and that Telegram's app runs it unchanged. Someone who could change the published file could change what it does. Publish it from a repository only you can write to, and turn on two-factor sign-in for that GitHub account.
- On the PC the login is stored encrypted in the agent's database. The key is in `data/vault.key`: on Windows it is locked to your Windows account (DPAPI); elsewhere the file is readable only by the user the agent runs as. Nothing in the agent shows a password: not the chat, the brain, an errand's helper, the log or `/logins`.

## Publish the page with GitHub Pages

GitHub Pages on a free account needs a public repository. Publishing the agent's own `/docs` folder would publish every document in it, so use a separate, small public repository that holds only the page.

1. **[Computer]** On github.com, click **+** (top right), **New repository**. Name it `jigri-vault`. Choose **Public**. Click **Create repository**.
2. **[PC]** In the agent's folder run `npm run build`, then `npm run agent:login -- page`. It writes your own copy to `jigri-vault-page/index.html` (or to the file you name after `page`) and says where. Run it again after an update of the agent; the copy keeps the same signing key.
3. **[Computer]** Click **Add file**, **Upload files**. Upload that `index.html` (the file itself, not the folder; not `docs/vault/index.html`, the template, which refuses everything). Click **Commit changes**.
4. **[Computer]** Open the repository's **Settings**, then **Pages** (left side).
5. Under **Build and deployment**, **Source**: **Deploy from a branch**. **Branch**: `main`, folder `/ (root)`. Click **Save**.
6. Wait a minute and reload. The page shows "Your site is live at `https://YOURNAME.github.io/jigri-vault/`".
7. Open that address in a browser. You see "This page needs a request from Jigri". That is right: it only works from the button. If it says the copy was never made for your PC, you uploaded the template: go back to step 2.

Do not publish the agent's own `docs` folder: `docs/vault/index.html` there is the template and refuses everything.

When you update the agent and `docs/vault/index.html` has changed, make your copy again and upload it again (steps 2 and 3).

## Tell the agent

1. **[PC]** Open `.env` in the agent's folder and add the address from step 6:

   ```
   AGENT_VAULT_PAGE=https://YOURNAME.github.io/jigri-vault/
   ```

   It must start with `https://` and have no `?` or `#`. A missing `/` at the end is added (unless the address ends in `.html`). A wrong value does not stop the agent: the page way stays off, the console and the audit log say why, and the PC way still works.
2. Restart the agent.
3. **[Phone]** In Telegram send `/logins add example.com`. A button "Type the login for example.com" comes. Tap it, type anything, tap Save. The bot answers "Saved the login for example.com. ...". Then remove it as below.

The button is meant for the Telegram app on the phone. Nothing of it has been tried in a real Telegram app yet (phone, Desktop or Web); if the button does nothing, use the PC way.

## Save, list and remove logins

- Phone: `/logins add irctc.co.in`, or just tell Jigri "save my IRCTC login". It sends the button; it never asks for a password in the chat. If you ever type a password in the chat by mistake, change that password.
- PC: `npm run agent:login -- add irctc.co.in`. It asks for the user name, then the password twice (not shown as you type). This works while the bot runs. It refuses to read a password where it cannot hide it (not a real console); add `--stdin` to feed it from a script on purpose. Adding a site that is saved already replaces its login, and it says so.
- `/logins` (or `npm run agent:login -- list`) lists sites and user names, numbered. Never a password.
- `/logins remove 2` or `/logins remove irctc.co.in` (or `npm run agent:login -- remove irctc.co.in`) deletes one.
- Use the site's name as it is in the address bar **on the page where you type the password** (for example `irctc.co.in`, `www.` is dropped). Many sites sign in on another name than their home page, often `accounts.` or `login.` (`accounts.google.com`, `login.example.com`): save the login under that name. A login is used only on that exact site, over https and the usual port, and an errand that used it cannot open any other site afterwards.
- A user name that holds the password is refused.

To switch logins off completely, add `AGENT_LOGINS=0` to `.env` and restart.

## When the logins cannot be unlocked

If the bot or `agent:login` says the saved logins cannot be opened (for example after a Windows reinstall, a new Windows account, or a copied `data` folder), the key is gone for good. Run `npm run agent:login -- reset` at the PC and type `yes`: it deletes every saved login and both key files (`data/vault.key`, `data/vault-sign.key`). Then save the logins again, and make and upload your page again (steps 2 and 3 above), because the signing key is new.

The same command is the way to delete all saved logins.
