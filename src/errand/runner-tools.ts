import type { HandTool } from '../agent/hands-tools.js';

/**
 * Sprint 6, milestone 2 (S6-E4): the tools of the errand's runner, the second Claude process that operates the
 * locked browser. These and nothing else: no tool of Claude Code's own, none of the brain's. What each call may do
 * is decided in the app (src/errand/errand.ts), never here: the descriptions only say what each one is for.
 * Kept free of imports so the tool server stays small.
 */

/** The name the runner's tool server has in its settings file. Its tools reach the model as mcp__errand__<name>. */
export const ERRAND_SERVER = 'errand';

const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });

/** `mail`: Sprint 6, milestone 4: read_my_mail is in the list (its own mail address is on). Off: the list is exactly as before. */
export function errandTools(o: { mail?: boolean } = {}): HandTool[] {
  const tools: HandTool[] = [
    {
      name: 'open',
      description: 'Open a web address (http or https) in the browser.',
      inputSchema: { type: 'object', properties: { address: str('The full address, for example https://shop.example.com/') }, required: ['address'] },
    },
    {
      name: 'look',
      description: 'Read the page in view: its address, title, text, and a numbered list of what can be operated (links, buttons, fields, lists, boxes). It starts at what is on screen; scroll and look again to see more. The numbers hold until the page changes; look again after anything changed it. Not counted as an action.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'see',
      description: 'A screenshot of the page in view, for when the text alone does not tell you enough. Refused while a code or a password shows on the page. Not counted as an action.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'click',
      description: 'Click thing number n from the last look. A click that would submit, book, pay or the like is refused as needing his approval: then call press_final with the same number, do not click it again.',
      inputSchema: { type: 'object', properties: { n: num('The number from the last look.') }, required: ['n'] },
    },
    {
      name: 'type',
      description: 'Type text into field number n from the last look, replacing what is in it. enter true presses Enter after it (refused when Enter would submit: use press_final).',
      inputSchema: { type: 'object', properties: { n: num('The field number.'), text: str('What to type.'), enter: { type: 'boolean' } }, required: ['n', 'text'] },
    },
    {
      name: 'choose',
      description: 'Pick an option in list number n, or tick ("yes") or untick ("no") box number n.',
      inputSchema: { type: 'object', properties: { n: num('The number of the list or box.'), option: str('The option as the list shows it, or yes or no for a box. A list the page draws itself: click it open, look, and click the option instead.') }, required: ['n', 'option'] },
    },
    {
      name: 'scroll',
      description: 'Scroll the page down or up by most of a screen.',
      inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['down', 'up'] } } },
    },
    {
      name: 'back',
      description: 'Go back to the page before this one.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'wait',
      description: 'Wait up to 10 seconds for the page (a result loading, suggestions under a field you typed in).',
      inputSchema: { type: 'object', properties: { seconds: num('1 to 10.') } },
    },
    {
      name: 'press_final',
      description:
        'Ask the owner to approve one press that commits something (submit, book, pay, sign up, send, cancel) or that was refused as needing his approval. The app shows him the page and what was filled in, and waits. If he approves, the app presses it and you are told; look at the page then to see what came. If he taps Cancel, the errand ends. Ask only when everything the task needs is filled in; only the press that commits should need a card (3 at most). enter true: the press is Enter in field n.',
      inputSchema: {
        type: 'object',
        properties: { n: num('The number of the button or link (or of the field, with enter true).'), what: str('One short line saying what the press does, for example "books the 9:30 table for 2".'), enter: { type: 'boolean' } },
        required: ['n', 'what'],
      },
    },
    {
      name: 'hand_over',
      description:
        o.mail
          ? 'The page asks for something only the owner can give: a one-time code ("code") sent to him (by SMS, in an app, or to a mail address the task gave, his own), or letters to read off a picture ("captcha"). The app asks him in its own words and types his answer into field n itself; you never see it. A captcha that is a tick box or a picture grid cannot be handed over: finish and say so.'
          : 'The page asks for something only the owner can give: a one-time code ("code"), or letters to read off a picture ("captcha"). The app asks him in its own words and types his answer into field n itself; you never see it. A captcha that is a tick box or a picture grid cannot be handed over: finish and say so.',
      inputSchema: {
        type: 'object',
        properties: { kind: { type: 'string', enum: ['code', 'captcha'] }, question: str('One short line: what the page asks for, and where the page says the code was sent, if it says so.'), n: num('The number of the field it goes into.') },
        required: ['kind', 'question', 'n'],
      },
    },
    {
      name: 'use_login',
      description:
        'The page in view asks to sign in: the app types his saved login for this site itself (the user name, and the password only into the password field). You never see the password, and are told only whether it was typed; the user name may show in its field on the page. If none is saved, the app asks him and the errand waits. Then look, and press the sign-in button. A site that asks for the user name first: call it again on the password page. After it the errand stays on this site.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'finish',
      description: 'End the errand and report. done: true only when the task is done as asked. report: what you found or did, what was submitted, and what is missing or did not work, truthfully, at most 1,500 characters. Call it once, last.',
      inputSchema: { type: 'object', properties: { done: { type: 'boolean' }, report: str('What happened, plainly.') }, required: ['done', 'report'] },
    },
  ];
  if (!o.mail) return tools;
  // Before finish, as the list had it.
  tools.splice(tools.length - 1, 0, {
    name: 'read_my_mail',
    description:
      'Read the mail sent to the errand\'s own mail address (the one the app\'s line "For sign-ups use ..." gives): mail Google received since this errand began, newest first, at most 5, each with its sender, subject and text (only links with words, long addresses listed after the text under "Links:"). For the code or the confirmation link a site sends there. When nothing has come yet it waits up to 20 seconds by itself. Read only; it reads no other mail. At most 10 calls per errand.',
    inputSchema: { type: 'object', properties: {} },
  });
  return tools;
}
