import { expect } from 'chai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandController } from '../src/commands/CommandController';
import type { DeviceIO } from '../src/commands/types';
import { discoverDevices } from '../src/devices/DeviceDiscovery';
import { deviceLabel, deviceNames } from '../src/devices/DeviceNames';
import { DeviceRegistry } from '../src/devices/DeviceRegistry';
import type { ObjectSnapshot } from '../src/devices/types';
import type { NlpEngine } from '../src/nlp/NlpEngine';
import { AuditRepository } from '../src/storage/AuditRepository';

const switchState = { role: 'switch', type: 'boolean', read: true, write: true } as const;

// A house named in German and Russian: the translated common.name of the device, the rooms the same way
const home: ObjectSnapshot[] = [
    { id: 'test.0.floor_lamp', type: 'channel', common: { name: { de: 'Stehlampe', ru: 'Торшер', fr: 'Lampadaire' } } },
    { id: 'test.0.floor_lamp.POWER', type: 'state', common: switchState },
    { id: 'test.0.fan', type: 'channel', common: { name: 'Ventilator' } },
    { id: 'test.0.fan.POWER', type: 'state', common: switchState },
    // named for voice assistants on the state, as iot does: «Главный свет» is no translation of "Licht Oben"
    { id: 'test.0.main_light', type: 'channel', common: { name: 'Licht Oben' } },
    {
        id: 'test.0.main_light.SET',
        type: 'state',
        common: { ...switchState, smartName: { ru: 'Главный свет', smartType: 'LIGHT' } },
    },
    { id: 'test.0.heater', type: 'channel', common: { name: 'Heizung' } },
    { id: 'test.0.heater.SET', type: 'state', common: { ...switchState, smartName: 'ignore' } },
    {
        id: 'enum.rooms.living',
        type: 'enum',
        common: {
            name: { de: 'Wohnzimmer', ru: 'Гостиная' },
            members: ['test.0.floor_lamp', 'test.0.fan', 'test.0.main_light', 'test.0.heater'],
        },
    },
];

describe('device names in several languages', () => {
    let directory: string;
    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), 'smart-text2command-names-'));
    });
    afterEach(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    function fixture(intent: string): { controller: CommandController; writes: Array<{ id: string; value: unknown }> } {
        const registry = new DeviceRegistry();
        registry.reconcile(discoverDevices(home));
        const writes: Array<{ id: string; value: unknown }> = [];
        const io: DeviceIO = {
            getObject: id => Promise.resolve(home.find(item => item.id === id)),
            getState: () => Promise.resolve({ val: false }),
            setState: (id, value) => {
                writes.push({ id, value });
                return Promise.resolve();
            },
        };
        const model: NlpEngine = {
            load: () => Promise.resolve(),
            train: () => Promise.resolve(''),
            analyze: () => Promise.resolve({ intent, confidence: 0.95, entities: [], alternatives: [] }),
        };
        for (const id of ['test.0.floor_lamp', 'test.0.fan']) {
            registry.setEnabled(id, true);
            registry.approve(id, `${id}.POWER`, 'turnOn');
        }
        registry.setEnabled('test.0.main_light', true);
        registry.approve('test.0.main_light', 'test.0.main_light.SET', 'turnOn');
        const controller = new CommandController(
            registry,
            io,
            () => ({ engine: model, version: 'test' }),
            () => [],
            new AuditRepository(join(directory, 'audit.json')),
        );
        return { controller, writes };
    }

    it('keeps the translations of the supported languages', () => {
        const [lamp] = discoverDevices(home).filter(device => device.id === 'test.0.floor_lamp');
        expect(lamp.displayName).to.equal('Stehlampe');
        expect(lamp.names).to.deep.equal({ de: 'Stehlampe', ru: 'Торшер' });
        expect(deviceNames(lamp, 'ru')).to.deep.equal(['Stehlampe', 'Торшер']);
        expect(deviceLabel(lamp, 'ru')).to.equal('Торшер');
        expect(deviceLabel(lamp, 'en')).to.equal('Stehlampe', 'no English name: the display name');
        const [fan] = discoverDevices(home).filter(device => device.id === 'test.0.fan');
        expect(fan.names).to.equal(undefined, 'a plain name has no translations');
    });

    it('finds the device by its Russian name and names it in Russian', async () => {
        const { controller, writes } = fixture('device.turnOn');
        const result = await controller.process(
            { requestId: 'names-ru', language: 'ru', text: 'Включи торшер в гостиной', mode: 'execute' },
            'caller',
        );
        expect(result.status).to.equal('success');
        expect(result.actions?.[0]).to.include({ deviceId: 'test.0.floor_lamp', status: 'accepted' });
        expect(result.response).to.include('Торшер');
        expect(writes).to.deep.equal([{ id: 'test.0.floor_lamp.POWER', value: true }]);
    });

    it('finds the same device by its German name and names it in German', async () => {
        const { controller, writes } = fixture('device.turnOn');
        const result = await controller.process(
            { requestId: 'names-de', language: 'de', text: 'Schalte die Stehlampe im Wohnzimmer ein', mode: 'execute' },
            'caller',
        );
        expect(result.status).to.equal('success');
        expect(result.actions?.[0]).to.include({ deviceId: 'test.0.floor_lamp', status: 'accepted' });
        expect(result.response).to.include('Stehlampe');
        expect(writes).to.deep.equal([{ id: 'test.0.floor_lamp.POWER', value: true }]);
    });

    it('knows a device by its name for voice assistants', async () => {
        const devices = discoverDevices(home);
        const light = devices.find(device => device.id === 'test.0.main_light')!;
        expect(light.smartNames).to.deep.equal({ ru: 'Главный свет' });
        expect(deviceNames(light, 'ru')).to.deep.equal(['Licht Oben', 'Главный свет']);
        expect(deviceLabel(light, 'de')).to.equal('Licht Oben');
        const heater = devices.find(device => device.id === 'test.0.heater')!;
        expect(heater.smartNames).to.equal(undefined, "'ignore' is no name");

        const { controller, writes } = fixture('device.turnOn');
        const result = await controller.process(
            { requestId: 'names-smart', language: 'ru', text: 'Включи главный свет', mode: 'execute' },
            'caller',
        );
        expect(result.status).to.equal('success');
        expect(result.actions?.[0]).to.include({ deviceId: 'test.0.main_light', status: 'accepted' });
        expect(result.response).to.include('Главный свет');
        expect(writes).to.deep.equal([{ id: 'test.0.main_light.SET', value: true }]);
    });
});
