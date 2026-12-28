/**
 * Which language his newest message is in, for style D only (the default; AGENT_STYLE=0 is off). The style answers in the language of the
 * message it answers; in a chat that ran in Hinglish the model let the chat decide and answered an English line in
 * Hinglish (26 Dec, a real run). So the app names the language beside the message when his words leave no doubt.
 * It only tells the model a fact about the message. No doubt means: small words of one language, none of the other.
 * Anything short, mixed or unclear gets no word from here, and the model decides.
 */
export type MessageLanguage = 'English' | 'Hinglish';

const set = (words: string): Set<string> => new Set(words.split(' '));

/** Small English words that are not also romanized Hindi ("the", "to", "me", "do", "hum" are left out). */
const ENGLISH = set("a an and are at but by can did does for from give had has have how i i'm if in is it it's its my not of on or same should tell that that's then there they thing this was we what what's when where which who why will with would you your");
const HINDI = set(
  'hai hain ho hoon hoti hota hote hua hui tha thi ka ki ke ko mein kya kyu kyun kyon kaise kaisa kab kahan kaun kitna kitne nahi nahin mat bhai yaar aaj kal abhi bata batao bol kar karo karna karke raha rahe rahi wala wali wale bhi toh aur jo agar lekin par pe se tu tum aap tera teri tere mera meri mere mujhe tujhe usko isko ek sab kuch bahut bohot haan acha accha achha theek thik chal chalo dekh dekho gaya gayi liya diya chahiye matlab oye arre neeche upar phir wo woh ye yeh',
);
/** Words only Punjabi has here. With one of them the line is not called Hinglish. */
const PUNJABI = set('si nu da di de ni veere veerji tusi tussi tuhada assi sanu kamm hega kithe kiven ohi dass kinna changa vadhiya oh eh');

export function messageLanguage(text: string): MessageLanguage | undefined {
  // A label of the app's (a forward, a photo) is not his words; a long text is mostly pasted; a message that names a language settles it itself.
  if (/^\s*[[(]/.test(text) || text.length > 400 || /\b(?:translat\w*|english|angrezi|hindi|hinglish|punjabi|language)\b/i.test(text)) return undefined;
  // Another script speaks for itself.
  if (/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text)) return undefined;
  const words = text.toLowerCase().replace(/’/g, "'").match(/[\p{L}']+/gu) ?? [];
  let english = 0;
  let hindi = 0;
  let punjabi = 0;
  for (const w of words) {
    if (HINDI.has(w)) hindi++;
    else if (PUNJABI.has(w)) punjabi++;
    else if (ENGLISH.has(w)) english++;
  }
  if (english >= 2 && hindi === 0 && punjabi === 0) return 'English';
  if (hindi >= 2 && punjabi === 0 && hindi > english) return 'Hinglish';
  return undefined;
}

/** The sentence beside the message, or nothing. */
export function languageLine(text: string | undefined): string {
  const lang = text === undefined ? undefined : messageLanguage(text);
  if (!lang) return '';
  return lang === 'English'
    ? ' His newest message is in English, so every line of your answer is in English, also when the chat before it was not.'
    : ' His newest message is in Hinglish (Hindi in Latin letters), so every line of your answer is too.';
}
