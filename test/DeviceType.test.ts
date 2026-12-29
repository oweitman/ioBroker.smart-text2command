import { expect } from 'chai';
import { discoverDevices } from '../src/devices/DeviceDiscovery';
import type { ObjectSnapshot } from '../src/devices/types';

describe('device type', () => {
    const state = (
        id: string,
        role: string,
        type: 'boolean' | 'number',
        write: boolean,
        extra: Partial<ObjectSnapshot['common']> = {},
    ): ObjectSnapshot => ({ id, type: 'state', common: { name: id, role, type, read: true, write, ...extra } });
    const channel = (id: string): ObjectSnapshot => ({ id, type: 'channel', common: { name: id } });

    it('gives each device the type of the type detector', () => {
        const objects: ObjectSnapshot[] = [
            channel('alias.0.Salon.Light'),
            state('alias.0.Salon.Light.SET', 'switch.light', 'boolean', true),
            channel('alias.0.Salon.Dimmer'),
            state('alias.0.Salon.Dimmer.SET', 'level.dimmer', 'number', true, { min: 0, max: 100, unit: '%' }),
            state('alias.0.Salon.Dimmer.ON_SET', 'switch.light', 'boolean', true),
            channel('alias.0.Salon.Boiler'),
            state('alias.0.Salon.Boiler.SET', 'switch', 'boolean', true),
            channel('alias.0.Salon.Window'),
            state('alias.0.Salon.Window.ACTUAL', 'sensor.window', 'boolean', false),
            channel('alias.0.Salon.Motion'),
            state('alias.0.Salon.Motion.ACTUAL', 'sensor.motion', 'boolean', false),
            channel('alias.0.Salon.Temperature'),
            state('alias.0.Salon.Temperature.ACTUAL', 'value.temperature', 'number', false, { unit: '°C' }),
            channel('alias.0.Salon.Hidden'),
            state('alias.0.Salon.Hidden.SET', 'switch.light', 'boolean', true),
            {
                id: 'enum.rooms.salon',
                type: 'enum',
                common: {
                    name: 'Salon',
                    members: [
                        'alias.0.Salon.Light',
                        'alias.0.Salon.Dimmer',
                        'alias.0.Salon.Boiler',
                        'alias.0.Salon.Window',
                        'alias.0.Salon.Motion',
                        'alias.0.Salon.Temperature',
                    ],
                },
            },
        ];
        const types = Object.fromEntries(discoverDevices(objects).map(device => [device.id, device.deviceType]));
        expect(types).to.deep.equal({
            'alias.0.Salon.Light': 'light',
            'alias.0.Salon.Dimmer': 'dimmer',
            'alias.0.Salon.Boiler': 'socket',
            'alias.0.Salon.Window': 'window',
            'alias.0.Salon.Motion': 'motion',
            'alias.0.Salon.Temperature': 'temperature',
            // not in a room or function: not shown, not detected
            'alias.0.Salon.Hidden': undefined,
        });
    });
});
