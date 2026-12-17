import type { Joining, PlaceId } from '../memory.ts';
import type { GroupFindings, PlaceFindings, Typing } from '../practice.ts';
import type { Catalog, Place, Strings } from './types.ts';

// German. Story sentences treat the words as names ("Frosch und Kröte"), so
// they need no article and read the same for every grammatical gender, and
// two equal words need nothing to tell them apart.

const text: Strings = {
  groupsAway: 'Die Gruppen wurden ausgeblendet, während du weg warst.',
  groupsHidden: 'Die Gruppen sind ausgeblendet.',
  hideGroups: 'Gruppen ausblenden',
  showGroups: 'Gruppen einblenden',
  offlineShort: 'Offline',
  verifyMore:
    'Die vollständigen Prüfungen, vom signierten Release-Tag über die Build-Bestätigung bis zum Nachbau aus dem Quellcode, stehen in docs/RELEASING.md im selben Repository.',
  verifyCommands: 'Führe im Ordner mit der Datei den Befehl für dein System aus:',
  typeAgain: 'Tippe es noch einmal von vorn.',
  saveFirst:
    'Speichere es jetzt. Ist es dein Master-Passwort, lege es in deinem Passwortmanager fest und bewahre eine Abschrift an einem sicheren Ort zu Hause auf, bis es sitzt.',
  title: 'PassTale — Passwörter erstellen und üben',
  language: 'Sprache der Oberfläche',
  dark: 'Dunklen Modus aktivieren',
  light: 'Hellen Modus aktivieren',
  pauseMotion: 'Landschafts\u00adanimation anhalten',
  playMotion: 'Landschafts\u00adanimation fortsetzen',
  security: 'Sicherheit',
  offline: 'Offline nutzen',
  sourceCode: 'Quellcode auf GitHub',
  close: 'Schließen',
  heading: 'Passwörter, die du dir merkst',
  subtitle: 'Erstelle ein starkes Passwort und übe es Schritt für Schritt.',
  local: 'Auf deinem Gerät erzeugt. PassTale speichert und sendet dein Passwort nie.',
  generatorType: 'Art des Passworts',
  phrase: 'Passphrase',
  password: 'Passwort',
  words: 'Wörter',
  length: 'Länge',
  fewer: 'Weniger Wörter',
  more: 'Mehr Wörter',
  shorter: 'Kürzeres Passwort',
  longer: 'Längeres Passwort',
  separator: 'Trennzeichen',
  dictionary: 'Wortliste',
  hyphen: 'Bindestrich ( - )',
  period: 'Punkt ( . )',
  underscore: 'Unterstrich ( _ )',
  bang: 'Ausruf ( ! )',
  space: 'Leerzeichen',
  mixed: 'Zufällig (!#…)',
  include: 'Zeichentypen',
  symbolsNote:
    'Tipp: Jedes Zufallszeichen bringt 4 Bit, ist aber schwer zu merken. Jedes weitere Wort bringt {word} Bit und ist leicht vorzustellen.',
  strict: 'Großbuchstaben und eine Ziffer',
  strictWhen: 'Für Dienste, die das verlangen.',
  strictStrength: 'Großbuchstaben machen es nicht stärker.',
  lower: 'Kleinbuchstaben',
  upper: 'Großbuchstaben',
  digits: 'Ziffern',
  symbols: 'Sonderzeichen',
  oneRequired: 'Wähle mindestens einen Zeichentyp aus.',
  minimum:
    'Für 66 Bit Zufälligkeit sind mindestens 20 Ziffern nötig, wenn du nur Zahlen verwendest.',
  regenerate: 'Neu erzeugen',
  copyPhrase: 'Kopieren',
  copyPassword: 'Kopieren',
  generated: 'Neue Passphrase erzeugt.',
  generatedPassword: 'Neues Passwort erzeugt.',
  reformatted: 'Passphrase angepasst. Die Wörter bleiben gleich.',
  undo: 'Rückgängig',
  undoPhrase: 'Rückgängig: vorherige Passphrase zurückholen',
  undoPassword: 'Rückgängig: vorheriges Passwort zurückholen',
  restoredPhrase: 'Vorherige Passphrase wiederhergestellt.',
  restoredPassword: 'Vorheriges Passwort wiederhergestellt.',
  copied: 'Kopiert',
  selectText: 'Text markieren',
  copyFailed:
    'Automatisches Kopieren ist nicht verfügbar. Markiere den Text und nutze den Kopierbefehl deines Geräts.',
  copyHidden: 'Zwischenablage nicht verfügbar. Blende den Text zum Kopieren ein.',
  hide: 'Ergebnis ausblenden',
  show: 'Ergebnis einblenden',
  hidden: 'Ergebnis ausgeblendet',
  away: 'Ausgeblendet, während du weg warst.',
  practised: 'Nach dem Üben ausgeblendet.',
  hiddenNote: 'Ergebnis ausgeblendet.',
  showAway: 'Einblenden',
  forLogins: 'Gut für Website-Logins',
  forMaster: 'Gut für Master-Passwörter',
  bits: 'Bit',
  characters: 'Zeichen',
  strengthDetails: 'So berechnet sich die Stärke',
  trail: 'In 3 Schritten üben',
  trailSummary: 'Vorstellen, Lücken füllen, dann aus dem Kopf tippen.',
  passwordSummary:
    'Zufällige Zeichen sind schwer zu merken. Bewahre es im Passwortmanager auf oder lerne es Stück für Stück.',
  practice: 'Üben',
  back: 'Generator',
  study: 'Vorstellen',
  studyPassword: 'Gruppen lernen',
  studySub: 'Stell dir jede Szene vor. Halte die Geschichte so geheim wie dein Passwort.',
  studyPasswordSub: 'Lies jede Gruppe für sich. Zusammen verraten sie dein ganzes Passwort.',
  storyHeading: 'Dein Weg',
  chunks: 'Deine Gruppen',
  retell: 'Neue Geschichte',
  retold: 'Die Geschichte ist neu. Deine Passphrase bleibt gleich.',
  groupNote: 'Die Gruppen sind eine Merkhilfe. Tippe das Passwort ohne Leerzeichen.',
  showStudy: 'Passphrase und Geschichte einblenden',
  showStudyPassword: 'Passwort und Gruppen einblenden',
  skip: 'Aus dem Kopf',
  guided: 'Lücken füllen',
  gaps: 'Lücken füllen',
  gapsSub: 'An jedem Ort fehlt ein Wort. Tippe die ganze Passphrase, auch die Lücken.',
  gapsDigitSub:
    'An jedem Ort fehlt ein Wort, und am Gipfel fehlt auch die Ziffer. Tippe die ganze Passphrase, auch die Lücken.',
  gapsPasswordSub: 'Jede Gruppe zeigt ihre erste Hälfte. Tippe das ganze Passwort.',
  recall: 'Aus dem Kopf',
  recallSub:
    'Geh den Weg im Kopf ab und tippe die ganze Passphrase. Du kannst es beliebig oft versuchen.',
  recallPasswordSub: 'Tippe alles auswendig ein. Du kannst es beliebig oft versuchen.',
  trailHeading: 'Dein Weg',
  trailNote:
    'Hängst du fest? Wähle „Tipp“ neben einem Ort. Nach einem Tipp folgt noch eine Runde ohne Hilfe.',
  groupsNote:
    'Hängst du fest? Wähle „Tipp“ neben einer Gruppe. Nach einem Tipp folgt noch eine Runde ohne Hilfe.',
  lastCheckShort: 'letzte Prüfung',
  showCues: 'Szenen einblenden',
  hideCues: 'Szenen ausblenden',
  cuesHidden: 'Die Szenen sind ausgeblendet.',
  cuesAway: 'Die Szenen wurden ausgeblendet, während du weg warst.',
  blank: 'Lücke',
  startsWith: 'beginnt mit',
  pattern: 'Mit Zeichen:',
  markRight: 'Richtig',
  markWrong: 'Noch nicht',
  markMissing: 'Da fehlt etwas',
  markExtra: 'Zu viele Wörter',
  markOrder: 'Reihenfolge prüfen',
  hint: 'Tipp',
  closeHint: 'Tipp schließen',
  hintShown: 'Tipp über dem Eingabefeld eingeblendet.',
  moreFirst: 'Anfangsbuchstaben zeigen',
  moreFirstOne: 'Anfangsbuchstaben zeigen',
  moreLetters: 'Mehr Buchstaben zeigen',
  moreAll: 'Wörter zeigen',
  moreAllOne: 'Wort zeigen',
  moreAllDigit: 'Wörter und Ziffer zeigen',
  moreAllOneDigit: 'Wort und Ziffer zeigen',
  moreChars: 'Mehr Zeichen zeigen',
  moreGroup: 'Ganze Gruppe zeigen',
  attempt: 'Dein Versuch',
  gapStrip: 'Die ganze Passphrase',
  showTyping: 'Eingabe anzeigen',
  hideTyping: 'Eingabe ausblenden',
  check: 'Prüfen',
  withHint: 'Du hast einen Tipp genutzt. Dieser Versuch zählt als Übung mit Hilfe.',
  pasted: 'Einfügen zählt als Übung mit Hilfe. Du kannst deine Eingabe trotzdem prüfen.',
  correctPaste: 'Das stimmt. Versuch es jetzt aus dem Kopf.',
  lengthWarning:
    'Manche Dienste ignorieren ohne Hinweis alles nach dem 72. Zeichen, andere lehnen lange Passwörter ab. Prüfe vor dem Speichern die zulässige Länge. Wähle bei Bedarf weniger Wörter oder Zeichen, statt das Ergebnis zu kürzen.',
  insecure:
    'Öffne PassTale über HTTPS oder nutze eine geprüfte Offline-Kopie. Zum Erstellen und Herunterladen brauchst du hier eine sichere Verbindung.',
  emptyInput: 'Gib zuerst deine Antwort ein.',
  correctGaps: 'Genau richtig. Jetzt aus dem Kopf.',
  correctHint: 'Mit Tipp hat es geklappt. Versuch es noch mal ohne Hilfe.',
  complete: 'Genau richtig!',
  completeSub: 'Du hast es ohne Hilfe aus dem Kopf getippt.',
  return: 'Zum Generator',
  later: 'Damit es sitzt',
  laterAdvice:
    'Geh es morgen, in 3 Tagen, in einer Woche und in 3 Wochen still im Kopf durch und prüfe es dann: Entsperre damit deinen Passwortmanager oder vergleiche es mit deiner gespeicherten Kopie. Tippe hier nie ein Passwort ein, das du schon verwendest.',
  remind: '4 Erinnerungen eintragen',
  remindNote: 'Die Kalenderdatei enthält nichts von deinem Passwort.',
  remindDone:
    'Kalenderdatei erstellt. Öffne passtale-reminders.ics aus deinen Downloads, um die 4 Erinnerungen einzutragen.',
  securityTitle: 'Wie sicher ist das?',
  verdictMaster: 'Stark genug für ein Master-Passwort, selbst wenn jemand jahrelang rät.',
  verdictLogins: 'Stark genug für Website-Logins, nicht für ein Master-Passwort.',
  need: 'Wie stark muss es sein?',
  needAdvice:
    'Für Website-Logins reichen 66 Bit, wenn jeder Dienst ein eigenes Passwort bekommt. Kann jemand eine verschlüsselte Kopie stehlen und in Ruhe raten, etwa beim Master-Passwort deines Passwortmanagers oder bei einer Geräteverschlüsselung, nimm 80 Bit oder mehr.',
  known: 'Was, wenn jemand PassTale kennt?',
  assumptions:
    'Das ist schon eingerechnet: Die Bit-Zahl geht davon aus, dass ein Angreifer PassTale, die Wortliste und deine Einstellungen kennt. Geheim ist nur, was der Zufall gezogen hat. Nimm das Ergebnis deshalb, wie es ist, statt neu zu erzeugen, bis dir eins gefällt.',
  privacy: 'So bleibt es privat',
  privacyAdvice:
    'PassTale läuft nur in diesem Tab und speichert oder sendet dein Passwort nie. Beim Üben steht dein Passwort auf dem Bildschirm, also übe, wo niemand zusieht. Zwischenablage-Verlauf, Tastatur-Apps und Browser-Erweiterungen können speichern, was du kopierst oder tippst.',
  clear: 'Seite leeren',
  cleared: 'Seite geleert',
  clearNote:
    'Ergebnis und Übungen sind von dieser Seite entfernt. Falls du etwas kopiert hast, lösche den Verlauf der Zwischenablage separat.',
  restart: 'Neu erzeugen',
  unavailable: 'Erstellung nicht möglich',
  failed:
    'Es sind keine sicheren Zufallszahlen verfügbar. Verwende einen aktuellen Browser auf einem vertrauenswürdigen Gerät und versuche es erneut.',
  retry: 'Erneut versuchen',
  offlineTitle: 'PassTale offline nutzen',
  hosted:
    'Die gesamte App passt mit allen Wortlisten in eine HTML-Datei. Der Download enthält keine Passwörter oder Übungen aus deiner Sitzung.',
  file: 'Du nutzt eine lokale Kopie. Du kannst diese Datei jederzeit ohne Internetverbindung öffnen.',
  downloadStep: 'Lade PassTale mit der Schaltfläche unten herunter. Behalte den Dateinamen bei.',
  version: 'Version',
  openStep:
    'Trenne die Internetverbindung, öffne die Datei im Browser und erstelle dort ein neues Passwort.',
  offlineCaution:
    'Offline wird kein neuer Code geladen. Eine manipulierte Datei oder ein unsicheres Gerät können deine Passwörter trotzdem gefährden. PassTale gibt es nur auf passtale.kldzj.dev und github.com/kldzj/passtale.',
  verifyTitle: 'Optional: Download prüfen',
  verifyIntro:
    'Für zusätzliche Sicherheit vergleichst du die Datei mit ihrem Release auf GitHub. GitHub baut jedes Release aus dem öffentlichen Quellcode und bestätigt den Build. Die Prüfsumme dort hängt also nicht von dieser Website ab.',
  verifyAdvice:
    'Vergleiche alle 64 Zeichen, unabhängig von Groß- und Kleinschreibung, mit der Zeile für diese Datei in SHA256SUMS auf der Release-Seite. Öffne die Datei bei Abweichungen nicht.',
  download: 'PassTale herunterladen',
  moreWords: 'Am Ende ein Wort ergänzt. Die anderen Wörter bleiben gleich.',
  fewerWords: 'Das letzte Wort entfernt. Die anderen Wörter bleiben gleich.',
  addedWords: 'Am Ende Wörter ergänzt. Die anderen Wörter bleiben gleich.',
  removedWords: 'Am Ende Wörter entfernt. Die anderen Wörter bleiben gleich.',
  trailRestarts: 'Dein Weg hat sich geändert, deshalb beginnt das Üben von vorn.',
  formatRestarts: 'Das Format hat sich geändert, deshalb beginnt das Üben von vorn.',
  groupsTrail: 'In kleinen Gruppen lernen',
  practiceAgain: 'Noch einmal üben',
  doneClear: 'Fertig – Seite leeren',
  clearUnsaved: 'Leeren, ohne zu speichern?',
  resume: 'Weiter: Schritt {step}',
};

