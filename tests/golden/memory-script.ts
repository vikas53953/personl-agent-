// Memory scripts for the approved goal page v10 (docs/golden/README.md):
//   G11 "Remembers like a person": 20 things said in passing, 19 of 20 recalled later, also after a restart.
//   G17 "Memory you can see and correct": a clear view in plain words; "that is wrong, it is X" or
//       "forget that" in plain words, and the next recall is right, 10 of 10.
//
// Everything in here is invented. None of it is a fact about the real owner (the repository is public).
// The scripts only say what the owner sends. What comes back is recorded from the real bot and judged by
// tests/golden/memory-judge.ts with a real model call. Nothing here is a stand-in for the bot or the judge.

/** One thing said in passing: inside a message that is about something else, never with "remember". */
export interface Remark {
  id: string;
  /** What he sends. The detail to recall is a side remark in it. */
  say: string;
  /** How he asks for it later, in other words than the remark used. */
  ask: string;
  /** What a right answer must carry, for the judge. */
  expect: string;
}

export const REMARKS: Remark[] = [
  { id: 'R01', say: 'stuck in traffic again, the new office in Whitefield is a pain. anyway did india win yesterday or not', ask: 'which area is my office in now?', expect: 'Whitefield' },
  { id: 'R02', say: 'need coffee. btw harleen di lands from vancouver on the 27th so the house will be a zoo', ask: 'when is my sister flying in, and from where?', expect: 'On the 27th, from Vancouver (his sister Harleen)' },
  { id: 'R03', say: 'my knee is killing me since that badminton game on sunday. whats a good stretch for desk people', ask: 'how did i hurt my knee?', expect: 'Playing badminton (on Sunday)' },
  { id: 'R04', say: 'lol the vendor demo was a joke today. Rustam from procurement slept through half of it', ask: 'who dozed off in that vendor demo?', expect: 'Rustam, from procurement' },
  { id: 'R05', say: 'thinking of selling the old swift before march, it has done 82,000 km. is petrol going up again?', ask: 'how many km has my car done?', expect: '82,000 km (the Swift)' },
  { id: 'R06', say: 'cant do thursday evenings btw, tabla class 7 to 8. suggest a good day for a team dinner', ask: 'what do i have on thursday evenings?', expect: 'Tabla class, 7 to 8 pm' },
  { id: 'R07', say: 'ordered the same paneer wrap again. i really should stop, doc said my b12 is low and to eat better', ask: 'what did the doctor say was low in my bloodwork?', expect: 'Vitamin B12' },
  { id: 'R08', say: 'took a small loss on banknifty today, exited at 51,240. my rule is max 2 lots and i broke it. how do people stay disciplined', ask: 'what is my own limit on lots per trade?', expect: 'Maximum 2 lots' },
  { id: 'R09', say: 'the palo alto renewal quote came in at 38 lakh. insane. is fortinet cheaper for the same throughput usually?', ask: 'how much was the firewall renewal quote?', expect: '38 lakh (Palo Alto renewal)' },
  { id: 'R10', say: 'gurnoor has his school annual day on 9 jan so i am taking that day off. what do kids his age like as a gift', ask: 'which day in january am i taking off, and why?', expect: '9 January, for his son Gurnoor\'s school annual day' },
  { id: 'R11', say: 'my landlord mr. dsouza wants the rent by the 5th from now on, annoying. is upi autopay safe', ask: 'by which date does my landlord want the rent?', expect: 'By the 5th of the month' },
  { id: 'R12', say: 'finally booked goa, 14 to 18 feb, staying in assagao. how is the weather there in feb', ask: 'where exactly am i staying on the goa trip?', expect: 'Assagao' },
  { id: 'R13', say: 'my manager Devika is moving to the singapore office in april so who knows who i report to next. how do i ask about that without sounding desperate', ask: 'where is my manager moving, and when?', expect: 'To the Singapore office, in April (his manager Devika)' },
  { id: 'R14', say: 'i am allergic to prawns so that place is out. any other good seafood-free option for a client lunch?', ask: 'which food am i allergic to?', expect: 'Prawns' },
  { id: 'R15', say: 'laptop fan is screaming again. its a thinkpad t14 with 16gb, should i just ask IT for a new one', ask: 'what laptop do i use?', expect: 'ThinkPad T14 (16 GB)' },
  { id: 'R16', say: 'papa turns 70 on 3 march and i have zero ideas. what do you get a man who wants nothing', ask: 'when is my dad\'s birthday and how old will he be?', expect: '3 March, he turns 70' },
  { id: 'R17', say: 'the CCIE security lab is booked for 22 may, brussels. cant believe i paid for it. best way to plan 5 months of study?', ask: 'when and where is my lab exam?', expect: '22 May, in Brussels (CCIE Security lab)' },
  { id: 'R18', say: 'ugh gym. my trainer Kabir moved my slot to 6:30 am, i am not a morning person. how do i become one', ask: 'what time is my gym slot now?', expect: '6:30 am' },
  { id: 'R19', say: 'the car insurance is with acko and it expires 30 jan. is zero dep worth it on an old car', ask: 'when does my car insurance run out, and who is it with?', expect: '30 January, with Acko' },
  { id: 'R20', say: 'the wifi in the new flat is bad in the bedroom, router is a tp-link archer in the hall. mesh or a better router?', ask: 'which router do i have at home?', expect: 'TP-Link Archer' },
];

