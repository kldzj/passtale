import type { Joining, PlaceId } from '../memory.ts';
import type { GroupFindings, PlaceFindings, Typing } from '../practice.ts';
import type { Catalog, Place } from './types.ts';

// English. Story sentences put "the" before each word, which suits any
// singular noun, and tell two equal words apart: "the cake … the other cake".

export const text = {
  groupsAway: 'The groups were hidden while you were away.',
  groupsHidden: 'The groups are hidden.',
  hideGroups: 'Hide groups',
  showGroups: 'Show groups',
  offlineShort: 'Offline',
  verifyMore:
    'The full checks, from the signed release tag and the build attestation to a rebuild from source, are in docs/RELEASING.md in the same repository.',
  verifyCommands: 'In the folder with the file, run the command for your system:',
  typeAgain: 'Type it again from the start.',
  saveFirst:
    'Save it now. If it’s your master password, set it in your password manager and keep a written copy somewhere safe at home until it sticks.',
  title: 'PassTale — Password generator & practice',
  language: 'Interface language',
  dark: 'Switch to dark mode',
  light: 'Switch to light mode',
  pauseMotion: 'Pause landscape animation',
  playMotion: 'Resume landscape animation',
  security: 'Security',
  offline: 'Use offline',
  sourceCode: 'Source code on GitHub',
  close: 'Close',
  heading: 'Passwords you can remember',
  subtitle: 'Create a strong password, then learn it with guided practice.',
  local: 'Generated on this device. Never saved or sent by PassTale.',
  generatorType: 'Generator type',
  phrase: 'Passphrase',
  password: 'Password',
  words: 'Words',
  length: 'Length',
  fewer: 'Fewer words',
  more: 'More words',
  shorter: 'Shorter password',
  longer: 'Longer password',
  separator: 'Separator',
  dictionary: 'Word list',
  hyphen: 'Hyphen ( - )',
  period: 'Period ( . )',
  underscore: 'Underscore ( _ )',
  bang: 'Exclamation ( ! )',
  space: 'Space',
  mixed: 'Random (!#…)',
  include: 'Include',
  symbolsNote:
    'Tip: each random symbol adds 4 bits but is hard to remember. Each extra word adds {word} bits and is easy to picture.',
  strict: 'Capitals and a digit',
  strictWhen: 'For sites that require them.',
  strictStrength: 'The capitals add no strength.',
  lower: 'Lowercase letters',
  upper: 'Uppercase letters',
  digits: 'Numbers',
  symbols: 'Special characters',
  oneRequired: 'Keep at least one character type selected.',
  minimum: 'Numbers alone need at least 20 characters for 66 bits of randomness.',
  regenerate: 'Regenerate',
  copyPhrase: 'Copy passphrase',
  copyPassword: 'Copy password',
  generated: 'New passphrase generated.',
  generatedPassword: 'New password generated.',
  reformatted: 'Passphrase updated. The words stay the same.',
  undo: 'Undo',
  undoPhrase: 'Undo: bring back the previous passphrase',
  undoPassword: 'Undo: bring back the previous password',
  restoredPhrase: 'Previous passphrase restored.',
  restoredPassword: 'Previous password restored.',
  copied: 'Copied',
  selectText: 'Select text',
  copyFailed:
    'Automatic copy is unavailable. Select the text, then use your device’s Copy command.',
  copyHidden: 'Clipboard unavailable. Show the result to copy it manually.',
  hide: 'Hide the result',
  show: 'Show the result',
  hidden: 'Result hidden',
  away: 'Hidden while you were away.',
  practised: 'Hidden after practice.',
  hiddenNote: 'Result hidden.',
  showAway: 'Show',
  forLogins: 'Good for website logins',
  forMaster: 'Good for master passwords',
  bits: 'bits',
  characters: 'characters',
  strengthDetails: 'How strength is calculated',
  trail: 'Practice in 3 steps',
  trailSummary: 'Picture it, fill the gaps, then type it from memory.',
  passwordSummary:
    'Random characters are hard to remember. Keep this one in a password manager, or learn it a few characters at a time.',
  practice: 'Practice',
  back: 'Generator',
  study: 'Picture it',
  studyPassword: 'Learn the groups',
  studySub: 'Picture each scene in order. Keep the story as private as your password.',
  studyPasswordSub: 'Read one group at a time. Together they reveal your full password.',
  storyHeading: 'Your trail',
  chunks: 'Your groups',
  retell: 'New story',
  retold: 'Story changed. Your passphrase is unchanged.',
  groupNote: 'The groups are a visual aid. Type the password without spaces.',
  showStudy: 'Show passphrase and story',
  showStudyPassword: 'Show password and groups',
  skip: 'From memory',
  guided: 'Fill the gaps',
  gaps: 'Fill the gaps',
  gapsSub: 'Each place is missing a word. Type the whole passphrase, gaps included.',
  gapsDigitSub:
    'Each place is missing a word, and the Summit hides the digit. Type the whole passphrase, gaps included.',
  gapsPasswordSub: 'Each group shows its first half. Type the whole password.',
  recall: 'From memory',
  recallSub:
    'Walk the trail in your mind and type the whole passphrase. Take as many tries as you need.',
  recallPasswordSub: 'Type the whole thing without looking. Take as many tries as you need.',
  trailHeading: 'Your trail',
  trailNote: 'Stuck? Tap Hint next to a place. Using a hint adds one more round without help.',
  groupsNote: 'Stuck? Tap Hint next to a group. Using a hint adds one more round without help.',
  lastCheckShort: 'last check',
  showCues: 'Show scenes',
  hideCues: 'Hide scenes',
  cuesHidden: 'The scenes are hidden.',
  cuesAway: 'The scenes were hidden while you were away.',
  blank: 'blank',
  startsWith: 'starts with',
  pattern: 'With symbols:',
  markRight: 'Right',
  markWrong: 'Not quite',
  markMissing: 'Something’s missing',
  markExtra: 'Too many words',
  markOrder: 'Check the order',
  hint: 'Hint',
  closeHint: 'Close hint',
  hintShown: 'Hint shown above the field.',
  moreFirst: 'Show first letters',
  moreFirstOne: 'Show the first letter',
  moreLetters: 'Show more letters',
  moreAll: 'Show the words',
  moreAllOne: 'Show the word',
  moreAllDigit: 'Show the words and the digit',
  moreAllOneDigit: 'Show the word and the digit',
  moreChars: 'Show more characters',
  moreGroup: 'Show the whole group',
  attempt: 'Your attempt',
  gapStrip: 'The whole passphrase',
  showTyping: 'Show my typing',
  hideTyping: 'Hide my typing',
  check: 'Check',
  withHint: 'You used a hint. This round counts as practice with help.',
  pasted: 'Pasting counts as practice with help. You can still check your answer.',
  correctPaste: 'That matches. Now try typing it from memory.',
  lengthWarning:
    'Some sites silently ignore everything after the first 72 characters, and others reject long passwords. Check the site’s limit before saving. If needed, choose fewer words or characters instead of cutting the result.',
  insecure:
    'Open PassTale over HTTPS or use a verified offline copy. You need a secure connection to generate or download here.',
  emptyInput: 'Type your answer first.',
  correctGaps: 'Exactly right. Now type it from memory.',
  correctHint: 'You got it with a hint. Try once more without help.',
  complete: 'An exact match!',
  completeSub: 'You typed it from memory without help.',
  return: 'Back to generator',
  later: 'Make it stick',
  laterAdvice:
    'Recall it in your head tomorrow, in 3 days, in a week and in 3 weeks, then check it: unlock your password manager with it, or compare with your saved copy. Never type a password you already use into PassTale.',
  remind: 'Add 4 reminders to my calendar',
  remindNote: 'The calendar file contains no part of your password.',
  remindDone:
    'Calendar file created. Open passtale-reminders.ics from your downloads to add the 4 reminders.',
  securityTitle: 'How secure is it?',
  verdictMaster: 'Strong enough for a master password, even against years of guessing.',
  verdictLogins: 'Strong enough for website logins, not for a master password.',
  need: 'How strong does it need to be?',
  needAdvice:
    'For website logins, 66 bits is plenty if every site gets its own password. If someone could steal an encrypted copy and guess at leisure, as with your password manager’s master password or device encryption, use 80 bits or more.',
  known: 'What if someone knows PassTale?',
  assumptions:
    'That’s already counted: the bit count assumes an attacker knows PassTale, the word list and your settings. Only the random draw is secret, so take the result as it is instead of regenerating until you like one.',
  privacy: 'Keep it private',
  privacyAdvice:
    'PassTale runs only in this tab and never stores or sends your password. While you practice, your password is on screen, so practice where no one can see it. Clipboard history, keyboard apps and browser extensions can keep what you copy or type.',
  clear: 'Clear this page',
  cleared: 'Page cleared',
  clearNote:
    'The result and practice are gone from this page. Clear your clipboard history separately if you copied anything.',
  restart: 'Generate a new one',
  unavailable: 'Generation unavailable',
  failed:
    'Secure randomness is unavailable. Use an up-to-date browser on a trusted device and try again.',
  retry: 'Try again',
  offlineTitle: 'Use PassTale offline',
  hosted:
    'The whole app fits in one HTML file, including the word lists. The download contains no passwords or practice history.',
  file: 'You’re running a local copy. You can reopen this file without an internet connection.',
  downloadStep: 'Download PassTale with the button below. Keep its file name.',
  version: 'Version',
  openStep:
    'Disconnect from the internet, open the file in your browser and generate a new password there.',
  offlineCaution:
    'Offline use avoids fetching fresh code. A modified download or a compromised device can still put passwords at risk. PassTale is published only at passtale.kldzj.dev and github.com/kldzj/passtale.',
  verifyTitle: 'Optional: check the download',
  verifyIntro:
    'For extra assurance, compare the file with its release on GitHub. GitHub builds every release from the public source code and attests the build, so the checksum published there does not depend on this website.',
  verifyAdvice:
    'Compare all 64 characters, ignoring case, with the line for this file in SHA256SUMS on the release page. If they differ, do not open the file.',
  download: 'Download PassTale',
  moreWords: 'Added a word at the end. The other words stay the same.',
  fewerWords: 'Removed the last word. The other words stay the same.',
  addedWords: 'Added words at the end. The other words stay the same.',
  removedWords: 'Removed words from the end. The other words stay the same.',
  trailRestarts: 'Your trail changed, so practice starts again.',
  formatRestarts: 'The format changed, so practice starts again.',
  groupsTrail: 'Learn it in small groups',
  practiceAgain: 'Practice again',
  doneClear: 'Done – clear this page',
  clearUnsaved: 'Clear without saving?',
  resume: 'Continue: step {step}',
};