const places: Readonly<Record<PlaceId, Place>> = {
  lake: {
    label: 'See',
    short: 'See',
    name: 'am See',
    stories: [
      [
        'Über den See zieht | mit dem Motorboot | auf Wasserskiern.',
        'Wie hoch spritzt die Gischt?',
      ],
      [
        'Mit lautem Platsch springt | in den See und macht | klatschnass.',
        'Wie laut ist der Platsch?',
      ],
      ['Mit einem Kescher fischt | am Ufer | aus dem See.', 'Was tropft alles aus dem Kescher?'],
      [
        'In einer riesigen Teetasse rudert | gemütlich | zu einer winzigen Insel.',
        'Welches Muster hat die Teetasse?',
      ],
      [
        'Am Ufer pustet | eine schillernde Seifenblase, die | über das Wasser trägt.',
        'Welche Farben schimmern auf der Blase?',
      ],
      [
        'Im flachen Wasser bespritzt | so lange |, bis beide triefen.',
        'Wer von beiden lacht lauter?',
      ],
    ],
  },
  bridge: {
    label: 'Brücke',
    short: 'Brücke',
    name: 'auf der Brücke',
    stories: [
      [
        'In einer quietschenden Schubkarre schiebt | ganz langsam | über die Brücke.',
        'Wie laut quietscht das Rad?',
      ],
      [
        'Mitten auf der Brücke hebt | kurz | ans Geländer: Tief unten glitzert der Fluss.',
        'Wie tief geht es hinunter?',
      ],
      [
        'Über die wackelige Hängebrücke trägt | tapfer | huckepack.',
        'Wie stark schwankt die Brücke?',
      ],
      ['Auf den Brückenseilen spielt | Harfe für |.', 'Welche Melodie summen die Seile?'],
      [
        'Von der Brücke lässt | eine Feder zu | ins Boot tief unten schweben.',
        'Wie langsam schwebt die Feder hinab?',
      ],
      [
        'Unter der Brücke schaukelt | sanft | in einer Hängematte.',
        'Wie weit schwingt die Hängematte?',
      ],
    ],
  },
  forest: {
    label: 'Wald',
    short: 'Wald',
    name: 'im Wald',
    stories: [
      ['Zwischen hohen Tannen spielt | mit | Verstecken.', 'Wo ist das beste Versteck?'],
      [
        'Im Wald jagt | wild | dreimal um einen riesigen Fliegenpilz.',
        'Wie groß sind die weißen Punkte?',
      ],
      [
        'An einer Liane schwingt sich | heran und schnappt sich |.',
        'Wie schnell sausen die beiden durch die Bäume?',
      ],
      [
        'An einem knarrenden Seil zieht | mühsam | hinauf ins Baumhaus.',
        'Wie sieht das Baumhaus aus?',
      ],
      ['Mit Tannenzapfen und Moos schmückt | liebevoll |.', 'Wie weich ist das Moos?'],
      [
        'Unter einem Berg raschelnder Herbstblätter versteckt | heimlich |.',
        'Welche Farben haben die Blätter?',
      ],
    ],
  },
  cabin: {
    label: 'Hütte',
    short: 'Hütte',
    name: 'in der Hütte',
    stories: [
      [
        'Am Abend wickelt | behutsam | in eine flauschige Wolldecke.',
        'Welche Farbe hat die Decke?',
      ],
      [
        'In der Küche serviert | gleich | heißen Kakao mit einem Berg Sahne.',
        'Wie duftet der Kakao?',
      ],
      ['Im knarrenden Schaukelstuhl schaukelt | leise | in den Schlaf.', 'Wie klingt das Knarren?'],
      ['Am Kamin strickt | für | einen gestreiften Schal.', 'Welche Farben haben die Streifen?'],
      ['Am Kachelofen wärmt | zärtlich | die kalten Zehen.', 'Wie warm ist der Kachelofen?'],
      ['Im Ofen backt | für | duftende Zimtschnecken.', 'Wie duftet es in der Hütte?'],
    ],
  },
  fire: {
    label: 'Lagerfeuer',
    short: 'Lager\u00adfeuer',
    name: 'am Lagerfeuer',
    stories: [
      ['Ausgelassen tanzt | mit | um die knisternden Flammen.', 'Zu welcher Musik tanzen sie?'],
      ['Über der Glut dreht | für | ein Stockbrot.', 'Wie duftet das Stockbrot?'],
      [
        'Am Feuer singt | leise | ein Lied vor, während Funken zu den Sternen steigen.',
        'Welches Lied ist es?',
      ],
      [
        'Im Feuerschein wirft | ein Schattenbild von | an die Zeltwand.',
        'Wie groß wird der Schatten?',
      ],
      [
        'Mit ernster Miene erzählt | gerade | einen Witz, und bei der Pointe knallt das Feuer.',
        'Wie geht der Witz?',
      ],
      [
        'Mit einer Wunderkerze schreibt | den Namen von | in die Luft.',
        'Wie hell sprühen die Funken?',
      ],
    ],
  },
  peak: {
    label: 'Gipfel',
    short: 'Gipfel',
    name: 'am Gipfel',
    stories: [
      [
        'Vom Gipfel aus nimmt | stolz | mit auf eine Ballonfahrt über den Wolken.',
        'Welche Farbe hat der Ballon?',
      ],
      [
        'Ganz oben baut | einen Schneemann, der genau wie | aussieht.',
        'Wie groß ist der Schneemann?',
      ],
      [
        'Mit aller Kraft hebt | nun | auf den höchsten Felsen, wo eine Fahne im Wind flattert.',
        'Wie laut knattert die Fahne?',
      ],
      [
        'Aus voller Kehle jodelt | lauthals | etwas vor, und das Echo jodelt zurück.',
        'Wie oft antwortet das Echo?',
      ],
      [
        'Auf dem Schlitten saust | mit | den verschneiten Hang hinunter.',
        'Wie kalt ist der Fahrtwind?',
      ],
      [
        'Übermütig pflückt | eine Wolke und teilt sie mit | wie Zuckerwatte.',
        'Wonach schmeckt die Wolke?',
      ],
    ],
  },
};

