import { controlState, defaultApprovals } from './DeviceControl';
import type { ActionKind, DeviceRecord } from './types';

/** Group by rooms or functions; `__none__` holds the devices without one. */
export type GroupBy = 'rooms' | 'functions';

export const NO_GROUP = '__none__';

export interface DeviceGroup {
    id: string;
    name: string | Record<string, string>;
    total: number;
    /** active devices: `ready` can be used by voice, the others have no approved action */
    enabled: number;
    ready: number;
}

function groupIds(device: DeviceRecord, by: GroupBy): string[] {
    return by === 'rooms' ? device.roomIds : device.functionIds;
}

/** Whether a device belongs to the room or function `id` (`__none__`: to none). */
export function inGroup(device: DeviceRecord, by: GroupBy, id: string): boolean {
    const ids = groupIds(device, by);
    return id === NO_GROUP ? ids.length === 0 : ids.includes(id);
}

export interface GroupApproval {
    deviceId: string;
    stateId: string;
    action: ActionKind;
}

/** The usual actions of the devices of a group that are not approved yet (see `defaultApprovals`). */
export function pendingGroupApprovals(devices: DeviceRecord[], by: GroupBy, id: string): GroupApproval[] {
    return devices
        .filter(device => device.status !== 'missing' && inGroup(device, by, id))
        .flatMap(device => defaultApprovals(device).map(item => ({ deviceId: device.id, ...item })));
}

/** The devices per room or function, with how many are active and usable; a device in two rooms counts in both. */
export function deviceGroups(devices: DeviceRecord[], by: GroupBy): DeviceGroup[] {
    const groups = new Map<string, DeviceGroup>();
    for (const device of devices) {
        const ids = groupIds(device, by);
        for (const id of ids.length ? ids : [NO_GROUP]) {
            const group = groups.get(id) ?? {
                id,
                name: device.enumNames?.[id] ?? id,
                total: 0,
                enabled: 0,
                ready: 0,
            };
            group.total++;
            const state = controlState(device);
            if (state !== 'off') {
                group.enabled++;
            }
            if (state === 'ready') {
                group.ready++;
            }
            groups.set(id, group);
        }
    }
    return [...groups.values()];
}
