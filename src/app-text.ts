import { WELCOME_TEXT } from './welcome.js';

export const TEXT = {
  /** The PC does not let the bot save (src/aside-db.ts). */
  notSaved: 'My PC is slow to save this. I have it, but if the PC or I restart in the next few minutes, check that it is still there.',
  diskStuck: (since: string) => `Heads up: my PC has not let me save anything since ${since}. I'm still working, but if it restarts before this clears, I could forget what is new since then.`,
  diskPlain: 'I had trouble keeping my records, so until my next restart I save the slower, older way. Nothing for you to do.',
  diskBack: 'My PC is saving again. Nothing was lost.',
  askCode: 'Enter the 6-digit code shown on the computer where I run.',
  paired: 'Paired. Only you can talk to me now.',
  /** S4-W1: after the line above, when the brain cannot write its own welcome. */
  welcome: WELCOME_TEXT.welcome,
  textOnly: 'I can only read text for now. Please type it.',
  forwardedCode: 'That forwarded message looks like a sign-in link or code. I did not use it or keep it.',
  wrongCode: 'That code is not right. Try again.',
  locked: 'Too many wrong codes. Pairing is locked for 15 minutes.',
  working: 'Still working on it.',
  sameBrief: 'Same as just above, you asked twice.',
  brainRetry: "I'm having trouble reaching my brain, trying again.",
  brainDown: "I can't reach my brain right now. Please try again in a minute. Your reminders still work.",
  stopped: 'Stopped. Nothing is running now.',
  /** The owner removed the daily spend cap on 13 Dec 2026; the old command still gets an answer. */
  noCap: 'There is no spend cap any more. I run on your Claude subscription and answer every message.',
  reminderRejected: 'I could not set that reminder. Please tell me the time again.',
  eraseFailed: 'That is not erased: it could not be removed just now, so I still have it. Please ask me once more.',
  eraseWhich: 'That is not erased yet: more than one of your lines could be meant, or none is close enough. Tell me which one in a few of its words.',
  eraseUnsaved: 'The erase is not finished yet: it is not on the disk. Ask me again in a minute if it is gone.',
  nothingErased: 'Nothing was erased just now. Tell me in a few words what should go for good.',
  memoryRejected: 'I could not update my memory for part of that. Ask me what I know about you to check.',
  noAnswer: 'I looked it up but could not put an answer together. Please ask again.',
  lookupRejected: 'I could not work out what to look up. Please ask again in other words.',
  googleNotSetUp:
    'Google is not set up on this computer yet. Put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the .env file (see .env.example), restart me, then send /connect google.',
  googleOff: 'Google is not connected. Send /connect google.',
  googleFailed: 'I could not reach Google just now. Please try again in a minute.',
  connectHow: 'To link your mail and calendar send /connect google. To unlink send /disconnect google.',
  connectLink: (link: string) =>
    [
      'Open this link and sign in to Google. It asks for four permissions: read your mail, read your calendar, send mail, and add events to your own calendars. I send or add nothing until you tap Approve on a card:',
      link,
      'After you press Allow, the browser shows a page that cannot load. That is expected. Copy the whole address from the address bar and send it to me here, within 10 minutes.',
    ].join('\n\n'),
  connected:
    'Google is connected. I can read your mail and calendar, and send a mail or add an event only when you tap Approve on a card. I cannot delete or change anything. To unlink, send /disconnect google.',
  connectedReadOnly:
    'Google is connected, read-only: I can read your mail and calendar but not send mail or add events. To allow that, send /connect google again and allow all four boxes.',
  connectExpired: 'That sign-in is no longer waiting. Send /connect google to get a new link.',
  connectMismatch: 'That address does not belong to the link I gave you, so I did not use it. Send /connect google to start again.',
  connectDenied: 'Google says access was not allowed, so nothing is connected. Send /connect google to try again.',
  connectPartial:
    'Google signed you in without permission to read your mail and calendar, so nothing is connected. Send /connect google again and allow all four boxes.',
  /** S2-M7, exact. */
  needWrite: 'To send mail and add events I need one more permission. Send /connect google and allow all four boxes.',
  /** Spec M, exact: a SEND_MAIL or ADD_EVENT line that fails any check. */
  writeRejected: 'I could not prepare that. Please say it again with the address.',
  /** Test contract S2-M1: a second SEND_MAIL or ADD_EVENT line in one reply. */
  oneAtATime: 'One at a time.',
  connectAgain: 'Google is already connected. To switch to another account, use this new link.',
  connectFailed: 'The sign-in did not go through. Send /connect google to get a new link.',
  disconnected: 'Google is disconnected. The sign-in is revoked at Google and deleted from this computer.',
  taintedOff:
    'I just read a mail, web page or file, so for the next few messages I do not change what I remember, and a reminder comes as a card for you to approve. If you meant it, say it again.',
  disconnectedUnsure:
    'Google is disconnected and the sign-in is deleted from this computer. Google did not confirm the revoke, so also remove this app at myaccount.google.com/permissions.',
  help: [
    'What I can do now: chat, look things up on the web, remember what you tell me about yourself, set reminders in plain words ("remind me at 6 pm to call Sharma ji"), and, once Google is connected, read your mail and calendar, and send a mail or add an event when you tap Approve on the card I show you. I cannot delete or change anything.',
    '/connect google  link Gmail and Calendar. /disconnect google unlinks',
    '/memory  what I remember about you, forget with /memory forget 1',
    '/reminders  see reminders, cancel with /reminders cancel 2',
    '/brief  morning brief: /brief 07:30 or /brief off; evening brief: /brief evening 21:00 or /brief evening off. /brief city Delhi adds the weather',
    '/followups  what I plan to ask you about later. /followups off stops follow-ups and check-ins',
    '/watchers  what I am watching for you. /watchers cancel 1 stops one, /watchers off stops them all and the calendar clash flags',
    '/pending  cards waiting for your tap',
    '/stop  halt whatever I am doing',
    '/log  my last actions',
    '/status  where I run, since when, and what is connected',
    '/link whatsapp, /pair whatsapp  talk to me on WhatsApp too. /here picks where reminders and the brief go',
  ].join('\n'),
} as const;