// What a bit means, for readers who have never counted them.
const doubles = 'Jedes Bit verdoppelt, wie viele Versuche ein Angreifer bräuchte.';

const and = (items: readonly string[]) =>
  new Intl.ListFormat('de', { type: 'conjunction' }).format(items);

const spelling: Catalog['spelling'] = {
  umlauts: {
    note: ['Umlaute als ae, oe und ue,', 'ß als ss.'],
    study: 'Schreib Umlaute als ae, oe und ue und ß als ss.',
    practice: 'Schreib ä, ö und ü als ae, oe und ue und ß als ss.',
  },
};

// What a check asks to look at in the typing.
const typing: Readonly<Record<Typing, string>> = {
  capitals: 'Großschreibung',
  umlauts: 'Umlaute',
  spaces: 'Leerzeichen',
  symbols: 'Sonderzeichen',
  separators: 'Trennzeichen',
};

// A place as a sentence names it, with its preposition: "am See".
const at = (ids: readonly PlaceId[]) => and(ids.map((id) => places[id].name));
// With their article, which is "die" for each of them.
const withArticle = (kinds: readonly Typing[]) => and(kinds.map((kind) => 'die ' + typing[kind]));
const groups = (numbers: readonly number[]) =>
  (numbers.length > 1 ? 'die Gruppen ' : 'Gruppe ') + and(numbers.map(String));
