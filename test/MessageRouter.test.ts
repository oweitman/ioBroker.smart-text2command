import { expect } from 'chai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageRouter } from '../src/api/MessageRouter';
import { CommandController } from '../src/commands/CommandController';
import { DeviceCatalog } from '../src/devices/DeviceCatalog';
import { discoverDevices } from '../src/devices/DeviceDiscovery';
import { isVisibleDevice } from '../src/devices/DeviceVisibility';
import { IntentRepository } from '../src/nlp/IntentRepository';
import { ModelRepository } from '../src/nlp/ModelRepository';
import type { IntentDefinition } from '../src/nlp/types';
import { AuditRepository } from '../src/storage/AuditRepository';
import { DeviceRepository } from '../src/storage/DeviceRepository';
import { TestLabHistoryRepository } from '../src/storage/TestLabHistoryRepository';
import { testAdapterTimers } from './AdapterTimers';

describe('message API', () => {
    let directory: string;
    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), 'smart-text2command-api-'));
    });
    afterEach(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    it('blocks management from non-admin callers and applies explicit approval', async () => {
        const catalog = await DeviceCatalog.load(new DeviceRepository(join(directory, 'devices.json')));
        await catalog.reconcile(
            discoverDevices([
                { id: 'plug.0.lamp', type: 'device', common: { name: 'Lampe' } },
                {
                    id: 'plug.0.lamp.POWER',
                    type: 'state',
                    common: { role: 'switch', type: 'boolean', read: true, write: true },
                },
                { id: 'enum.rooms.living', type: 'enum', common: { name: 'Wohnzimmer', members: ['plug.0.lamp'] } },
                {
                    id: 'enum.functions.light',
                    type: 'enum',
                    common: { name: { de: 'Licht', en: 'Light' }, members: ['plug.0.lamp'] },
                },
            ]),
        );
        const controller = new CommandController(
            catalog,
            {
                getObject: () => Promise.resolve(undefined),
                getState: () => Promise.resolve(undefined),
                setState: () => Promise.reject(new Error('Unexpected write')),
            },
            () => undefined,
            () => [],
            new AuditRepository(join(directory, 'audit.json')),
        );
        let userIntents: IntentDefinition[] = [];
        let rescanCount = 0;
        let recordExternalHistory = false;
        const router = new MessageRouter({
            controller,
            catalog,
            intentRepository: new IntentRepository(join(directory, 'intents.json')),
            modelRepository: new ModelRepository(join(directory, 'models')),
            testLabHistory: new TestLabHistoryRepository(join(directory, 'test-lab-history.json')),
            recordExternalHistory: () => recordExternalHistory,
            timers: testAdapterTimers,
            getUserIntents: () => userIntents,
            setUserIntents: intents => {
                userIntents = intents;
            },
            setModel: () => undefined,
            modelReady: () => true,
            rescanDevices: () => {
                rescanCount++;
                return Promise.resolve();
            },
            isAdmin: context =>
                Promise.resolve(context.from === 'system.adapter.admin.0' && context.user === 'system.user.admin'),
            diagnostics: () => ({ status: 'ready' }),
        });
        const untrusted = { from: 'system.adapter.web.0', user: 'system.user.admin' };
        const admin = { from: 'system.adapter.admin.0', user: 'system.user.admin' };
        expect(await router.handle('listDevices', {}, untrusted)).to.deep.equal({ error: 'ADMIN_REQUIRED' });
        expect(await router.handle('listTestLabSessions', {}, untrusted)).to.deep.equal({ error: 'ADMIN_REQUIRED' });
        expect(
            await router.handle(
                'processTestLab',
                {
                    requestId: 'unauthorized-history',
                    sessionId: 'session-a',
                    text: 'Schalte Lampe ein',
                    mode: 'analyze',
                },
                untrusted,
            ),
        ).to.deep.equal({ error: 'ADMIN_REQUIRED' });
        const testLabResult = await router.handle(
            'processTestLab',
            { requestId: 'history-1', sessionId: 'session-a', text: 'Schalte Lampe ein', mode: 'analyze' },
            admin,
        );
        expect(testLabResult).to.have.property('requestId', 'history-1');
        const savedHistory = await router.handle('getTestLabSession', { sessionId: 'session-a' }, admin);
        expect(savedHistory).to.have.nested.property('session.exchanges[0].request.text', 'Schalte Lampe ein');
        const externalRequest = {
            requestId: 'external-1',
            sessionId: 'shared-session',
            text: 'Welche Temperatur',
            mode: 'analyze',
        };
        await router.handle('processText', externalRequest, untrusted);
        expect(await router.handle('listTestLabSessions', {}, admin)).to.have.nested.property('sessions.length', 1);
        recordExternalHistory = true;
        await router.handle('processText', { ...externalRequest, requestId: 'external-2' }, untrusted);
        await router.handle('processText', { ...externalRequest, requestId: 'external-3' }, untrusted);
        await router.handle('processText', { ...externalRequest, requestId: 'external-3' }, untrusted);
        await router.handle(
            'processText',
            { ...externalRequest, requestId: 'external-4' },
            {
                from: 'system.adapter.javascript.0',
                user: 'system.user.admin',
            },
        );
        await router.handle(
            'processText',
            { ...externalRequest, requestId: 'external-6' },
            { from: 'system.adapter.web.0', user: 'system.user.other' },
        );
        await router.handle(
            'processText',
            { requestId: 'external-5', text: 'Schalte Lampe ein', mode: 'execute' },
            untrusted,
        );
        const histories = (await router.handle('listTestLabSessions', {}, admin)) as {
            sessions: Array<{ id: string; source: string; caller?: string; count: number }>;
        };
        expect(histories.sessions).to.have.length(5);
        expect(histories.sessions.find(item => item.id === 'session-a')?.source).to.equal('testLab');
        const fromWeb = histories.sessions.find(item => item.source === 'sendTo' && item.count === 2);
        expect(fromWeb?.caller).to.equal('system.adapter.web.0');
        expect(fromWeb?.id).not.to.equal('shared-session');
        expect(await router.handle('getTestLabSession', { sessionId: fromWeb?.id }, admin)).to.have.nested.property(
            'session.exchanges.length',
            2,
        );
        expect(await router.handle('rescanDevices', {}, untrusted)).to.deep.equal({ error: 'ADMIN_REQUIRED' });
        expect(await router.handle('rescanDevices', {}, admin)).to.deep.equal({ status: 'updated' });
        expect(rescanCount).to.equal(1);
        expect(
            await router.handle('updateDevice', { deviceId: 'plug.0.lamp', enabled: true }, untrusted),
        ).to.deep.equal({ error: 'ADMIN_REQUIRED' });
        expect(catalog.list()[0].enabled).to.equal(false);
        await router.handle(
            'updateDevice',
            {
                deviceId: 'plug.0.lamp',
                enabled: true,
                approval: { stateId: 'plug.0.lamp.POWER', action: 'turnOn', approved: true },
            },
            admin,
        );
        const device = catalog.list()[0];
        expect(device.enabled).to.equal(true);
        expect(Object.keys(device.approvedCapabilities)).to.deep.equal(['turnOn:plug.0.lamp.POWER']);
        const listed = (await router.handle('listDevices', { limit: 1 }, admin)) as { total: number };
        expect(listed.total).to.equal(1);
        expect(await router.handle('listDevices', { functionId: 'enum.functions.light' }, admin)).to.include({
            total: 1,
        });
        expect(await router.handle('listDevices', { functionId: 'enum.functions.heating' }, admin)).to.include({
            total: 0,
        });
        const options = (await router.handle('listDevices', {}, admin)) as {
            rooms: unknown[];
            functions: unknown[];
            devices: Array<{ enumNames: Record<string, unknown> }>;
        };
        expect(options.rooms).to.deep.equal([{ id: 'enum.rooms.living', name: 'Wohnzimmer' }]);
        expect(options.functions).to.deep.equal([{ id: 'enum.functions.light', name: { de: 'Licht', en: 'Light' } }]);
        expect(options.devices[0].enumNames['enum.rooms.living']).to.equal('Wohnzimmer');

        expect(
            await router.handle(
                'updateDevice',
                {
                    deviceId: 'plug.0.lamp',
                    approvals: [
                        { stateId: 'plug.0.lamp.POWER', action: 'turnOff' },
                        { stateId: 'plug.0.lamp.POWER', action: 'setValue' },
                    ],
                },
                admin,
            ),
        ).to.have.property('error');
        expect(Object.keys(catalog.list()[0].approvedCapabilities)).to.deep.equal(['turnOn:plug.0.lamp.POWER']);
        await router.handle(
            'updateDevice',
            {
                deviceId: 'plug.0.lamp',
                approvals: [
                    { stateId: 'plug.0.lamp.POWER', action: 'turnOff' },
                    { stateId: 'plug.0.lamp.POWER', action: 'getState' },
                ],
            },
            admin,
        );
        expect(Object.keys(catalog.list()[0].approvedCapabilities)).to.deep.equal([
            'turnOn:plug.0.lamp.POWER',
            'turnOff:plug.0.lamp.POWER',
            'getState:plug.0.lamp.POWER',
        ]);
        expect(
            await router.handle(
                'updateDevice',
                {
                    deviceId: 'plug.0.lamp',
                    enabled: false,
                    revocations: [{ stateId: 'plug.0.lamp.POWER', action: 'turnOff' }],
                },
                admin,
            ),
        ).to.have.property('error');
        expect(catalog.list()[0].enabled).to.equal(true);
        await router.handle(
            'updateDevice',
            {
                deviceId: 'plug.0.lamp',
                revocations: [
                    { stateId: 'plug.0.lamp.POWER', action: 'turnOff' },
                    { stateId: 'plug.0.lamp.POWER', action: 'getState' },
                ],
            },
            admin,
        );
        expect(Object.keys(catalog.list()[0].approvedCapabilities)).to.deep.equal(['turnOn:plug.0.lamp.POWER']);
        await catalog.reconcile([
            ...catalog.list(),
            ...discoverDevices([
                { id: 'plug.0.empty', type: 'device', common: { name: 'Ohne Datenpunkt' } },
                { id: 'plug.0.unassigned', type: 'device', common: { name: 'Ohne Zuordnung' } },
                {
                    id: 'plug.0.unassigned.POWER',
                    type: 'state',
                    common: { role: 'switch', type: 'boolean', read: true, write: true },
                },
                { id: 'plug.0.functionOnly', type: 'device', common: { name: 'Nur Funktion' } },
                {
                    id: 'plug.0.functionOnly.POWER',
                    type: 'state',
                    common: { role: 'switch', type: 'boolean', read: true, write: true },
                },
                {
                    id: 'enum.functions.test',
                    type: 'enum',
                    common: { name: 'Test', members: ['plug.0.functionOnly'] },
                },
                { id: 'plug.0.roomOnly', type: 'device', common: { name: 'Nur Raum' } },
                {
                    id: 'plug.0.roomOnly.POWER',
                    type: 'state',
                    common: { role: 'switch', type: 'boolean', read: true, write: true },
                },
                {
                    id: 'enum.rooms.test',
                    type: 'enum',
                    common: { name: 'Test', members: ['plug.0.roomOnly'] },
                },
            ]),
        ]);
        for (const key of ['room', 'functionId']) {
            expect(await router.handle('listDevices', { [key]: '__none__' }, admin)).to.include({ total: 1 });
        }
        expect(await router.handle('listDevices', { capability: '__none__' }, admin)).to.include({ total: 0 });
        const assigned = (await router.handle('listDevices', { limit: 1 }, admin)) as {
            total: number;
            devices: Array<{ id: string }>;
        };
        expect(assigned.total).to.equal(3);
        expect(catalog.list().filter(isVisibleDevice).length).to.equal(assigned.total);
        expect(assigned.devices).to.have.length(1);
        expect(await router.handle('listDevices', { capability: 'POWER' }, admin)).to.include({ total: 3 });
        const statusId = 'plug.0.status.CONTACT';
        await catalog.reconcile([
            ...catalog.list(),
            ...discoverDevices([
                { id: 'plug.0.status', type: 'channel', common: { name: 'Türkontakt' } },
                {
                    id: statusId,
                    type: 'state',
                    common: { name: 'Kontakt', role: 'sensor.door', type: 'boolean', read: true, write: false },
                },
                { id: 'enum.rooms.entrance', type: 'enum', common: { members: ['plug.0.status'] } },
            ]),
        ]);
        const words = { [statusId]: { de: { true: 'Offen', false: 'Geschlossen' } } };
        expect(
            await router.handle('updateDevice', { deviceId: 'plug.0.status', booleanWords: words }, untrusted),
        ).to.deep.equal({ error: 'ADMIN_REQUIRED' });
        await router.handle('updateDevice', { deviceId: 'plug.0.status', booleanWords: words }, admin);
        expect(catalog.list().find(item => item.id === 'plug.0.status')?.booleanWords).to.deep.equal(words);
        expect(
            await router.handle(
                'updateDevice',
                { deviceId: 'plug.0.status', booleanWords: { [statusId]: { de: { true: ' ' } } } },
                admin,
            ),
        ).to.have.property('error', 'Invalid boolean words');
        await catalog.reconcile([]);
        expect(catalog.list().every(item => item.status === 'missing')).to.equal(true);
        expect(await router.handle('listDevices', { limit: 1 }, admin)).to.deep.equal({
            total: 0,
            devices: [],
            states: { off: 0, pending: 0, ready: 0 },
            rooms: [],
            functions: [],
            capabilities: [],
        });
        await catalog.reconcile(
            discoverDevices([
                { id: 'test.0.heating', type: 'channel', common: { name: 'Heizung' } },
                {
                    id: 'enum.functions.heating',
                    type: 'enum',
                    common: { name: 'Heizung', members: ['test.0.heating'] },
                },
                {
                    id: 'test.0.heating.IST',
                    type: 'state',
                    common: { name: 'Temperatur', role: 'value.temperature', type: 'number', read: true, write: false },
                },
                {
                    id: 'test.0.heating.SOLL',
                    type: 'state',
                    common: {
                        name: 'Temperatur',
                        role: 'level.temperature',
                        type: 'number',
                        read: true,
                        write: true,
                        min: 5,
                        max: 30,
                    },
                },
                {
                    id: 'test.0.heating.POSITION',
                    type: 'state',
                    common: { role: 'value', type: 'number', read: true, write: false },
                },
            ]),
        );
        const named = (await router.handle('listDevices', { language: 'de' }, admin)) as { capabilities: string[] };
        expect(named.capabilities).to.deep.equal(['POSITION', 'Temperatur']);
        expect(await router.handle('listDevices', { capability: 'Temperatur' }, admin)).to.include({ total: 1 });
        expect(await router.handle('getDiagnostics', {}, admin)).to.deep.equal({ status: 'ready' });
        const imported: IntentDefinition[] = [
            {
                id: 'user.greeting',
                source: 'user',
                enabled: true,
                utterances: { de: ['Hallo', 'Sag Hallo'], en: ['Hello', 'Say hello'] },
                action: { kind: 'response', response: { de: 'Hallo' } },
            },
        ];
        expect(await router.handle('importIntents', { schemaVersion: 1, intents: imported }, untrusted)).to.deep.equal({
            error: 'ADMIN_REQUIRED',
        });
        expect(await router.handle('importIntents', { schemaVersion: 1, intents: imported }, admin)).to.deep.equal({
            status: 'imported',
            count: 1,
        });
        expect(await new IntentRepository(join(directory, 'intents.json')).load()).to.deep.equal(imported);
        expect(await router.handle('exportIntents', {}, admin)).to.deep.equal({ schemaVersion: 1, intents: imported });
        const additional: IntentDefinition = {
            id: 'user.farewell',
            source: 'user',
            enabled: true,
            utterances: { de: ['Tschüss', 'Auf Wiedersehen'], en: ['Goodbye', 'See you'] },
            action: { kind: 'response', response: { de: 'Tschüss' } },
        };
        expect(await router.handle('importIntents', { schemaVersion: 1, intents: [additional] }, admin)).to.deep.equal({
            status: 'imported',
            count: 1,
        });
        expect(await new IntentRepository(join(directory, 'intents.json')).load()).to.deep.equal([
            ...imported,
            additional,
        ]);
        expect(await router.handle('importIntents', { schemaVersion: 1, intents: imported }, admin)).to.deep.equal({
            error: 'Intent ID already exists',
        });
        expect(await new IntentRepository(join(directory, 'intents.json')).load()).to.deep.equal([
            ...imported,
            additional,
        ]);
        const fixedSendTo: IntentDefinition = {
            id: 'user.fixedSendTo',
            source: 'user',
            enabled: true,
            utterances: { de: ['Sende Test', 'Starte Test'], en: ['Send test', 'Start test'] },
            action: {
                kind: 'sendTo',
                instance: 'javascript.0',
                command: 'toScript',
                payloadTemplate: {
                    script: 'script.js.testsendto',
                    message: 'meinBefehl',
                    data: { wert: 42, text: 'Hallo' },
                },
                parameters: [],
            },
        };
        expect(await router.handle('saveIntent', { intent: fixedSendTo }, admin)).to.deep.equal({
            status: 'saved',
            intentId: fixedSendTo.id,
        });
        expect((await new IntentRepository(join(directory, 'intents.json')).load()).at(-1)).to.deep.equal(fixedSendTo);
        const invalid = {
            ...fixedSendTo,
            action: { ...fixedSendTo.action, instance: 'invalid-target' },
        };
        expect(await router.handle('saveIntent', { intent: invalid }, admin)).to.deep.equal({
            error: 'Invalid sendTo instance',
        });
    });
    it('groups the devices by room or function and switches a whole group', async () => {
        const catalog = await DeviceCatalog.load(new DeviceRepository(join(directory, 'devices.json')));
        const plug = (id: string): Parameters<typeof discoverDevices>[0] => [
            { id, type: 'device', common: { name: id } },
            {
                id: `${id}.POWER`,
                type: 'state',
                common: { role: 'switch', type: 'boolean', read: true, write: true },
            },
        ];
        await catalog.reconcile(
            discoverDevices([
                ...plug('plug.0.a'),
                ...plug('plug.0.b'),
                ...plug('plug.0.c'),
                {
                    id: 'enum.rooms.living',
                    type: 'enum',
                    common: { name: 'Wohnzimmer', members: ['plug.0.a', 'plug.0.b'] },
                },
                {
                    id: 'enum.functions.light',
                    type: 'enum',
                    common: { name: 'Licht', members: ['plug.0.a', 'plug.0.c'] },
                },
            ]),
        );
        const router = new MessageRouter({
            controller: new CommandController(
                catalog,
                {
                    getObject: () => Promise.resolve(undefined),
                    getState: () => Promise.resolve(undefined),
                    setState: () => Promise.reject(new Error('Unexpected write')),
                },
                () => undefined,
                () => [],
                new AuditRepository(join(directory, 'audit.json')),
            ),
            catalog,
            intentRepository: new IntentRepository(join(directory, 'intents.json')),
            modelRepository: new ModelRepository(join(directory, 'models')),
            testLabHistory: new TestLabHistoryRepository(join(directory, 'test-lab-history.json')),
            recordExternalHistory: () => false,
            timers: testAdapterTimers,
            getUserIntents: () => [],
            setUserIntents: () => undefined,
            setModel: () => undefined,
            modelReady: () => true,
            rescanDevices: () => Promise.resolve(),
            isAdmin: context => Promise.resolve(context.from === 'system.adapter.admin.0'),
            diagnostics: () => ({ status: 'ready' }),
        });
        const admin = { from: 'system.adapter.admin.0', user: 'system.user.admin' };
        const groups = async (groupBy: string): Promise<unknown> =>
            ((await router.handle('listDevices', { groupBy, limit: 1 }, admin)) as { groups: unknown }).groups;
        const enabled = (): string[] =>
            catalog
                .list()
                .filter(device => device.enabled)
                .map(device => device.id)
                .sort();

        expect(await groups('rooms')).to.deep.equal([
            { id: 'enum.rooms.living', name: 'Wohnzimmer', total: 2, enabled: 0, ready: 0 },
            { id: '__none__', name: '__none__', total: 1, enabled: 0, ready: 0 },
        ]);
        expect(await router.handle('listDevices', { limit: 1 }, admin)).not.to.have.property('groups');

        expect(
            await router.handle('setDevicesEnabled', { room: 'enum.rooms.living', enabled: true }, { from: 'x' }),
        ).to.deep.equal({ error: 'ADMIN_REQUIRED' });
        expect(enabled()).to.deep.equal([]);
        expect(
            await router.handle('setDevicesEnabled', { room: 'enum.rooms.living', enabled: true }, admin),
        ).to.deep.equal({ status: 'updated', count: 2 });
        expect(enabled()).to.deep.equal(['plug.0.a', 'plug.0.b']);
        expect(await groups('functions')).to.deep.equal([
            { id: 'enum.functions.light', name: 'Licht', total: 2, enabled: 1, ready: 0 },
            { id: '__none__', name: '__none__', total: 1, enabled: 1, ready: 0 },
        ]);
        await router.handle('setDevicesEnabled', { functionId: '__none__', enabled: false }, admin);
        expect(enabled()).to.deep.equal(['plug.0.a']);
        expect(
            await router.handle(
                'setDevicesEnabled',
                { room: 'enum.rooms.living', functionId: 'x', enabled: true },
                admin,
            ),
        ).to.have.property('error');
        expect(enabled()).to.deep.equal(['plug.0.a']);

        type Preview = { items: Array<{ deviceId: string; stateId: string; action: string; enabled: boolean }> };
        const preview = async (): Promise<Preview['items']> =>
            ((await router.handle('approveDeviceGroup', { room: 'enum.rooms.living' }, admin)) as Preview).items;
        expect(await router.handle('approveDeviceGroup', { room: 'enum.rooms.living' }, { from: 'x' })).to.deep.equal({
            error: 'ADMIN_REQUIRED',
        });
        const items = await preview();
        expect(items.map(item => `${item.deviceId} ${item.action} ${item.enabled}`)).to.deep.equal([
            'plug.0.a turnOn true',
            'plug.0.a turnOff true',
            'plug.0.a getState true',
            'plug.0.b turnOn false',
            'plug.0.b turnOff false',
            'plug.0.b getState false',
        ]);
        // b's items and one of c, which is not in the living room: only b's are approved, b is switched on
        expect(
            await router.handle(
                'approveDeviceGroup',
                {
                    room: 'enum.rooms.living',
                    items: [
                        ...items.filter(item => item.deviceId === 'plug.0.b'),
                        { deviceId: 'plug.0.c', stateId: 'plug.0.c.POWER', action: 'turnOn' },
                    ],
                    enable: true,
                },
                admin,
            ),
        ).to.deep.equal({ status: 'updated', count: 3 });
        const approved = (id: string): string[] =>
            Object.keys(catalog.list().find(device => device.id === id)?.approvedCapabilities ?? {}).sort();
        expect(approved('plug.0.b')).to.deep.equal([
            'getState:plug.0.b.POWER',
            'turnOff:plug.0.b.POWER',
            'turnOn:plug.0.b.POWER',
        ]);
        expect(approved('plug.0.c')).to.deep.equal([]);
        expect(enabled()).to.deep.equal(['plug.0.a', 'plug.0.b']);
        expect((await preview()).map(item => item.deviceId)).to.deep.equal(['plug.0.a', 'plug.0.a', 'plug.0.a']);

        // a is active without approvals, b is usable, c is off
        type Listed = { total: number; devices: Array<{ id: string }>; states: Record<string, number> };
        const list = async (payload: Record<string, unknown>): Promise<Listed> =>
            (await router.handle('listDevices', payload, admin)) as Listed;
        const ids = async (payload: Record<string, unknown>): Promise<string[]> =>
            (await list(payload)).devices.map(device => device.id);
        expect((await list({})).states).to.deep.equal({ off: 1, pending: 1, ready: 1 });
        expect(await ids({ state: 'pending' })).to.deep.equal(['plug.0.a']);
        expect(await ids({ state: 'ready' })).to.deep.equal(['plug.0.b']);
        expect(await ids({ state: 'off' })).to.deep.equal(['plug.0.c']);
        expect(await ids({ hideInactive: true })).to.deep.equal(['plug.0.a', 'plug.0.b']);
        expect(
            (
                (await router.handle('listDevices', { groupBy: 'rooms', hideInactive: true }, admin)) as {
                    groups: unknown;
                }
            ).groups,
        ).to.deep.equal([{ id: 'enum.rooms.living', name: 'Wohnzimmer', total: 2, enabled: 2, ready: 1 }]);

        // switching voice control on approves the usual actions of a device without approvals, off keeps them
        expect(await router.handle('setVoiceControl', { deviceId: 'plug.0.c', on: true }, { from: 'x' })).to.deep.equal(
            { error: 'ADMIN_REQUIRED' },
        );
        expect(await router.handle('setVoiceControl', { deviceId: 'plug.0.c', on: 'yes' }, admin)).to.have.property(
            'error',
        );
        expect(await router.handle('setVoiceControl', { deviceId: 'plug.0.x', on: true }, admin)).to.have.property(
            'error',
        );
        await router.handle('setVoiceControl', { deviceId: 'plug.0.c', on: true }, admin);
        expect(approved('plug.0.c')).to.deep.equal([
            'getState:plug.0.c.POWER',
            'turnOff:plug.0.c.POWER',
            'turnOn:plug.0.c.POWER',
        ]);
        await router.handle(
            'updateDevice',
            {
                deviceId: 'plug.0.b',
                revocations: [
                    { stateId: 'plug.0.b.POWER', action: 'turnOff' },
                    { stateId: 'plug.0.b.POWER', action: 'getState' },
                ],
            },
            admin,
        );
        await router.handle('setVoiceControl', { deviceId: 'plug.0.b', on: false }, admin);
        expect(enabled()).to.deep.equal(['plug.0.a', 'plug.0.c']);
        await router.handle('setVoiceControl', { deviceId: 'plug.0.b', on: true }, admin);
        // b had an approval already: it keeps exactly that one
        expect(approved('plug.0.b')).to.deep.equal(['turnOn:plug.0.b.POWER']);
        expect((await list({})).states).to.deep.equal({ off: 0, pending: 1, ready: 2 });
    });
});
