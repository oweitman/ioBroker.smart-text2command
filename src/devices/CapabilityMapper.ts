import { createHash } from 'node:crypto';
import type { Capability, CapabilityKind, ObjectSnapshot } from './types';

export function capabilityFingerprint(capability: Omit<Capability, 'fingerprint' | 'needsReview'>): string {
    const relevant = {
        kind: capability.kind,
        role: capability.role,
        stateId: capability.stateId,
        readStateId: capability.readStateId,
        readable: capability.readable,
        writable: capability.writable,
        valueKind: capability.valueKind,
        min: capability.min,
        max: capability.max,
        step: capability.step,
        unit: capability.unit,
        enumValues: capability.enumValues,
        mapping: capability.mapping,
        aliasOf: capability.aliasOf,
    };
    return createHash('sha256').update(JSON.stringify(relevant)).digest('hex');
}

function finish(capability: Omit<Capability, 'fingerprint' | 'needsReview'>): Capability {
    return { ...capability, fingerprint: capabilityFingerprint(capability), needsReview: false };
}

function enumValues(states: ObjectSnapshot['common']['states']): Array<string | number> | undefined {
    if (!states) {
        return undefined;
    }
    const keys = typeof states === 'string' ? states.split(';').map(part => part.split(':')[0]) : Object.keys(states);
    return keys.map(key => (Number.isNaN(Number(key)) ? key : Number(key)));
}
/** The states an alias reads from and writes to (`common.alias.id`, a string or `{read, write}`). */
export function aliasTargets(object: ObjectSnapshot): { read?: string; write?: string } | undefined {
    const id = object.common.alias?.id;
    if (typeof id === 'string') {
        return id ? { read: id, write: id } : undefined;
    }
    const targets = { ...(id?.read ? { read: id.read } : {}), ...(id?.write ? { write: id.write } : {}) };
    return Object.keys(targets).length ? targets : undefined;
}

/** Locks and gates open a door: they are no plain on/off and stay out (`switch.lock`, `switch.lock.door`, …). */
function isOnOffRole(role: string): boolean {
    return (role === 'switch' || role.startsWith('switch.')) && !/^switch\.(lock|gate)(\.|$)/.test(role);
}

/**
 * The capability of a state. An alias (`alias.0.…`) counts only when every state it points to exists, so `resolve`
 * must give the objects of its targets; its own `common` says what can be written (js-controller converts the value
 * for the target), and its targets go into the fingerprint: pointing the alias elsewhere asks for a new approval.
 */
export function mapCapability(
    object: ObjectSnapshot,
    resolve?: (id: string) => ObjectSnapshot | undefined,
): Capability | undefined {
    if (object.type !== 'state') {
        return undefined;
    }
    const common = object.common;
    const role = common.role ?? '';
    const valueKind = common.type;
    if (valueKind !== 'boolean' && valueKind !== 'number' && valueKind !== 'string') {
        return undefined;
    }
    let aliasOf: Capability['aliasOf'];
    if (common.alias) {
        aliasOf = aliasTargets(object);
        if (!aliasOf || !resolve || [aliasOf.read, aliasOf.write].some(id => id && resolve(id)?.type !== 'state')) {
            return undefined;
        }
    }

    let kind: CapabilityKind | undefined;
    if ((role === 'button' || role.startsWith('button.')) && valueKind === 'boolean' && common.write === true) {
        kind = 'button';
    } else if (isOnOffRole(role) && valueKind === 'boolean' && common.write === true) {
        kind = 'onOff';
    } else if (
        (role === 'value' || role.startsWith('value.') || role === 'level' || role.startsWith('level.')) &&
        (valueKind === 'number' || valueKind === 'string' || common.read === true) &&
        (common.read === true || common.write === true)
    ) {
        kind = 'genericValue';
    } else if (
        (role === 'sensor' || role.startsWith('sensor.') || role === 'indicator' || role.startsWith('indicator.')) &&
        valueKind === 'boolean' &&
        common.read === true &&
        common.write !== true
    ) {
        kind = 'genericValue';
    }
    // Directional blind commands need separate semantics; numeric positions use generic values.
    if (!kind) {
        return undefined;
    }
    const candidate: Omit<Capability, 'fingerprint' | 'needsReview'> = {
        kind,
        ...(kind === 'genericValue' || kind === 'button' ? { role } : {}),
        ...(common.name ? { name: common.name } : {}),
        stateId: object.id,
        readable: common.read === true,
        writable: common.write === true,
        valueKind,
        min: common.min,
        max: common.max,
        step: common.step,
        unit: common.unit,
        enumValues: enumValues(common.states),
        mapping: kind === 'onOff' ? { on: true, off: false } : undefined,
        ...(aliasOf ? { aliasOf } : {}),
    };
    return finish(candidate);
}
