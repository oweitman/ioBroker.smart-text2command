import type { ActionKind, Capability, DeviceRecord } from './types';

/** How far a device can be used by voice: not active, active without any approved action, or usable. */
export type ControlState = 'off' | 'pending' | 'ready';

/** What an approved device does by voice, summed up for the device list. */
export type ControlAbility = 'switch' | 'set' | 'press' | 'read';

const ACTIONS: readonly ActionKind[] = ['turnOn', 'turnOff', 'setValue', 'press', 'getState', 'getValue'];

/** Whether an action of a state is approved and the state still is what it was when it was approved. */
export function isApproved(device: DeviceRecord, capability: Capability, action: ActionKind): boolean {
    return (
        !capability.needsReview &&
        device.approvedCapabilities[`${action}:${capability.stateId}`] === capability.fingerprint
    );
}

/** The actions of a device that may run now. */
export function approvedActions(device: DeviceRecord): ActionKind[] {
    return [
        ...new Set(
            device.discoveredCapabilities.flatMap(capability =>
                ACTIONS.filter(action => isApproved(device, capability, action)),
            ),
        ),
    ];
}

export function controlState(device: DeviceRecord): ControlState {
    if (!device.enabled) {
        return 'off';
    }
    return approvedActions(device).length ? 'ready' : 'pending';
}

/** What a device may do: switching, setting values, pressing; reading only when it may do none of them. */
export function controlAbilities(device: DeviceRecord): ControlAbility[] {
    const actions = new Set(approvedActions(device));
    const abilities: ControlAbility[] = [];
    if (actions.has('turnOn') || actions.has('turnOff')) {
        abilities.push('switch');
    }
    if (actions.has('setValue')) {
        abilities.push('set');
    }
    if (actions.has('press')) {
        abilities.push('press');
    }
    if (!abilities.length && (actions.has('getState') || actions.has('getValue'))) {
        abilities.push('read');
    }
    return abilities;
}

/**
 * The usual actions of a device that are not approved yet: switching its switches on and off, reading whether they
 * are on and reading its values. Setting values (dimming, colors, set points) and pressing buttons are left to an
 * approval of their own.
 */
export function defaultApprovals(device: DeviceRecord): Array<{ stateId: string; action: ActionKind }> {
    return device.discoveredCapabilities.flatMap(capability => {
        const actions: ActionKind[] =
            capability.kind === 'onOff'
                ? [
                      ...(capability.writable ? (['turnOn', 'turnOff'] as const) : []),
                      ...(capability.readable ? (['getState'] as const) : []),
                  ]
                : capability.kind === 'genericValue' && capability.readable
                  ? ['getValue']
                  : [];
        return actions
            .filter(action => !isApproved(device, capability, action))
            .map(action => ({ stateId: capability.stateId, action }));
    });
}