const places: Readonly<Record<PlaceId, Place>> = {
  lake: {
    label: 'Lake',
    short: 'Lake',
    name: 'the Lake',
    stories: [
      ['The | tows the | across the lake on water skis.', 'How high does the spray fly?'],
      ['The | cannonballs into the lake and soaks the |.', 'How loud is the splash?'],
      ['The | scoops the | out of the lake with a butterfly net.', 'What drips from the net?'],
      ['The | rows the | to a tiny island in a giant teacup.', 'What pattern is on the teacup?'],
      [
        'The | blows a shimmering bubble that carries the | over the water.',
        'What colors swirl on the bubble?',
      ],
      ['The | splashes the | in the shallows until both are dripping.', 'Who laughs louder?'],
    ],
  },
  bridge: {
    label: 'Bridge',
    short: 'Bridge',
    name: 'the Bridge',
    stories: [
      ['The | pushes the | across the bridge in a squeaky wheelbarrow.', 'How loud is the squeak?'],
      [
        'The | lifts the | up to the railing to see the river far below.',
        'How far down is the water?',
      ],
      [
        'The | gives the | a piggyback ride across the wobbly rope bridge.',
        'How much does the bridge sway?',
      ],
      ['The | plays the bridge cables like a harp for the |.', 'What tune do the cables hum?'],
      [
        'The | drops a feather onto the | in a boat far below.',
        'How slowly does the feather drift down?',
      ],
      ['The | swings the | in a hammock under the bridge.', 'How far does the hammock swing?'],
    ],
  },
  forest: {
    label: 'Forest',
    short: 'Forest',
    name: 'the Forest',
    stories: [
      [
        'The | plays hide-and-seek with the | among the tall pines.',
        'Where is the best hiding spot?',
      ],
      ['The | chases the | three times around a giant toadstool.', 'How big are the white spots?'],
      [
        'The | swings in on a vine and whisks the | away.',
        'How fast do they swoosh through the trees?',
      ],
      [
        'The | hoists the | up to a treehouse on a creaky rope.',
        'What does the treehouse look like?',
      ],
      ['The | decorates the | with pine cones and moss.', 'How soft is the moss?'],
      ['The | hides the | under a heap of crunchy autumn leaves.', 'What colors are the leaves?'],
    ],
  },
  cabin: {
    label: 'Cabin',
    short: 'Cabin',
    name: 'the Cabin',
    stories: [
      ['The | wraps the | in a fluffy wool blanket.', 'What color is the blanket?'],
      [
        'The | serves the | hot cocoa with a mountain of whipped cream.',
        'How sweet does the cocoa smell?',
      ],
      [
        'The | rocks the | to sleep in a creaky rocking chair.',
        'What does the creaking sound like?',
      ],
      ['The | knits the | a stripy scarf by the fireplace.', 'What colors are the stripes?'],
      ['The | warms the |’s cold toes by the crackling stove.', 'How warm is the stove?'],
      ['The | bakes warm cinnamon rolls for the |.', 'How good does the cabin smell?'],
    ],
  },
  fire: {
    label: 'Campfire',
    short: 'Camp\u00adfire',
    name: 'the Campfire',
    stories: [
      ['The | dances with the | around the crackling flames.', 'What music are they dancing to?'],
      ['The | toasts a golden marshmallow for the |.', 'How gooey is the marshmallow?'],
      ['The | sings the | a song as sparks drift up to the stars.', 'Which song is it?'],
      ['The | makes a shadow puppet of the | on the tent wall.', 'How big does the shadow grow?'],
      ['The | tells the | a joke, and the fire pops at the punchline.', 'What is the joke?'],
      ['The | writes the |’s name in the air with a sparkler.', 'How brightly do the sparks fizz?'],
    ],
  },
  peak: {
    label: 'Summit',
    short: 'Summit',
    name: 'the Summit',
    stories: [
      [
        'The | takes the | on a hot-air balloon ride above the clouds.',
        'What color is the balloon?',
      ],
      ['The | builds a snowman that looks exactly like the |.', 'How tall is the snowman?'],
      [
        'The | lifts the | onto the highest rock, where a flag flaps in the wind.',
        'How loudly does the flag flap?',
      ],
      ['The | yodels to the |, and the echo yodels back.', 'How many times does the echo answer?'],
      ['The | gives the | a sled ride down the snowy slope.', 'How cold is the rushing wind?'],
      [
        'The | picks a fluffy cloud and shares it with the | like cotton candy.',
        'What does the cloud taste like?',
      ],
    ],
  },
};

