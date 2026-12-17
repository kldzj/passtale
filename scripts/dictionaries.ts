import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIN_LIST_SIZE, type Dictionaries } from '../src/generator.ts';

export function parseDictionary(name: string, text: string): string[] {
  const words = text.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
  if (words.length < MIN_LIST_SIZE || words.length > 65536) {
    throw new Error(`${name} must have ${MIN_LIST_SIZE}–65536 entries`);
  }
  for (const [i, word] of words.entries()) {
    if (!/^[a-z]{3,16}$/.test(word)) {
      throw new Error(`${name} line ${i + 1} must contain 3–16 lowercase ASCII letters`);
    }
    if (i > 0 && word <= words[i - 1]!) {
      throw new Error(`${name} line ${i + 1} is a duplicate or out of order`);
    }
  }
  return words;
}

export function loadDictionaries(directory = 'src/dictionaries'): Dictionaries {
  const dictionaries: Record<string, string[]> = {};
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.txt')) continue;
    const id = file.slice(0, -4);
    if (!/^[a-z]{2,3}$/.test(id)) throw new Error(`Invalid language code in ${file}`);
    const words = readFileSync(join(directory, file), 'utf8');
    dictionaries[id] = parseDictionary(file, words);
  }
  if (!dictionaries.en || !dictionaries.de) throw new Error('Missing built-in word list');
  return dictionaries;
}
