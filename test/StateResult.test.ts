import { expect } from 'chai';
import { stateResult } from '../src/api/StateResult';

describe('result for the state', () => {
    const devices = Array.from({ length: 40 }, (_, index) => ({
        deviceId: `alias.0.Salon.Device${index}`,
        deviceName: `Device ${index}`,
        nameMatched: index === 0,
    }));
    const result = {
        requestId: 'r1',
        status: 'rejected',
        response: 'Ich kenne das Gerät in diesem Raum nicht.',
        analysis: { entities: [{ type: 'room', value: 'salon', start: 0, end: 5 }], devices, policyDecision: 'denied' },
    };

    it('keeps a result that fits', () => {
        expect(stateResult(result)).to.equal(JSON.stringify(result));
    });

    it('shortens the lists of a large analysis and says how many entries fell away', () => {
        const short = JSON.parse(stateResult(result, 2000)) as typeof result & {
            analysis: { omitted: Record<string, number> };
        };
        expect(short.response).to.equal(result.response);
        expect(short.analysis.devices).to.have.length(10);
        expect(short.analysis.devices[0].deviceId).to.equal('alias.0.Salon.Device0');
        expect(short.analysis.entities).to.deep.equal(result.analysis.entities);
        expect(short.analysis.policyDecision).to.equal('denied');
        expect(short.analysis.omitted).to.deep.equal({ devices: 30 });
    });

    it('leaves a result without analysis to the size check', () => {
        const large = { response: 'x'.repeat(3000) };
        expect(stateResult(large, 2000)).to.equal(JSON.stringify(large));
    });
});