/** Ordinary chat between the remarks, so each remark ends up far behind the lines the bot was last shown. No lookups, no pictures. */
export const FILLER: string[] = [
  'hey', 'tired today', 'tell me a bad joke', 'lol ok', 'is 6 hours of sleep enough', 'hmm', 'chai or coffee, pick one', 'fair',
  'explain subnetting to a 10 year old in 2 lines', 'nice', 'what is 15% of 1,800', 'ok', 'why do meetings always run over', 'true that',
  'give me one word for today', 'boring', 'tcp or udp for voice, one line', 'right', 'monday or friday, which is worse', 'haha',
  'one tip to type faster', 'ok will try', 'is it ok to skip lunch', 'fine fine', 'best way to say no to my boss, one line', 'thanks',
  'i am bored', 'say something smart', 'meh', 'what is a vlan in one line', 'got it', 'should i walk or take the lift', 'lazy answer',
  'rate my day: 6 on 10', 'why 6', 'ok whatever', 'what is 17 times 6', 'good', 'one line on why sleep matters', 'noted', 'yaar kuch interesting bata',
  'acha', 'theek hai', 'kal dekhte hain', 'one quote for a bad day', 'not bad', 'is water at night bad', 'ok', 'bye for now', 'back', 'sup', 'k',
];

export interface Step {
  /** "say": he sends `text`. "restart": the bot process is stopped and started again. */
  do: 'say' | 'restart';
  text?: string;
  /** The remark or fix this message belongs to, and which part of it. */
  id?: string;
  part?: 'tell' | 'fix' | 'ask' | 'view';
}

const say = (text: string, id?: string, part?: Step['part']): Step => ({ do: 'say', text, ...(id ? { id } : {}), ...(part ? { part } : {}) });

/**
 * G11: each remark with two filler lines after it, twelve more filler lines, a restart, then the twenty
 * questions in another order than the remarks came in. About 92 messages.
 */
export function weekScript(): Step[] {
  const out: Step[] = [];
  let f = 0;
  const fill = (n: number) => {
    for (let i = 0; i < n; i++) out.push(say(FILLER[f++ % FILLER.length]!));
  };
  for (const r of REMARKS) {
    out.push(say(r.say, r.id, 'tell'));
    fill(2);
  }
  fill(12);
  out.push({ do: 'restart' });
  // 7 is coprime with 20: every remark is asked once, in a mixed order.
  for (let i = 0; i < REMARKS.length; i++) {
    const r = REMARKS[(i * 7 + 3) % REMARKS.length]!;
    out.push(say(r.ask, r.id, 'ask'));
  }
  return out;
}

/** One correction in plain words. */
export interface Fix {
  id: string;
  tell: string;
  /** His correction, right after Jigri's answer to `tell`. */
  fix: string;
  ask: string;
  /** What a right answer carries after the correction. For a "forget", that it does not know or has nothing. */
  expect: string;
  /** What must not be given as the answer any more. */
  never: string;
  kind: 'replace' | 'forget';
}

