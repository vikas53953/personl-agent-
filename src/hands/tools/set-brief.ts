import { ToolRefused } from '../../agent/hands-host.js';
import { validBriefTime, validCity } from '../../brief.js';
import { EVENING_TIME, validEveningTime } from '../../poll.js';
import { BRIEF_EMPTY, EVENING_EMPTY, EVENING_LAST } from '../../scheduler.js';
import { wall, dayKey } from '../../time.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool set_brief. */
export const setBriefTool: Tool = async ({ jigri, hisWords, afterOutside, ownerText, before, holdOnce, ownAsks, m, state, own }, a) => {
  hisWords('/brief and a time from 07:00 to 11:59, /brief off, /brief city and the city, or /brief city off');
  const time = s(a.time, 20);
  const city = s(a.city, 100);
  if (!time && !city) throw new ToolRefused('Give a time, a city, or both. Nothing was changed.');
  // The same checks as /brief, all made before anything is stored: a call with one bad part changes nothing.
  // A time in the evening means the evening brief, whether the run named it or not.
  const evening = jigri.poll && (a.which === 'evening' || (a.which === undefined && time !== undefined && validEveningTime(time) !== undefined));
  const Which = evening ? 'Evening' : 'Morning';
  const which = Which.toLowerCase();
  const at = !time ? undefined : time.toLowerCase() === 'off' ? 'off' : evening ? validEveningTime(time) : validBriefTime(time);
  if (time && !at && evening) throw new ToolRefused('Nothing was changed: the time of the evening brief must be "HH:MM" on the 24-hour clock from 16:00 to 23:00, or "off". If he asked for another time, tell him the evening brief can come from 4 pm to 11 pm.');
  if (time && !at) throw new ToolRefused('Nothing was changed: the time must be "HH:MM" from 07:00 to 11:59, or "off". If he asked for another time, tell him the brief can come from 07:00 to 11:59.');
  const place = !city ? undefined : city.toLowerCase() === 'off' ? 'off' : validCity(city);
  if (city && !place) throw new ToolRefused('Nothing was changed: a city is letters, spaces and hyphens only, up to 40 characters.');
  if (afterOutside() && place && place !== 'off' && !ownerText.toLowerCase().includes(place.toLowerCase())) throw new ToolRefused('Nothing was changed: he did not write that city in his message. If he asked for a time or for off as well, call this again without the city. If the city is what he asked for, tell him in a few words to send /brief city and its name, which always works.');
  // Carried on after a restart: "one hour later" would be added to a time the cut-off run has moved already. Held back once.
  if (before.brief && holdOnce('brief', `${which} ${at} ${place}`)) {
    throw new ToolRefused('Not changed. Before the restart this same message of his already changed when his brief comes: what you were shown is the changed setting. Only if his message asks for something about the brief that is not in it yet, call the tool once more.');
  }
  await ownAsks(`${at === 'off' ? `switch his ${which} brief off` : at ? `have his ${which} brief come at ${at}` : `change his ${which} brief`}${place ? (place === 'off' ? ', with no weather' : `, with the weather for ${place}`) : ''}.${before.brief ? ' For this same message the app has already changed when his brief comes once: say YES only when it asks for one more change than that.' : ''}`, evening ? '/brief evening and a time from 16:00 to 23:00, or /brief evening off' : '/brief and a time from 07:00 to 11:59, /brief off, /brief city and the city, or /brief city off', true, at && !place && !evening && !before.brief ? [`BRIEF ${at}`] : []);
  jigri.storeBrief(evening ? undefined : at, place);
  if (evening && at) jigri.store.setKv(EVENING_TIME, at);
  jigri.work.briefSet(m);
  state.acted = true;
  const line = `${Which} brief: ${[at, place && (place === 'off' ? 'no weather' : `weather for ${place}`)].filter(Boolean).join(', ')}.`;
  own.lines.push(line);
  jigri.store.audit('job', `hands: ${which} brief changed on his ask`);
  // The fact of today, so the model never has to guess it (25 Dec real run: it told him "today's still comes at 7:30").
  let today = '';
  if (at && at !== 'off') {
    const w = wall(jigri.now(), jigri.tz);
    const [bh = 0, bm = 0] = at.split(':').map(Number);
    const last = jigri.store.getKv(evening ? EVENING_LAST : 'brief_last');
    const gone = last === dayKey(jigri.now(), jigri.tz);
    const empty = gone && jigri.store.getKv(evening ? EVENING_EMPTY : BRIEF_EMPTY) === last;
    const mins = w.h * 60 + w.mi;
    today = empty ? ' Fact: there was nothing to put in today\'s brief, so none was sent; the new time starts tomorrow.' : gone ? ' Fact: today\'s brief has already gone out, so the new time starts tomorrow.' : mins < bh * 60 + bm ? ` Fact: today's brief has not gone out yet and comes at ${at} today only if there is something to tell him by then. You cannot know that now, so do not tell him today's is coming.` : (evening ? mins < bh * 60 + bm + 120 : w.h < 12) ? ' Fact: today\'s brief has not gone out yet and that time has passed, so it comes in the next few minutes only if there is something to tell him. You cannot know that now, so do not tell him today\'s is coming.' : ` Fact: it is ${evening ? 'too late today' : 'past noon'}, so the next ${evening ? 'evening ' : ''}brief is tomorrow at the new time.`;
  }
  const once = jigri.feel.poke && at && !place;
  return `${once ? `Changed: his ${which} brief ${at === 'off' ? 'is off now' : `now comes at ${at}`}. Tell him in a few words of your own, ${at === 'off' ? 'that say it is off' : 'with the time in them'}; the app adds nothing under your reply then.` : `Changed. The app shows him this line under your reply, so do not repeat it: ${line}`}${today}${jigri.otherBrief(evening)}`;
};
