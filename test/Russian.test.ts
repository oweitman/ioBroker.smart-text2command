import { expect } from 'chai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandController } from '../src/commands/CommandController';
import { parseRelativeRequest } from '../src/commands/RelativeValue';
import type { DeviceIO } from '../src/commands/types';
import { discoverDevices } from '../src/devices/DeviceDiscovery';
import { DeviceRegistry } from '../src/devices/DeviceRegistry';
import { DeviceResolver } from '../src/devices/DeviceResolver';
import type { ObjectSnapshot } from '../src/devices/types';
import { findInflectedName } from '../src/i18n/Inflection';
import type { NlpEngine } from '../src/nlp/NlpEngine';
import { parseEntities } from '../src/nlp/EntityParser';
import { AuditRepository } from '../src/storage/AuditRepository';

const switchState = { role: 'switch', type: 'boolean', read: true, write: true } as const;

const home: ObjectSnapshot[] = [
    { id: 'test.0.bedroom_lamp', type: 'channel', common: { name: 'Лампа' } },
    { id: 'test.0.bedroom_lamp.POWER', type: 'state', common: switchState },
    { id: 'test.0.living_lamp', type: 'channel', common: { name: 'Лампа' } },
    { id: 'test.0.living_lamp.POWER', type: 'state', common: switchState },
    { id: 'test.0.light', type: 'channel', common: { name: 'Свет' } },
    {
        id: 'test.0.light.LEVEL',
        type: 'state',
        common: { name: 'Яркость', role: 'level.dimmer', type: 'number', read: true, write: true, min: 0, max: 100 },
    },
    { id: 'test.0.heating', type: 'channel', common: { name: 'Отопление' } },
    {
        id: 'test.0.heating.SET',
        type: 'state',
        common: { role: 'level.temperature', type: 'number', read: true, write: true, min: 5, max: 30, unit: '°C' },
    },
    {
        id: 'test.0.heating.ACTUAL',
        type: 'state',
        common: { role: 'value.temperature', type: 'number', read: true, write: false, unit: '°C' },
    },
    {
        id: 'enum.rooms.bedroom',
        type: 'enum',
        common: { name: { ru: 'Спальня', de: 'Schlafzimmer' }, members: ['test.0.bedroom_lamp', 'test.0.heating'] },
    },
    {
        id: 'enum.rooms.living',
        type: 'enum',
        common: { name: { ru: 'Гостиная', de: 'Wohnzimmer' }, members: ['test.0.living_lamp', 'test.0.light'] },
    },
    { id: 'enum.rooms.kitchen', type: 'enum', common: { name: { ru: 'Кухня', de: 'Küche' }, members: [] } },
];