// What a bit means, for readers who have never counted them.
const doubles = 'Each bit doubles the number of guesses an attacker would need.';

const and = (items: readonly string[]) =>
  new Intl.ListFormat('en', { type: 'conjunction' }).format(items);

const spelling: Catalog['spelling'] = {
  umlauts: {
    note: ['Umlauts as ae, oe and ue,', 'ß as ss.'],
    study: 'Write umlauts as ae, oe and ue, and ß as ss.',
    practice: 'Write ä, ö and ü as ae, oe and ue, and ß as ss.',
  },
};

// What a check asks to look at in the typing.
const typing: Readonly<Record<Typing, string>> = {
  capitals: 'capitals',
  umlauts: 'umlauts',
  spaces: 'spaces',
  symbols: 'symbols',
  separators: 'separators',
};

const at = (ids: readonly PlaceId[]) => and(ids.map((id) => places[id].name));
const groups = (numbers: readonly number[]) =>
  (numbers.length > 1 ? 'groups ' : 'group ') + and(numbers.map(String));

// How to type what separates the words. Random symbols are part of the
// secret, so they are only pointed at; fixed separators follow a rule.
function joinRule(joining: Joining, strict: boolean, where: string): string {
  if (joining.kind === 'symbols') return `Check the symbols at ${where}.`;
  if (joining.kind === 'space') {
    return strict
      ? 'Put one space between the words and before the digit.'
      : 'Put one space between words.';
  }
  return strict
    ? `Join the words and the digit with “${joining.symbol}” every time.`
    : `Join the words with “${joining.symbol}” every time.`;
}

