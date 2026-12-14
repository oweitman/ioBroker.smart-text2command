import type { Language } from '../types/api';
import type { RelativeProfiles } from '../commands/RelativeValue';

export type CapabilityKind = 'onOff' | 'genericValue' | 'button';
export type ActionKind = 'turnOn' | 'turnOff' | 'setValue' | 'press' | 'getState' | 'getValue';
export type ValueKind = 'boolean' | 'number' | 'string';
export type BooleanWordOverrides = Record<string, Partial<Record<Language, Partial<Record<'true' | 'false', string>>>>>;

export interface Capability {
    kind: CapabilityKind;
    role?: string;
    name?: string | Record<string, string>;
    stateId: string;
    readStateId?: string;
    /** The states an alias reads from and writes to: an approval holds only as long as they stay the same. */
    aliasOf?: { read?: string; write?: string };
    readable: boolean;
    writable: boolean;
    valueKind: ValueKind;
    min?: number;
    max?: number;
    step?: number;
    unit?: string;
    enumValues?: Array<string | number>;
    mapping?: {
        on?: boolean | number | string;
        off?: boolean | number | string;
        scale?: number;
        offset?: number;
    };
    fingerprint: string;
    needsReview: boolean;
}

export interface DeviceRecord {
    id: string;
    sourceObjectId: string;
    displayName: string;
    /** The translations of the device's `common.name` into the supported languages, when it has any. */
    names?: Partial<Record<Language, string>>;
    /** the names for voice assistants per language (`common.smartName` of the device or one of its states) */
    smartNames?: Partial<Record<Language, string>>;
    /** The type of ioBroker's type detector (`light`, `dimmer`, `window` …), when it knows the device. */
    deviceType?: string;
    roomIds: string[];
    functionIds: string[];
    enumNames?: Record<string, string | Record<string, string>>;
    aliases: Partial<Record<Language, string[]>>;
    booleanWords?: BooleanWordOverrides;
    relativeProfiles?: Record<string, RelativeProfiles>;
    discoveredCapabilities: Capability[];
    approvedCapabilities: Record<string, string>; // action:state ID -> approved fingerprint
    enabled: boolean;
    lastSeenAt: string;
    status: 'available' | 'missing' | 'needsReview';
}

export interface ObjectSnapshot {
    id: string;
    type: 'device' | 'channel' | 'state' | 'enum';
    common: {
        name?: string | Record<string, string>;
        /** the name for voice assistants (iot, Alexa, Google): plain, per language, or false/'ignore' = left out */
        smartName?: string | false | Record<string, unknown>;
        role?: string;
        type?: string;
        read?: boolean;
        write?: boolean;
        min?: number;
        max?: number;
        step?: number;
        unit?: string;
        states?: Record<string, string> | string;
        members?: string[];
        alias?: {
            id?:
                | string
                | {
                      read?: string;
                      write?: string;
                  };
        };
    };
}

export interface DeviceStore {
    schemaVersion: 1;
    devices: DeviceRecord[];
    relativeProfiles?: RelativeProfiles;
    customColors?: Array<{ language: Language; name: string; hex: string }>;
}