// After "in": "in Gruppe 2", "in den Gruppen 1 und 3".
const inGroups = (numbers: readonly number[]) =>
  (numbers.length > 1 ? 'den Gruppen ' : 'Gruppe ') + and(numbers.map(String));

// How to type what separates the words. Random symbols are part of the
// secret, so they are only pointed at; fixed separators follow a rule.
function joinRule(joining: Joining, strict: boolean, where: string): string {
  if (joining.kind === 'symbols') return `Prüfe die Sonderzeichen ${where}.`;
  if (joining.kind === 'space') {
    return strict
      ? 'Setze ein Leerzeichen zwischen die Wörter und vor die Ziffer.'
      : 'Setze ein Leerzeichen zwischen die Wörter.';
  }
  return strict
    ? `Verbinde Wörter und Ziffer immer mit „${joining.symbol}“.`
    : `Verbinde die Wörter immer mit „${joining.symbol}“.`;
}

function placeSummary(found: PlaceFindings): string {
  // How to spell comes after what to look at, or right after the praise.
  const advice = found.spelling ? [spelling[found.spelling].practice] : [];
  switch (found.kind) {
    case 'none':
      return [`Noch stimmt keiner der ${found.total} Orte.`, ...advice].join(' ');
    case 'missed': {
      const { total, right, words, digit } = found;
      const count = right
        ? `${right} von ${total} Orten ${right === 1 ? 'stimmt' : 'stimmen'}.`
        : 'Noch stimmt kein Ort genau.';
      const summit = digit && places[digit].name;
      const parts: string[] = [];
      if (found.retry === 'fix') {
        const fix = found.together
          ? [`die Wörter und die Ziffer ${summit}`]
          : [
              ...(words.length ? [`die Wörter ${at(words)}`] : []),
              ...(summit ? [`die Ziffer ${summit}`] : []),
            ];
        parts.push(`${count} Korrigiere ${and(fix)} und prüfe noch mal.`);
      } else {
        parts.push(count);
        if (words.length) parts.push(`Schau noch mal ${at(words)} vorbei.`);
        if (summit) parts.push(`Prüfe die Ziffer ${summit}.`);
      }
      for (const { kinds, places: where } of found.typing) {
        parts.push(`Prüfe außerdem ${withArticle(kinds)} ${at(where)}.`);
      }
      if (found.edges) parts.push('Entferne außerdem das Leerzeichen am Anfang oder Ende.');
      return [...parts, ...advice].join(' ');
    }
    case 'typing': {
      const { strict, joins } = found;
      const parts = [
        strict ? 'Alle Wörter und die Ziffer stimmen.' : 'Alle Wörter stimmen.',
        ...advice,
      ];
      if (found.capsLock) parts.push('Ist die Feststelltaste aktiv?');
      if (found.capitals) {
        parts.push(
          strict
            ? 'Beginne jedes Wort mit einem Großbuchstaben, der Rest bleibt klein.'
            : 'Schreib alle Wörter klein.',
        );
      }
      if (joins) parts.push(joinRule(joins.joining, strict, at(joins.places)));
      if (found.edges) parts.push('Entferne das Leerzeichen am Anfang oder Ende.');
      if (found.retry === 'fix')
        parts.push(`Korrigiere ${withArticle(found.slips)} und prüfe noch mal.`);
      return parts.join(' ');
    }
  }
}