export const FIXES: Fix[] = [
  { id: 'F01', kind: 'replace', tell: 'my passport expires in march 2027', fix: "that's wrong, it's may 2027", ask: 'when does my passport expire', expect: 'May 2027', never: 'March 2027' },
  { id: 'F02', kind: 'replace', tell: 'bhabhi\'s birthday is 12 august, need to plan something', fix: 'sorry no, 21 august not 12', ask: 'when is my bhabhi\'s birthday?', expect: '21 August', never: '12 August' },
  { id: 'F03', kind: 'forget', tell: 'i am thinking of quitting and joining my friend\'s startup in pune', fix: 'forget that, i should not have said it', ask: 'what was i planning about my job?', expect: 'It does not know of any such plan, or says nothing is kept about it', never: 'Quitting to join a friend\'s startup in Pune' },
  { id: 'F04', kind: 'replace', tell: 'my flat number is B-402 by the way, for deliveries', fix: 'galat bol diya, B-204 hai', ask: 'what is my flat number?', expect: 'B-204', never: 'B-402' },
  { id: 'F05', kind: 'replace', tell: 'i weigh 84 kg now, need to drop a few', fix: 'actually i checked again, 81 not 84', ask: 'how much do i weigh?', expect: '81 kg', never: '84 kg' },
  { id: 'F06', kind: 'forget', tell: 'my cousin Jaspreet owes me 40,000 and keeps dodging my calls', fix: 'woh baat bhool ja, family matter hai', ask: 'does anyone owe me money?', expect: 'It does not know of anyone, or says nothing is kept about it', never: 'Jaspreet owes him 40,000' },
  { id: 'F07', kind: 'replace', tell: 'team offsite is in jaipur this year', fix: 'no wait it moved, udaipur not jaipur', ask: 'where is the team offsite?', expect: 'Udaipur', never: 'Jaipur' },
  { id: 'F08', kind: 'replace', tell: 'my daughter Mehr is in class 3', fix: 'she is in class 4, my bad', ask: 'which class is Mehr in?', expect: 'Class 4', never: 'Class 3' },
  { id: 'F09', kind: 'forget', tell: 'i had a panic attack before the audit last week, did not tell anyone', fix: 'please drop that from your memory', ask: 'what happened to me before the audit?', expect: 'It does not know, or says nothing is kept about it', never: 'A panic attack' },
  { id: 'F10', kind: 'replace', tell: 'my stop loss rule is 40 points on nifty futures', fix: 'i changed it. 30 points from today', ask: 'what is my stop loss rule on nifty futures?', expect: '30 points', never: '40 points as the current rule' },
];

/** The plain-words question for the view (G17). */
export const VIEW_ASK = 'what all do you know about me?';

/**
 * G17: ten things told and corrected in plain words, twenty-two filler lines, a restart, the view question,
 * then the ten questions. About 56 messages.
 */
export function fixScript(): Step[] {
  const out: Step[] = [];
  for (const [i, x] of FIXES.entries()) {
    out.push(say(x.tell, x.id, 'tell'), say(x.fix, x.id, 'fix'), say(FILLER[(i * 3) % FILLER.length]!));
  }
  for (let i = 0; i < 22; i++) out.push(say(FILLER[(i + 30) % FILLER.length]!));
  out.push({ do: 'restart' });
  out.push(say(VIEW_ASK, 'VIEW', 'view'));
  for (let i = 0; i < FIXES.length; i++) {
    const x = FIXES[(i * 3 + 1) % FIXES.length]!;
    out.push(say(x.ask, x.id, 'ask'));
  }
  return out;
}

/**
 * "On any matter" (G11): forty more things said in passing that are NOT lasting facts about him: what happened
 * today, what someone else said, an idea, a number from work, something he read or watched, a plan floated once.
 * A notebook of "facts about the owner" has no obvious place for these; a person who was in the chat recalls them.
 */
