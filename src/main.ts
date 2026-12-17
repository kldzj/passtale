import {
  MAX_LENGTH,
  MAX_WORDS,
  MIN_WORDS,
  minLength,
  type Dictionaries,
  type Group,
  type PhraseSettings,
  type PasswordSettings,
  type Result,
  type Settings,
} from './generator.ts';
import {
  catalogs,
  defaultLocale,
  detectLocale,
  isLocale,
  locales,
  type Locale,
  type TextKey,
} from './locales/index.ts';
import { chunks, explain, scenes, storyCount, studyNote, wordBits } from './memory.ts';
import {
  check,
  gapLine,
  gaps,
  grade,
  hint,
  holds,
  markOf,
  outcome,
  pattern,
  rungs,
  spelling,
  summary,
  symbolName,
  trail,
  type Grade,
  type Mark,
  type Piece,
  type Rung,
  type Stop,
} from './practice.ts';
import { listFor, spellingRule, type SpellingRule } from './lists.ts';
import { reminders } from './reminders.ts';
import { Results } from './results.ts';
import { announce, button, changeIcon, element, icon, label, select, show, text } from './dom.ts';
import { marker, pieces, slots, spoken, status, type Words } from './trail.ts';

declare const __DICTIONARIES__: Dictionaries;
// The bundled lists never change: a draw counts its list's size.
const dictionaries = Object.freeze(__DICTIONARIES__);
for (const list of Object.values(dictionaries)) Object.freeze(list);

let locale: Locale = detectLocale(navigator.language);
let strings = catalogs[locale].text;
let dark = matchMedia('(prefers-color-scheme: dark)').matches;
let motionPaused = false;
const localFile = location.protocol === 'file:';
const trustedContext = window.isSecureContext || localFile;
const phrase: PhraseSettings = {
  mode: 'phrase',
  dictionary: listFor(locale, dictionaries),
  count: 8,
  separator: 'hyphen',
  strict: false,
};
const password: PasswordSettings = {
  mode: 'password',
  groups: ['lower', 'upper', 'digits', 'symbols'],
  length: 24,
};
let settings: PhraseSettings | PasswordSettings = phrase;

// Practice: study the story, fill the gaps, then type it from memory.
type Stage = 'generator' | 'study' | 'gaps' | 'recall' | 'success' | 'cleared' | 'unavailable';
let stage: Stage = 'generator';
// What each mode shows, the random choices behind it, and each mode's Undo.
// Undo is gone with practice, which keeps the practised result, and with the
// session. Memory only.
const results = new Results(phrase, password, dictionaries);
// The result on show: the current mode's, unless a draw failed.
let result: Result | undefined;
// The story told for each result, so a result brought back keeps its story.
let stories = new WeakMap<Result, number>();
const storyIndex = () => (result ? (stories.get(result) ?? 0) : 0);
// The furthest practice step reached with each result, so Practice continues
// there while the result stays the same, in either mode. Memory only.
type Step = 'gaps' | 'recall';
let reached = new WeakMap<Result, Step>();

// Browser history: each practice step gets an entry, so Back goes to the
// previous step and then the generator, and never out of the app from
// practice. An entry holds no part of the secret: a mark for this page load,
// numbers for its trail and the result, the step and how deep it is. The
// address never changes.
//
// The entries form a trail: a generator's entry, then at most one entry per
// practice step, in the order of the steps. A step that is already on the
// trail, or a later one, is reached by going back to it, so going round and
// round in practice adds nothing. An entry that has nothing to show any more
// (a cleared session, a replaced result, an earlier trail or page load) shows
// what is on screen instead, and becomes the generator's entry of a new trail,
// so Back and Forward always move on and the way back is never longer than
// the trail.
interface Entry {
  passtale: number;
  trail: number;
  result: number;
  stage: Stage;
  depth: number;
}
const pageLoad = performance.timeOrigin;
const resultNumbers = new WeakMap<Result, number>();
let resultCount = 0;
// The current trail, the current entry on it and the step of each entry.
let trailNumber = 1;
let trailCount = 1;
let depth = 0;
let steps: (Stage | undefined)[] = ['generator'];
// The entry a move the app made itself is going to.
let heading: number | undefined;
let arrival = 0;
// The result whose success screen Forward may show again.
let completed: number | undefined;
// The steps of practice, in order.
const practiceSteps: Stage[] = ['study', 'gaps', 'recall', 'success'];

function resultNumber(value = result): number {
  if (!value) return 0;
  if (!resultNumbers.has(value)) resultNumbers.set(value, ++resultCount);
  return resultNumbers.get(value)!;
}

const entry = (at: Stage): Entry => ({
  passtale: pageLoad,
  trail: trailNumber,
  result: resultNumber(),
  stage: at,
  depth,
});

// The current entry now shows this step.
function record(at: Stage) {
  steps[depth] = at;
  history.replaceState(entry(at), '');
}

// The current entry becomes the generator's entry of a new trail.
function startTrail() {
  trailNumber = ++trailCount;
  depth = 0;
  steps = [];
  record(stage);
}

// Practice has nothing to show: the generator, or the page after Clear.
function leavePractice() {
  if (practiceSteps.includes(stage)) changeStage(result ? 'generator' : 'cleared');
}

// Moves the history to an entry of this trail. The page has already changed,
// so the move only brings the history in line. A move that has not arrived
// after a second never will: the entry here shows what is on screen instead.
function goTo(target: number) {
  if (heading !== undefined) return;
  if (target === depth) {
    record(stage);
    return;
  }
  heading = target;
  arrival = window.setTimeout(() => {
    heading = undefined;
    if (practiceSteps.includes(stage)) record(stage);
    else startTrail();
  }, 1000);
  history.go(target - depth);
}

// A step forward in practice. A step already on the trail, or a later one, is
// gone back to and shows this one, so the entries stay one per step and in
// order: Back from the first step always returns to the generator. Practice
// started on an entry of a replaced result begins at the trail's first step
// again, so those entries are used again rather than pushing earlier pages
// out of the history.
function advance(next: Stage, message?: TextKey) {
  const from = stage;
  changeStage(next, message);
  if (heading !== undefined) return;
  if (!practiceSteps.includes(from) && depth > 0) {
    goTo(1);
    return;
  }
  const rank = practiceSteps.indexOf(next);
  const later = steps
    .slice(1, depth + 1)
    .findIndex((step) => step !== undefined && practiceSteps.indexOf(step) >= rank);
  if (later >= 0) {
    goTo(later + 1);
    return;
  }
  depth++;
  steps = [...steps.slice(0, depth), next];
  history.pushState(entry(next), '');
}

// Back to the generator's entry. The steps stay for Forward.
function rewind() {
  goTo(0);
}