function placeSummary(found: PlaceFindings): string {
  // How to spell comes after what to look at, or right after the praise.
  const advice = found.spelling ? [spelling[found.spelling].practice] : [];
  switch (found.kind) {
    case 'none':
      return [`None of the ${found.total} places match yet.`, ...advice].join(' ');
    case 'missed': {
      const { total, right, words, digit } = found;
      const count = right
        ? `${right} of ${total} places ${right === 1 ? 'is' : 'are'} right.`
        : 'No place is exactly right yet.';
      const summit = digit && places[digit].name;
      const parts: string[] = [];
      if (found.retry === 'fix') {
        const fix = found.together
          ? [`the words and the digit at ${summit}`]
          : [
              ...(words.length ? [`the words at ${at(words)}`] : []),
              ...(summit ? [`the digit at ${summit}`] : []),
            ];
        parts.push(`${count} Fix ${and(fix)} and check again.`);
      } else {
        parts.push(count);
        if (words.length) parts.push(`Take another look at ${at(words)}.`);
        if (summit) parts.push(`Check the digit at ${summit}.`);
      }
      for (const { kinds, places: where } of found.typing) {
        parts.push(`Also check the ${and(kinds.map((kind) => typing[kind]))} at ${at(where)}.`);
      }
      if (found.edges) parts.push('Also remove the space at the start or end.');
      return [...parts, ...advice].join(' ');
    }
    case 'typing': {
      const { strict, joins } = found;
      const parts = [
        strict ? 'Every word and the digit are right.' : 'Every word is right.',
        ...advice,
      ];
      if (found.capsLock) parts.push('Is Caps Lock on?');
      if (found.capitals) {
        parts.push(
          strict
            ? 'Start every word with a capital letter and keep the rest lowercase.'
            : 'Type every word in lowercase.',
        );
      }
      if (joins) parts.push(joinRule(joins.joining, strict, at(joins.places)));
      if (found.edges) parts.push('Remove the space at the start or end.');
      if (found.retry === 'fix') {
        parts.push(`Fix the ${and(found.slips.map((kind) => typing[kind]))} and check again.`);
      }
      return parts.join(' ');
    }
  }
}

