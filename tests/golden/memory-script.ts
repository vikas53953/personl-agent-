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

/** Transcript chat numbers: 19 is the golden chat "remembers passing remarks"; the correction script has its own. */
export const WEEK_CHAT = 19;
export const FIX_CHAT = 119;