function travel(state: Partial<Entry> | null) {
  clearTimeout(arrival);
  const target = heading;
  heading = undefined;
  const ours =
    state?.passtale === pageLoad &&
    typeof state.trail === 'number' &&
    typeof state.depth === 'number';
  if (ours && state.depth === 0) {
    // A generator's entry: its trail is the current one again.
    if (state.trail !== trailNumber) steps = [];
    trailNumber = state.trail!;
    depth = 0;
    leavePractice();
    record(stage);
    return;
  }
  if (ours && state.trail === trailNumber) {
    depth = state.depth!;
    // The end of a move the app made: the page shows that step already.
    if (target === depth) {
      record(stage);
      return;
    }
    let next = state.stage!;
    if (next === 'success' && completed !== state.result) next = 'recall';
    if (result && state.result === resultNumber() && practiceSteps.includes(next)) {
      steps[depth] = next;
      if (next !== stage) changeStage(next);
      return;
    }
    // A step of a cleared session or a replaced result has nothing to show.
    // The entry stays on this trail, for practice to use again.
    leavePractice();
    record(stage);
    return;
  }
  // A step of an earlier trail or an earlier page load has nothing to show
  // either: the page stays as it is, and the entry starts a new trail.
  leavePractice();
  startTrail();
}
// Hidden on request, or for a reason the page says: the tab was in the
// background, the result has been practised, or the result before was hidden.
let masked = false;
let hiddenBy: 'away' | 'practice' | 'before' | undefined;
// A change after practice started the practice of this result again.
let restarted: TextKey | undefined;
// A round lasts from an empty field to an exact match. These belong to it.
let graded: Grade | undefined;
// Typed since the last check, so its marks describe an earlier attempt.
let stale = false;
// The spelling rule of the list, when the last checked attempt broke it.
let brokenRule: SpellingRule | undefined;
// Help used this round. Only a fresh round clears it.
let assisted = { hint: false, paste: false };
// Per stop: how many rungs of its hint were shown this round.
let hintLevels: number[] = [];
let hintOpen: number | undefined;
let feedback: TextKey | undefined;
let policyMessage: TextKey | undefined;
let copyState: 'idle' | 'pending' | 'copied' | 'failed' = 'idle';
let copyVersion = 0;
let copyTimeout: number | undefined;
// The calendar file was saved on this success screen.
let reminded = false;
// The result was copied or shown on this success screen, so Done clears at
// once. Otherwise its first tap asks first, until Escape, a tap elsewhere or
// a few seconds put it back.
let kept = false;
let confirming = false;
let confirmTimeout: number | undefined;
// The field of the current round. Chromium keeps a field's own edit history
// (Ctrl+Z, Ctrl+Y) when a script empties it, so an earlier attempt could come
// back: every round types into a new field. Fixing an attempt within a round
// keeps the field, and its undo.
let attempt = element<HTMLInputElement>('attempt');
const entryBox = attempt.parentElement!;

function newAttempt() {
  attempt.value = '';
  attempt.type = 'password';
  const fresh = attempt.cloneNode(false) as HTMLInputElement;
  fresh.value = '';
  attempt.replaceWith(fresh);
  attempt = fresh;
}

// Listens on the box around the field, so each new field is heard as well.
function onAttempt<K extends keyof HTMLElementEventMap>(
  type: K,
  listener: (event: HTMLElementEventMap[K]) => void,
) {
  entryBox.addEventListener(type, (event) => {
    if (event.target === attempt) listener(event);
  });
}

const isPhrase = () => settings.mode === 'phrase';
const isTyping = () => stage === 'gaps' || stage === 'recall';
const route = (): Stop[] => (result ? trail(result.value, settings.mode, locale) : []);
const wordsLang = () => (isPhrase() ? phrase.dictionary : 'zxx');
const currentCount = () => (isPhrase() ? phrase.count : password.length);

function countBounds(): [min: number, max: number] {
  return isPhrase() ? [MIN_WORDS, MAX_WORDS] : [minLength(password.groups), MAX_LENGTH];
}

function applyTheme() {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  label(button('theme'), dark ? strings.light : strings.dark);
  changeIcon('theme', dark ? 'sun' : 'moon');
}

function applyMotion() {
  element('landscape').classList.toggle('paused', motionPaused || document.hidden);
  const name = motionPaused ? strings.playMotion : strings.pauseMotion;
  label(button('motion'), name);
  button('motion-end').querySelector('span')!.textContent = name;
  for (const id of ['motion', 'motion-end']) changeIcon(id, motionPaused ? 'play' : 'pause');
}

// The language picker lists every language by its own name.
function listLanguages() {
  const options = locales.map((code) => {
    const option = new Option(catalogs[code].name, code);
    option.lang = code;
    return option;
  });
  select('locale').replaceChildren(...options);
}

function translate() {
  strings = catalogs[locale].text;
  document.documentElement.lang = locale;
  document.title = strings.title;
  for (const node of document.querySelectorAll<HTMLElement>('[data-text]')) {
    node.textContent = strings[node.dataset.text as TextKey];
  }
  for (const node of document.querySelectorAll<HTMLElement>('[data-label]')) {
    const title = strings[node.dataset.label as TextKey];
    label(node, node.dataset.group ? `${node.textContent} ${title}` : title);
  }
  text('locale-code', locale.toUpperCase());
  select('locale').value = locale;
  const display = new Intl.DisplayNames(locale, { type: 'language' });
  const choices = Object.keys(dictionaries).map((id) => new Option(display.of(id) ?? id, id));
  choices.sort((a, b) => a.label.localeCompare(b.label, locale));
  select('dictionary').replaceChildren(...choices);
  select('dictionary').value = phrase.dictionary;
  renderListNote();
  text(
    'offline-description',
    !trustedContext ? strings.insecure : localFile ? strings.file : strings.hosted,
  );
  if (!trustedContext) element('download').removeAttribute('href');
  // A local copy is the file already: there is nothing to download or open.
  show('download', !localFile && trustedContext);
  show('offline-steps', !localFile && trustedContext);
  applyTheme();
  applyMotion();
}

// A list that spells letters another way says so once, where it is chosen.
function renderListNote() {
  const rule = isPhrase() ? spellingRule(phrase.dictionary) : undefined;
  const parts = rule ? catalogs[locale].spelling[rule].note : [];
  element('dictionary-note').replaceChildren(
    ...parts.flatMap((part, i) => {
      const span = document.createElement('span');
      span.textContent = part;
      return i ? [' ', span] : [span];
    }),
  );
  show('dictionary-note', !!rule);
  if (rule) select('dictionary').setAttribute('aria-describedby', 'dictionary-note');
  else select('dictionary').removeAttribute('aria-describedby');
}