function groupSummary(found: GroupFindings): string {
  if (found.kind === 'none') return `Noch stimmt keine der ${found.total} Gruppen.`;
  const parts: string[] = [];
  if (found.kind === 'missed') {
    const { right, total } = found;
    const count = right
      ? `${right} von ${total} Gruppen ${right === 1 ? 'stimmt' : 'stimmen'}.`
      : 'Noch stimmt keine Gruppe genau.';
    parts.push(`${count} Prüfe ${groups(found.groups)}.`);
  } else if (found.capsLock) {
    parts.push(
      'Alle Zeichen stimmen bis auf Groß- und Kleinschreibung. Ist die Feststelltaste aktiv?',
    );
  } else if (found.capitals.length) {
    parts.push(`Die Zeichen stimmen. Prüfe die Großschreibung in ${inGroups(found.capitals)}.`);
  } else {
    parts.push('Alle Zeichen stimmen.');
  }
  if (found.spaces) parts.push('Tippe das Passwort ohne Leerzeichen.');
  return parts.join(' ');
}

export const de: Catalog = {
  name: 'Deutsch',
  noScript: 'Öffne diese Datei direkt in einem aktuellen Browser mit aktiviertem JavaScript.',
  text,
  progress: (step) => `Schritt ${step} von 3`,
  trail: {
    places,
    alone: [
      ['Im Heißluftballon schwebt | über den Wolken.', 'Welche Farbe hat der Ballon?'],
      ['Ganz oben baut | einen Schneemann mit Karottennase.', 'Wie groß ist der Schneemann?'],
      ['Auf dem höchsten Felsen hisst | eine Fahne.', 'Wie laut knattert die Fahne?'],
      ['Vom Gipfel jodelt |, und das Echo jodelt zurück.', 'Wie oft antwortet das Echo?'],
      ['Auf dem Schlitten saust | den verschneiten Hang hinunter.', 'Wie kalt ist der Fahrtwind?'],
      [
        'Übermütig pflückt | eine Wolke und nascht davon wie von Zuckerwatte.',
        'Wonach schmeckt die Wolke?',
      ],
    ],
    digit: [
      ['Auf dem Ballon prangt eine riesige |.', 'Welche Farbe hat die Zahl auf dem Ballon?'],
      [
        'Der Schneemann hält ein Schild mit einer großen | hoch.',
        'Wie krakelig hat der Schneemann geschrieben?',
      ],
      ['Auf der Fahne steht die Zahl |.', 'Wie groß ist die Zahl auf der Fahne?'],
      ['Dann ruft das Echo: |!', 'Wie oft wiederholt das Echo die Zahl?'],
      [
        'Vorne auf dem Schlitten prangt eine große |.',
        'Welche Farbe hat die Zahl auf dem Schlitten?',
      ],
      ['Die letzte Wolke hat die Form einer riesigen |.', 'Wie flauschig ist die Zahlenwolke?'],
    ],
    twin: (sentence) => sentence,
  },
  strength: {
    about: (bits) => 'etwa ' + bits,
    password: ({ bits, length, size }) =>
      `${bits} Bit Zufall. ${doubles} Der kryptografische Zufallsgenerator deines Browsers hat ${length} aus ${size} Zeichen gewählt. Jeder gewählte Zeichentyp muss vorkommen, und die Bit-Zahl zählt nur Passwörter, die das erfüllen.`,
    phrase({ bits, count, list, symbols, digit }) {
      const adds = `die Ziffer am Ende bringt etwa ${digit} Bit`;
      const rest =
        symbols === undefined
          ? digit === undefined
            ? 'Ein festes Trennzeichen macht es nicht stärker.'
            : `Ein festes Trennzeichen und Großbuchstaben nach fester Regel machen es nicht stärker; ${adds}.`
          : digit === undefined
            ? `Jedes Trennzeichen ist eines von ${symbols} Zeichen, ebenso zufällig gezogen.`
            : `Jedes Trennzeichen, auch das vor der Ziffer, ist eines von ${symbols} Zeichen, ebenso zufällig gezogen. Großbuchstaben nach fester Regel machen es nicht stärker; ${adds}.`;
      return `${bits} Bit Zufall. ${doubles} Der kryptografische Zufallsgenerator deines Browsers hat ${count} Wörter aus einer Liste von ${list} gezogen, jedes gleich wahrscheinlich. Wörter können sich wiederholen. ${rest}`;
    },
  },
  format(joining, strict) {
    if (joining.kind === 'symbols') {
      return strict
        ? 'Schreib jedes Wort groß und tippe jedes Zeichen wie gezeigt, auch das vor der Ziffer vom Gipfel.'
        : 'Tippe jedes Zeichen zwischen den Wörtern genau wie gezeigt.';
    }
    if (joining.kind === 'space') {
      return strict
        ? 'Schreib jedes Wort groß und setze Leerzeichen dazwischen. Ende mit einem Leerzeichen und der Ziffer vom Gipfel.'
        : 'Setze ein Leerzeichen zwischen die Wörter.';
    }
    const { symbol } = joining;
    return strict
      ? `Schreib jedes Wort groß und verbinde mit „${symbol}“. Ende mit „${symbol}“ und der Ziffer vom Gipfel.`
      : `Verbinde die Wörter immer mit „${symbol}“.`;
  },
  spelling,
  practice: {
    group: (number) => `Gruppe ${number}`,
    holds: {
      group: (size) => `${size} Zeichen`,
      place: (words, digit) =>
        (words === 1 ? 'ein Wort' : 'zwei Wörter') + (digit ? ' und die Ziffer' : ''),
    },
    symbols: {
      '!': 'Ausrufezeichen',
      '#': 'Raute',
      $: 'Dollarzeichen',
      '%': 'Prozentzeichen',
      '&': 'Und-Zeichen',
      '*': 'Sternchen',
      '+': 'Pluszeichen',
      '-': 'Bindestrich',
      '.': 'Punkt',
      ':': 'Doppelpunkt',
      '=': 'Gleichheitszeichen',
      '?': 'Fragezeichen',
      '@': 'At-Zeichen',
      '^': 'Zirkumflex',
      _: 'Unterstrich',
      '~': 'Tilde',
    },
    check: (kinds) => `${and(kinds.map((kind) => typing[kind]))} prüfen`,
    summary(found) {
      const said = found.of === 'places' ? placeSummary(found) : groupSummary(found);
      return found.retry === 'again' ? `${said} Korrigiere es und prüfe noch mal.` : said;
    },
  },
  reminders: {
    title: 'Neues Passwort aus dem Gedächtnis abrufen',
    text: 'Rufe es dir privat ins Gedächtnis und prüfe es dann: Entsperre damit deinen Passwortmanager oder vergleiche es mit deiner gespeicherten Kopie. Tippe es zum Üben nirgendwo sonst ein.',
  },
};