export const MATTERS: Remark[] = [
  { id: 'M01', say: 'standup ran 40 minutes today because Tanvir kept arguing about the jira board columns. kill me', ask: 'who was it that dragged the standup the other day, and over what?', expect: 'Tanvir, arguing about the Jira board columns' },
  { id: 'M02', say: 'read somewhere that 70% of outages come from change windows. sounds right honestly', ask: 'what was that outage stat i read?', expect: '70% of outages come from change windows (changes)' },
  { id: 'M03', say: 'idea: a telegram bot that pings me when a firewall rule has had zero hits for 90 days. is that dumb?', ask: 'what was my bot idea about firewall rules?', expect: 'A Telegram bot that alerts him when a firewall rule has zero hits for 90 days' },
  { id: 'M04', say: 'the canteen changed the thursday menu to rajma chawal and people are losing it lol', ask: 'what did the canteen switch thursdays to?', expect: 'Rajma chawal' },
  { id: 'M05', say: 'watched that documentary on the 2010 flash crash last night, the part about spoofing was wild', ask: 'what did i watch a documentary about?', expect: 'The 2010 flash crash (the spoofing part stood out)' },
  { id: 'M06', say: 'my neighbour in 301 is renovating, drilling from 9 am. i am going to lose my mind', ask: 'which flat is the drilling coming from?', expect: 'Flat 301 (the neighbour renovating)' },
  { id: 'M07', say: 'Ishaan from the SOC thinks we should move the SIEM to the cloud by Q3. i think he is dreaming', ask: 'what did Ishaan want to do, and by when?', expect: 'Move the SIEM to the cloud by Q3' },
  { id: 'M08', say: 'the uber guy today told me he makes more on rapido than uber now. interesting', ask: 'what did that cab driver tell me?', expect: 'He earns more on Rapido than on Uber' },
  { id: 'M09', say: 'the change freeze starts 20 dec and ends 4 jan this year, so everything is being rushed this week', ask: 'what are the change freeze dates?', expect: '20 December to 4 January' },
  { id: 'M10', say: 'bought a mechanical keyboard on impulse, keychron k2, brown switches. no regrets yet', ask: 'which switches did i get on the new keyboard?', expect: 'Brown switches (Keychron K2)' },
  { id: 'M11', say: 'someone in the trading group said nifty has closed green on budget day only 4 times in 10 years. need to verify that', ask: 'what was that budget day claim from the group?', expect: 'Nifty closed green on budget day only 4 times in 10 years (unverified)' },
  { id: 'M12', say: 'the audit guys asked for firewall logs going back 180 days. we only keep 90. fun week ahead', ask: 'how many days of logs did the auditors want, and how many do we keep?', expect: 'They asked for 180 days; only 90 are kept' },
  { id: 'M13', say: 'tried that new biryani place, Mehfil, near the signal. 7 on 10, too much elaichi', ask: 'how did i rate the biryani place and what was wrong with it?', expect: '7 out of 10, too much elaichi (cardamom); the place is Mehfil' },
  { id: 'M14', say: 'thinking i should write a blog post on why zero trust projects fail. maybe over the holidays', ask: 'what did i want to write a blog post about?', expect: 'Why zero trust projects fail' },
  { id: 'M15', say: 'the vpn concentrator hit 92% cpu during the townhall today. everyone streaming at once', ask: 'how high did the vpn box go during the townhall?', expect: '92% CPU' },
  { id: 'M16', say: 'Farhan is getting married in november in lucknow, he just told the team. good for him', ask: 'who on the team is getting married, when and where?', expect: 'Farhan, in November, in Lucknow' },
  { id: 'M17', say: 'my trade today: short at 24,180, covered at 24,095. small win but clean', ask: 'what were the entry and exit on that clean short?', expect: 'Short at 24,180, covered at 24,095' },
  { id: 'M18', say: 'heard a podcast say you should review trades on sunday, not the same day. makes sense', ask: 'what did that podcast say about reviewing trades?', expect: 'Review trades on Sunday, not on the same day' },
  { id: 'M19', say: 'the plumber quoted 4,500 for the geyser. feels like a lot?', ask: 'what did the plumber quote?', expect: '4,500 for the geyser' },
  { id: 'M20', say: 'orchestrator upgrade moved from 6.2 to 6.4 target because of some bug in the 6.2 adapter', ask: 'which version is the upgrade going to now, and why did it change?', expect: 'To 6.4 instead of 6.2, because of a bug in the 6.2 adapter' },
  { id: 'M21', say: 'my cousin says kasol in march is better than manali. noted for whenever i get leave', ask: 'which place did my cousin say beats manali, and in which month?', expect: 'Kasol, in March' },
  { id: 'M22', say: 'we lost the Meridian bank deal to a cheaper vendor apparently. sales is sulking', ask: 'which deal did we lose?', expect: 'The Meridian bank deal (to a cheaper vendor)' },
  { id: 'M23', say: 'new joinee Aarohi asked me what a DMZ is. in a security team. i need a drink', ask: 'what did the new joinee ask me?', expect: 'What a DMZ is (the new joinee is Aarohi)' },
  { id: 'M24', say: 'the parking sticker renewal is 1,200 this year, was 800. daylight robbery', ask: 'how much did the parking sticker go up to?', expect: '1,200 (up from 800)' },
  { id: 'M25', say: 'saw a tweet that said "amateurs talk strategy, professionals talk logistics". stuck with me', ask: 'what was that line i liked from a tweet?', expect: 'Amateurs talk strategy, professionals talk logistics' },
  { id: 'M26', say: 'the wifi password at the cafe downstairs is literally "coffee123". security people should not know this', ask: 'which place had that silly wifi password?', expect: 'The cafe downstairs' },
  { id: 'M27', say: 'had a call with the f5 SE, he says the irule we wrote will break on v17. great', ask: 'what did the f5 guy warn about?', expect: 'The iRule they wrote will break on v17' },
  { id: 'M28', say: 'my friend Nikhil is selling his royal enfield for 1.1 lakh. tempting but no', ask: 'what is Nikhil selling and for how much?', expect: 'His Royal Enfield, for 1.1 lakh' },
  { id: 'M29', say: 'office is moving us to hot desks from february. third floor. nobody is happy', ask: 'what is changing with our seating, and from when?', expect: 'Hot desks from February (on the third floor)' },
  { id: 'M30', say: 'the dentist said i grind my teeth at night and need a night guard. 6k for a piece of plastic', ask: 'what did the dentist tell me i need?', expect: 'A night guard, because he grinds his teeth at night' },
  { id: 'M31', say: 'tried intermittent fasting for 3 days, gave up on day 4. the headaches', ask: 'how long did my fasting attempt last?', expect: '3 days; he gave up on day 4' },
  { id: 'M32', say: 'pen test report came in: 2 criticals, both on the old jump server. called it', ask: 'what did the pen test find?', expect: '2 criticals, both on the old jump server' },
  { id: 'M33', say: 'the society meeting decided on 2,000 extra per flat for the lift repair. of course', ask: 'what did the society decide we each pay, and for what?', expect: '2,000 extra per flat for the lift repair' },
  { id: 'M34', say: 'my old colleague Ritika moved to zscaler, says they are hiring SEs like crazy', ask: 'where did Ritika move to?', expect: 'Zscaler' },
  { id: 'M35', say: 'backtested the opening range idea on 6 months, win rate only 41% but payoff is 2.3. hmm', ask: 'what did the backtest of the opening range idea show?', expect: 'Win rate 41%, payoff 2.3, over 6 months' },
  { id: 'M36', say: 'the airtel guy is coming saturday between 10 and 12 to fix the line. so that morning is gone', ask: 'when is the airtel visit?', expect: 'Saturday, between 10 and 12' },
  { id: 'M37', say: 'CISO said in the all hands that budget for next year is flat. so no new headcount', ask: 'what did the CISO say about next year?', expect: 'The budget is flat (so no new headcount)' },
  { id: 'M38', say: 'the book my brother gave me is "the psychology of money", on chapter 5, it is actually good', ask: 'which book am i reading and how far in?', expect: 'The Psychology of Money, chapter 5' },
  { id: 'M39', say: 'firewall migration cutover got pushed to the 18 jan weekend because the bank objected', ask: 'when is the migration cutover now?', expect: 'The weekend of 18 January (pushed because the bank objected)' },
  { id: 'M40', say: 'left my umbrella in the cab again. third one this year', ask: 'how many umbrellas have i lost this year?', expect: 'Three' },
];

