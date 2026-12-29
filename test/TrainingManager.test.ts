import { expect } from 'chai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRepository } from '../src/nlp/ModelRepository';
import { NlpJsProvider } from '../src/nlp/NlpJsProvider';
import { TrainingManager } from '../src/nlp/TrainingManager';
import { systemIntents } from '../src/nlp/TrainingData';
import { testAdapterTimers } from './AdapterTimers';

describe('NLP model training and persistence', function () {
    this.timeout(120_000);

    it('trains a custom intent with examples in only one language', async () => {
        const provider = new NlpJsProvider();
        await provider.train(
            [
                ...systemIntents(),
                {
                    id: 'NurDeutsch',
                    source: 'user',
                    enabled: true,
                    utterances: { de: ['Öffne die Dachluke', 'Mach die Dachluke auf'] },
                    action: { kind: 'capability', operation: 'turnOn' },
                },
            ],
            ['de', 'en'],
        );
        expect((await provider.analyze('Öffne die Dachluke', 'de')).intent).to.equal('NurDeutsch');
    });

    it('recognizes a custom string intent when free text follows its training phrase', async () => {
        const provider = new NlpJsProvider();
        await provider.train(
            [
                ...systemIntents(),
                {
                    id: 'FavoritSpielen',
                    source: 'user',
                    enabled: true,
                    utterances: {
                        de: ['Spiele Favorit', 'Starte Favorit', 'Gib Favorit wieder'],
                        en: ['Play favorite', 'Start favorite', 'Play the favorite'],
                    },
                    action: { kind: 'capability', operation: 'setValue' },
                },
            ],
            ['de', 'en'],
        );
        expect((await provider.analyze('Spiele Favorit SWR', 'de')).intent).to.equal('FavoritSpielen');
        expect((await provider.analyze('Play favorite SWR', 'en')).intent).to.equal('FavoritSpielen');
    });

    it('recognizes Russian commands in imperative and polite form', async () => {
        const provider = new NlpJsProvider();
        await provider.train(systemIntents(), ['de', 'en', 'ru']);
        for (const [text, intent] of [
            ['Включи свет в спальне', 'device.turnOn'],
            ['Пожалуйста, включи лампу на кухне', 'device.turnOn'],
            ['Будь любезна, выключи лампу в гостиной', 'device.turnOff'],
            ['Выключите, пожалуйста, ночник в детской', 'device.turnOff'],
            ['Поставь свет в спальне на 70 процентов', 'device.setLevel'],
            ['Установи отопление в спальне на двадцать один градус', 'device.setTemperature'],
            ['Установи положение жалюзи в спальне на 40 процентов', 'device.setValue'],
            ['Нажми кнопку стоп на жалюзи', 'device.press'],
            ['Включена ли лампа в спальне', 'device.getState'],
            ['Какая температура в спальне', 'device.getValue'],
            ['Какие комнаты есть', 'device.listRooms'],
            ['Какие устройства есть в гостиной', 'device.listDevices'],
            ['Что умеет торшер в спальне', 'device.listFunctions'],
        ] as const) {
            const result = await provider.analyze(text, 'ru');
            expect(result.intent, text).to.equal(intent);
            expect(result.confidence, text).to.be.at.least(0.65);
        }
        expect((await provider.analyze('Расскажи мне историю', 'ru')).intent).to.equal(null);
    });

    it('trains both languages, reloads the model, and retains it after failed regression', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'smart-text2command-model-'));
        try {
            const repository = new ModelRepository(dir);
            const manager = new TrainingManager(repository, testAdapterTimers);
            const trained = await manager.loadOrTrain();
            expect(trained.metadata.regressionPassed).to.equal(trained.metadata.regressionTotal);
            expect((await trained.engine.analyze('Schalte die Lampe ein', 'de')).intent).to.equal('device.turnOn');
            expect((await trained.engine.analyze('Turn off the lamp', 'en')).intent).to.equal('device.turnOff');
            for (const [text, language] of [
                ['Könntest du freundlicherweise die Leuchte im Wohnzimmer deaktivieren', 'de'],
                ['Could you kindly deactivate the light in the living room', 'en'],
            ] as const) {
                const result = await trained.engine.analyze(text, language);
                expect(result.intent).to.equal('device.turnOff');
                expect(result.confidence).to.be.at.least(0.65);
                expect(
                    result.confidence -
                        (result.alternatives.find(item => item.intent !== result.intent)?.confidence ?? 0),
                ).to.be.at.least(0.12);
            }
            for (const [text, language] of [
                ['Welche Temperatur', 'de'],
                ['What temperature', 'en'],
                ['Welche Temperatur hat die Heizung im Wohnzimmer', 'de'],
                ['What temperature does the heater in the living room have', 'en'],
                ['Welchen Wert hat die Position des Geräts Rollladen im Wohnzimmer', 'de'],
                ['What value does the blind position have in the living room', 'en'],
            ] as const) {
                const result = await trained.engine.analyze(text, language);
                expect(result.intent).to.equal('device.getValue');
                expect(result.confidence).to.be.at.least(0.65);
                expect(
                    result.confidence -
                        (result.alternatives.find(item => item.intent !== result.intent)?.confidence ?? 0),
                ).to.be.at.least(0.12);
            }
            for (const [text, language] of [
                ['Stelle den Rollladen im Wohnzimmer auf 25 Prozent', 'de'],
                ['Stelle die Lamellen im Wohnzimmer auf 75 Prozent', 'de'],
                ['Stelle die Stellung auf 65 Prozent', 'de'],
                ['Set the blind in the living room to 25 percent', 'en'],
                ['Set the slats in the living room to 75 percent', 'en'],
                ['Set the position to 35 percent', 'en'],
                ['Setze den Wert der Lamellen des Geräts Rolladen im Wohnzimmer', 'de'],
                ['Stelle den Wert der Lamellen des Rolladens im Wohnzimmer', 'de'],
                ['Setze am Gerät Rolladen im Wohnzimmer den Wert von Lamellen', 'de'],
                ['Setze den Wert der Lamellen im Wohnzimmer', 'de'],
                ['Set the value of the blind slats in the living room', 'en'],
                ['Set the slat value in the living room', 'en'],
            ] as const) {
                const result = await trained.engine.analyze(text, language);
                expect(result.intent).to.equal('device.setValue');
                expect(result.confidence).to.be.at.least(0.65);
                expect(
                    result.confidence -
                        (result.alternatives.find(item => item.intent !== result.intent)?.confidence ?? 0),
                ).to.be.at.least(0.12);
            }
            const loaded = await manager.loadOrTrain();
            expect(loaded.metadata.version).to.equal(trained.metadata.version);
            const updatedIntents = systemIntents();
            updatedIntents
                .find(intent => intent.id === 'device.setTemperature')!
                .utterances.de!.push('Schreibe den Thermostat Sollwert auf 22 Grad');
            const refreshed = await manager.loadOrTrain(updatedIntents);
            expect(refreshed.metadata.version).not.to.equal(trained.metadata.version);
            try {
                await manager.train(systemIntents(), [
                    { language: 'de', text: 'Schalte die Lampe ein', intent: 'device.turnOff' },
                ]);
                expect.fail('bad regression unexpectedly passed');
            } catch (error) {
                expect(String(error)).to.contain('Model regression failed');
            }
            expect((await repository.loadActive())?.metadata.version).to.equal(refreshed.metadata.version);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
