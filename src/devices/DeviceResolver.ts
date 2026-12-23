import type { Language } from '../types/api';
import type { ActionKind, Capability, DeviceRecord } from './types';
import type { RelativeProfiles } from '../commands/RelativeValue';
import type { CustomColor } from '../commands/NamedColors';
import { inferValueDomain, matchesValueDomain } from './ValueDomain';
import type { ValueDomain } from './ValueDomain';
import { capabilityName, capabilityNameMatches } from './CapabilityName';
import { languageRules } from '../i18n/LanguageConfig';
import { similarNameDistance } from './NameSimilarity';
import { mentionsInflectedName } from '../i18n/Inflection';
import { deviceLabel, deviceNames } from './DeviceNames';

export interface DeviceCatalogView {
    list(): DeviceRecord[];
    isAllowed(deviceId: string, capability: Capability, action: ActionKind): boolean;
    getRelativeProfiles?(): RelativeProfiles;
    getCustomColors?(): CustomColor[];
}

export interface Candidate {
    deviceId: string;
    score: number;
    reasons: string[];
}

export interface Resolution {
    selected?: Candidate;
    candidates: Candidate[];
    clarification: boolean;
}

export interface ResolutionDiagnostics {
    devices: Array<{
        deviceId: string;
        deviceName: string;
        nameMatched: boolean;
        fuzzyNameMatched?: boolean;
        roomMatched?: boolean;
    }>;
    functions: Array<{
        deviceId: string;
        deviceName: string;
        functionId: string;
        name: string;
        mentioned: boolean;
        roomMatched?: boolean;
    }>;
    dataPoints: Array<{
        deviceId: string;
        deviceName: string;
        stateId: string;
        name: string;
        role?: string;
        kind: string;
        readable: boolean;
        writable: boolean;
        actionAllowed: boolean;
        domainMatched: boolean;
        nameMatched: boolean;
        roomMatched?: boolean;
    }>;
}

function normalize(value: string): string {
    return value
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

export function roomNames(device: DeviceRecord, id: string, language: Language): string[] {
    const name = device.enumNames?.[id];
    const label = typeof name === 'string' ? name : (name?.[language] ?? Object.values(name ?? {})[0]);
    return [...new Set([id.split('.').at(-1) ?? '', label].filter(Boolean))];
}

function distance(a: string, b: string): number {
    const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
        let diagonal = previous[0];
        previous[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const old = previous[j];
            previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
            diagonal = old;
        }
    }
    return previous[b.length];
}

