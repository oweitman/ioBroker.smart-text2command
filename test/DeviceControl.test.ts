import { expect } from 'chai';
import { controlAbilities, controlState, defaultApprovals, isApproved } from '../src/devices/DeviceControl';
import type { Capability, DeviceRecord } from '../src/devices/types';

function capability(stateId: string, kind: Capability['kind'], extra: Partial<Capability> = {}): Capability {
    return {
        kind,
        stateId,
        readable: true,
        writable: true,
        valueKind: kind === 'genericValue' ? 'number' : 'boolean',
        fingerprint: `${stateId}:1`,
        needsReview: false,
        ...extra,
    };
}

function device(capabilities: Capability[], approved: Record<string, string> = {}, enabled = true): DeviceRecord {
    return {
        id: 'dev',
        sourceObjectId: 'dev',
        displayName: 'Device',
        roomIds: [],
        functionIds: [],
        aliases: {},
        discoveredCapabilities: capabilities,
        approvedCapabilities: approved,
        enabled,
        lastSeenAt: '',
        status: 'available',
    };
}

describe('device control', () => {
    it('tells off, active without approvals and usable apart', () => {
        const power = capability('dev.ON', 'onOff');
        expect(controlState(device([power], { 'turnOn:dev.ON': 'dev.ON:1' }, false))).to.equal('off');
        expect(controlState(device([power]))).to.equal('pending');
        expect(controlState(device([power], { 'turnOn:dev.ON': 'dev.ON:1' }))).to.equal('ready');
        // an approval of a state that changed since does not count
        expect(controlState(device([power], { 'turnOn:dev.ON': 'dev.ON:0' }))).to.equal('pending');
        const changed = { ...power, needsReview: true };
        expect(isApproved(device([changed], { 'turnOn:dev.ON': 'dev.ON:1' }), changed, 'turnOn')).to.equal(false);
    });

    it('approves switching and reading by default, but not setting values or pressing buttons', () => {
        const dimmer = device([
            capability('dev.ON', 'onOff'),
            capability('dev.LEVEL', 'genericValue'),
            capability('dev.BUTTON', 'button', { readable: false }),
            capability('dev.ALARM', 'onOff', { writable: false }),
        ]);
        expect(defaultApprovals(dimmer)).to.deep.equal([
            { stateId: 'dev.ON', action: 'turnOn' },
            { stateId: 'dev.ON', action: 'turnOff' },
            { stateId: 'dev.ON', action: 'getState' },
            { stateId: 'dev.LEVEL', action: 'getValue' },
            { stateId: 'dev.ALARM', action: 'getState' },
        ]);
        const half = device([capability('dev.ON', 'onOff')], { 'turnOn:dev.ON': 'dev.ON:1' });
        expect(defaultApprovals(half).map(item => item.action)).to.deep.equal(['turnOff', 'getState']);
    });

    it('sums up what a device may do', () => {
        const caps = [capability('dev.ON', 'onOff'), capability('dev.LEVEL', 'genericValue')];
        expect(controlAbilities(device(caps, { 'getValue:dev.LEVEL': 'dev.LEVEL:1' }))).to.deep.equal(['read']);
        expect(
            controlAbilities(
                device(caps, {
                    'turnOn:dev.ON': 'dev.ON:1',
                    'setValue:dev.LEVEL': 'dev.LEVEL:1',
                    'getValue:dev.LEVEL': 'dev.LEVEL:1',
                }),
            ),
        ).to.deep.equal(['switch', 'set']);
    });
});