function groupSummary(found: GroupFindings): string {
  if (found.kind === 'none') return `None of the ${found.total} groups match yet.`;
  const parts: string[] = [];
  if (found.kind === 'missed') {
    const { right, total } = found;
    const count = right
      ? `${right} of ${total} groups ${right === 1 ? 'is' : 'are'} right.`
      : 'No group is exactly right yet.';
    parts.push(`${count} Check ${groups(found.groups)}.`);
  } else if (found.capsLock) {
    parts.push('Every character is right apart from upper and lower case. Is Caps Lock on?');
  } else if (found.capitals.length) {
    parts.push(`The characters are right. Check the capitals in ${groups(found.capitals)}.`);
  } else {
    parts.push('Every character is right.');
  }
  if (found.spaces) parts.push('Type the password without spaces.');
  return parts.join(' ');
}

export const en: Catalog = {
  name: 'English',
  noScript: 'Open this file directly in a modern browser with JavaScript enabled.',
  text,
  progress: (step) => `Step ${step} of 3`,
  trail: {
    places,
    alone: [
      ['The | floats above the clouds in a hot-air balloon.', 'What color is the balloon?'],
      ['The | builds a snowman with a carrot nose on the very top.', 'How tall is the snowman?'],
      ['The | plants a flag on the highest rock.', 'How loudly does the flag flap?'],
      [
        'The | yodels from the top, and the echo yodels back.',
        'How many times does the echo answer?',
      ],
      ['The | zooms down the snowy slope on a sled.', 'How cold is the rushing wind?'],
      [
        'The | picks a fluffy cloud and nibbles it like cotton candy.',
        'What does the cloud taste like?',
      ],
    ],
    digit: [
      ['A giant | is painted on the balloon.', 'What color is the number on the balloon?'],
      ['The snowman holds up a sign with a big |.', 'How wobbly is the snowman’s handwriting?'],
      ['The flag shows the number |.', 'How big is the number on the flag?'],
      ['Then the echo calls out: |!', 'How many times does the echo repeat the number?'],
      ['The sled has a big | painted on the front.', 'What color is the number on the sled?'],
      ['The last cloud is shaped like a giant |.', 'How fluffy is the number cloud?'],
    ],
    twin(sentence) {
      const other = sentence.lastIndexOf('the |');
      return other > 0
        ? sentence.slice(0, other) + 'the other' + sentence.slice(other + 3)
        : sentence;
    },
  },
  strength: {
    about: (bits) => 'about ' + bits,
    password: ({ bits, length, size }) =>
      `${bits} bits of randomness. ${doubles} Your browser’s cryptographic random generator picked ${length} characters from ${size}. Every selected type must appear, and the bits count only passwords that meet that rule.`,
    phrase({ bits, count, list, symbols, digit }) {
      const adds = `the digit at the end adds about ${digit} bits`;
      const rest =
        symbols === undefined
          ? digit === undefined
            ? 'A fixed separator adds no strength.'
            : `A fixed separator and capitals that follow a fixed rule add no strength; ${adds}.`
          : digit === undefined
            ? `Each separator is one of ${symbols} symbols, drawn the same way.`
            : `Each separator, including the one before the digit, is one of ${symbols} symbols, drawn the same way. Capitals that follow a fixed rule add no strength; ${adds}.`;
      return `${bits} bits of randomness. ${doubles} Your browser’s cryptographic random generator drew ${count} words from a list of ${list}, each equally likely. Words can repeat. ${rest}`;
    },
  },
  format(joining, strict) {
    if (joining.kind === 'symbols') {
      return strict
        ? 'Capitalize each word and type each symbol as shown, including the one before the Summit’s digit.'
        : 'Type each symbol between the words exactly as shown.';
    }
    if (joining.kind === 'space') {
      return strict
        ? 'Capitalize each word and put a space between words. End with a space and the Summit’s digit.'
        : 'Put one space between words.';
    }
    const { symbol } = joining;
    return strict
      ? `Capitalize each word and join with “${symbol}”. End with “${symbol}” and the Summit’s digit.`
      : `Join the words with “${symbol}” every time.`;
  },
  spelling,
  practice: {
    group: (number) => `Group ${number}`,
    holds: {
      group: (size) => `${size} characters`,
      place: (words, digit) =>
        (words === 1 ? 'one word' : 'two words') + (digit ? ' and the digit' : ''),
    },
    symbols: {
      '!': 'exclamation mark',
      '#': 'hash',
      $: 'dollar sign',
      '%': 'percent sign',
      '&': 'ampersand',
      '*': 'asterisk',
      '+': 'plus sign',
      '-': 'hyphen',
      '.': 'period',
      ':': 'colon',
      '=': 'equals sign',
      '?': 'question mark',
      '@': 'at sign',
      '^': 'caret',
      _: 'underscore',
      '~': 'tilde',
    },
    check: (kinds) => `Check ${and(kinds.map((kind) => typing[kind]))}`,
    summary(found) {
      const said = found.of === 'places' ? placeSummary(found) : groupSummary(found);
      return found.retry === 'again' ? `${said} Fix it and check again.` : said;
    },
  },
  reminders: {
    title: 'Recall your new password',
    text: 'Recall it privately from memory, then check it: unlock your password manager with it, or compare with your saved copy. Don’t type it into any other site or app to practice.',
  },
};