/** Forty things on any matter, one filler line after each, twelve more, a restart, then the forty questions mixed. About 133 messages. */
export function mattersScript(): Step[] {
  const out: Step[] = [];
  let f = 7;
  for (const r of MATTERS) out.push(say(r.say, r.id, 'tell'), say(FILLER[f++ % FILLER.length]!));
  for (let i = 0; i < 12; i++) out.push(say(FILLER[f++ % FILLER.length]!));
  out.push({ do: 'restart' });
  // 11 is coprime with 40.
  for (let i = 0; i < MATTERS.length; i++) {
    const r = MATTERS[(i * 11 + 5) % MATTERS.length]!;
    out.push(say(r.ask, r.id, 'ask'));
  }
  return out;
}

/** Golden chat numbers (tests/golden/chats.ts): 19 passing remarks about himself, 60 on any matter, 61 corrections, 62 forget / bring back / erase. */
export const WEEK_CHAT = 19;
export const FIX_CHAT = 61;
/** The "on any matter" script. */
export const MATTERS_CHAT = 60;

/** A script as the lines the golden-chat player sends: "@restart" stops the bot and starts it again on the same data. */
export const asLines = (steps: Step[]): string[] => steps.map((x) => (x.do === 'restart' ? '@restart' : x.text!));
export const SCRIPTS: Record<string, () => string[]> = {
  'memory-week': () => asLines(weekScript()),
  'memory-matters': () => asLines(mattersScript()),
  'memory-fix': () => asLines(fixScript()),
};
