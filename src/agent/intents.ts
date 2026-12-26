/**
 * Checks on the visitor's words that never depend on the model. Narrow on purpose: explicit wording only, so a vague
 * message still goes to the model and an obvious one never waits for it.
 */
const PERSON: RegExp[] = [
  /\b(talk|speak|chat)\s+(to|with)\s+(a\s+|an\s+|the\s+|your\s+|some\s*)?(real\s+|actual\s+|live\s+)?(person|human|someone|somebody|staff|manager|team member|member of (the )?staff|operator|mechanic|colleague|agent|owner)\b/i,
  /\b(connect|transfer|put)\s+me\s+(to|with|through)\b/i,
  /\b(can\s+someone|have\s+someone|please)\s+call\s+me\b|\bcall\s+me\s+back\b/i,
  /\b(human|person|operator) please\b/i,
  /\b(mit\s+(einem|einer)\s+(menschen|mitarbeiter(in)?|person)|mitarbeiter\s+sprechen)\b/i,
  /(позовите|соедините|переключите|живой человек|живым человеком|(с|со)\s+(человеком|оператором|сотрудником|менеджером))/i,
];
const TROUBLE: RegExp[] = [
  /\b(complain|complaint|unacceptable|rude|unprofessional|terrible service|awful service|never coming back)\b/i,
  /\b(charged|billed|paid)\s+(me\s+)?(twice|double|two times)\b|\b(double|over)[- ]?charged\b/i,
  /\b(i want|give me|i'd like|need|demand)\s+(a|my|the)\s+(\w+\s+)?(refund|money back)\b/i,
  /\b(i|she|he|we)\s+(crashed|had an accident|got hurt|was hurt|got injured)\b/i,
];
const NOT_ASKED = /\b(don't|do not|no|without)\s+(want|need|have)?\s*(to\s+)?(talk|speak|talking|speaking|chat|a person|a human)\b/i;

/** "person" = asked for somebody, "trouble" = a complaint, a wrong charge or an accident; both go to staff at once. */
export function wantsPerson(text: string): "person" | "trouble" | null {
  if (TROUBLE.some((re) => re.test(text))) return "trouble";
  if (NOT_ASKED.test(text)) return null;
  return PERSON.some((re) => re.test(text)) ? "person" : null;
}

const YES = "yes|yeah|yep|yup|sure|ok|okay|i confirm|confirm(?:ed)?|correct|perfect|great|please do|go ahead|do it|book it|sounds good|that'?s (?:right|great|fine|perfect)|ja|genau|passt|да|ага|подтверждаю|верно|s[íi]|confirmo|oui|je confirme|tak|potwierdzam";
const POLITE = "please|pls|thanks|thank you|cheers|no problem|no worries|bitte|danke|пожалуйста|спасибо|por favor|gracias|merci|proszę|dziękuję";
const PLAIN_YES = new RegExp(`^(?:${YES})(?:[\\s,.!]+(?:${YES}|${POLITE}))*[\\s,.!]*$`, "iu");
const NO = /^(no|nope|no thanks|no thank you|no, thanks|not now|never mind|nevermind|leave it|nein|nein danke|нет|не надо)[.! ]*$/i;

/**
 * A plain yes to the card right above. Every word has to be a yes or a courtesy: a list of words that spoil a yes is never
 * complete ("ok, let me think about it"). Anything else is a message for the model, and the button is always there.
 */
export function answerToCard(text: string): "yes" | "no" | null {
  const t = text.trim().replace(/’/g, "'");
  if (NO.test(t)) return "no";
  return t.length <= 60 && PLAIN_YES.test(t) ? "yes" : null;
}

export const isQuestion = (text: string) =>
  /\?|^\s*(what|when|where|who|how|why|which|do|does|did|is|are|can|could|will|would|have|has|may|any|wie|was|wann|wo|сколько|когда|где|как|есть)\b/iu.test(text) || /^(сколько|когда|где|как|есть)/iu.test(text.trim());