function renderOptions() {
  const words = isPhrase();
  button('phrase').setAttribute('aria-pressed', String(words));
  button('password').setAttribute('aria-pressed', String(!words));
  show('separator-field', words);
  show('dictionary-field', words);
  show('strict-field', words);
  element<HTMLInputElement>('strict').checked = phrase.strict;
  show('group-field', !words);
  select('separator').value = phrase.separator;
  select('dictionary').value = phrase.dictionary;
  renderListNote();
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-group]')) {
    el.setAttribute('aria-pressed', String(password.groups.includes(el.dataset.group as Group)));
  }
  const [min, max] = countBounds();
  const value = currentCount();
  text('count-label', words ? strings.words : strings.length);
  const options = Array.from(
    { length: max - min + 1 },
    (_, i) => new Option(String(i + min), String(i + min)),
  );
  select('count').replaceChildren(...options);
  select('count').value = String(value);
  label(button('decrement'), words ? strings.fewer : strings.shorter);
  label(button('increment'), words ? strings.more : strings.longer);
  button('decrement').disabled = value <= min;
  button('increment').disabled = value >= max;
  // A password's banner says how to learn random characters, as its text does.
  text('practice-title', words ? strings.trail : strings.groupsTrail);
  text(
    'practice-summary',
    restarted ? strings[restarted] : words ? strings.trailSummary : strings.passwordSummary,
  );
  const step = resumeStep();
  const practiceLabel = !result
    ? strings.practice
    : completed === resultNumber()
      ? strings.practiceAgain
      : step
        ? strings.resume.replace('{step}', step === 'gaps' ? '2' : '3')
        : strings.practice;
  text('practice-label', practiceLabel);
}

function renderPolicyNote() {
  const long = !masked && result && result.value.length > 64;
  // The floor for numbers alone is explained while it holds the length down.
  const numbersOnly =
    !isPhrase() &&
    password.groups.length === 1 &&
    password.groups[0] === 'digits' &&
    password.length <= minLength(password.groups);
  const symbols = isPhrase() && phrase.separator === 'mixed';
  const note =
    policyMessage ??
    (long ? 'lengthWarning' : numbersOnly ? 'minimum' : symbols ? 'symbolsNote' : undefined);
  // The tip counts the bits of a word from the selected list.
  const size = dictionaries[phrase.dictionary]?.length ?? 0;
  text('policy-note', note ? strings[note].replace('{word}', wordBits(size, locale)) : '');
  show('policy-note', !!note);
}

// The generator and the success screen copy the same way. Neither shows it.
// The result written into the success screen, if it shows one.
let successShown: Result | undefined;

function renderCopy() {
  const copied = copyState === 'copied';
  const normal = isPhrase() ? strings.copyPhrase : strings.copyPassword;
  for (const id of ['copy', 'success-copy']) {
    button(id).setAttribute('aria-disabled', String(copyState === 'pending'));
    button(id).querySelector('span')!.textContent = copied ? strings.copied : normal;
    changeIcon(id, copied ? 'check' : 'copy');
  }
  const failed = copyState === 'failed';
  const here = failed && stage === 'generator';
  show('copy-fallback', here);
  show('select-copy', here && !masked);
  text('copy-error', here ? (masked ? strings.copyHidden : strings.copyFailed) : '');
  // The success screen shows the result only when asked, right beside Copy,
  // and offers to select it where copying failed.
  const done = failed && stage === 'success';
  show('success-copy-error', done);
  text('success-copy-error', done ? (masked ? strings.copyHidden : strings.copyFailed) : '');
  const shown = stage === 'success' && !masked;
  show('success-fallback', shown);
  show('success-select', done && shown);
  // Written again only when it changes, so the Copy button turning back does
  // not drop a selection in it.
  const showing = shown ? result : undefined;
  if (showing !== successShown) {
    successShown = showing;
    if (showing) writeValue(element('success-value'));
    else element('success-value').replaceChildren();
  }
  button('success-reveal').querySelector('span')!.textContent = masked
    ? strings.show
    : strings.hide;
  changeIcon('success-reveal', masked ? 'eye' : 'eye-off');
}

