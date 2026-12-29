import { approvedActions, defaultApprovals } from './DeviceControl';
import { DeviceRegistry } from './DeviceRegistry';
import type { ActionKind, BooleanWordOverrides, Capability, DeviceRecord, DeviceStore } from './types';
import type { DeviceRepository } from '../storage/DeviceRepository';
import type { RelativeProfiles } from '../commands/RelativeValue';
export class DeviceCatalog {
    private queue: Promise<void> = Promise.resolve();
    private constructor(
        private registry: DeviceRegistry,
        private readonly repository: DeviceRepository,
    ) {}
    public static async load(repository: DeviceRepository): Promise<DeviceCatalog> {
        return new DeviceCatalog(new DeviceRegistry(await repository.load()), repository);
    }
    public list(): DeviceRecord[] {
        return this.registry.list();
    }
    public getRelativeProfiles(): RelativeProfiles {
        return this.registry.getRelativeProfiles();
    }
    public getCustomColors(): NonNullable<DeviceStore['customColors']> {
        return this.registry.getCustomColors();
    }
    public async setRelativeProfiles(profiles: RelativeProfiles): Promise<void> {
        await this.update(registry => registry.setRelativeProfiles(profiles));
    }
    public async setCustomColors(colors: DeviceStore['customColors']): Promise<void> {
        await this.update(registry => registry.setCustomColors(colors));
    }
    public async setDeviceRelativeProfiles(
        deviceId: string,
        stateId: string,
        profiles: RelativeProfiles,
    ): Promise<void> {
        await this.update(registry => registry.setDeviceRelativeProfiles(deviceId, stateId, profiles));
    }

    public isAllowed(deviceId: string, capability: Capability, action: ActionKind): boolean {
        return this.registry.isAllowed(deviceId, capability, action);
    }
    public async reconcile(devices: DeviceRecord[]): Promise<void> {
        await this.update(registry => registry.reconcile(devices));
    }
    public async setEnabled(deviceId: string, enabled: boolean): Promise<void> {
        await this.update(registry => registry.setEnabled(deviceId, enabled));
    }
    /** Switch many devices on or off at once, saved once. */
    public async setEnabledMany(deviceIds: string[], enabled: boolean): Promise<void> {
        await this.update(registry => deviceIds.forEach(deviceId => registry.setEnabled(deviceId, enabled)));
    }
    /**
     * Use a device by voice or stop: on = enable it and, when none of its actions is approved, approve the usual ones
     * (`defaultApprovals`); off = disable it, keeping its approvals.
     */
    public async setVoiceControl(deviceId: string, on: boolean): Promise<void> {
        await this.update(registry => {
            registry.setEnabled(deviceId, on);
            const device = registry.list().find(item => item.id === deviceId);
            if (on && device && !approvedActions(device).length) {
                registry.approveMany(deviceId, defaultApprovals(device));
            }
        });
    }
    /** Approve actions of several devices at once (and switch these devices on, with `enable`), saved once. */
    public async approveAcross(
        approvals: Array<{ deviceId: string; stateId: string; action: ActionKind }>,
        enable: boolean,
    ): Promise<void> {
        await this.update(registry => {
            for (const approval of approvals) {
                registry.approve(approval.deviceId, approval.stateId, approval.action);
                if (enable) {
                    registry.setEnabled(approval.deviceId, true);
                }
            }
        });
    }
    public async setAliases(deviceId: string, aliases: DeviceRecord['aliases']): Promise<void> {
        await this.update(registry => registry.setAliases(deviceId, aliases));
    }
    public async setBooleanWords(deviceId: string, overrides: BooleanWordOverrides): Promise<void> {
        await this.update(registry => registry.setBooleanWords(deviceId, overrides));
    }
    public async approve(deviceId: string, stateId: string, action: ActionKind): Promise<void> {
        await this.update(registry => registry.approve(deviceId, stateId, action));
    }
    public async approveMany(
        deviceId: string,
        approvals: Array<{ stateId: string; action: ActionKind }>,
    ): Promise<void> {
        await this.update(registry => registry.approveMany(deviceId, approvals));
    }
    public async revoke(deviceId: string, stateId: string, action: ActionKind): Promise<void> {
        await this.update(registry => registry.revoke(deviceId, stateId, action));
    }
    public async revokeMany(
        deviceId: string,
        revocations: Array<{ stateId: string; action: ActionKind }>,
    ): Promise<void> {
        await this.update(registry => registry.revokeMany(deviceId, revocations));
    }

    private async update(change: (registry: DeviceRegistry) => void): Promise<void> {
        const operation = this.queue.then(async () => {
            const next = new DeviceRegistry(this.registry.snapshot());
            change(next);
            await this.repository.save(next.snapshot());
            this.registry = next;
        });
        this.queue = operation.catch(() => undefined);
        return operation;
    }
}
