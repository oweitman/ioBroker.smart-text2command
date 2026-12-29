import { mapCapability } from './CapabilityMapper';
import { DeviceTypeDetector } from './DeviceType';
import { isVisibleDevice } from './DeviceVisibility';
import type { DeviceRecord, ObjectSnapshot } from './types';
import { supportedLanguages } from '../i18n/LanguageConfig';

function nameOf(object: ObjectSnapshot): string {
    const name = object.common.name;
    if (typeof name === 'string') {
        return name;
    }
    return Object.values(name ?? {})[0] ?? object.id;
}

/** The translations of a translated `common.name` into the supported languages ({de: "Stehlampe", ru: "Торшер"}). */
function namesOf(object: ObjectSnapshot): Pick<DeviceRecord, 'names'> {
    const name = object.common.name;
    if (!name || typeof name !== 'object') {
        return {};
    }
    const names = Object.fromEntries(
        supportedLanguages
            .map(({ code }) => [code, (name as Record<string, unknown>)[code]] as const)
            .filter((entry): entry is readonly [string, string] => typeof entry[1] === 'string' && !!entry[1].trim()),
    );
    return Object.keys(names).length ? { names } : {};
}

/**
 * The names for voice assistants of an object (`common.smartName`, as set in iot or the device list of the admin):
 * per supported language; a plain name counts for every language. `false` and `'ignore'` leave the object out of
 * voice assistants and give no name.
 */
function smartNamesOf(object: ObjectSnapshot): Partial<Record<string, string>> {
    const smartName = object.common.smartName;
    if (typeof smartName === 'string') {
        const name = smartName.trim();
        return name && name !== 'ignore' ? Object.fromEntries(supportedLanguages.map(({ code }) => [code, name])) : {};
    }
    if (!smartName || typeof smartName !== 'object') {
        return {};
    }
    return Object.fromEntries(
        supportedLanguages
            .map(({ code }) => [code, smartName[code]] as const)
            .filter((entry): entry is readonly [string, string] => typeof entry[1] === 'string' && !!entry[1].trim())
            .map(([code, name]) => [code, name.trim()]),
    );
}

/** Add the voice names of an object to a device: the first name found per language stays. */
function addSmartNames(device: DeviceRecord, object: ObjectSnapshot): void {
    const found = smartNamesOf(object);
    if (!Object.keys(found).length) {
        return;
    }
    device.smartNames = { ...found, ...device.smartNames };
}

function parentFor(stateId: string, objects: Map<string, ObjectSnapshot>): string {
    let id = stateId.substring(0, stateId.lastIndexOf('.'));
    let channel: string | undefined;
    while (id) {
        const parent = objects.get(id);
        if (parent?.type === 'device') {
            return id;
        }
        if (parent?.type === 'channel' && !channel) {
            channel = id;
        }
        const dot = id.lastIndexOf('.');
        if (dot < 0) {
            break;
        }
        id = id.substring(0, dot);
    }
    return channel ?? stateId;
}

function matchesMember(member: string, objectId: string): boolean {
    return member === objectId || objectId.startsWith(`${member}.`);
}

function ancestors(id: string): string[] {
    const result = [id];
    let dot = id.lastIndexOf('.');
    while (dot >= 0) {
        id = id.substring(0, dot);
        result.push(id);
        dot = id.lastIndexOf('.');
    }
    return result;
}
export function discoverDevices(objects: ObjectSnapshot[], now = new Date().toISOString()): DeviceRecord[] {
    const byId = new Map(objects.map(object => [object.id, object]));
    const enums = objects.filter(object => object.type === 'enum');
    const devices = new Map<string, DeviceRecord>();
    for (const object of objects) {
        if (object.type !== 'state' || object.id.startsWith('system.')) {
            continue;
        }
        const capability = mapCapability(object, id => byId.get(id));
        if (!capability && !object.common.role) {
            continue;
        }
        const parentId = parentFor(object.id, byId);
        const parent = byId.get(parentId) ?? object;
        const inherited = ancestors(object.id);
        const roomIds = enums
            .filter(
                item =>
                    item.id.startsWith('enum.rooms.') &&
                    item.common.members?.some(member => inherited.some(id => matchesMember(member, id))),
            )
            .map(item => item.id);
        const functionIds = enums
            .filter(
                item =>
                    item.id.startsWith('enum.functions.') &&
                    item.common.members?.some(member => inherited.some(id => matchesMember(member, id))),
            )
            .map(item => item.id);
        let device = devices.get(parentId);
        if (!device) {
            device = {
                id: parentId,
                sourceObjectId: parentId,
                displayName: nameOf(parent),
                ...namesOf(parent),
                roomIds,
                functionIds,
                aliases: {},
                discoveredCapabilities: [],
                approvedCapabilities: {},
                enabled: false,
                lastSeenAt: now,
                status: capability ? 'available' : 'needsReview',
            };
            devices.set(parentId, device);
            if (parent !== object) {
                addSmartNames(device, parent);
            }
        }
        addSmartNames(device, object);
        device.roomIds = [...new Set([...device.roomIds, ...roomIds])];
        device.functionIds = [...new Set([...device.functionIds, ...functionIds])];
        if (capability) {
            device.discoveredCapabilities.push(capability);
        } else {
            device.status = 'needsReview';
        }
    }
    for (const object of objects) {
        if ((object.type !== 'device' && object.type !== 'channel') || object.id.startsWith('system.')) {
            continue;
        }
        if (
            object.type === 'channel' &&
            ancestors(object.id)
                .slice(1)
                .some(id => byId.get(id)?.type === 'device')
        ) {
            continue;
        }
        if (devices.has(object.id)) {
            continue;
        }
        const inherited = ancestors(object.id);
        const smartNames = smartNamesOf(object);
        devices.set(object.id, {
            ...(Object.keys(smartNames).length ? { smartNames } : {}),
            id: object.id,
            sourceObjectId: object.id,
            displayName: nameOf(object),
            ...namesOf(object),
            roomIds: enums
                .filter(
                    item =>
                        item.id.startsWith('enum.rooms.') &&
                        item.common.members?.some(member => inherited.some(id => matchesMember(member, id))),
                )
                .map(item => item.id),
            functionIds: enums
                .filter(
                    item =>
                        item.id.startsWith('enum.functions.') &&
                        item.common.members?.some(member => inherited.some(id => matchesMember(member, id))),
                )
                .map(item => item.id),
            aliases: {},
            discoveredCapabilities: [],
            approvedCapabilities: {},
            enabled: false,
            lastSeenAt: now,
            status: 'needsReview',
        });
    }
    let types: DeviceTypeDetector | undefined;
    for (const device of devices.values()) {
        if (device.discoveredCapabilities.length > 0) {
            device.status = 'available';
        }
        if (isVisibleDevice(device)) {
            types ??= new DeviceTypeDetector(byId);
            const deviceType = types.typeOf(device.id);
            if (deviceType) {
                device.deviceType = deviceType;
            }
        }
        device.enumNames = Object.fromEntries(
            [...new Set([...device.roomIds, ...device.functionIds])].map(id => [id, byId.get(id)?.common.name ?? id]),
        );
    }
    return [...devices.values()];
}
