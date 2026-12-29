import type { Language } from '../types/api';
import { languageRules } from '../i18n/LanguageConfig';
import { findSpokenNumbers } from './SpokenNumbers';
import type { SpokenNumberRules } from './SpokenNumbers';
import { findInflectedName } from '../i18n/Inflection';

export interface ParsedEntity {
    type: 'number' | 'percent' | 'temperature' | 'room' | 'devicePhrase' | 'negation';
    value: string | number;
    start: number;
    end: number;
}

export interface ParsedText {
    entities: ParsedEntity[];
    negated: boolean;
    unsupported: Array<'group' | 'exception' | 'time' | 'multipleActions' | 'unit'>;
}

export function withoutDeviceNameNumbers(parsed: ParsedText, text: string, names: string[]): ParsedText {
    const spans = names.flatMap(name => {
        const parts = name.trim().match(/\p{L}+|\p{N}+/gu);
        if (!parts?.length) {
            return [];
        }
        const pattern = parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s_-]*');
        const matches = text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu'));
        return [...matches].map(match => ({ start: match.index, end: match.index + match[0].length }));
    });
    return {
        ...parsed,
        entities: parsed.entities.filter(
            entity =>
                !(entity.type === 'number' && spans.some(span => entity.start < span.end && entity.end > span.start)),
        ),
    };
}

/** A fraction written after digits, e.g. ru «22 с половиной» = 22.5. */
function fractionAfter(text: string, rules: SpokenNumberRules): { value: number; length: number } | undefined {
    for (const suffix of rules.fractionSuffixes ?? []) {
        const words = suffix.words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
        const match = new RegExp(`^\\s+${words}(?![\\p{L}\\p{N}])`, 'iu').exec(text);
        if (match) {
            return { value: suffix.value, length: match[0].length };
        }
    }
    return undefined;
}

export function parseEntities(text: string, language: Language, rooms: string[] = []): ParsedText {
    const rules = languageRules(language);
    const entities: ParsedEntity[] = [];
    const unsupported: ParsedText['unsupported'] = [];
    const addUnsupported = (kind: ParsedText['unsupported'][number], pattern: RegExp): void => {
        if (pattern.test(text)) {
            unsupported.push(kind);
        }
    };
    for (const kind of ['group', 'exception', 'time', 'multipleActions', 'unit'] as const) {
        addUnsupported(kind, new RegExp(rules.unsupported[kind], 'iu'));
    }
    const actionVerbs = new RegExp(rules.actionVerbs, 'giu');
    if ([...text.matchAll(actionVerbs)].length > 1 && !unsupported.includes('multipleActions')) {
        unsupported.push('multipleActions');
    }
    const negation = new RegExp(rules.negation, 'giu');
    for (const match of text.matchAll(negation)) {
        entities.push({ type: 'negation', value: match[0], start: match.index, end: match.index + match[0].length });
    }
    const numeric = new RegExp(rules.numeric, 'giu');
    for (const match of text.matchAll(numeric)) {
        let raw = match[0];
        const digits = /[-+]?\d+(?:[.,]\d+)?/.exec(raw)!;
        let number = Number(digits[0].replace(',', '.'));
        if (!Number.isFinite(number)) {
            continue;
        }
        const afterDigits = match.index + digits.index + digits[0].length;
        const fraction = Number.isInteger(number)
            ? fractionAfter(text.slice(afterDigits), rules.spokenNumbers)
            : undefined;
        if (fraction) {
            number += fraction.value;
            const unit = new RegExp(`^\\s*(?:${rules.numericPercent}|${rules.numericTemperature})`, 'iu').exec(
                text.slice(afterDigits + fraction.length),
            );
            raw = text.slice(match.index, afterDigits + fraction.length + (unit?.[0].length ?? 0));
        }
        const type = new RegExp(rules.numericPercent, 'iu').test(raw)
            ? 'percent'
            : new RegExp(rules.numericTemperature, 'iu').test(raw)
              ? 'temperature'
              : 'number';
        entities.push({ type, value: number, start: match.index, end: match.index + raw.length });
    }
    const spokenNumbers = findSpokenNumbers(text, rules.spokenNumbers);
    if (unsupported.includes('multipleActions')) {
        const conjunctions = [...text.matchAll(new RegExp(rules.unsupported.multipleActions, 'giu'))];
        if (
            conjunctions.length > 0 &&
            conjunctions.every(match =>
                spokenNumbers.some(
                    number => match.index >= number.start && match.index + match[0].length <= number.end,
                ),
            ) &&
            [...text.matchAll(actionVerbs)].length <= 1
        ) {
            unsupported.splice(unsupported.indexOf('multipleActions'), 1);
        }
    }
    for (const spoken of spokenNumbers) {
        const suffix = text.slice(spoken.end);
        const percent = new RegExp(`^\\s*(?:${rules.numericPercent})(?=$|[^\\p{L}])`, 'iu').exec(suffix);
        const temperature = percent
            ? null
            : new RegExp(`^\\s*(?:${rules.numericTemperature})(?=$|[^\\p{L}])`, 'iu').exec(suffix);
        entities.push({
            type: percent ? 'percent' : temperature ? 'temperature' : 'number',
            value: spoken.value,
            start: spoken.start,
            end: spoken.end + (percent?.[0].length ?? temperature?.[0].length ?? 0),
        });
    }
    for (const room of rooms) {
        const words = room.split(/[\s_-]+/).filter(Boolean);
        if (!words.length) {
            continue;
        }
        const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s_-]+');
        const exact = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'iu').exec(text);
        const match = exact
            ? { start: exact.index, end: exact.index + exact[0].length }
            : rules.nameStemming
              ? findInflectedName(text, room, language)
              : undefined;
        if (
            match &&
            !entities.some(entity => entity.type === 'room' && entity.start === match.start && entity.end === match.end)
        ) {
            entities.push({ type: 'room', value: room, start: match.start, end: match.end });
        }
    }
    const quoted = new RegExp(rules.quoted, 'gu');
    for (const match of text.matchAll(quoted)) {
        entities.push({
            type: 'devicePhrase',
            value: match[1],
            start: match.index + 1,
            end: match.index + 1 + match[1].length,
        });
    }
    return {
        entities: entities.sort((a, b) => a.start - b.start),
        negated: entities.some(item => item.type === 'negation'),
        unsupported,
    };
}