describe('Russian', () => {
    let directory: string;
    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), 'smart-text2command-ru-'));
    });
    afterEach(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    function fixture(
        intent: string,
        stateValue: unknown = false,
    ): { registry: DeviceRegistry; controller: CommandController; writes: Array<{ id: string; value: unknown }> } {
        const registry = new DeviceRegistry();
        registry.reconcile(discoverDevices(home));
        const writes: Array<{ id: string; value: unknown }> = [];
        const io: DeviceIO = {
            getObject: id => Promise.resolve(home.find(item => item.id === id)),
            getState: () => Promise.resolve({ val: stateValue }),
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
        const controller = new CommandController(
            registry,
            io,
            () => ({ engine: model, version: 'test' }),
            () => [],
            new AuditRepository(join(directory, 'audit.json')),
        );
        for (const id of ['test.0.bedroom_lamp', 'test.0.living_lamp']) {
            registry.setEnabled(id, true);
            registry.approve(id, `${id}.POWER`, 'turnOn');
            registry.approve(id, `${id}.POWER`, 'turnOff');
        }
        registry.setEnabled('test.0.light', true);
        registry.approve('test.0.light', 'test.0.light.LEVEL', 'setValue');
        registry.setEnabled('test.0.heating', true);
        registry.approve('test.0.heating', 'test.0.heating.SET', 'setValue');
        registry.approve('test.0.heating', 'test.0.heating.ACTUAL', 'getValue');
        return { registry, controller, writes };
    }

    it('finds inflected room and device names by their stems', () => {
        expect(findInflectedName('Включи лампу в спальне', 'Спальня', 'ru')).to.deep.equal({ start: 15, end: 22 });
        expect(findInflectedName('Включи лампу в спальне', 'Лампа', 'ru')).to.deep.equal({ start: 7, end: 12 });
        expect(findInflectedName('Что на кухне', 'Кухня', 'ru')).to.not.equal(undefined);
        expect(findInflectedName('Какая температура в гостиной', 'Гостиная', 'ru')).to.not.equal(undefined);
        expect(findInflectedName('Включи обогреватель у батареи', 'Батарея', 'ru')).to.not.equal(undefined);
        expect(findInflectedName('Сделай светлее', 'Свет', 'ru')).to.equal(undefined);
        expect(findInflectedName('Включи лампу 2', 'Лампа', 'ru', true)).to.equal(undefined);
        expect(findInflectedName('Сделай громкость телевизора 20 процентов', 'Телевизор', 'ru', true)).to.not.equal(
            undefined,
        );
        expect(findInflectedName('Поставь в спальне 22 градуса', 'Спальня', 'ru')).to.not.equal(undefined);
        expect(findInflectedName('Schalte die Lampen ein', 'Lampe', 'de')).to.equal(undefined);
    });

    it('parses numbers in words, units, cancel and unsupported phrasing', () => {
        const temperature = (text: string): unknown =>
            parseEntities(text, 'ru').entities.find(item => item.type === 'temperature')?.value;
        expect(temperature('Поставь отопление на двадцать один градус')).to.equal(21);
        expect(temperature('Поставь отопление на двадцать два с половиной градуса')).to.equal(22.5);
        expect(temperature('Поставь отопление на двадцать одна целая пять градуса')).to.equal(21.5);
        expect(temperature('Поставь батарею на полтора градуса')).to.equal(1.5);
        expect(temperature('Поставь отопление на 21,5 °С')).to.equal(21.5);
        expect(temperature('Установи в спальне 22 с половиной градуса')).to.equal(22.5);
        const percent = parseEntities('Поставь свет на сорок пять процентов', 'ru');
        expect(percent.entities.find(item => item.type === 'percent')?.value).to.equal(45);
        expect(
            parseEntities('Поставь свет на 40 %', 'ru').entities.find(item => item.type === 'percent')?.value,
        ).to.equal(40);
        expect(parseEntities('Включи одну лампу', 'ru').entities.filter(item => item.type === 'number')).to.be.empty;
        expect(parseEntities('Не включай свет', 'ru').negated).to.equal(true);
        expect(parseEntities('Не могла бы ты включить свет', 'ru').negated).to.equal(false);
        expect(parseEntities('Включи свет и выключи телевизор', 'ru').unsupported).to.include('multipleActions');
        expect(parseEntities('Выключи все лампы кроме торшера завтра', 'ru').unsupported).to.include.members([
            'group',
            'exception',
            'time',
        ]);
        expect(parseEntities('Включи свет в спальне', 'ru', ['Спальня']).entities).to.deep.include({
            type: 'room',
            value: 'Спальня',
            start: 14,
            end: 21,
        });
    });

    it('recognizes relative Russian commands', () => {
        expect(parseRelativeRequest('Сделай лампу немного ярче', 'ru')).to.include({
            direction: 'increase',
            property: 'brightness',
            intensity: 'small',
        });
        expect(parseRelativeRequest('Сделай чуть-чуть потише', 'ru')).to.include({
            direction: 'decrease',
            property: 'volume',
            intensity: 'tiny',
        });
        expect(parseRelativeRequest('Сделай в спальне теплее на 2 градуса', 'ru')).to.deep.include({
            direction: 'warmer',
            explicitAmount: { value: 2, unit: '°C' },
        });
        expect(parseRelativeRequest('Подними жалюзи до конца', 'ru')).to.include({
            endpoint: 'min',
            property: 'position',
        });
        expect(parseRelativeRequest('Не делай ярче', 'ru')).to.equal(undefined);
        expect(parseRelativeRequest('Включи свет в спальне', 'ru')).to.equal(undefined);
    });

    it('matches rooms in the prepositional case', () => {
        const registry = new DeviceRegistry();
        registry.reconcile(discoverDevices(home));
        const resolver = new DeviceResolver(registry);
        expect(resolver.roomMatches('Включи лампу в спальне', 'ru').map(room => room.id)).to.deep.equal([
            'enum.rooms.bedroom',
        ]);
        expect(resolver.roomMatches('Какая лампа в гостиной', 'ru').map(room => room.id)).to.deep.equal([
            'enum.rooms.living',
        ]);
        expect(resolver.roomMatches('Включи лампу в спальне', 'de')).to.be.empty;
    });

    it('turns a device on and off by its inflected name and room', async () => {
        const on = fixture('device.turnOn');
        const result = await on.controller.process(
            { requestId: 'ru-on', language: 'ru', text: 'Включи лампу в спальне', mode: 'execute' },
            'caller',
        );
        expect(result.status).to.equal('success');
        expect(result.actions?.[0]).to.include({ deviceId: 'test.0.bedroom_lamp', status: 'accepted' });
        expect(result.response).to.equal('Команда включить устройство «Лампа» в комнате «Спальня» отправлена.');
        expect(on.writes).to.deep.equal([{ id: 'test.0.bedroom_lamp.POWER', value: true }]);

        const off = fixture('device.turnOff', true);
        const polite = await off.controller.process(
            { requestId: 'ru-off', language: 'ru', text: 'Выключи, пожалуйста, лампу в гостиной', mode: 'execute' },
            'caller',
        );
        expect(polite.status).to.equal('success');
        expect(polite.actions?.[0].deviceId).to.equal('test.0.living_lamp');
        expect(off.writes).to.deep.equal([{ id: 'test.0.living_lamp.POWER', value: false }]);
    });

    it('sets a level in percent and a temperature in words', async () => {
        const level = fixture('device.setLevel', 10);
        const percent = await level.controller.process(
            { requestId: 'ru-level', language: 'ru', text: 'Поставь свет в гостиной на 40 процентов', mode: 'analyze' },
            'caller',
        );
        expect(percent.status).to.equal('success');
        expect(percent.analysis?.plan).to.include({ stateId: 'test.0.light.LEVEL', value: 40 });

        const heating = fixture('device.setTemperature', 18);
        const words = await heating.controller.process(
            {
                requestId: 'ru-temperature',
                language: 'ru',
                text: 'Поставь отопление в спальне на двадцать два с половиной градуса',
                mode: 'analyze',
            },
            'caller',
        );
        expect(words.status).to.equal('success');
        expect(words.analysis?.plan).to.include({ stateId: 'test.0.heating.SET', value: 22.5 });
        expect(heating.writes).to.be.empty;
    });

    it('asks for the room, accepts it in the prepositional case and cancels by phrase', async () => {
        const { controller, writes } = fixture('device.turnOn');
        const question = await controller.process(
            { requestId: 'ru-ask', sessionId: 'voice', language: 'ru', text: 'Включи лампу', mode: 'execute' },
            'caller',
        );
        expect(question.status).to.equal('clarification');
        const answer = await controller.process(
            {
                requestId: 'ru-answer',
                sessionId: 'voice',
                language: 'ru',
                text: 'в гостиной',
                mode: 'execute',
                clarificationId: question.clarification!.id,
            },
            'caller',
        );
        expect(answer.status).to.equal('success');
        expect(answer.actions?.[0].deviceId).to.equal('test.0.living_lamp');

        const again = await controller.process(
            { requestId: 'ru-ask-2', sessionId: 'voice', language: 'ru', text: 'Включи лампу', mode: 'execute' },
            'caller',
        );
        const cancelled = await controller.process(
            {
                requestId: 'ru-cancel',
                sessionId: 'voice',
                language: 'ru',
                text: 'Отмена!',
                mode: 'execute',
                clarificationId: again.clarification!.id,
            },
            'caller',
        );
        expect(cancelled.status).to.equal('cancelled');
        expect(cancelled.response).to.equal('Хорошо, запрос отменён.');
        expect(writes).to.deep.equal([{ id: 'test.0.living_lamp.POWER', value: true }]);
    });

    it('rejects an unknown room instead of guessing', async () => {
        const { controller, writes } = fixture('device.turnOn');
        const result = await controller.process(
            { requestId: 'ru-unknown-room', language: 'ru', text: 'Включи лампу в бане', mode: 'execute' },
            'caller',
        );
        expect(result.status).to.equal('rejected');
        expect(result.errorCode).to.equal('UNKNOWN_ROOM');
        expect(result.response).to.equal('Я не знаю такой комнаты.');
        expect(writes).to.be.empty;
    });
});