function matchScore(text: string, value: string): number {
    const separateDigits = (name: string): string => name.replace(/(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, ' ');
    text = separateDigits(text);
    const normalized = separateDigits(normalize(value));
    if (!normalized) {
        return 0;
    }
    const exact = (name: string): boolean => new RegExp(`(?:^| )${name}(?! \\p{N})(?: |$)`, 'u').test(text);
    if (exact(normalized) || (normalized.length >= 5 && exact(`${normalized}s`))) {
        return 100;
    }
    if (normalized.length < 5) {
        return 0;
    }
    const words = text.split(' ');
    const count = normalized.split(' ').length;
    let best = Infinity;
    for (let index = 0; index <= words.length - count; index++) {
        best = Math.min(best, distance(words.slice(index, index + count).join(' '), normalized));
    }
    return best <= 2 ? 75 - best * 10 : 0;
}

/** Scores a name against the text; an inflected form («лампу» for «Лампа») counts as exact where the language inflects names. */
function nameScore(text: string, name: string, language: Language): number {
    const score = matchScore(normalize(text), name);
    return score < 100 && mentionsInflectedName(text, name, language, true) ? 100 : score;
}

function mentionsName(text: string, name: string, language: Language): boolean {
    const value = normalize(name);
    return (
        value.length > 0 &&
        (` ${normalize(text)} `.includes(` ${value} `) || mentionsInflectedName(text, name, language))
    );
}

function hasApprovedAction(
    device: DeviceRecord,
    action: ActionKind,
    registry: DeviceCatalogView,
    domain: ReturnType<typeof inferValueDomain>,
    language: Language,
): boolean {
    return device.discoveredCapabilities.some(
        capability =>
            registry.isAllowed(device.id, capability, action) && matchesValueDomain(capability, domain, language),
    );
}

export class DeviceResolver {
    public constructor(private readonly registry: DeviceCatalogView) {}

    public diagnose(
        text: string,
        language: Language,
        action: ActionKind,
        forcedRoomId?: string,
        domain?: ValueDomain,
    ): ResolutionDiagnostics {
        const rooms = new Set(forcedRoomId ? [forcedRoomId] : this.roomMatches(text, language).map(room => room.id));
        const deviceScore = (device: DeviceRecord): number =>
            Math.max(0, ...deviceNames(device, language).map(name => nameScore(text, name, language)));
        const nameMatched = (device: DeviceRecord): boolean => deviceScore(device) >= 100;
        const inRoom = (device: DeviceRecord): boolean => device.roomIds.some(id => rooms.has(id));
        const devices = this.registry
            .list()
            .filter(device => device.status !== 'missing')
            .filter(device => !rooms.size || inRoom(device) || deviceScore(device) > 0)
            .sort((a, b) => {
                const relevance = (device: DeviceRecord): number =>
                    Number(inRoom(device)) * 2 + Number(nameMatched(device));
                return relevance(b) - relevance(a) || a.id.localeCompare(b.id);
            })
            .slice(0, 40);
        const matchedDevices: ResolutionDiagnostics['devices'] = [];
        const functions: ResolutionDiagnostics['functions'] = [];
        const dataPoints: ResolutionDiagnostics['dataPoints'] = [];
        for (const device of devices) {
            const roomMatched = rooms.size ? device.roomIds.some(id => rooms.has(id)) : undefined;
            matchedDevices.push({
                deviceId: device.id,
                deviceName: deviceLabel(device, language),
                nameMatched: nameMatched(device),
                ...(deviceScore(device) > 0 && !nameMatched(device) ? { fuzzyNameMatched: true } : {}),
                roomMatched,
            });
            for (const functionId of device.functionIds) {
                const configured = device.enumNames?.[functionId];
                const name =
                    typeof configured === 'string'
                        ? configured
                        : (configured?.[language] ??
                          Object.values(configured ?? {})[0] ??
                          functionId.split('.').at(-1) ??
                          functionId);
                functions.push({
                    deviceId: device.id,
                    deviceName: deviceLabel(device, language),
                    functionId,
                    name,
                    mentioned: nameScore(text, name, language) > 0,
                    roomMatched,
                });
            }
            for (const capability of device.discoveredCapabilities) {
                dataPoints.push({
                    deviceId: device.id,
                    deviceName: deviceLabel(device, language),
                    stateId: capability.stateId,
                    name: capabilityName(capability, language),
                    role: capability.role ?? (capability.kind === 'onOff' ? 'switch' : undefined),
                    kind: capability.kind,
                    readable: capability.readable,
                    writable: capability.writable,
                    actionAllowed: this.registry.isAllowed(device.id, capability, action),
                    domainMatched: matchesValueDomain(capability, domain, language),
                    nameMatched: capabilityNameMatches(capability, text, language),
                    roomMatched,
                });
            }
        }
        return { devices: matchedDevices, functions: functions.slice(0, 100), dataPoints: dataPoints.slice(0, 120) };
    }

    public roomMatches(text: string, language: Language): Array<{ id: string; label: string }> {
        const rooms = new Map<string, string>();
        for (const device of this.registry.list().filter(item => item.status !== 'missing')) {
            for (const id of device.roomIds) {
                const names = roomNames(device, id, language);
                if (names.some(name => mentionsName(text, name, language))) {
                    rooms.set(id, names.at(-1) ?? id);
                }
            }
        }
        return [...rooms].map(([id, label]) => ({ id, label }));
    }

    public similarRooms(text: string, language: Language): Array<{ id: string; label: string }> {
        if (this.roomMatches(text, language).length) {
            return [];
        }
        const reference = new RegExp(languageRules(language).roomReference, 'iu').exec(text);
        const phrase = reference
            ? [
                  reference[0].split(/\s+/).at(-1),
                  ...text
                      .slice(reference.index + reference[0].length)
                      .trim()
                      .split(/\s+/)
                      .slice(0, 3),
              ].join(' ')
            : undefined;
        if (!phrase) {
            return [];
        }
        const rooms = new Map<string, { id: string; label: string; distance: number }>();
        for (const device of this.registry.list().filter(item => item.status !== 'missing')) {
            for (const id of device.roomIds) {
                const names = roomNames(device, id, language);
                const distance = Math.min(...names.map(name => similarNameDistance(phrase, name) ?? Infinity));
                if (Number.isFinite(distance) && distance < (rooms.get(id)?.distance ?? Infinity)) {
                    rooms.set(id, { id, label: names.at(-1) ?? id, distance });
                }
            }
        }
        const ranked = [...rooms.values()].sort((a, b) => a.distance - b.distance || a.label.localeCompare(b.label));
        return ranked.filter(item => item.distance <= ranked[0].distance + 1).slice(0, 3);
    }

    public resolve(
        text: string,
        language: Language,
        action: ActionKind,
        forcedRoomId?: string,
        requestedDomain?: ValueDomain,
    ): Resolution {
        const domain =
            requestedDomain ??
            (action === 'getValue' || action === 'setValue' ? inferValueDomain(text, language) : undefined);
        const requestedRooms = new Set(
            forcedRoomId ? [forcedRoomId] : this.roomMatches(text, language).map(room => room.id),
        );
        const explicitPhrase = new RegExp(languageRules(language).deviceBeforeRoom, 'iu').exec(text)?.groups?.device;
        const namedDevices = explicitPhrase
            ? this.registry
                  .list()
                  .filter(device =>
                      deviceNames(device, language).some(name => nameScore(explicitPhrase, name, language) > 0),
                  )
            : [];
        const namedDeviceIds = new Set(namedDevices.map(device => device.id));
        const candidates: Candidate[] = [];
        for (const device of this.registry.list()) {
            if (requestedRooms.size && !device.roomIds.some(id => requestedRooms.has(id))) {
                continue;
            }
            if (!hasApprovedAction(device, action, this.registry, domain, language)) {
                continue;
            }
            if (explicitPhrase) {
                if (namedDeviceIds.size && !namedDeviceIds.has(device.id)) {
                    continue;
                }
                if (!namedDeviceIds.size) {
                    const functionNamed = device.functionIds.some(id =>
                        [id.split('.').at(-1) ?? '', device.enumNames?.[id]]
                            .flatMap(name => (typeof name === 'string' ? [name] : Object.values(name ?? {})))
                            .some(name => nameScore(explicitPhrase, name, language) === 100),
                    );
                    if (!functionNamed) {
                        continue;
                    }
                }
            }
            const functionMatched = device.discoveredCapabilities.some(
                capability =>
                    this.registry.isAllowed(device.id, capability, action) &&
                    matchesValueDomain(capability, domain, language) &&
                    capabilityNameMatches(capability, text, language),
            );
            const names = deviceNames(device, language);
            let score = 0;
            const reasons: string[] = [];
            const roomMatched = forcedRoomId
                ? device.roomIds.includes(forcedRoomId)
                : device.roomIds.some(id =>
                      roomNames(device, id, language).some(name => mentionsName(text, name, language)),
                  );
            for (const name of names) {
                const value = nameScore(text, name, language);
                if (value > score) {
                    score = value + (device.aliases[language]?.includes(name) ? 5 : 0);
                    reasons.length = 0;
                    reasons.push(value === 100 ? 'exact name or alias' : 'fuzzy name');
                }
            }
            if (!score) {
                if (functionMatched) {
                    score = 85;
                    reasons.push('function name');
                } else if (!roomMatched) {
                    continue;
                } else {
                    score = 65;
                    reasons.push('room');
                }
            } else if (roomMatched) {
                score += 15;
                reasons.push('room');
            }
            if (functionMatched && !reasons.includes('function name')) {
                score += 20;
                reasons.push('function name');
            }
            candidates.push({ deviceId: device.id, score, reasons });
        }
        candidates.sort((a, b) => b.score - a.score || a.deviceId.localeCompare(b.deviceId));
        const selected =
            candidates[0]?.score >= 65 &&
            (!candidates[1] || candidates[0].score - candidates[1].score > 10) &&
            !candidates[0].reasons.includes('fuzzy name')
                ? candidates[0]
                : undefined;
        return { selected, candidates, clarification: !selected };
    }
}
