import { ChannelDetector, Types } from '@iobroker/type-detector';
import type { ObjectSnapshot } from './types';

/**
 * Finds the device type of ioBroker's type detector (`light`, `dimmer`, `socket`, `window` …), the same that iot and
 * the admin see; the admin shows the icon of the type. Built once per scan from all objects of the scan.
 */
export class DeviceTypeDetector {
    private readonly detector = new ChannelDetector();
    private readonly objects: Record<string, ioBroker.Object>;
    private readonly keys: string[];

    public constructor(objects: Map<string, ObjectSnapshot>) {
        // The detector reads only `type` and `common` of the objects, all a snapshot holds.
        this.objects = Object.fromEntries(objects) as unknown as Record<string, ioBroker.Object>;
        this.keys = [...objects.keys()].sort();
    }

    /** The type of the device, or nothing when the detector finds none it knows. */
    public typeOf(id: string): string | undefined {
        try {
            const found = this.detector.detect({
                objects: this.objects,
                id,
                _keysOptional: this.keys,
                _keysOptionalSorted: true,
                _usedIdsOptional: [],
                ignoreIndicators: ['UNREACH_STICKY'],
                excludedTypes: [Types.info],
            });
            const type = found?.[0]?.type;
            return type && type !== Types.unknown ? type : undefined;
        } catch {
            // An object the detector cannot read must not stop the discovery.
            return undefined;
        }
    }
}
