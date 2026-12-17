import {
  extend,
  format,
  generate,
  type Dictionaries,
  type Draw,
  type PasswordSettings,
  type PhraseSettings,
  type Result,
} from './generator.ts';

export type Mode = 'phrase' | 'password';

/**
 * Every random choice made for one passphrase, in one cache that only grows.
 * Whatever shows this passphrase reads from it: the current result in any
 * format or count, the result kept while the other mode is shown, and Undo.
 * So a word, symbol or digit, once drawn, is never drawn again, and no
 * sequence of changes can swap out one part and keep the rest. Regenerate and
 * another word list start a new source.
 */
export interface Source {
  draw: Draw;
}

/** What a mode shows: a result and, for a passphrase, its source. */
export interface Shown {
  readonly result: Result;
  readonly source?: Source;
}

interface Step {
  readonly settings: PhraseSettings | PasswordSettings;
  readonly shown: Shown;
}

export const UNDO_LIMIT = 10;

/**
 * The generator's results, in memory only. Each mode shows its own result
 * and has its own Undo: a change, or Undo, in one mode never touches the
 * other. Settings objects are shared with the caller, which renders them.
 * A draw that fails clears everything, both modes and their Undo, as
 * clear() does: randomness that fails once is not trusted with what is left.
 */
export class Results {
  mode: Mode = 'phrase';
  #shown: Partial<Record<Mode, Shown>> = {};
  #undo: Record<Mode, Step[]> = { phrase: [], password: [] };

  readonly phrase: PhraseSettings;
  readonly password: PasswordSettings;
  readonly dictionaries: Dictionaries;

  constructor(phrase: PhraseSettings, password: PasswordSettings, dictionaries: Dictionaries) {
    this.phrase = phrase;
    this.password = password;
    this.dictionaries = dictionaries;
  }

  get settings(): PhraseSettings | PasswordSettings {
    return this.mode === 'phrase' ? this.phrase : this.password;
  }

  /** What a mode shows, the current mode unless another is named. */
  shown(mode = this.mode): Shown | undefined {
    return this.#shown[mode];
  }

  get result(): Result | undefined {
    return this.#shown[this.mode]?.result;
  }

  get canUndo(): boolean {
    return this.#undo[this.mode].length > 0;
  }

  /** A new result in this mode, from new random choices. Nothing to undo. */
  generate(): Result {
    this.#undo[this.mode] = [];
    return this.#draw();
  }

  #draw(): Result {
    // Fail closed: a failed draw leaves no earlier result on show.
    delete this.#shown[this.mode];
    try {
      if (this.mode === 'phrase') {
        const source = { draw: extend(this.phrase, this.dictionaries) };
        const result = format(source.draw, this.phrase, this.dictionaries);
        this.#shown.phrase = { result, source };
        return result;
      }
      const result = generate(this.password, this.dictionaries);
      this.#shown.password = { result };
      return result;
    } catch (error) {
      this.clear();
      throw error;
    }
  }

  /** A change that needs new random choices, or Regenerate. Undo brings back the result before. */
  replace(change: () => void = () => {}): Result {
    const before = this.#step();
    change();
    const result = this.#draw();
    if (before) this.#remember(before);
    return result;
  }

  /**
   * A new separator, capitals rule or word count for the same passphrase.
   * Only parts it has never had are drawn, into its source. Undo brings back
   * the format before, and the parts drawn since stay in the source for the
   * next time they are needed.
   */
  reformat(change: () => void): Result {
    const before = this.#step();
    change();
    const source = this.#shown.phrase?.source;
    if (this.mode !== 'phrase' || !source) return this.#draw();
    try {
      source.draw = extend(this.phrase, this.dictionaries, source.draw);
      const result = format(source.draw, this.phrase, this.dictionaries);
      this.#shown.phrase = { result, source };
      if (before) this.#remember(before);
      return result;
    } catch (error) {
      this.clear();
      throw error;
    }
  }

  /** Show a mode: its own result again, or a new one if it has none or fresh is set. */
  switchMode(mode: Mode, fresh = false): void {
    this.mode = mode;
    if (fresh || !this.#shown[mode]) this.generate();
  }

  /** Undo the last change in this mode. */
  undo(): boolean {
    const step = this.#undo[this.mode].pop();
    if (!step) return false;
    if (step.settings.mode === 'phrase') Object.assign(this.phrase, step.settings);
    else Object.assign(this.password, step.settings, { groups: [...step.settings.groups] });
    this.#shown[this.mode] = step.shown;
    return true;
  }

  /** Practice keeps the practised result: Undo can no longer replace it. */
  forgetUndo(): void {
    this.#undo = { phrase: [], password: [] };
  }

  clear(): void {
    this.#shown = {};
    this.forgetUndo();
  }

  /** Every result still held, newest Undo step last. For tests. */
  held(): Result[] {
    const steps = [...this.#undo.phrase, ...this.#undo.password].map((step) => step.shown.result);
    const shown = Object.values(this.#shown).map((each) => each.result);
    return [...shown, ...steps];
  }

  #step(): Step | undefined {
    const shown = this.#shown[this.mode];
    if (!shown) return undefined;
    const settings =
      this.mode === 'phrase'
        ? { ...this.phrase }
        : { ...this.password, groups: [...this.password.groups] };
    return { settings, shown };
  }

  #remember(step: Step) {
    const steps = this.#undo[this.mode];
    steps.push(step);
    if (steps.length > UNDO_LIMIT) steps.shift();
  }
}
