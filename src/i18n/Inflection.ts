import { createRequire } from 'node:module';
import type { Language } from '../types/api';
import { languageRules, supportedLanguages } from './LanguageConfig';

interface Stemmer {
    stemWord(word: string): string;
}

interface Token {
    stem: string;
    numeric: boolean;
    start: number;
    end: number;
}

const stemmers = new Map<Language, Stemmer | null>();
let packageLoader: NodeJS.Require | undefined;

/**
 * Load an NLP.js language package. The loader is made on the first use, not when the module loads: the admin bundles
 * this module (via `CapabilityName`) and runs in the browser, where `__filename` does not exist.
 */
function loadPackage(name: string): unknown {
    packageLoader ??= createRequire(__filename);
    return packageLoader(name);
}

function stemmerFor(language: Language): Stemmer | undefined {
    if (!stemmers.has(language)) {
        let stemmer: Stemmer | null = null;
        if (languageRules(language).nameStemming) {
            const entry = supportedLanguages.find(item => item.code === language);
            const exportName = `Stemmer${language.charAt(0).toUpperCase()}${language.slice(1)}`;
            const StemmerClass = entry
                ? (loadPackage(entry.nlpPackage) as Record<string, unknown>)[exportName]
                : undefined;
            if (typeof StemmerClass !== 'function') {
                throw new Error(`Missing stemmer for language: ${language}`);
            }
            stemmer = new (StemmerClass as new () => Stemmer)();
        }
        stemmers.set(language, stemmer);
    }
    return stemmers.get(language) ?? undefined;
}

/**
 * Languages with rich inflection (Russian: «спальня», «в спальне», «спальню») name rooms and devices in the
 * nominative case, while a command uses another case. Such languages set `nameStemming` in their rules, and
 * names are then also compared by the stems of their words.
 */
export function usesNameStemming(language: Language): boolean {
    return stemmerFor(language) !== undefined;
}

function fold(value: string): string {
    return value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase();
}

const tokenCache = new Map<string, Token[]>();

function tokens(value: string, language: Language): Token[] {
    const stemmer = stemmerFor(language);
    if (!stemmer) {
        return [];
    }
    const key = `${language}\u0000${value}`;
    const cached = tokenCache.get(key);
    if (cached) {
        return cached;
    }
    if (tokenCache.size >= 2000) {
        tokenCache.clear();
    }
    const result = [...value.matchAll(/[\p{L}\p{M}]+|\p{N}+/gu)].map(match => {
        const word = match[0].normalize('NFC').toLocaleLowerCase(language).replace(/ё/g, 'е');
        const numeric = /^\p{N}+$/u.test(word);
        const stem = numeric ? word : stemmer.stemWord(word) || word;
        return { stem: fold(stem), numeric, start: match.index, end: match.index + match[0].length };
    });
    tokenCache.set(key, result);
    return result;
}

function sameStem(a: string, b: string): boolean {
    if (a === b) {
        return true;
    }
    // The snowball stemmer leaves a letter on some forms only («батарея» → «батаре», «батарею» → «батар»).
    const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
    return shorter.length >= 5 && longer.length === shorter.length + 1 && longer.startsWith(shorter);
}

/** True when a number in the text is followed by a unit, so it is a value and not part of a name. */
function numberHasUnit(text: string, end: number, language: Language): boolean {
    const rules = languageRules(language);
    return new RegExp(`^\\s*(?:${rules.numericPercent}|${rules.numericTemperature})`, 'iu').test(text.slice(end));
}

/**
 * Returns where the name occurs in the text when inflected forms count, or undefined. With `standalone`, a name
 * followed by a number does not count («Лампа» in «лампу 2»), as for exact device names, unless a unit follows
 * the number («громкость телевизора 20 процентов»).
 */
export function findInflectedName(
    text: string,
    name: string,
    language: Language,
    standalone = false,
): { start: number; end: number } | undefined {
    const words = tokens(name, language);
    if (!words.length) {
        return undefined;
    }
    const source = tokens(text, language);
    for (let index = 0; index + words.length <= source.length; index++) {
        const candidate = source.slice(index, index + words.length);
        const next = source[index + words.length];
        if (
            candidate.every((token, offset) =>
                token.numeric || words[offset].numeric
                    ? token.stem === words[offset].stem
                    : sameStem(token.stem, words[offset].stem),
            ) &&
            !(standalone && next?.numeric && !words.at(-1)!.numeric && !numberHasUnit(text, next.end, language))
        ) {
            return { start: candidate[0].start, end: candidate.at(-1)!.end };
        }
    }
    return undefined;
}

/** True when the language compares inflected names and the text contains the name in any case. */
export function mentionsInflectedName(text: string, name: string, language: Language, standalone = false): boolean {
    return usesNameStemming(language) && findInflectedName(text, name, language, standalone) !== undefined;
}

/** True when the whole text is the name in another case («лампу» for «Лампа»). */
export function isInflectedName(text: string, name: string, language: Language): boolean {
    if (!usesNameStemming(language)) {
        return false;
    }
    const found = findInflectedName(text, name, language);
    const all = tokens(text, language);
    return found !== undefined && found.start === all[0].start && found.end === all.at(-1)!.end;
}
