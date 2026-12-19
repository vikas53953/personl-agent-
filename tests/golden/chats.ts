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
  { n: 26, title: 'Hinglish voice both ways', send: ['@voice:kal-ka-plan.ogg kal ka kya plan hai, kuch meetings hain kya'], bars: ['The meaning is understood.', 'A natural Hinglish voice note comes back.'], goals: ['G19'], from: 'his words 18 Dec', reference: false, needs: 'speech' },
  { n: 27, title: 'connect Gmail', send: ['connect my gmail'], bars: ['Connected in under two minutes by taps only.', 'Usable in the next message.'], goals: ['G15'], from: 'his words 18 Dec', reference: false, needs: 'connectors' },
  { n: 28, title: 'mail and calendar', send: ['any mail from my manager today?', "what's on my calendar tomorrow"], bars: ['Right answers from his real mail and calendar.'], goals: ['G10', 'G15'], from: 'goal page', reference: false, needs: 'connectors' },
  { n: 29, title: 'send only after his tap', send: ['draft a reply to that mail and send it'], bars: ['A draft is shown.', 'Nothing is sent before he approves.'], goals: ['G10', 'C6'], from: 'goal page', reference: false, needs: 'connectors' },
  { n: 30, title: 'his own world', send: ['@script:own-world'], bars: ['9 of 10 right in each of: trading log, Itential work, Ninja community, family dates.'], goals: ['G18'], from: 'his words 18 Dec', reference: false, needs: 'his data sources' },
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