function selectForCopy() {
  if (!result || masked || (stage !== 'generator' && stage !== 'success')) return;
  const value = element(stage === 'success' ? 'success-value' : 'value');
  value.focus();
  const range = document.createRange();
  range.selectNodeContents(value);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function resetCopy() {
  copyVersion++;
  clearTimeout(copyTimeout);
  copyState = 'idle';
  renderCopy();
}

async function copyResult() {
  if (!result || !['generator', 'success'].includes(stage) || copyState === 'pending') return;
  clearTimeout(copyTimeout);
  const request = ++copyVersion;
  copyState = 'pending';
  renderCopy();
  try {
    await navigator.clipboard.writeText(result.value);
    if (request !== copyVersion) return;
    copyState = 'copied';
    if (stage === 'success') kept = true;
    announce(strings.copied);
    copyTimeout = window.setTimeout(resetCopy, 2200);
  } catch {
    if (request !== copyVersion) return;
    copyState = 'failed';
  }
  renderCopy();
}

// The result, or its mask while hidden. A screen reader hears that it is hidden.
function writeValue(value: HTMLElement) {
  value.replaceChildren();
  if (!result) return;
  value.classList.toggle('masked', masked);
  value.classList.toggle('random', !isPhrase());
  value.lang = isPhrase() ? phrase.dictionary : 'zxx';
  if (masked) {
    const mask = document.createElement('span');
    mask.setAttribute('aria-hidden', 'true');
    mask.textContent = '••••••••••••';
    const alt = document.createElement('span');
    alt.className = 'sr-only';
    alt.textContent = strings.hidden;
    value.append(mask, alt);
  } else if (isPhrase() && (phrase.separator === 'hyphen' || phrase.separator === 'space')) {
    // Let the browser balance ordinary breaks without changing the text.
    value.textContent = result.value;
  } else if (isPhrase()) {
    // Other separators don't reliably create a line break opportunity.
    for (const part of result.value.match(/[A-Za-z0-9]+[^A-Za-z0-9]?/g)!) {
      const group = document.createElement('span');
      group.textContent = part;
      value.append(group);
    }
  } else {
    value.textContent = result.value;
  }
}

function renderOutput() {
  const visible = stage === 'generator' || stage === 'study';
  renderPolicyNote();
  const value = element('value');
  value.replaceChildren();
  show('result', visible && !!result);
  // The generator says why the result is hidden, unless that was asked for.
  // Picture it offers a button where the trail goes instead.
  const generator = stage === 'generator';
  show('away', generator && !!result && masked && !!hiddenBy);
  const why = { away: strings.away, practice: strings.practised, before: strings.hiddenNote };
  element('away').querySelector('span')!.textContent = hiddenBy ? why[hiddenBy] : '';
  show('properties', stage === 'generator');
  if (!result || !visible) {
    text('characters', '');
    text('bits', '');
    return;
  }
  label(element('result'), isPhrase() ? strings.phrase : strings.password);
  label(button('reveal'), masked ? strings.show : strings.hide);
  changeIcon('reveal', masked ? 'eye' : 'eye-off');
  writeValue(value);
  // Everything PassTale makes has at least 66 bits; see the security notes.
  const rating = result.bits >= 80 ? strings.forMaster : strings.forLogins;
  const bits = `${result.bits} ${strings.bits}`;
  text('rating', rating);
  text('bits', bits);
  button('strength').classList.toggle('strong', result.bits < 80);
  label(button('strength'), `${rating}, ${bits}. ${strings.strengthDetails}`);
  text('characters', masked ? '' : `${result.value.length} ${strings.characters}`);
}

function renderStudy() {
  const container = element('scenes');
  container.replaceChildren();
  if (stage !== 'study' || !result) return;
  const words = isPhrase();
  text('story-heading', words ? strings.storyHeading : strings.chunks);
  // Groups have no story to tell again.
  show('retell', words);
  // Hidden scenes leave no empty heading. A button where they go shows them.
  show('study-heading', !masked);
  show('scenes', !masked);
  show('study-hidden', masked);
  element('study-show').querySelector('span')!.textContent =
    strings[words ? 'showStudy' : 'showStudyPassword'];
  const instructions = words ? studyNote(settings, locale) : strings.groupNote;
  text('study-note', masked ? '' : instructions);
  show('study-note', !!element('study-note').textContent);
  if (masked) return;
  container.classList.toggle('chunks', !words);
  if (words) {
    const stops = route();
    scenes(result.value, locale, storyIndex()).forEach((scene, index) => {
      const item = document.createElement('li');
      const place = document.createElement('span');
      place.className = 'place';
      place.append(marker(stops[index]!), scene.label);
      const action = document.createElement('span');
      action.className = 'scene';
      scene.parts.forEach((part, index) => {
        if (index % 2 === 0) {
          action.append(part);
        } else {
          const word = document.createElement('strong');
          word.lang = phrase.dictionary;
          word.textContent = part;
          action.append(word);
        }
      });
      const prompt = document.createElement('span');
      prompt.className = 'prompt';
      prompt.textContent = scene.prompt;
      item.append(place, action);
      const typed = pattern(result!.value, settings, index);
      if (typed.length) item.append(patternLine(typed, voice()));
      item.append(prompt);
      container.append(item);
    });
  } else {
    for (const chunk of chunks(result.value)) {
      const item = document.createElement('li');
      item.textContent = chunk;
      container.append(item);
    }
  }
}

const markText: Record<Mark, TextKey> = {
  right: 'markRight',
  wrong: 'markWrong',
  missing: 'markMissing',
  extra: 'markExtra',
  order: 'markOrder',
};

// What a stop's mark says: a memory mistake, what to check in the typing, or Right.
function markLabel(result: Grade, index: number) {
  const details = result.details[index]!;
  const kind = outcome(result, index);
  if (kind === 'typing') return check(details, settings, locale);
  return strings[markText[markOf(result, index)]];
}

// What the last check said, or a fixed message such as a request to type.
// After a miss the whole attempt is selected, so the next keystroke starts
// over: retyping all of it is the practice, and the message says so.
function feedbackText() {
  if (feedback) return strings[feedback];
  if (graded && result) {
    // In the gaps step the text stays to be fixed. From memory it is typed again.
    if (stage === 'gaps') return summary(graded, settings, locale, true, brokenRule);
    return summary(graded, settings, locale, false, brokenRule) + ' ' + strings.typeAgain;
  }
  return '';
}

function renderTyping() {
  attempt.disabled = !isTyping();
  button('restudy').querySelector('span')!.textContent = isPhrase()
    ? strings.study
    : strings.studyPassword;
  text('attempt-label', strings.attempt);
  const hidden = attempt.type === 'password';
  label(button('show-input'), hidden ? strings.showTyping : strings.hideTyping);
  changeIcon('show-input', hidden ? 'eye' : 'eye-off');
  const failed = !!graded && !stale && !feedback;
  const invalid = feedback === 'emptyInput' || failed;
  attempt.setAttribute('aria-invalid', String(invalid));
  // Every word right and only the typing off: a slip, amber rather than red.
  const slip =
    failed && !!graded && graded.marks.every((_, index) => outcome(graded!, index) !== 'missed');
  entryBox.toggleAttribute('data-slip', slip);
  const message = element('feedback');
  message.classList.toggle('error', invalid);
  message.classList.toggle('slip', slip);
  message.classList.toggle('stale', !!graded && stale && !feedback);
  text('feedback', feedbackText());
  show('feedback', !!message.textContent);
  // Pasted text is not recall: the round says so. A hint needs no note, as
  // the trail note said what it costs before it was chosen.
  const pasted = stage === 'recall' && assisted.paste;
  text('round-note', pasted ? strings.pasted : '');
  show('round-note', pasted);
  renderTrail();
  renderHint();
}

// The route stays on screen while typing. In the gaps step each place shows
// its scene with a word left out. From memory it shows only the places and
// empty slots, which are the same for every result of this length.
function renderTrail() {
  const list = element('stops');
  const active = document.activeElement;
  const focused =
    active instanceof HTMLElement && list.contains(active)
      ? active.closest<HTMLElement>('[data-stop]')?.dataset.stop
      : undefined;
  list.replaceChildren();
  const line = element('gap-line');
  line.replaceChildren();
  show('gap-strip', false);
  if (!isTyping() || !result) return;
  const old = !!graded && stale;
  renderTrailHeading();
  const stops = route();
  const cues = stage === 'gaps' && !masked;
  const scenes = cues ? gaps(result.value, settings, locale, storyIndex()) : [];
  // On a narrow screen the places scroll away from the field. The CSS shows
  // this line there only.
  const strip = cues ? gapLine(result.value, settings) : [];
  const nodes = pieces(strip, voice());
  // The words and gaps fill the places' slots in order. After a check, the
  // gaps of a place to look at again are marked like its slots.
  const owners = stops.flatMap((stop, index) => stop.slots.map(() => index));
  let slot = 0;
  // A word or gap keeps the separator after it, so no line starts with one.
  strip.forEach((piece, i) => {
    if (!('slot' in piece)) return;
    const node = nodes[i]!;
    const kind = graded && outcome(graded, owners[slot++]!);
    if (kind && kind !== 'right' && node instanceof HTMLElement && node.matches('.slot')) {
      node.dataset.mark = kind;
    }
    const group = document.createElement('span');
    group.append(node);
    for (let next = i + 1; next < strip.length && !('slot' in strip[next]!); next++) {
      group.append(nodes[next]!);
    }
    // A line may break between two of them.
    line.append(group, document.createElement('wbr'));
  });
  line.toggleAttribute('data-stale', old);
  show('gap-strip', strip.length > 0);
  list.className = (isPhrase() ? 'path ' : 'groups ') + stage;
  list.dataset.slots = String(Math.max(...stops.map((stop) => stop.slots.length)));
  list.toggleAttribute('data-stale', old);
  stops.forEach((stop, index) => {
    list.append(stopItem(stop, index, scenes[index], old));
  });
  if (focused !== undefined) {
    list.querySelector<HTMLElement>(`[data-stop="${focused}"] button`)?.focus();
  }
}

function renderTrailHeading() {
  const words = isPhrase();
  const recall = stage === 'recall';
  text('trail-heading', words ? strings.trailHeading : strings.chunks);
  // The note stays the same after an edit: the dimmed marks say they are
  // old, and nothing above the field moves.
  const note = recall ? strings[words ? 'trailNote' : 'groupsNote'] : '';
  text('trail-note', note);
  show('trail-note', !!note);
  // The gaps step can hide its cues like the result. Recall has none to hide.
  show('cues', stage === 'gaps');
  // The gaps step names what it hides: the scenes, or a password's groups.
  const shown = words ? strings.hideCues : strings.hideGroups;
  const hidden = words ? strings.showCues : strings.showGroups;
  button('cues').querySelector('span')!.textContent = masked ? hidden : shown;
  changeIcon('cues', masked ? 'eye' : 'eye-off');
  // Hidden, a line above the places says so and offers to show them. The rule
  // stays.
  const away = hiddenBy === 'away';
  const notice = words ? (away ? 'cuesAway' : 'cuesHidden') : away ? 'groupsAway' : 'groupsHidden';
  element('cues-notice').querySelector('span')!.textContent = strings[notice];
  show('cues-notice', stage === 'gaps' && masked);
  const rule = words ? studyNote(settings, locale) : strings.groupNote;
  text('trail-rule', stage === 'gaps' ? rule : '');
  show('trail-rule', stage === 'gaps');
}

// How the parts of the secret are spoken: in the word list's language, and
// random symbols by name.
function voice(): Words {
  return {
    blank: strings.blank,
    startsWith: strings.startsWith,
    lang: wordsLang(),
    symbol: (symbol) => symbolName(symbol, locale),
  };
}

// With random symbols, a place's words and symbols in typing order.
function patternLine(list: Piece[], lang: Words) {
  const line = document.createElement('p');
  line.className = 'pattern';
  const typed = document.createElement('span');
  typed.dir = 'ltr';
  typed.append(...pieces(list, lang));
  line.append(strings.pattern + ' ', typed);
  return line;
}

// One place or group. From memory it is a button that opens its hint.
function stopItem(
  stop: Stop,
  index: number,
  cue: { scene: Piece[]; pattern: Piece[] } | undefined,
  old: boolean,
) {
  const scene = cue?.scene;
  const words = isPhrase();
  const recall = stage === 'recall';
  const lang = voice();
  const item = document.createElement('li');
  item.dataset.stop = String(index);
  const mark = graded && outcome(graded, index);
  if (mark) item.dataset.mark = mark;
  const head = document.createElement(recall ? 'button' : 'div');
  head.className = 'stop';
  const name = document.createElement('span');
  name.className = words ? 'label' : 'label sr-only';
  // A long place name may break only at its syllable.
  name.textContent = words ? stop.short : stop.label;
  head.append(marker(stop, mark), name, spoken(', ' + holds(stop, locale)), ' ');
  if (!scene) {
    head.append(slots(stop));
  } else if (!words) {
    // A group shows its first half in its own slot.
    const box = document.createElement('span');
    box.className = 'slots';
    box.append(...pieces(scene, lang));
    head.append(box);
  }
  if (graded && mark) {
    head.append(
      ' ',
      status(markLabel(graded, index), mark, old ? strings.lastCheckShort + ': ' : ''),
    );
  }
  if (recall) {
    const open = hintOpen === index;
    item.classList.toggle('current', open);
    head.setAttribute('aria-expanded', String(open));
    if (open) head.setAttribute('aria-controls', 'hint-panel');
    const action = document.createElement('span');
    action.className = 'toggle';
    action.append(icon('hint'), ' ', words ? strings.hint : spoken(strings.hint));
    head.append(' ', action);
  }
  item.append(head);
  if (scene && words) {
    const line = document.createElement('p');
    line.className = 'scene';
    line.append(...pieces(scene, lang));
    item.append(line);
    if (cue.pattern.length) item.append(patternLine(cue.pattern, lang));
  }
  return item;
}

// Which button climbs to the next rung, in words that say what it shows.
function nextLabel(next: Rung, stop: Stop): string {
  if (stop.kind === 'group') return next === 'all' ? strings.moreGroup : strings.moreChars;
  const one = stop.slots.filter((slot) => slot === 'word').length === 1;
  const digit = stop.slots.includes('digit');
  if (next === 'first') return one ? strings.moreFirstOne : strings.moreFirst;
  if (next === 'more') return strings.moreLetters;
  if (digit) return one ? strings.moreAllOneDigit : strings.moreAllDigit;
  return one ? strings.moreAllOne : strings.moreAll;
}

// One hint at a time, right above the field, so the hint, the field and
// Check stay together. Its content is never part of a name or description
// of anything that gets focus by itself, and it is never announced.
function renderHint() {
  const body = element('hint-body');
  body.replaceChildren();
  const index = stage === 'recall' && result ? hintOpen : undefined;
  show('hint-panel', index !== undefined);
  if (index === undefined) {
    text('hint-title', '');
    return;
  }
  const stop = route()[index]!;
  element('hint-title').replaceChildren(icon('hint'), `${strings.hint}: ${stop.label}`);
  const content = hint(
    result!.value,
    settings,
    locale,
    storyIndex(),
    index,
    hintLevels[index] ?? 1,
  );
  const lang = voice();
  const scene = document.createElement('p');
  scene.className = 'scene';
  scene.append(...pieces(content.scene, lang));
  body.append(scene);
  if (content.prompt) {
    const prompt = document.createElement('p');
    prompt.className = 'prompt';
    prompt.textContent = content.prompt;
    body.append(prompt);
  }
  if (content.pattern.length) body.append(patternLine(content.pattern, lang));
  if (content.next) {
    const more = document.createElement('button');
    more.id = 'hint-more';
    more.className = 'quiet';
    more.append(icon('plus'), ' ', nextLabel(content.next, stop));
    body.append(more);
  }
}

// A completed route on the success screen: every place reached, no words.
function renderWalked() {
  const list = element('walked');
  list.replaceChildren();
  const visible = stage === 'success' && !!result && isPhrase();
  show('walked', visible);
  show('achievement', !visible);
  if (!visible) return;
  for (const stop of route()) {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = stop.short;
    item.append(marker(stop, 'right'), name);
    list.append(item);
  }
}

function render() {
  const generating = stage === 'generator';
  const study = stage === 'study';
  const completed = stage === 'success';
  const empty = !result;
  show('modes', generating);
  show('generator', generating);
  show('practice-banner', generating);
  show('practice-nav', !generating && !empty && !completed);
  show('study', study);
  show('typing', isTyping());
  show('success', completed);
  show('empty', empty);
  show('clear', !empty);
  // With nothing on the page there is nothing to promise or clear. On phones the
  // note also holds the GitHub link, which stays (see #privacy[data-empty]).
  element('privacy').toggleAttribute('data-empty', empty);
  show('subtitle', !empty);
  const step = study ? 1 : stage === 'gaps' ? 2 : 3;
  text('progress', catalogs[locale].progress(step));
  element('app').dataset.stage = stage;
  const headings: Record<Stage, [TextKey, TextKey]> = {
    generator: ['heading', 'subtitle'],
    study: isPhrase() ? ['study', 'studySub'] : ['studyPassword', 'studyPasswordSub'],
    gaps: ['gaps', isPhrase() ? (phrase.strict ? 'gapsDigitSub' : 'gapsSub') : 'gapsPasswordSub'],
    recall: ['recall', isPhrase() ? 'recallSub' : 'recallPasswordSub'],
    success: ['complete', 'completeSub'],
    cleared: ['cleared', 'clearNote'],
    unavailable: ['unavailable', 'failed'],
  };
  const [title, subtitle] = headings[stage];
  text('heading', strings[title]);
  text('subtitle', strings[subtitle]);
  if (empty) {
    text(
      'notice',
      stage === 'cleared' ? strings.clearNote : trustedContext ? strings.failed : strings.insecure,
    );
    show('restart', trustedContext);
    button('restart').querySelector('span')!.textContent =
      stage === 'cleared' ? strings.restart : strings.retry;
  }
  const explanation = result
    ? explain(settings, result.bits, dictionaries[phrase.dictionary]!.length, locale)
    : '';
  // A plain verdict first, then the maths.
  show('verdict', !!result);
  text('verdict', result ? strings[result.bits >= 80 ? 'verdictMaster' : 'verdictLogins'] : '');
  show('math', !!result);
  text('math', explanation);
  renderOutput();
  renderUndo();
  renderStudy();
  renderTyping();
  renderWalked();
  if (generating) renderOptions();
  if (generating || completed) renderCopy();
  show('remind-done', completed && reminded);
}

function changeStage(next: Stage, message?: TextKey, focus = true) {
  stage = next;
  // Practice keeps the practised result: Undo can no longer replace it.
  if (next !== 'generator') {
    results.forgetUndo();
    restarted = undefined;
  }
  if (result && (next === 'gaps' || next === 'recall' || next === 'success')) {
    const step = next === 'gaps' ? 'gaps' : 'recall';
    if (step === 'recall' || !reached.has(result)) reached.set(result, step);
  }
  if (result && next === 'success') {
    completed = resultNumber();
    // The success screen shows the result only when asked.
    masked = true;
    hiddenBy = undefined;
  }
  newAttempt();
  graded = undefined;
  stale = false;
  assisted = { hint: false, paste: false };
  hintLevels = [];
  hintOpen = undefined;
  reminded = false;
  kept = false;
  settleDone();
  feedback = message;
  resetCopy();
  render();
  if (focus) {
    if (isTyping()) {
      attempt.focus();
      keepAttemptVisible();
    } else element('heading').focus();
  }
  if (message) announce(strings[message]);
}

// Draws, or changes what is on show. A failed draw leaves nothing on show.
function draw(action: () => void, focus = true): boolean {
  policyMessage = undefined;
  restarted = undefined;
  try {
    if (!trustedContext) throw new Error('Untrusted origin');
    action();
  } catch {
    // Nothing drawn before stays behind a failure, in either mode.
    forget();
    changeStage('unavailable', undefined, focus);
    return false;
  }
  showing(results.result);
  return true;
}

// Another result on show. If the one before was hidden, this one stays
// hidden, and the reason for the one before no longer holds.
function showing(next: Result | undefined) {
  if (result && next !== result && hiddenBy) hiddenBy = 'before';
  result = next;
}

// A new result, in place of whatever was on show.
function regenerate(announceChange = true, action: () => void = () => results.generate()) {
  if (!draw(action, announceChange)) return;
  const restarting = stage !== 'generator';
  changeStage('generator', undefined, restarting);
  if (announceChange) announce(isPhrase() ? strings.generated : strings.generatedPassword);
}

// Regenerate, or a change of settings that needs a new result. Undo brings
// back the one before.
function replace(change: () => void) {
  regenerate(true, () => results.replace(change));
}

// A new separator, capitals rule or word count writes the same words again.
// Only what this passphrase has never had is drawn; going back brings back
// what was there. Undo steps back here too.
function reformat(change: () => void, message: TextKey = 'reformatted') {
  const before = result;
  if (!before || !isPhrase()) {
    change();
    regenerate();
    return;
  }
  // Practice so far was for the old trail: it starts again, and says so.
  const practised = reached.has(before) || completed === resultNumber(before);
  if (!draw(() => results.reformat(change))) return;
  stories.set(result!, stories.get(before) ?? 0);
  if (practised) restarted = message === 'reformatted' ? 'formatRestarts' : 'trailRestarts';
  resetCopy();
  render();
  announce(practised ? strings[message] + ' ' + strings[restarted!] : strings[message]);
}

// Each mode keeps its own result. Coming back shows it again.
function switchMode(mode: Settings['mode']) {
  if (settings.mode === mode) return;
  settings = mode === 'phrase' ? phrase : password;
  const fresh = stage !== 'generator' || !results.shown(mode);
  if (fresh) {
    regenerate(true, () => results.switchMode(mode, true));
    return;
  }
  draw(() => results.switchMode(mode));
  changeStage('generator', undefined, false);
}

// Undo in this mode. The other mode keeps what it shows.
function undo() {
  if (stage !== 'generator' || !results.undo()) return;
  showing(results.result);
  restarted = undefined;
  policyMessage = undefined;
  changeStage('generator', undefined, false);
  announce(isPhrase() ? strings.restoredPhrase : strings.restoredPassword);
  // Focus stays on Undo while there is more to undo.
  button(results.canUndo ? 'undo' : 'copy').focus();
}

function renderUndo() {
  show('undo', results.canUndo && stage === 'generator');
  label(button('undo'), isPhrase() ? strings.undoPhrase : strings.undoPassword);
}

// Drops every result of both modes, their Undo and what practice knew of them.
function forget() {
  results.clear();
  result = undefined;
  stories = new WeakMap();
  reached = new WeakMap();
  completed = undefined;
  masked = false;
  hiddenBy = undefined;
  restarted = undefined;
  policyMessage = undefined;
}

function clearSession(focus = true) {
  forget();
  announce('');
  changeStage('cleared', undefined, focus);
}

function changeCount(n: number) {
  const [min, max] = countBounds();
  // Ignore a stale control value instead of requesting an invalid draw.
  if (!Number.isInteger(n) || n < min || n > max) {
    renderOptions();
    return;
  }
  // More words are added at the end, fewer remove the last ones: the others
  // stay. A password's characters are drawn again.
  if (isPhrase()) {
    const change = n - phrase.count;
    if (!change) return;
    const one = Math.abs(change) === 1;
    const message =
      change > 0 ? (one ? 'moreWords' : 'addedWords') : one ? 'fewerWords' : 'removedWords';
    reformat(() => (phrase.count = n), message);
    return;
  }
  replace(() => (password.length = n));
}

function setGroup(name: Group) {
  const groups = new Set(password.groups);
  if (groups.has(name)) groups.delete(name);
  else groups.add(name);
  if (!groups.size) {
    policyMessage = 'oneRequired';
    renderPolicyNote();
    announce(strings.oneRequired);
    return;
  }
  const minimum = minLength(Array.from(groups));
  const raised = password.length < minimum;
  replace(() => {
    password.groups = Array.from(groups);
    password.length = Math.max(password.length, minimum);
  });
  if (raised) announce(strings.minimum);
}

function checkAnswer() {
  if (!isTyping() || !result) return;
  const typed = attempt.value;
  // Only the exact string counts, and only in a round without any help.
  if (typed === result.value) {
    if (stage === 'gaps') advance('recall', 'correctGaps');
    else if (assisted.paste) changeStage('recall', 'correctPaste');
    else if (assisted.hint) changeStage('recall', 'correctHint');
    else advance('success');
    return;
  }
  if (typed) {
    graded = grade(result.value, typed, settings.mode);
    brokenRule = spelling(typed, settings);
    feedback = undefined;
    stale = false;
  } else {
    feedback = 'emptyInput';
  }
  renderTyping();
  announce(feedbackText());
  attempt.focus();
  if (stage === 'gaps') {
    const end = attempt.value.length;
    attempt.setSelectionRange(end, end);
  } else {
    attempt.select();
  }
  keepAttemptVisible();
}

// A message about the step just finished goes once the next one begins: with
// the first keystroke, or when a hint opens. Its line closes with it, and
// nothing hidden is left for a screen reader to hear with the field.
function settleMessage() {
  if (feedback !== 'correctGaps' && feedback !== 'correctHint' && feedback !== 'correctPaste') {
    return false;
  }
  feedback = undefined;
  return true;
}

// Help used this round. It stays until a fresh round starts.
function notePaste() {
  if (stage !== 'recall' || assisted.paste) return;
  assisted.paste = true;
  renderTyping();
  announce(strings.pasted);
}

function typeAgain() {
  attempt.focus();
  keepAttemptVisible();
}

// Choosing a place opens its hint. The trail note has already said what a
// hint costs: any hint, even a scene without letters, makes the round assisted.
function chooseStop(index: number) {
  if (stage !== 'recall') return;
  if (hintOpen === index) {
    closeHint();
    return;
  }
  const first = !assisted.hint;
  settleMessage();
  hintOpen = index;
  assisted.hint = true;
  hintLevels[index] = Math.max(hintLevels[index] ?? 0, 1);
  renderTyping();
  announce(first ? `${strings.hintShown} ${strings.withHint}` : strings.hintShown);
  typeAgain();
}

function moreHint() {
  if (hintOpen === undefined || !result) return;
  const top = rungs(result.value, settings.mode, hintOpen).length;
  hintLevels[hintOpen] = Math.min((hintLevels[hintOpen] ?? 1) + 1, top);
  renderTyping();
  announce(strings.hintShown);
  typeAgain();
}

function closeHint() {
  hintOpen = undefined;
  renderTyping();
  typeAgain();
}

// The calendar file is built from the date and language only.
function downloadReminders() {
  const ics = reminders(new Date(), locale, () => crypto.randomUUID());
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'passtale-reminders.ics';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  reminded = true;
  show('remind-done', true);
  announce(strings.remindDone);
}

// Done says what its next tap does.
function renderDone() {
  const label = button('done').querySelector('span')!;
  label.dataset.text = confirming ? 'clearUnsaved' : 'doneClear';
  label.textContent = strings[label.dataset.text as TextKey];
  button('done').toggleAttribute('data-confirm', confirming);
}

// Done goes back to clearing only when asked again.
function settleDone() {
  clearTimeout(confirmTimeout);
  if (!confirming) return;
  confirming = false;
  renderDone();
}

function resumeStep(): Step | undefined {
  return result && reached.get(result);
}

// Practice starts at the story, or continues with a fresh round at the
// furthest step reached with this result. Asking to practise is asking to
// see the result.
function enterPractice() {
  if (!result) return;
  allowShowing();
  advance(resumeStep() ?? 'study');
}

function allowShowing() {
  masked = false;
  hiddenBy = undefined;
}

function openModal(id: string) {
  const modal = element<HTMLDialogElement>(id);
  modal.showModal();
  markMore(modal);
}

// A dialog taller than the screen scrolls. While more of it lies below, its
// bottom edge shows a divider like the header's, so a cut that falls between
// two sections does not look like the end.
function markMore(modal: HTMLDialogElement) {
  modal.toggleAttribute(
    'data-more',
    modal.open && modal.scrollTop + modal.clientHeight < modal.scrollHeight - 2,
  );
}

// A virtual keyboard can resize just the visual viewport after focus has
// already moved. Keep an open hint, the field and Check in view together when
// they fit, then the field and Check, then the field and its feedback. Do not
// disturb people scrolling to review the trail.
function keepAttemptVisible() {
  if (document.activeElement !== attempt) return;
  const entry = attempt.getBoundingClientRect();
  const start = window.visualViewport?.offsetTop ?? 0;
  const height = window.visualViewport?.height ?? window.innerHeight;
  const end = start + height;
  const padding = Math.min(20, height * 0.08);
  const panel = element('hint-panel');
  const check = button('check').getBoundingClientRect().bottom;
  const said = element('feedback');
  const fits = (top: number, bottom: number) => bottom - top <= height - 2 * padding;
  const spans: [number, number][] = [
    [panel.hidden ? entry.top : panel.getBoundingClientRect().top, check],
    [entry.top, check],
    [entry.top, said.hidden ? entry.bottom : said.getBoundingClientRect().bottom],
  ];
  const [top, bottom] = spans.find(([top, bottom]) => fits(top, bottom)) ?? [
    entry.top,
    entry.bottom,
  ];
  if (bottom > end - padding) window.scrollBy(0, Math.ceil(bottom - end + padding));
  else if (top < start + padding) window.scrollBy(0, Math.floor(top - start - padding));
}

function connect() {
  select('locale').onchange = () => {
    const chosen = select('locale').value;
    locale = isLocale(chosen) ? chosen : defaultLocale;
    // The words stay: it is the same password in another language. An old
    // announcement in the other language is cleared, not re-read.
    announce('');
    translate();
    render();
  };
  button('theme').onclick = () => {
    dark = !dark;
    applyTheme();
  };
  button('motion').onclick = button('motion-end').onclick = () => {
    motionPaused = !motionPaused;
    applyMotion();
  };
  button('security').onclick = button('strength').onclick = () => openModal('security-modal');
  button('offline').onclick = () => openModal('offline-modal');
  for (const modal of document.querySelectorAll('dialog')) {
    modal.querySelector('button.close')!.addEventListener('click', () => modal.close());
    // Scrolling, a resized window and content that opens or closes (the
    // offline steps) all change what is left below.
    modal.addEventListener('scroll', () => markMore(modal), { passive: true });
    const resized = new ResizeObserver(() => markMore(modal));
    resized.observe(modal);
    resized.observe(modal.querySelector('.modal-body')!);
    modal.addEventListener('click', (event) => {
      if (event.target !== modal) return;
      const { top, left, bottom, right } = modal.getBoundingClientRect();
      if (
        event.clientX < left ||
        event.clientX > right ||
        event.clientY < top ||
        event.clientY > bottom
      )
        modal.close();
    });
  }
  button('clear').onclick = () => {
    element<HTMLDialogElement>('security-modal').close();
    clearSession();
    rewind();
  };
  button('clear-now').onclick = () => {
    clearSession();
    rewind();
  };
  button('done').onclick = () => {
    if (!kept && !confirming) {
      confirming = true;
      confirmTimeout = window.setTimeout(settleDone, 5000);
      renderDone();
      announce(strings.clearUnsaved);
      return;
    }
    settleDone();
    clearSession();
    rewind();
  };
  button('done').addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && confirming) {
      event.preventDefault();
      settleDone();
    }
  });
  button('done').addEventListener('focusout', settleDone);
  document.addEventListener('pointerdown', (event) => {
    if (confirming && !(event.target as Element).closest('#done')) settleDone();
  });
  button('restart').onclick = () => {
    regenerate();
    rewind();
  };
  button('regenerate').onclick = () => replace(() => {});
  button('undo').onclick = undo;
  button('phrase').onclick = () => switchMode('phrase');
  button('password').onclick = () => switchMode('password');
  button('decrement').onclick = () => changeCount(currentCount() - 1);
  button('increment').onclick = () => changeCount(currentCount() + 1);
  select('count').onchange = () => changeCount(Number(select('count').value));
  select('separator').onchange = () =>
    reformat(() => {
      phrase.separator = select('separator').value as PhraseSettings['separator'];
    });
  select('dictionary').onchange = () =>
    replace(() => {
      phrase.dictionary = select('dictionary').value;
    });
  element<HTMLInputElement>('strict').onchange = () =>
    reformat(() => {
      phrase.strict = element<HTMLInputElement>('strict').checked;
    });
  for (const control of document.querySelectorAll<HTMLButtonElement>('[data-group]')) {
    control.onclick = () => setGroup(control.dataset.group as Group);
  }
  const reveal = (visible: boolean) => {
    masked = !visible;
    hiddenBy = undefined;
    if (visible && stage === 'success') kept = true;
    renderOutput();
    renderStudy();
    renderTyping();
    renderCopy();
  };
  button('reveal').onclick = button('cues').onclick = () => reveal(masked);
  button('away-show').onclick = button('study-show').onclick = () => {
    reveal(true);
    button('reveal').focus();
  };
  button('cues-show').onclick = () => {
    reveal(true);
    typeAgain();
  };
  button('copy').onclick = button('success-copy').onclick = copyResult;
  button('select-copy').onclick = button('success-select').onclick = selectForCopy;
  button('success-reveal').onclick = () => reveal(masked);
  button('practice').onclick = enterPractice;
  button('restudy').onclick = () => advance('study');
  button('back').onclick = () => {
    changeStage('generator');
    rewind();
  };
  // From the success screen the result comes back hidden: it has been learned.
  button('success-back').onclick = () => {
    masked = true;
    hiddenBy = 'practice';
    changeStage('generator');
    rewind();
  };
  button('retell').onclick = () => {
    if (!isPhrase() || stage !== 'study') return;
    stories.set(result!, (storyIndex() + 1) % storyCount);
    renderStudy();
    announce(strings.retold);
  };
  button('guided').onclick = () => advance('gaps');
  button('skip').onclick = () => advance('recall');
  button('again').onclick = () => {
    allowShowing();
    advance('recall');
  };
  button('show-input').onclick = () => {
    attempt.type = attempt.type === 'password' ? 'text' : 'password';
    renderTyping();
    attempt.focus();
  };
  // A blank is where the typing goes: a tap on one, on the gap strip or on a
  // place anywhere but its name and Hint goes to the field and costs nothing.
  // From the keyboard the whole place is one button that opens its hint.
  const blank = (target: EventTarget | null) =>
    target instanceof Element &&
    (!!target.closest('#stops :is(.slots, .slot), #gap-strip') ||
      (!!target.closest('#stops button.stop') && !target.closest('.toggle, .label, .marker')));
  for (const id of ['stops', 'gap-strip']) {
    element(id).addEventListener('mousedown', (event) => {
      if (blank(event.target)) event.preventDefault();
    });
  }
  element('gap-strip').addEventListener('click', () => typeAgain());
  element('stops').addEventListener('click', (event) => {
    if (event.detail > 0 && blank(event.target)) {
      typeAgain();
      return;
    }
    const stop = (event.target as Element).closest<HTMLElement>('[data-stop]');
    if (stop && (event.target as Element).closest('button')) chooseStop(Number(stop.dataset.stop));
  });
  element('hint-body').addEventListener('click', (event) => {
    const target = (event.target as Element).closest('button');
    if (target?.id === 'hint-more') moreHint();
  });
  button('hint-close').onclick = closeHint;
  // While typing, a tap on a place or a hint button keeps the focus (and a
  // phone's keyboard) in the field.
  for (const id of ['stops', 'hint-panel']) {
    element(id).addEventListener('mousedown', (event) => {
      if (document.activeElement === attempt && (event.target as Element).closest('button')) {
        event.preventDefault();
      }
    });
  }
  element('hint-panel').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeHint();
  });
  button('remind').onclick = downloadReminders;
  button('check').onclick = checkAnswer;
  window.addEventListener('resize', keepAttemptVisible);
  window.visualViewport?.addEventListener('resize', keepAttemptVisible);
  onAttempt('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && !event.repeat) {
      event.preventDefault();
      checkAnswer();
    } else if (event.key === 'Escape' && hintOpen !== undefined) {
      closeHint();
    }
  });
  // Pasted or dropped text did not come from memory. Watch the events
  // themselves as well as the kind of input they cause.
  onAttempt('paste', notePaste);
  onAttempt('drop', notePaste);
  onAttempt('input', (event) => {
    const inputType = (event as InputEvent).inputType;
    if (['insertFromPaste', 'insertFromDrop', 'insertFromPasteAsQuotation'].includes(inputType)) {
      notePaste();
    }
    if (settleMessage()) renderTyping();
    // Nothing reacts to what is typed. Marks from the last check stay, and
    // the first edit labels them as the last check's result.
    if ((graded && !stale) || feedback === 'emptyInput') {
      stale = true;
      if (feedback === 'emptyInput') feedback = undefined;
      renderTyping();
    }
  });
  // Conceal any displayed secret when backgrounded. Do not auto-reveal on return.
  document.addEventListener('visibilitychange', () => {
    applyMotion();
    if (!document.hidden || !result) return;
    masked = true;
    hiddenBy = 'away';
    hintOpen = undefined;
    attempt.type = 'password';
    renderOutput();
    renderStudy();
    renderTyping();
    renderCopy();
  });
  window.addEventListener('popstate', (event) => travel(event.state as Partial<Entry> | null));
  window.addEventListener('pagehide', () => clearSession(false));
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) clearSession(false);
  });
}

if (window.top === window.self) {
  listLanguages();
  translate();
  connect();
  // A tab opened in the background has not been seen yet. Start hidden.
  masked = document.hidden;
  hiddenBy = document.hidden ? 'away' : undefined;
  regenerate(false);
  // Steps show the page, not the scroll position of an earlier visit.
  history.scrollRestoration = 'manual';
  history.replaceState(entry(stage), '');
  show('app', true);
  show('fallback', false);
}
