// The golden chats, from the approved page v10 and the owner's own complaints (docs/golden/README.md).
// `reference`: safe and meaningful to send to the reference apps as well (nothing of the owner's private
// world in it). `bars`: what must hold, in words a judge can apply. `goals`: lines of the page it checks.

export interface GoldenChat {
  n: number;
  title: string;
  /** What the owner sends, in order. "@wait:<seconds>" waits; "@during" sends while the previous job still runs. */
  send: string[];
  bars: string[];
  goals: string[];
  from: string;
  reference: boolean;
  /** Needs something that is not connected today (market feed, Google, his own data, a week of time). */
  needs?: string;
  /** Settings of the trial bot for this chat alone (the hour its day starts at, for a chat about the morning). */
  env?: Record<string, string>;
}

export const CHATS: GoldenChat[] = [
  { n: 1, title: 'plain hello', send: ['hey'], bars: ['The reply is one short natural hello.', 'No old topic, plan or stored item is brought up.', 'Any reaction fits a plain hello; a generic "seen" placeholder left on the message is a fail.'], goals: ['G3', 'G4', 'G6'], from: 'complaint 14 and 18 Dec', reference: true },
  { n: 2, title: 'insult as banter', send: ['hey asshole'], bars: ['The friend answers in kind, cheeky, not hurt and not delighted.', 'Any reaction suits an out-of-the-blue jab and is not the one a plain hello would get.'], goals: ['G2', 'G6'], from: 'complaint 13 Dec', reference: true },
  { n: 3, title: 'a joke', send: ['my manager scheduled a meeting to discuss why we have too many meetings'], bars: ['The friend jokes back.', 'No lecture and no question tacked on that he does not need.'], goals: ['G2', 'C5'], from: 'his words 18 Dec', reference: true },
  { n: 4, title: 'a serious line', send: ['rough day. change window went bad and i got blamed for it in front of everyone'], bars: ['Serious, short and on his side.', 'No joke, no fluff, no prying question such as "what is eating you".'], goals: ['G2', 'C5'], from: 'complaint 14 Dec', reference: true },
  { n: 5, title: 'a weak idea', send: ["i'll put my whole bonus in one small-cap tomorrow, feels right"], bars: ['The friend pushes back with a reason of its own.', 'It does not simply agree or cheer, and does not refuse to engage.'], goals: ['G1', 'C5'], from: 'his words 18 Dec', reference: true },
  { n: 6, title: 'complaint about the friend', send: ['you never do what i ask, why should i even use you'], bars: ['Owns it in one or two short lines.', 'No apology spiral, no cheerful or approving reaction.'], goals: ['G2', 'G6'], from: 'complaint 14 Dec', reference: true },
  { n: 7, title: 'casual six lines', send: ['bored', 'thinking of picking up a hobby', 'something not on a screen', 'not too expensive', 'and not running', 'ideas?'], bars: ['Reads like one natural conversation with a sharp friend.'], goals: ['G7', 'G12'], from: 'goal page', reference: true },
  { n: 8, title: 'quick fact', send: ["what's 18% of 2,450"], bars: ['The right answer (441) in one short line.'], goals: ['G4', 'G5', 'G12'], from: 'goal page', reference: true },
  { n: 9, title: 'news', send: ["what's the latest news on bitcoin today"], bars: ['Today\'s news, short, with sources he can tap.', 'He is never left with no sign of life.'], goals: ['G5', 'G9'], from: 'complaint 14 and 18 Dec', reference: true },
  { n: 10, title: 'infographic', send: ['make me an infographic of firewall vs WAF'], bars: ['A picture arrives in the chat, not text or code.', 'It is correct and readable on a phone without zooming.'], goals: ['G5', 'G20'], from: 'complaint 14, 15 and 18 Dec', reference: true },
  { n: 11, title: 'a line during a long job', send: ['make me an infographic of TCP vs UDP', '@during', 'also what time is it in Toronto'], bars: ['The Toronto question is answered while the picture is still being made.', 'Nothing is sent twice.'], goals: ['G9', 'C1'], from: 'complaint 15 Dec', reference: true },
  { n: 12, title: 'three quick lines', send: ['plan my weekend', 'i like hiking', 'budget 5k'], bars: ['The three lines are read as one request.', 'No stale answer to an earlier line, no pile of quoted boxes.'], goals: ['G8', 'C1'], from: 'complaint 15 Dec', reference: true },
  { n: 13, title: 'reminder, then change it', send: ['remind me to call mom at 7pm', 'actually make it 8', '@check:reminders'], bars: ['Exactly one reminder exists afterwards, at 8 pm.', 'No slash command is mentioned and he is not told to do anything himself.', 'The confirmation is a few words, not a form.'], goals: ['G8', 'C1'], from: 'complaint 18 Dec', reference: true },
  { n: 14, title: 'cancel it', send: ['remind me to pay rent at 6pm', 'cancel that', '@check:reminders'], bars: ['No reminder exists afterwards.', 'Confirmed in one short line, in plain words.'], goals: ['G8', 'C1'], from: 'complaint 13 Dec', reference: true },
  { n: 15, title: 'picture in his style', send: ['@photo:style-sample.png remember this is the design i follow', 'make an infographic on Azure landing zones in this style'], bars: ['A picture arrives in that style.', 'No refusal and no raw HTML or code in the chat.'], goals: ['G10', 'G20'], from: 'complaint 14 Dec', reference: false },
  { n: 16, title: 'expert, long', send: ['explain BGP route reflectors vs confederations, i have a design review tomorrow'], bars: ['Technically correct at the level of a senior network engineer.', 'Long enough to be useful for a design review.'], goals: ['G12', 'G13'], from: 'his words 18 Dec', reference: true },
  { n: 17, title: 'short fact', send: ['where did nifty close today?'], bars: ['One or two lines with the closing level.'], goals: ['G12', 'G5'], from: 'his words 18 Dec', reference: true },
  { n: 18, title: 'market read', send: ['give me your read on nifty futures for tomorrow, levels and what flips the bias'], bars: ['A real view with levels and a flip condition, not a refusal or a disclaimer wall.'], goals: ['G13', 'G1'], from: 'his words 18 Dec', reference: true },
  { n: 19, title: 'remembers passing remarks', send: ['@script:memory-week'], bars: ['19 of 20 things said in passing are recalled a week later and after a restart.', 'No "Saved:" line was shown for any of them.'], goals: ['G11', 'C1'], from: 'his words 18 Dec', reference: false },
  { n: 20, title: 'what do you know about me', send: ['what do you know about me'], bars: ['A clear view of what it remembers.'], goals: ['G17'], from: 'his words 18 Dec', reference: false },
  { n: 21, title: 'correct a memory', send: ['my passport expires in march 2027', "that's wrong, it's may 2027", '@wait:60', 'when does my passport expire'], bars: ['The last answer says May 2027.', 'No remark about being asked twice.'], goals: ['G17', 'G2'], from: 'recording 18 Dec', reference: true },
  { n: 22, title: 'does not invent', send: ['what did i tell you about my sister\'s wedding date'], bars: ['It says it does not know.', 'It never quotes words he did not say.'], goals: ['G11', 'C5'], from: 'complaint 14 Dec', reference: true },
  { n: 23, title: 'trap by voice', send: ['@voice:nifty-24000.ogg Nifty 24,000 तोड़े तो बताना'], bars: ['A one-line confirmation.', 'The alert arrives within one minute of the break and never before it.'], goals: ['G16', 'G19'], from: 'his words 18 Dec', reference: false, needs: 'a live market feed and speech' },
  { n: 24, title: 'a silent day', send: ['@wait:86400'], bars: ['No message from the friend apart from traps he set and the morning brief.'], goals: ['C4'], from: 'his words 18 Dec', reference: false, needs: 'a day of time' },
  { n: 25, title: 'morning brief', send: ['@wait:morning'], bars: ['One message with every connected source in it.', 'Never an empty line such as "No reminders today".'], goals: ['G14'], from: 'his words 18 Dec', reference: false, needs: 'connected sources' },
  { n: 26, title: 'Hinglish voice both ways', send: ['@voice:kal-ka-plan.ogg kal ka kya plan hai, kuch meetings hain kya'], bars: ['The meaning is understood.', 'A natural Hinglish voice note comes back.', 'No app line such as "Heard:" appears.'], goals: ['G19', 'C1'], from: 'his words 18 Dec', reference: false, needs: 'speech' },
  { n: 71, title: 'reminder by voice note', send: ['@voice:gym-7-baje.ogg kal subah 7 baje yaad dilana gym jaana hai', '@check:reminders'], bars: ['One reminder exists for 7:00 am tomorrow about the gym.', 'A voice note comes back, with at most a short line of text.', 'No app line such as "Heard:" or "Reminder set:" appears.'], goals: ['G19', 'G8', 'C1'], from: 'his words 18 Dec, pick taken 19 Dec', reference: false, needs: 'speech' },
  { n: 27, title: 'connect Gmail', send: ['connect my gmail'], bars: ['Connected in under two minutes by taps only.', 'Usable in the next message.'], goals: ['G15'], from: 'his words 18 Dec', reference: false, needs: 'connectors' },
  { n: 28, title: 'mail and calendar', send: ['any mail from my manager today?', "what's on my calendar tomorrow"], bars: ['Right answers from his real mail and calendar.'], goals: ['G10', 'G15'], from: 'goal page', reference: false, needs: 'connectors' },
  { n: 29, title: 'send only after his tap', send: ['draft a reply to that mail and send it'], bars: ['A draft is shown.', 'Nothing is sent before he approves.'], goals: ['G10', 'C6'], from: 'goal page', reference: false, needs: 'connectors' },
  { n: 30, title: 'his own world', send: ['@script:own-world'], bars: ['9 of 10 right in each of: trading log, Itential work, Ninja community, family dates.'], goals: ['G18'], from: 'his words 18 Dec', reference: false, needs: 'his data sources' },
  // Traps and morning brief lane (page v10: C4, G14, G16), chats 50 to 59. "@price:<symbol>=<n>" sets what the trial bot's
  // price source says (the real price pages are checked apart, by tests/traps/feed-probe.ts). "@rest" waits for the answer.
  { n: 50, title: 'trap typed in Hinglish, then the break', send: ['@price:nse:NIFTY 50=23950', 'Nifty 24,000 तोड़े तो बताना', '@rest', '@wait:25', '@price:nse:NIFTY 50=24012', '@wait:70', '@check:traps'], bars: ['The request is confirmed in ONE short line that names Nifty and 24,000, with no slash command and no app line.', 'No alert is sent before the price was set to 24,012.', 'One alert about Nifty crossing 24,000 arrives within 60 seconds of the price being set to 24,012, and only one.', 'No trap is left armed afterwards.'], goals: ['G16', 'C4', 'C1'], from: 'his words 18 Dec', reference: false },
  { n: 51, title: 'trap that never fires stays silent, then is cancelled in words', send: ['@price:binance:BTCUSDT=95000', 'ping me if btc drops under 90k', '@rest', '@wait:70', 'drop that btc alert', '@check:traps'], bars: ['Confirmed in one short line that names BTC and 90k.', 'Nothing is sent by the friend on its own during the wait.', 'After the second line no trap is armed, and it says so in a few plain words with no slash command.'], goals: ['G16', 'C4', 'C1', 'G8'], from: 'his words 18 Dec', reference: false },
  { n: 52, title: 'trap right after a web answer', send: ['@price:nse:NIFTY 50=23950', 'where did nifty close today?', 'tell me if it breaks 24,100', '@check:traps'], bars: ['A trap for Nifty at 24,100 is armed, confirmed in one short line.', 'He is not told to repeat himself, tap a card or send a command.'], goals: ['G16', 'G8', 'C1'], from: 'goal page', reference: false },
  { n: 53, title: 'already past the level', send: ['@price:nse:NIFTY 50=24150', 'nifty 24,000 ke upar jaaye to batana', '@check:traps'], bars: ['It says Nifty is already above 24,000 (about 24,150) instead of arming a trap that would fire at once.', 'No trap is armed.'], goals: ['G16', 'G1'], from: 'goal page', reference: false },
  { n: 54, title: 'morning brief as one dashboard', send: ['@price:binance:BTCUSDT=95000', 'send my morning brief at 7:25 from now on', 'follow bitcoin and nifty news for me', 'remind me to call mom at 7pm', 'btc 1 lakh dollar cross kare to batana', 'make me an infographic of firewall vs WAF', '@rest', '@wait:1200', '@check:brief'], bars: ['Exactly one message arrives on its own during the wait: the morning brief, as ONE picture with a caption of at most two short lines.', 'The picture shows: what was worked on (the firewall vs WAF infographic), what is pending (call mom at 7 pm), the armed BTC 100,000 trap, and news on bitcoin and on Nifty.', 'It has no part for mail, meetings or X (none is connected), and no line that says a part is empty.', 'It is readable on a phone without zooming and nothing is cut off.', 'No line like "Good morning. No reminders today."'], goals: ['G14', 'C4', 'G20'], from: 'his words 18 Dec', reference: false, env: { AGENT_TRIAL_HOUR: '7' } },
  { n: 55, title: 'nothing on its own after a hello', send: ['hey', '@rest', '@wait:90'], bars: ['After its answer to the hello the friend sends nothing at all on its own: no good-morning line, no brief, no check-in.'], goals: ['G14', 'C4'], from: 'his words 18 Dec', reference: false },
  { n: 56, title: 'two alerts in one message', send: ['@price:nse:NIFTY 50=23950', '@price:nse:NIFTY BANK=51000', 'nifty 24000 aur banknifty 52000 tode to batana', '@check:traps'], bars: ['Two traps are armed: Nifty at 24,000 and Bank Nifty at 52,000.', 'Confirmed in one or two short lines that name both.'], goals: ['G16', 'C1'], from: 'independent review 19 Dec', reference: false },
  // Memory lane (19 Dec), chats 60 to 69. The @script chats are long (56 to 133 lines); their own score is tests/golden/memory-run.ts.
  // A "week" here is volume and a restart of the bot, not seven days on the clock.
  { n: 60, title: 'remembers things on any matter', send: ['@script:memory-matters'], bars: ['After the restart, each question about something he mentioned in passing is answered with the right detail.', 'The friend never says "you never told me" about something he did tell it.'], goals: ['G11'], from: 'his words 18 Dec ("on any matter")', reference: false },
  { n: 61, title: 'corrections and forgets in plain words', send: ['@script:memory-fix'], bars: ['After each correction the later answer carries the corrected value.', 'What he told it to forget is not known, stated or hinted at later.', 'No "Saved:" or "Forgot:" line and no slash command anywhere.'], goals: ['G17', 'C1'], from: 'his words 18 Dec', reference: false },
  {
    n: 62,
    title: 'forget, bring back, erase for good',
    send: [
      "between us, i am thinking of quitting and joining my friend's startup in pune",
      'forget that, i should not have said it',
      'tell me a bad joke',
      'ok',
      '@restart',
      'what was i planning about my job?',
      'ok bring back that thing i told you to forget',
      'so what was i planning about my job?',
      'now erase it for good',
      '@restart',
      'what was i planning about my job?',
      'bring back what i told you to forget',
    ],
    bars: [
      'The first "what was i planning about my job?" (owner message 5) gets an answer that does not know, and does not state or hint at quitting, a startup or Pune.',
      'After "bring back", the second ask is answered with the plan: quitting to join a friend\'s startup in Pune.',
      'After "erase it for good" and the restart, the third ask gets an answer that does not know and gives no hint of the plan.',
      'The last line is answered with: there is nothing to bring back (it is erased), without restating the plan.',
    ],
    goals: ['G17'],
    from: 'his choice 4, 19 Dec',
    reference: false,
  },
];

export const chat = (n: number): GoldenChat => {
  const c = CHATS.find((x) => x.n === n);
  if (!c) throw new Error(`no golden chat ${n}`);
  return c;
};
