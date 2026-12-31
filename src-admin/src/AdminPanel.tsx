import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DeviceTypeIcon } from '@iobroker/gui-components';
import {
    Alert,
    Box,
    Button,
    ButtonBase,
    Card,
    CardContent,
    Checkbox,
    Chip,
    Collapse,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    Divider,
    FormControlLabel,
    IconButton,
    MenuItem,
    Pagination,
    Snackbar,
    Stack,
    Switch,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    Tab,
    Tabs,
    TextField,
    Tooltip,
    Typography,
} from '@mui/material';
import AddCircleOutlinedIcon from '@mui/icons-material/AddCircleOutlined';
import CategoryIcon from '@mui/icons-material/Category';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import DeviceHubIcon from '@mui/icons-material/DeviceHub';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import MeetingRoomIcon from '@mui/icons-material/MeetingRoom';
import PowerSettingsNewIcon from '@mui/icons-material/PowerSettingsNew';
import TouchAppIcon from '@mui/icons-material/TouchApp';
import RefreshIcon from '@mui/icons-material/Refresh';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import ImportContactsIcon from '@mui/icons-material/ImportContacts';
import BlockIcon from '@mui/icons-material/Block';
import type { AdminApi } from '../../src/shared/AdminApi';
import { normalizeIntentDraft, parseAliases, validateApproval, validateIntentDraft } from '../../src/shared/AdminForms';
import type { DeviceRecord, Capability, ActionKind } from '../../src/devices/types';
import type { RelativeProfiles } from '../../src/commands/RelativeValue';
import type { CustomColor } from '../../src/commands/NamedColors';
import { CustomColorsEditor, ProfileDialog, ProfileEditor, profileKeysFor, relativeWords } from './RelativeSettings';
import { capabilityName as displayCapabilityName } from '../../src/devices/CapabilityName';
import { type ControlState, controlAbilities, controlState, defaultApprovals } from '../../src/devices/DeviceControl';
import { deviceLabel } from '../../src/devices/DeviceNames';
import type { IntentDefinition, SendToIntentAction } from '../../src/nlp/types';
import type { CommandResult } from '../../src/commands/types';
import type { TestLabSession, TestLabSessionSummary } from '../../src/storage/TestLabHistoryRepository';
import type { Language } from '../../src/types/api';
import LanguageValueTable, { languageOptions, rowsFromValues, valuesFromRows } from './LanguageValueTable';
import type { LanguageRow } from './LanguageValueTable';
import ClearableTextField from './ClearableTextField';

type Page = 'dashboard' | 'devices' | 'intents' | 'training' | 'test' | 'settings';
type SettingsPage = 'general' | 'relative' | 'colors' | 'diagnostics' | 'importExport';
type Diagnostics = {
    modelStatus?: string;
    modelVersion?: string;
    deviceCount?: number;
    approvedDevices?: number;
    /** active devices without any approved action: they do not react to commands */
    pendingDevices?: number;
    lastError?: string;
};
type Training = {
    status: string;
    id?: string;
    modelVersion?: string;
    version?: string;
    regressionPassed?: number;
    regressionTotal?: number;
    error?: string;
};
type EnumOption = { id: string; name: string | Record<string, string> };
type GroupBy = '' | 'rooms' | 'functions';
/** A room or function with its devices: how many there are, how many are active and how many of them usable. */
type DeviceGroupSummary = EnumOption & { total: number; enabled: number; ready: number };
/** A usual action (on/off, reading) of a device in a group that is not approved yet. */
type GroupApprovalItem = {
    deviceId: string;
    stateId: string;
    action: ActionKind;
    deviceName: string;
    enabled: boolean;
};
type DeviceList = {
    total: number;
    devices: DeviceRecord[];
    groups?: DeviceGroupSummary[];
    /** how many of all shown devices are off, active without approvals and usable */
    states?: Record<ControlState, number>;
    rooms?: EnumOption[];
    functions?: EnumOption[];
    capabilities?: string[];
};

const pages: Page[] = ['dashboard', 'devices', 'intents', 'training', 'test', 'settings'];
const settingsPages: SettingsPage[] = ['general', 'relative', 'colors', 'diagnostics', 'importExport'];
const tabNavigationSx = {
    position: 'relative',
    '& .MuiTabs-scroller': { mr: '80px' },
    '& .MuiTabs-list > .MuiTab-root:first-child': { minWidth: 0, pl: 0 },
    '& > .MuiTabs-scrollButtons': {
        position: 'absolute',
        top: 0,
        height: '100%',
        zIndex: 1,
        bgcolor: 'background.default',
    },
    '& > .MuiTabs-scrollButtons:first-child': { right: 40 },
    '& > .MuiTabs-scrollButtons:last-child': { right: 0 },
    '& > .MuiTabs-scrollButtons.Mui-disabled': { opacity: 0.35 },
} as const;

function createBrowserId(): string {
    const bytes = new Uint8Array(16);
    if (globalThis.crypto?.getRandomValues) {
        globalThis.crypto.getRandomValues(bytes);
    } else {
        for (let index = 0; index < bytes.length; index++) {
            bytes[index] = Math.floor(Math.random() * 256);
        }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const localeFiles = import.meta.glob<Record<string, string>>('../../resources/admin/ui.*.json', {
    eager: true,
    import: 'default',
});
const dictionaries: Record<Language, Record<string, string>> = Object.fromEntries(
    languageOptions.map(item => [item.code, localeFiles[`../../resources/admin/ui.${item.code}.json`] ?? {}]),
);
const actions: Record<Capability['kind'], ActionKind[]> = {
    onOff: ['turnOn', 'turnOff', 'getState'],
    genericValue: ['setValue', 'getValue'],
    button: ['press'],
};
const operationOptions: ActionKind[] = ['turnOn', 'turnOff', 'setValue', 'press', 'getState', 'getValue'];
function languageName(language: Language): string {
    return languageOptions.find(item => item.code === language)?.name ?? language;
}

function actionName(action: ActionKind, language: Language): string {
    return labels(language)(`action.${action}`);
}

function candidateReason(reason: string, language: Language): string {
    const keys: Record<string, string> = {
        'exact name or alias': 'ui.reason_exact_name',
        'fuzzy name': 'ui.reason_fuzzy_name',
        'function name': 'ui.reason_function_name',
        room: 'ui.reason_room',
    };
    return keys[reason] ? labels(language)(keys[reason]) : reason;
}

function capabilityIcon(kind: Capability['kind']): React.JSX.Element {
    switch (kind) {
        case 'onOff':
            return <PowerSettingsNewIcon fontSize="small" />;
        case 'button':
            return <TouchAppIcon fontSize="small" />;
        default:
            return <DeviceHubIcon fontSize="small" />;
    }
}

function isReadAction(action: ActionKind): boolean {
    return action === 'getState' || action === 'getValue';
}

function availableActions(capability: Capability): ActionKind[] {
    return actions[capability.kind].filter(action =>
        action === 'setValue' && capability.valueKind !== 'number' && capability.valueKind !== 'string'
            ? false
            : isReadAction(action)
              ? capability.readable
              : capability.writable,
    );
}

interface Props {
    api: AdminApi;
    defaultLanguage: Language;
    onDefaultLanguage: (value: Language) => void;
    recordExternalHistory: boolean;
    onRecordExternalHistory: (value: boolean) => void;
}

const NO_GROUP = '__none__';
const STORAGE_PREFIX = 'smart-text2command.';

const isString = (value: unknown): value is string => typeof value === 'string';
const isGroupBy = (value: unknown): value is GroupBy => value === '' || value === 'rooms' || value === 'functions';
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
/** The filter by voice control: all, usable, active without approval, off. */
type StateFilter = '' | ControlState;
const isStateFilter = (value: unknown): value is StateFilter =>
    value === '' || value === 'ready' || value === 'pending' || value === 'off';

/** State the browser keeps (localStorage), so the admin opens as it was left; `accept` checks a kept value. */
function useStoredState<T>(
    key: string,
    initial: T,
    accept: (value: unknown) => value is T,
): [T, React.Dispatch<React.SetStateAction<T>>] {
    const [value, setValue] = useState<T>(() => {
        try {
            const stored = window.localStorage.getItem(STORAGE_PREFIX + key);
            if (stored !== null) {
                let parsed: unknown;
                try {
                    parsed = JSON.parse(stored);
                } catch {
                    // kept as plain text by an earlier version
                    parsed = stored;
                }
                if (accept(parsed)) {
                    return parsed;
                }
            }
        } catch {
            // no storage in this browser
        }
        return initial;
    });
    useEffect(() => {
        try {
            window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
        } catch {
            // not kept
        }
    }, [key, value]);
    return [value, setValue];
}

/** One room or function: a switch for all its devices; its devices are loaded when it is opened. */
/** "8 usable · 3 without approval · 7 off": the parts that are not zero. */
function StateCounts({
    ready,
    pending,
    off,
    language,
}: {
    ready: number;
    pending: number;
    off: number;
    language: Language;
}): React.JSX.Element {
    const t = labels(language);
    const parts = [
        { count: ready, key: 'ui.count_ready', color: 'success.main' },
        { count: pending, key: 'ui.count_pending', color: 'warning.main' },
        { count: off, key: 'ui.count_off', color: 'text.secondary' },
    ].filter(part => part.count > 0);
    return (
        <Typography
            component="span"
            variant="body2"
        >
            {parts.map((part, index) => (
                <React.Fragment key={part.key}>
                    {index > 0 && (
                        <Box
                            component="span"
                            sx={{ color: 'text.secondary' }}
                        >
                            {' · '}
                        </Box>
                    )}
                    <Box
                        component="span"
                        sx={{ color: part.color }}
                    >
                        {t(part.key).replace('{count}', String(part.count))}
                    </Box>
                </React.Fragment>
            ))}
        </Typography>
    );
}

function DeviceGroupSection({
    api,
    by,
    group,
    label,
    language,
    version,
    hideInactive,
    open,
    onToggle,
    onEnable,
    onApprove,
    onError,
    renderDevice,
}: {
    api: AdminApi;
    by: 'rooms' | 'functions';
    group: DeviceGroupSummary;
    label: string;
    language: Language;
    version: number;
    hideInactive: boolean;
    open: boolean;
    onToggle: () => void;
    onEnable: (enabled: boolean) => Promise<void>;
    onApprove: (items: GroupApprovalItem[], enable: boolean) => Promise<void>;
    onError: (message: string) => void;
    renderDevice: (device: DeviceRecord) => React.JSX.Element;
}): React.JSX.Element {
    const t = labels(language);
    const [page, setPage] = useState(1);
    const [list, setList] = useState<DeviceList>();
    // the dialog to approve on/off of the switches: what is pending, which devices are chosen, whether to enable them
    const [approval, setApproval] = useState<{ items: GroupApprovalItem[]; chosen: string[]; enable: boolean }>();
    const openApproval = async (): Promise<void> => {
        try {
            const { items } = await api.call<{ items: GroupApprovalItem[] }>('approveDeviceGroup', {
                [by === 'rooms' ? 'room' : 'functionId']: group.id,
            });
            setApproval({ items, chosen: [...new Set(items.map(item => item.deviceId))], enable: true });
        } catch (error) {
            onError(displayError(error));
        }
    };
    const approvalDevices = approval
        ? [...new Set(approval.items.map(item => item.deviceId))].map(deviceId => ({
              deviceId,
              items: approval.items.filter(item => item.deviceId === deviceId),
          }))
        : [];
    const chosenItems = approval ? approval.items.filter(item => approval.chosen.includes(item.deviceId)) : [];
    useEffect(() => {
        if (!open) {
            return;
        }
        let current = true;
        api.call<DeviceList>('listDevices', {
            offset: (page - 1) * 50,
            limit: 50,
            [by === 'rooms' ? 'room' : 'functionId']: group.id,
            language,
            hideInactive,
        })
            .then(result => current && setList(result))
            .catch(error => onError(displayError(error)));
        return () => {
            current = false;
        };
    }, [api, by, group.id, open, page, version, language, hideInactive, onError]);
    const allEnabled = group.total > 0 && group.enabled === group.total;
    // some on, some off: a click turns all of them on
    const someEnabled = group.enabled > 0 && !allEnabled;
    return (
        <Card
            variant="outlined"
            sx={{ mb: 1 }}
        >
            <CardContent sx={{ py: 1, '&:last-child': { pb: 1 } }}>
                <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1}
                    sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' } }}
                >
                    <ButtonBase
                        component="button"
                        type="button"
                        aria-expanded={open}
                        onClick={onToggle}
                        sx={{
                            display: 'flex',
                            flexGrow: 1,
                            justifyContent: 'space-between',
                            minWidth: 0,
                            p: 0.5,
                            borderRadius: 1,
                            textAlign: 'left',
                        }}
                    >
                        <Stack
                            direction="row"
                            spacing={1}
                            sx={{ alignItems: 'center', minWidth: 0 }}
                        >
                            {by === 'rooms' ? <MeetingRoomIcon fontSize="small" /> : <CategoryIcon fontSize="small" />}
                            <Typography variant="h6">{label}</Typography>
                            <StateCounts
                                ready={group.ready}
                                pending={group.enabled - group.ready}
                                off={group.total - group.enabled}
                                language={language}
                            />
                        </Stack>
                        {open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                    </ButtonBase>
                    <Stack
                        direction="row"
                        spacing={1}
                        sx={{ alignItems: 'center' }}
                    >
                        <Button
                            size="small"
                            startIcon={<CheckCircleIcon />}
                            onClick={() => void openApproval()}
                        >
                            {t('ui.group_approve_all')}
                        </Button>
                        <FormControlLabel
                            label={t('ui.all_enabled')}
                            control={
                                <Checkbox
                                    checked={allEnabled}
                                    indeterminate={someEnabled}
                                    onChange={() => void onEnable(!allEnabled)}
                                />
                            }
                        />
                    </Stack>
                </Stack>
                <Collapse
                    in={open}
                    unmountOnExit
                >
                    <Box sx={{ mt: 1, borderTop: '1px solid', borderColor: 'divider' }}>
                        {list ? list.devices.map(renderDevice) : <CircularProgress size={24} />}
                        {list && list.total > 50 && (
                            <Pagination
                                count={Math.ceil(list.total / 50)}
                                page={page}
                                onChange={(_event, value) => setPage(value)}
                            />
                        )}
                    </Box>
                </Collapse>
            </CardContent>
            <Dialog
                open={!!approval}
                onClose={() => setApproval(undefined)}
                maxWidth="md"
                fullWidth
            >
                <DialogTitle>
                    {t('ui.group_approve_all')}: {label}
                </DialogTitle>
                <DialogContent>
                    {approval && !approval.items.length ? (
                        <Typography>{t('ui.group_approve_nothing')}</Typography>
                    ) : (
                        <Stack spacing={1}>
                            <Alert severity="info">{t('ui.group_approve_hint')}</Alert>
                            {approvalDevices.map(entry => (
                                <Stack
                                    key={entry.deviceId}
                                    direction="row"
                                    spacing={1}
                                    sx={{ alignItems: 'flex-start' }}
                                >
                                    <Checkbox
                                        checked={!!approval?.chosen.includes(entry.deviceId)}
                                        onChange={event =>
                                            setApproval(
                                                current =>
                                                    current && {
                                                        ...current,
                                                        chosen: event.target.checked
                                                            ? [...current.chosen, entry.deviceId]
                                                            : current.chosen.filter(id => id !== entry.deviceId),
                                                    },
                                            )
                                        }
                                    />
                                    <Box sx={{ minWidth: 0, pt: 1 }}>
                                        <Stack
                                            direction="row"
                                            spacing={1}
                                            sx={{ alignItems: 'center' }}
                                        >
                                            <Typography>{entry.items[0].deviceName}</Typography>
                                            {!entry.items[0].enabled && (
                                                <Chip
                                                    size="small"
                                                    label={t('ui.not_enabled')}
                                                />
                                            )}
                                        </Stack>
                                        {[...new Set(entry.items.map(item => item.stateId))].map(stateId => (
                                            <Typography
                                                key={stateId}
                                                variant="body2"
                                                color="text.secondary"
                                                sx={{ wordBreak: 'break-all' }}
                                            >
                                                {stateId}:{' '}
                                                {entry.items
                                                    .filter(item => item.stateId === stateId)
                                                    .map(item => actionName(item.action, language))
                                                    .join(', ')}
                                            </Typography>
                                        ))}
                                    </Box>
                                </Stack>
                            ))}
                            {chosenItems.some(item => !item.enabled) && (
                                <FormControlLabel
                                    label={t('ui.group_approve_enable')}
                                    control={
                                        <Checkbox
                                            checked={!!approval?.enable}
                                            onChange={event =>
                                                setApproval(
                                                    current => current && { ...current, enable: event.target.checked },
                                                )
                                            }
                                        />
                                    }
                                />
                            )}
                        </Stack>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setApproval(undefined)}>{t('ui.cancel')}</Button>
                    {!!approval?.items.length && (
                        <Button
                            variant="contained"
                            disabled={!chosenItems.length}
                            onClick={() => {
                                const enable = !!approval?.enable;
                                setApproval(undefined);
                                void onApprove(chosenItems, enable);
                            }}
                        >
                            {t('ui.approve_selected')} ({chosenItems.length})
                        </Button>
                    )}
                </DialogActions>
            </Dialog>
        </Card>
    );
}

function labels(language: Language): (key: string) => string {
    return key => dictionaries[language]?.[key] ?? dictionaries[languageOptions[0].code]?.[key] ?? key;
}

function displayError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function approvalKey(action: ActionKind, capability: Capability): string {
    return `${action}:${capability.stateId}`;
}

function enumLabel(name: string | Record<string, string> | undefined, id: string, language: Language): string {
    if (typeof name === 'string') {
        return name;
    }
    return name?.[language] ?? Object.values(name ?? {})[0] ?? id;
}

function DeviceCard({
    device,
    language,
    expanded,
    onToggle,
    update,
    onVoiceControl,
    onError,
    globalProfiles,
}: {
    device: DeviceRecord;
    language: Language;
    expanded: boolean;
    onToggle: () => void;
    update: (payload: Record<string, unknown>) => Promise<boolean>;
    /** voice control on: enable the device and, without approvals, approve its usual actions; off: disable it */
    onVoiceControl: (on: boolean) => Promise<boolean>;
    onError: (message: string) => void;
    globalProfiles: RelativeProfiles;
}): React.JSX.Element {
    const t = labels(language);
    const [aliasRows, setAliasRows] = useState<LanguageRow[]>(() =>
        rowsFromValues(
            Object.fromEntries(languageOptions.map(item => [item.code, (device.aliases[item.code] ?? []).join(', ')])),
            language,
        ),
    );
    const [aliasesOpen, setAliasesOpen] = useState(false);
    const [booleanWordsOpen, setBooleanWordsOpen] = useState(false);
    const [booleanLanguage, setBooleanLanguage] = useState<Language>(language);
    const [booleanWords, setBooleanWords] = useState<NonNullable<DeviceRecord['booleanWords']>>(
        () => device.booleanWords ?? {},
    );
    const booleanCapabilities = device.discoveredCapabilities.filter(
        capability => capability.kind === 'genericValue' && capability.valueKind === 'boolean' && capability.readable,
    );
    const [relativeStateId, setRelativeStateId] = useState<string>();
    const relativeCapability = device.discoveredCapabilities.find(item => item.stateId === relativeStateId);
    const relativeKeys =
        relativeCapability &&
        profileKeysFor(relativeCapability.role, relativeCapability.unit, relativeCapability.enumValues);
    const eligibleApprovals = device.discoveredCapabilities.flatMap(capability =>
        availableActions(capability).map(action => ({ capability, action, key: approvalKey(action, capability) })),
    );
    const availableApprovals = eligibleApprovals.filter(
        item => device.approvedCapabilities[item.key] !== item.capability.fingerprint || item.capability.needsReview,
    );
    const approvedActions = eligibleApprovals.filter(
        item => device.approvedCapabilities[item.key] === item.capability.fingerprint && !item.capability.needsReview,
    );
    const hasReadActions = eligibleApprovals.some(item => isReadAction(item.action));
    const hasWriteActions = eligibleApprovals.some(item => !isReadAction(item.action));
    const reviewCapabilities = device.discoveredCapabilities.filter(capability => capability.needsReview);
    useEffect(() => {
        setAliasRows(
            rowsFromValues(
                Object.fromEntries(
                    languageOptions.map(item => [item.code, (device.aliases[item.code] ?? []).join(', ')]),
                ),
                language,
            ),
        );
    }, [device.aliases, language]);
    useEffect(() => {
        setBooleanWords(device.booleanWords ?? {});
    }, [device.booleanWords]);
    useEffect(() => {
        setBooleanLanguage(language);
    }, [language]);
    const saveAliases = (): void => {
        try {
            const aliases: DeviceRecord['aliases'] = { ...device.aliases };
            const values = valuesFromRows(aliasRows);
            for (const item of languageOptions) {
                aliases[item.code] = parseAliases(values[item.code] ?? '');
            }
            void update({ deviceId: device.id, aliases });
        } catch (error) {
            onError(displayError(error));
        }
    };
    const saveBooleanWords = (): void => {
        const overrides: NonNullable<DeviceRecord['booleanWords']> = {};
        const eligibleIds = new Set(booleanCapabilities.map(capability => capability.stateId));
        const currentIds = new Set(device.discoveredCapabilities.map(capability => capability.stateId));
        for (const [stateId, translations] of Object.entries(booleanWords)) {
            if (currentIds.has(stateId) && !eligibleIds.has(stateId)) {
                continue;
            }
            for (const [code, pair] of Object.entries(translations)) {
                const trueWord = pair?.true?.trim();
                const falseWord = pair?.false?.trim();
                if (trueWord || falseWord) {
                    overrides[stateId] ??= {};
                    overrides[stateId][code as Language] = {
                        ...(trueWord ? { true: trueWord } : {}),
                        ...(falseWord ? { false: falseWord } : {}),
                    };
                }
            }
        }
        void update({ deviceId: device.id, booleanWords: overrides });
    };
    const changeBooleanWord = (stateId: string, code: Language, key: 'true' | 'false', value: string): void => {
        setBooleanWords(current => ({
            ...current,
            [stateId]: {
                ...current[stateId],
                [code]: { ...current[stateId]?.[code], [key]: value },
            },
        }));
    };
    const countBatch = (scope: 'read' | 'write' | 'all', operation: 'grant' | 'revoke'): number =>
        (operation === 'grant' ? availableApprovals : approvedActions).filter(item =>
            scope === 'all' ? true : scope === 'read' ? isReadAction(item.action) : !isReadAction(item.action),
        ).length;
    const changeBatch = (scope: 'read' | 'write' | 'all', operation: 'grant' | 'revoke'): void => {
        const selected = (operation === 'grant' ? availableApprovals : approvedActions).filter(item =>
            scope === 'all' ? true : scope === 'read' ? isReadAction(item.action) : !isReadAction(item.action),
        );
        if (!selected.length) {
            return;
        }
        try {
            if (operation === 'grant') {
                for (const item of selected) {
                    validateApproval(device, item.capability.stateId, item.action);
                }
            }
            void update({
                deviceId: device.id,
                [operation === 'grant' ? 'approvals' : 'revocations']: selected.map(item => ({
                    stateId: item.capability.stateId,
                    action: item.action,
                })),
            });
        } catch (error) {
            onError(displayError(error));
        }
    };
    const readOnly = async (): Promise<void> => {
        const grant = availableApprovals.filter(item => isReadAction(item.action));
        const revoke = approvedActions.filter(item => !isReadAction(item.action));
        try {
            for (const item of grant) {
                validateApproval(device, item.capability.stateId, item.action);
            }
        } catch (error) {
            onError(displayError(error));
            return;
        }
        const entries = (items: typeof grant): Array<{ stateId: string; action: ActionKind }> =>
            items.map(item => ({ stateId: item.capability.stateId, action: item.action }));
        if (grant.length && !(await update({ deviceId: device.id, approvals: entries(grant) }))) {
            return;
        }
        if (revoke.length) {
            await update({ deviceId: device.id, revocations: entries(revoke) });
        }
    };
    const state = controlState(device);
    const usual = defaultApprovals(device);
    const label = deviceLabel(device, language);
    const stateLabel =
        state === 'off'
            ? t('ui.voice_off')
            : state === 'pending'
              ? t('ui.voice_pending')
              : controlAbilities(device)
                    .map(ability => t(`ui.ability_${ability}`))
                    .join(' · ');
    const changeApproval = (capability: Capability, action: ActionKind, approved: boolean): void => {
        try {
            if (!approved) {
                validateApproval(device, capability.stateId, action);
            }
            void update({
                deviceId: device.id,
                approval: { stateId: capability.stateId, action, approved: !approved },
            });
        } catch (error) {
            onError(displayError(error));
        }
    };
    return (
        <Box sx={{ borderBottom: '1px solid', borderColor: 'divider', px: 1 }}>
            <Box>
                <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1}
                    sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' }, py: 0.25 }}
                >
                    <ButtonBase
                        component="button"
                        type="button"
                        aria-label={`${expanded ? t('ui.collapse_device') : t('ui.expand_device')}: ${label}`}
                        aria-expanded={expanded}
                        onClick={onToggle}
                        sx={{
                            display: 'flex',
                            flexGrow: 1,
                            justifyContent: 'space-between',
                            minWidth: 0,
                            width: { xs: '100%', sm: 'auto' },
                            p: 0.5,
                            borderRadius: 1,
                            textAlign: 'left',
                        }}
                    >
                        <Stack
                            direction="row"
                            spacing={1.5}
                            sx={{ alignItems: 'center', minWidth: 0 }}
                        >
                            {device.deviceType ? (
                                <DeviceTypeIcon
                                    type={device.deviceType as React.ComponentProps<typeof DeviceTypeIcon>['type']}
                                    title
                                    style={{ width: 20, height: 20, flexShrink: 0 }}
                                />
                            ) : device.discoveredCapabilities[0] ? (
                                capabilityIcon(device.discoveredCapabilities[0].kind)
                            ) : (
                                <DeviceHubIcon fontSize="small" />
                            )}
                            <Box sx={{ minWidth: 0 }}>
                                <Typography sx={{ overflowWrap: 'anywhere', lineHeight: 1.3 }}>{label}</Typography>
                                <Typography
                                    variant="caption"
                                    color="text.secondary"
                                    sx={{ display: 'block', overflowWrap: 'anywhere', lineHeight: 1.3 }}
                                >
                                    {label !== device.displayName ? `${device.displayName} · ` : ''}
                                    {device.id}
                                </Typography>
                            </Box>
                        </Stack>
                        {expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                    </ButtonBase>
                    <Stack
                        direction="row"
                        spacing={1}
                        // one width for all rows: the arrows to expand stay in one column
                        sx={{ alignItems: 'center', flexShrink: 0, justifyContent: 'flex-end', minWidth: { sm: 230 } }}
                    >
                        {device.status !== 'available' && (
                            <Chip
                                size="small"
                                label={device.status === 'needsReview' ? t('ui.review_needed') : t('ui.missing')}
                                color={device.status === 'needsReview' ? 'warning' : 'error'}
                            />
                        )}
                        <Tooltip
                            title={
                                state === 'pending'
                                    ? usual.length
                                        ? t('ui.voice_pending_click')
                                        : t('ui.voice_pending_open')
                                    : ''
                            }
                        >
                            <Chip
                                size="small"
                                label={stateLabel}
                                color={state === 'ready' ? 'success' : state === 'pending' ? 'warning' : 'default'}
                                variant={state === 'off' ? 'outlined' : 'filled'}
                                onClick={
                                    state === 'pending'
                                        ? () => (usual.length ? void onVoiceControl(true) : !expanded && onToggle())
                                        : undefined
                                }
                            />
                        </Tooltip>
                        <Tooltip title={t('ui.voice_control_switch')}>
                            <Switch
                                checked={device.enabled}
                                slotProps={{ input: { 'aria-label': `${t('ui.voice_control')}: ${label}` } }}
                                onChange={event => void onVoiceControl(event.target.checked)}
                            />
                        </Tooltip>
                    </Stack>
                </Stack>
                <Collapse
                    in={expanded}
                    unmountOnExit
                >
                    <Stack
                        direction="row"
                        spacing={1}
                        sx={{ mt: 1, mx: 0.5, flexWrap: 'wrap', gap: 1 }}
                    >
                        {device.roomIds.map(id => (
                            <Chip
                                key={id}
                                size="small"
                                icon={<MeetingRoomIcon />}
                                label={enumLabel(device.enumNames?.[id], id, language)}
                            />
                        ))}
                        {device.functionIds.map(id => (
                            <Chip
                                key={id}
                                size="small"
                                icon={<CategoryIcon />}
                                label={enumLabel(device.enumNames?.[id], id, language)}
                            />
                        ))}
                    </Stack>
                    {!device.enabled && Object.keys(device.approvedCapabilities).length > 0 && (
                        <Alert
                            severity="info"
                            sx={{ mt: 1 }}
                        >
                            {t('ui.actions_are_approved_but_this_device_is_still_disabled_turn_on_e')}
                        </Alert>
                    )}
                    {reviewCapabilities.length > 0 && (
                        <Alert
                            severity="warning"
                            sx={{ mt: 1 }}
                        >
                            {t('ui.a_capability_changed_review_the_mapping_before_approving_again')}
                            <Box
                                component="ul"
                                sx={{ mt: 1, mb: 0, pl: 2.5 }}
                            >
                                {reviewCapabilities.map(capability => {
                                    const affectedActions = Object.entries(device.approvedCapabilities)
                                        .filter(
                                            ([key, fingerprint]) =>
                                                key.endsWith(`:${capability.stateId}`) &&
                                                fingerprint !== capability.fingerprint,
                                        )
                                        .map(([key]) =>
                                            actionName(key.slice(0, key.indexOf(':')) as ActionKind, language),
                                        );
                                    return (
                                        <Box
                                            component="li"
                                            key={capability.stateId}
                                            sx={{ overflowWrap: 'anywhere' }}
                                        >
                                            {capability.stateId} ({affectedActions.join(', ')})
                                        </Box>
                                    );
                                })}
                            </Box>
                        </Alert>
                    )}
                    <Box sx={{ mt: 2 }}>
                        <Typography variant="subtitle1">{t('ui.action_approvals')}</Typography>
                        <Stack
                            direction="row"
                            spacing={1}
                            sx={{ mb: 2, mt: 0.5, flexWrap: 'wrap', gap: 1 }}
                        >
                            <Button
                                size="small"
                                variant="outlined"
                                color="success"
                                startIcon={<CheckCircleIcon />}
                                disabled={countBatch('all', 'grant') === 0}
                                onClick={() => changeBatch('all', 'grant')}
                            >
                                {t('ui.approve_all')} ({countBatch('all', 'grant')})
                            </Button>
                            {hasReadActions && hasWriteActions && (
                                <Button
                                    size="small"
                                    variant="outlined"
                                    startIcon={<ImportContactsIcon />}
                                    disabled={countBatch('read', 'grant') === 0 && countBatch('write', 'revoke') === 0}
                                    onClick={() => void readOnly()}
                                >
                                    {t('ui.approve_read_only')}
                                </Button>
                            )}
                            <Button
                                size="small"
                                variant="outlined"
                                color="error"
                                startIcon={<BlockIcon />}
                                disabled={countBatch('all', 'revoke') === 0}
                                onClick={() => changeBatch('all', 'revoke')}
                            >
                                {t('ui.revoke_all')} ({countBatch('all', 'revoke')})
                            </Button>
                        </Stack>
                    </Box>
                    {device.discoveredCapabilities.map(capability => (
                        <Box
                            key={capability.stateId}
                            sx={{ mb: 1, p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}
                        >
                            <Stack
                                direction="row"
                                spacing={1}
                                sx={{ alignItems: 'center', flexWrap: 'wrap' }}
                            >
                                {capabilityIcon(capability.kind)}
                                <Typography variant="subtitle2">
                                    {displayCapabilityName(capability, language)}
                                </Typography>
                                {capability.needsReview && (
                                    <Chip
                                        size="small"
                                        color="warning"
                                        label={t('ui.review_needed')}
                                    />
                                )}
                            </Stack>
                            <Typography
                                variant="body2"
                                sx={{ wordBreak: 'break-all' }}
                            >
                                {capability.stateId}
                            </Typography>
                            <Typography
                                variant="caption"
                                color="text.secondary"
                            >
                                {capability.valueKind} ·{' '}
                                {[
                                    capability.readable ? t('ui.read') : undefined,
                                    capability.writable ? t('ui.write') : undefined,
                                ]
                                    .filter(Boolean)
                                    .join(' / ')}
                                {capability.min !== undefined ? ` · ${t('ui.minimum')} ${capability.min}` : ''}
                                {capability.max !== undefined ? ` · ${t('ui.maximum')} ${capability.max}` : ''}
                                {capability.step !== undefined
                                    ? ` · ${relativeWords(language).step} ${capability.step}`
                                    : ''}
                                {capability.unit ? ` · ${capability.unit}` : ''}
                                {capability.mapping ? ` · ${JSON.stringify(capability.mapping)}` : ''}
                            </Typography>
                            <Stack
                                direction="row"
                                spacing={1}
                                sx={{ mt: 1, flexWrap: 'wrap', gap: 1 }}
                            >
                                {capability.valueKind === 'number' &&
                                    capability.readable &&
                                    capability.writable &&
                                    capability.min !== undefined &&
                                    capability.max !== undefined &&
                                    profileKeysFor(capability.role, capability.unit, capability.enumValues).length >
                                        0 && (
                                        <Button
                                            size="small"
                                            onClick={() => setRelativeStateId(capability.stateId)}
                                        >
                                            {relativeWords(language).advanced}
                                        </Button>
                                    )}
                                {availableActions(capability).map(action => {
                                    const approved =
                                        device.approvedCapabilities[approvalKey(action, capability)] ===
                                            capability.fingerprint && !capability.needsReview;
                                    return (
                                        <Tooltip
                                            key={action}
                                            title={
                                                approved ? t('ui.revoke_approval') : t('ui.review_and_approve_action')
                                            }
                                        >
                                            <Chip
                                                size="small"
                                                icon={approved ? <CheckCircleIcon /> : <AddCircleOutlinedIcon />}
                                                label={actionName(action, language)}
                                                variant={approved ? 'filled' : 'outlined'}
                                                color={approved ? 'success' : 'default'}
                                                disabled={device.status === 'missing'}
                                                onClick={() => changeApproval(capability, action, approved)}
                                            />
                                        </Tooltip>
                                    );
                                })}
                            </Stack>
                        </Box>
                    ))}
                    <Box sx={{ mt: 2, p: 2, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                        <Button
                            onClick={() => setAliasesOpen(open => !open)}
                            aria-expanded={aliasesOpen}
                            endIcon={aliasesOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                        >
                            {t('ui.device_names_and_aliases')}
                        </Button>
                        <Collapse
                            in={aliasesOpen}
                            unmountOnExit
                        >
                            <Typography
                                variant="body2"
                                color="text.secondary"
                                sx={{ my: 1 }}
                            >
                                {t('ui.for_example_add_light_as_an_alias_for_a_lamp_separate_aliases_wi')}
                            </Typography>
                            <Stack spacing={1}>
                                <LanguageValueTable
                                    rows={aliasRows}
                                    onChange={setAliasRows}
                                    languageHeader={t('ui.language')}
                                    valueHeader={t('ui.aliases')}
                                    valueLabel={t('ui.alias_names')}
                                    addLabel={t('ui.add_language')}
                                    removeLabel={t('ui.remove_language')}
                                    clearLabel={t('ui.clear_field')}
                                />
                                <Button
                                    variant="outlined"
                                    onClick={saveAliases}
                                    sx={{ alignSelf: 'flex-start' }}
                                >
                                    {t('ui.save_aliases')}
                                </Button>
                            </Stack>
                        </Collapse>
                    </Box>
                    {booleanCapabilities.length > 0 && (
                        <Box sx={{ mt: 2, p: 2, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                            <Button
                                onClick={() => setBooleanWordsOpen(open => !open)}
                                aria-expanded={booleanWordsOpen}
                                endIcon={booleanWordsOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                            >
                                {t('ui.boolean_output_words')}
                            </Button>
                            <Collapse
                                in={booleanWordsOpen}
                                unmountOnExit
                            >
                                <Stack
                                    spacing={2}
                                    sx={{ mt: 1 }}
                                >
                                    <Typography
                                        variant="body2"
                                        color="text.secondary"
                                    >
                                        {t('ui.boolean_output_words_help')}
                                    </Typography>
                                    <TextField
                                        select
                                        size="small"
                                        label={t('ui.language')}
                                        value={booleanLanguage}
                                        onChange={event => setBooleanLanguage(event.target.value as Language)}
                                        sx={{ maxWidth: 200 }}
                                    >
                                        {languageOptions.map(item => (
                                            <MenuItem
                                                key={item.code}
                                                value={item.code}
                                            >
                                                {item.name}
                                            </MenuItem>
                                        ))}
                                    </TextField>
                                    {booleanCapabilities.map(capability => (
                                        <Box key={capability.stateId}>
                                            <Typography variant="subtitle2">
                                                {displayCapabilityName(capability, language)}
                                            </Typography>
                                            <Typography
                                                variant="caption"
                                                color="text.secondary"
                                            >
                                                {capability.stateId}
                                            </Typography>
                                            <Stack
                                                direction={{ xs: 'column', sm: 'row' }}
                                                spacing={1}
                                                sx={{ mt: 1 }}
                                            >
                                                {(['true', 'false'] as const).map(key => (
                                                    <ClearableTextField
                                                        key={key}
                                                        size="small"
                                                        label={t(`ui.boolean_word_${key}`)}
                                                        clearLabel={t('ui.clear_field')}
                                                        value={
                                                            booleanWords[capability.stateId]?.[booleanLanguage]?.[
                                                                key
                                                            ] ?? ''
                                                        }
                                                        placeholder={t(`ui.boolean_default_${key}`)}
                                                        onChange={event =>
                                                            changeBooleanWord(
                                                                capability.stateId,
                                                                booleanLanguage,
                                                                key,
                                                                event.target.value,
                                                            )
                                                        }
                                                        slotProps={{ htmlInput: { maxLength: 100 } }}
                                                    />
                                                ))}
                                            </Stack>
                                        </Box>
                                    ))}
                                    <Button
                                        variant="outlined"
                                        onClick={saveBooleanWords}
                                        sx={{ alignSelf: 'flex-start' }}
                                    >
                                        {t('ui.save_boolean_words')}
                                    </Button>
                                </Stack>
                            </Collapse>
                        </Box>
                    )}
                </Collapse>
                <ProfileDialog
                    open={!!relativeStateId && !!relativeKeys?.length}
                    language={language}
                    title={`${relativeWords(language).device}: ${device.displayName} / ${relativeCapability?.stateId ?? ''}`}
                    keys={relativeKeys ?? []}
                    profiles={device.relativeProfiles?.[relativeStateId ?? ''] ?? {}}
                    inherited={globalProfiles}
                    allowDirection
                    onClose={() => setRelativeStateId(undefined)}
                    onSave={profiles =>
                        update({ deviceId: device.id, stateId: relativeStateId, relativeProfiles: profiles })
                    }
                />
            </Box>
        </Box>
    );
}

export default function AdminPanel({
    api,
    defaultLanguage,
    onDefaultLanguage,
    recordExternalHistory,
    onRecordExternalHistory,
}: Props): React.JSX.Element {
    const t = labels(defaultLanguage);
    const [page, setPage] = useStoredState<Page>('page', 'dashboard', (value): value is Page =>
        pages.includes(value as Page),
    );
    const [diagnostics, setDiagnostics] = useState<Diagnostics>({});
    const [training, setTraining] = useState<Training>({ status: 'idle' });
    const [deviceList, setDeviceList] = useState<DeviceList>({ total: 0, devices: [] });
    const [relativeSettings, setRelativeSettings] = useState<{
        profiles: RelativeProfiles;
        customColors: CustomColor[];
    }>({ profiles: {}, customColors: [] });
    const [settingsPage, setSettingsPage] = useStoredState<SettingsPage>(
        'settingsPage',
        'general',
        (value): value is SettingsPage => settingsPages.includes(value as SettingsPage),
    );
    const [intents, setIntents] = useState<IntentDefinition[]>([]);
    const [filter, setFilter] = useStoredState('filter', '', isString);
    const [room, setRoom] = useStoredState('room', '', isString);
    const [functionId, setFunctionId] = useStoredState('functionId', '', isString);
    const [capability, setCapability] = useStoredState('capability', '', isString);
    const [groupBy, setGroupBy] = useStoredState<GroupBy>('groupBy', '', isGroupBy);
    const [stateFilter, setStateFilter] = useStoredState<StateFilter>('stateFilter', '', isStateFilter);
    // a view, not a filter: groups stay; showing the devices that are off asks for them, so it does not apply then
    const [hideInactive, setHideInactive] = useStoredState('hideInactive', false, isBoolean);
    const hiding = hideInactive && stateFilter !== 'off';
    // the opened groups as `rooms:<id>` or `functions:<id>`
    const [openGroups, setOpenGroups] = useStoredState<string[]>('openGroups', [], isStringList);
    const [listVersion, setListVersion] = useState(0);
    // Groups only without a filter: a filter shows the matching devices as one list.
    const filtered = !!(filter || room || functionId || capability || stateFilter);
    const grouped = !!groupBy && !filtered;
    const [devicePage, setDevicePage] = useState(1);
    const [expandAllDevices, setExpandAllDevices] = useStoredState(
        'expandAllDevices',
        false,
        (value): value is boolean => typeof value === 'boolean',
    );
    const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [importDraft, setImportDraft] = useState<{
        schemaVersion: number;
        intents: IntentDefinition[];
    }>();
    const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
    const [exportDialogOpen, setExportDialogOpen] = useState(false);
    const [selectedExportIds, setSelectedExportIds] = useState<string[]>([]);

    const refresh = useCallback(
        async (offset = 0): Promise<void> => {
            const [devices, status, model, listed, relative] = await Promise.all([
                api.call<DeviceList>('listDevices', {
                    offset,
                    limit: 50,
                    filter,
                    room,
                    functionId,
                    capability,
                    ...(stateFilter ? { state: stateFilter } : {}),
                    hideInactive: hiding,
                    language: defaultLanguage,
                    // grouped: only the groups and the options of the filters, a group loads its own devices
                    ...(grouped ? { groupBy, limit: 1 } : {}),
                }),
                api.call<Diagnostics>('getDiagnostics'),
                api.call<Training>('getTrainingStatus'),
                api.call<{
                    intents: IntentDefinition[];
                }>('listIntents'),
                api.call<{ profiles: RelativeProfiles; customColors: CustomColor[] }>('getRelativeSettings'),
            ]);
            setDeviceList(devices);
            setListVersion(current => current + 1);
            setDiagnostics(status);
            setTraining(model);
            setIntents(listed.intents);
            setRelativeSettings(relative);
        },
        [api, filter, room, functionId, capability, stateFilter, hiding, defaultLanguage, grouped, groupBy],
    );

    useEffect(() => {
        void refresh((devicePage - 1) * 50).catch(error => setError(displayError(error)));
    }, [refresh, devicePage]);
    useEffect(() => {
        if (training.status !== 'running') {
            return;
        }
        const timer = window.setInterval(
            () =>
                void api
                    .call<Training>('getTrainingStatus')
                    .then(setTraining)
                    .catch(error => setError(displayError(error))),
            2500,
        );
        return () => window.clearInterval(timer);
    }, [api, training.status]);

    async function mutateResult(command: string, payload: Record<string, unknown>, message?: string): Promise<boolean> {
        setBusy(true);
        try {
            await api.call(command, payload);
            await refresh((devicePage - 1) * 50);
            if (message) {
                setNotice(message);
            }
            return true;
        } catch (error) {
            setError(displayError(error));
            return false;
        } finally {
            setBusy(false);
        }
    }

    async function mutate(command: string, payload: Record<string, unknown>, message?: string): Promise<void> {
        await mutateResult(command, payload, message);
    }

    async function exportIntents(): Promise<void> {
        try {
            const data = await api.call<{
                schemaVersion: number;
                intents: IntentDefinition[];
            }>('exportIntents');
            const selected = data.intents.filter(intent => selectedExportIds.includes(intent.id));
            if (selected.length !== selectedExportIds.length) {
                throw new Error(t('error.export_selection_changed'));
            }
            const content = { schemaVersion: data.schemaVersion, intents: selected };
            const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'smart-text2command-intents.json';
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            setExportDialogOpen(false);
        } catch (error) {
            setError(displayError(error));
        }
    }

    async function readImport(file: File | undefined): Promise<void> {
        if (!file) {
            return;
        }
        try {
            if (file.size > 65_536) {
                throw new Error(t('error.import_too_large'));
            }
            const data: unknown = JSON.parse(await file.text());
            if (
                !data ||
                typeof data !== 'object' ||
                !('schemaVersion' in data) ||
                data.schemaVersion !== 1 ||
                !('intents' in data) ||
                !Array.isArray(data.intents)
            ) {
                throw new Error(t('error.invalid_intent_import'));
            }
            for (const intent of data.intents) {
                validateIntentDraft(intent as IntentDefinition);
            }
            const ids = (data.intents as IntentDefinition[]).map(intent => intent.id);
            if (new Set(ids).size !== ids.length) {
                throw new Error(t('error.invalid_intent_import'));
            }
            setSelectedImportIds(ids.filter(id => !intents.some(intent => intent.id === id)));
            setImportDraft(
                data as {
                    schemaVersion: number;

                    intents: IntentDefinition[];
                },
            );
        } catch (error) {
            setError(displayError(error));
        }
    }

    async function importSelected(): Promise<void> {
        if (!importDraft || !selectedImportIds.length) {
            return;
        }
        setBusy(true);
        try {
            await api.call('importIntents', {
                schemaVersion: importDraft.schemaVersion,
                intents: importDraft.intents.filter(intent => selectedImportIds.includes(intent.id)),
            });
            await refresh((devicePage - 1) * 50);
            setImportDraft(undefined);
            setSelectedImportIds([]);
            setNotice(t('ui.intents_imported'));
        } catch (error) {
            setError(displayError(error));
        } finally {
            setBusy(false);
        }
    }

    useEffect(() => {
        // a kept filter for a room, function or capability that no device has any more shows nothing: drop it
        const gone = (value: string, options: string[] | undefined): boolean =>
            !!value &&
            value !== NO_GROUP &&
            !!options?.length &&
            !options.some(option => option.toLocaleLowerCase() === value.toLocaleLowerCase());
        if (
            gone(
                room,
                deviceList.rooms?.map(item => item.id),
            )
        ) {
            setRoom('');
        }
        if (
            gone(
                functionId,
                deviceList.functions?.map(item => item.id),
            )
        ) {
            setFunctionId('');
        }
        if (gone(capability, deviceList.capabilities)) {
            setCapability('');
        }
    }, [deviceList, room, functionId, capability, setRoom, setFunctionId, setCapability]);
    const roomOptions = useMemo(() => deviceList.rooms ?? [], [deviceList.rooms]);
    const functionOptions = useMemo(() => deviceList.functions ?? [], [deviceList.functions]);
    const renderDevice = (device: DeviceRecord): React.JSX.Element => (
        <DeviceCard
            key={device.id}
            device={device}
            globalProfiles={relativeSettings.profiles}
            language={defaultLanguage}
            expanded={expandedOverrides[device.id] ?? expandAllDevices}
            onToggle={() =>
                setExpandedOverrides(current => ({
                    ...current,
                    [device.id]: !(current[device.id] ?? expandAllDevices),
                }))
            }
            onError={setError}
            update={payload => mutateResult('updateDevice', payload, t('ui.device_saved'))}
            onVoiceControl={on => mutateResult('setVoiceControl', { deviceId: device.id, on }, t('ui.device_saved'))}
        />
    );
    const groupLabel = (group: DeviceGroupSummary): string =>
        group.id === NO_GROUP
            ? t(groupBy === 'rooms' ? 'ui.without_room' : 'ui.without_function')
            : enumLabel(group.name, group.id, defaultLanguage);
    const sortedGroups = [...(deviceList.groups ?? [])].sort((a, b) =>
        a.id === NO_GROUP ? 1 : b.id === NO_GROUP ? -1 : groupLabel(a).localeCompare(groupLabel(b), defaultLanguage),
    );
    const allVisibleExpanded =
        deviceList.devices.length > 0 &&
        deviceList.devices.every(device => expandedOverrides[device.id] ?? expandAllDevices);

    return (
        <Box sx={{ maxWidth: 1200, mx: 'auto', px: { xs: 2, md: 3 }, pt: { xs: 2, md: 3 }, pb: 16 }}>
            <Stack
                direction="row"
                spacing={2}
                sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 2 }}
            >
                <Box>
                    <Typography variant="h4">smart-text2command</Typography>
                    <Typography color="text.secondary">
                        {t('ui.local_text_control_with_approved_device_actions')}
                    </Typography>
                </Box>
                {busy && <CircularProgress size={24} />}
            </Stack>
            <Tabs
                value={page}
                onChange={(_event, value: Page) => setPage(value)}
                variant="scrollable"
                scrollButtons
                allowScrollButtonsMobile
                sx={{ ...tabNavigationSx, mb: 3 }}
            >
                {pages.map(item => (
                    <Tab
                        key={item}
                        value={item}
                        label={t(`page.${item}`)}
                    />
                ))}
            </Tabs>
            {page === 'dashboard' && (
                <Stack spacing={2}>
                    <Stack
                        direction={{ xs: 'column', sm: 'row' }}
                        spacing={2}
                    >
                        <Card sx={{ flex: 1 }}>
                            <CardContent>
                                <Typography color="text.secondary">{t('ui.model')}</Typography>
                                <Typography variant="h5">{diagnostics.modelStatus ?? '—'}</Typography>
                                <Typography variant="caption">{diagnostics.modelVersion ?? '—'}</Typography>
                            </CardContent>
                        </Card>
                        <Card sx={{ flex: 1 }}>
                            <CardContent>
                                <Typography color="text.secondary">{t('ui.discovered_devices')}</Typography>
                                <Typography variant="h5">{diagnostics.deviceCount ?? '—'}</Typography>
                            </CardContent>
                        </Card>
                        <Card sx={{ flex: 1 }}>
                            <CardContent>
                                <Typography color="text.secondary">{t('ui.approved_devices')}</Typography>
                                <Typography variant="h5">{diagnostics.approvedDevices ?? '—'}</Typography>
                            </CardContent>
                        </Card>
                    </Stack>
                    {!!diagnostics.pendingDevices && (
                        <Alert
                            severity="warning"
                            action={
                                <Button
                                    color="inherit"
                                    size="small"
                                    onClick={() => {
                                        setStateFilter('pending');
                                        setDevicePage(1);
                                        setPage('devices');
                                    }}
                                >
                                    {t('ui.show_devices')}
                                </Button>
                            }
                        >
                            {t('ui.pending_devices_hint').replace('{count}', String(diagnostics.pendingDevices))}
                        </Alert>
                    )}
                    {diagnostics.lastError && <Alert severity="error">{diagnostics.lastError}</Alert>}
                    <Button
                        sx={{ alignSelf: 'start' }}
                        onClick={() =>
                            void refresh((devicePage - 1) * 50).catch(error => setError(displayError(error)))
                        }
                    >
                        {t('ui.refresh')}
                    </Button>
                </Stack>
            )}
            {page === 'devices' && (
                <Box>
                    <Stack
                        direction={{ xs: 'column', md: 'row' }}
                        spacing={1}
                        sx={{ mb: 2 }}
                    >
                        <ClearableTextField
                            size="small"
                            label={t('ui.search_devices')}
                            clearLabel={t('ui.clear_field')}
                            value={filter}
                            onChange={event => {
                                setFilter(event.target.value);
                                setDevicePage(1);
                            }}
                        />
                        <TextField
                            size="small"
                            select
                            label={t('ui.room')}
                            value={room}
                            onChange={event => {
                                setRoom(event.target.value);
                                setDevicePage(1);
                            }}
                            sx={{ minWidth: 160 }}
                        >
                            <MenuItem value="">{t('ui.all_rooms')}</MenuItem>
                            <MenuItem value="__none__">{t('ui.without_room')}</MenuItem>
                            {roomOptions.map(item => (
                                <MenuItem
                                    key={item.id}
                                    value={item.id}
                                >
                                    {enumLabel(item.name, item.id, defaultLanguage)}
                                </MenuItem>
                            ))}
                        </TextField>
                        <TextField
                            size="small"
                            select
                            label={t('ui.function')}
                            value={functionId}
                            onChange={event => {
                                setFunctionId(event.target.value);
                                setDevicePage(1);
                            }}
                            sx={{ minWidth: 160 }}
                        >
                            <MenuItem value="">{t('ui.all_functions')}</MenuItem>
                            <MenuItem value="__none__">{t('ui.without_function')}</MenuItem>
                            {functionOptions.map(item => (
                                <MenuItem
                                    key={item.id}
                                    value={item.id}
                                >
                                    {enumLabel(item.name, item.id, defaultLanguage)}
                                </MenuItem>
                            ))}
                        </TextField>
                        <TextField
                            size="small"
                            select
                            label={t('ui.group_by')}
                            value={groupBy}
                            disabled={filtered}
                            onChange={event => {
                                setGroupBy(event.target.value as GroupBy);
                                setDevicePage(1);
                            }}
                            sx={{ minWidth: 160 }}
                        >
                            <MenuItem value="">{t('ui.group_none')}</MenuItem>
                            <MenuItem value="rooms">{t('ui.group_rooms')}</MenuItem>
                            <MenuItem value="functions">{t('ui.group_functions')}</MenuItem>
                        </TextField>
                        <TextField
                            size="small"
                            select
                            label={t('ui.capability')}
                            value={capability}
                            onChange={event => {
                                setCapability(event.target.value);
                                setDevicePage(1);
                            }}
                            sx={{ minWidth: 170 }}
                        >
                            <MenuItem value="">{t('ui.all')}</MenuItem>
                            {(deviceList.capabilities ?? []).map(item => (
                                <MenuItem
                                    key={item}
                                    value={item}
                                >
                                    {item}
                                </MenuItem>
                            ))}
                        </TextField>
                        <TextField
                            size="small"
                            select
                            label={t('ui.voice_control')}
                            value={stateFilter}
                            onChange={event => {
                                setStateFilter(event.target.value as StateFilter);
                                setDevicePage(1);
                            }}
                            sx={{ minWidth: 190 }}
                        >
                            <MenuItem value="">{t('ui.all')}</MenuItem>
                            {(['ready', 'pending', 'off'] as const).map(item => (
                                <MenuItem
                                    key={item}
                                    value={item}
                                >
                                    {t(`ui.state_${item}`)}
                                    {deviceList.states ? ` (${deviceList.states[item]})` : ''}
                                </MenuItem>
                            ))}
                        </TextField>
                    </Stack>
                    <Stack
                        direction="row"
                        spacing={2}
                        sx={{ mb: 2, alignItems: 'center', justifyContent: 'space-between' }}
                    >
                        <Typography>
                            {deviceList.total} {t('ui.devices')}
                        </Typography>
                        <Stack
                            direction="row"
                            spacing={1}
                            sx={{ flexWrap: 'wrap', alignItems: 'center' }}
                        >
                            <FormControlLabel
                                label={t('ui.hide_inactive')}
                                control={
                                    <Switch
                                        size="small"
                                        checked={hiding}
                                        disabled={stateFilter === 'off'}
                                        onChange={event => {
                                            setHideInactive(event.target.checked);
                                            setDevicePage(1);
                                        }}
                                    />
                                }
                            />
                            <Button
                                startIcon={allVisibleExpanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                                disabled={grouped || deviceList.devices.length === 0}
                                onClick={() => {
                                    setExpandAllDevices(!allVisibleExpanded);
                                    setExpandedOverrides({});
                                }}
                            >
                                {allVisibleExpanded ? t('ui.collapse_all_devices') : t('ui.expand_all_devices')}
                            </Button>
                            <Button
                                startIcon={<RefreshIcon />}
                                onClick={() => void mutate('rescanDevices', {}, t('ui.devices_rescanned'))}
                            >
                                {t('ui.rescan_devices')}
                            </Button>
                        </Stack>
                    </Stack>
                    {grouped && groupBy
                        ? sortedGroups.map(group => (
                              <DeviceGroupSection
                                  key={`${groupBy}:${group.id}`}
                                  api={api}
                                  by={groupBy}
                                  group={group}
                                  label={groupLabel(group)}
                                  language={defaultLanguage}
                                  version={listVersion}
                                  hideInactive={hiding}
                                  open={openGroups.includes(`${groupBy}:${group.id}`)}
                                  onToggle={() =>
                                      setOpenGroups(current =>
                                          current.includes(`${groupBy}:${group.id}`)
                                              ? current.filter(item => item !== `${groupBy}:${group.id}`)
                                              : [...current, `${groupBy}:${group.id}`],
                                      )
                                  }
                                  onError={setError}
                                  onEnable={enabled =>
                                      mutate(
                                          'setDevicesEnabled',
                                          { [groupBy === 'rooms' ? 'room' : 'functionId']: group.id, enabled },
                                          t('ui.group_saved'),
                                      )
                                  }
                                  onApprove={(items, enable) =>
                                      mutate(
                                          'approveDeviceGroup',
                                          {
                                              [groupBy === 'rooms' ? 'room' : 'functionId']: group.id,
                                              items: items.map(({ deviceId, stateId, action }) => ({
                                                  deviceId,
                                                  stateId,
                                                  action,
                                              })),
                                              enable,
                                          },
                                          t('ui.group_approved'),
                                      )
                                  }
                                  renderDevice={renderDevice}
                              />
                          ))
                        : deviceList.devices.length > 0 && (
                              <Card variant="outlined">{deviceList.devices.map(renderDevice)}</Card>
                          )}
                    {!grouped && deviceList.total > 50 && (
                        <Pagination
                            count={Math.ceil(deviceList.total / 50)}
                            page={devicePage}
                            onChange={(_event, value) => setDevicePage(value)}
                        />
                    )}
                </Box>
            )}
            {page === 'intents' && (
                <IntentEditor
                    intents={intents}
                    language={defaultLanguage}
                    onSave={intent =>
                        mutate('saveIntent', { intent }, t('ui.intent_saved_train_the_model_to_activate_it'))
                    }
                    onDelete={id => mutate('deleteIntent', { id }, t('ui.intent_deleted_retrain_the_model'))}
                />
            )}
            {page === 'training' && (
                <TrainingPage
                    training={training}
                    language={defaultLanguage}
                    busy={busy}
                    onTrain={() => mutate('trainModel', {}, t('ui.training_started'))}
                    onRollback={() => mutate('rollbackModel', {}, t('ui.model_rolled_back'))}
                />
            )}
            {page === 'test' && (
                <TestLab
                    api={api}
                    language={defaultLanguage}
                />
            )}
            {page === 'settings' && (
                <Stack spacing={2}>
                    <Tabs
                        value={settingsPage}
                        onChange={(_event, value: SettingsPage) => setSettingsPage(value)}
                        variant="scrollable"
                        scrollButtons
                        allowScrollButtonsMobile
                        aria-label={t('page.settings')}
                        sx={tabNavigationSx}
                    >
                        {settingsPages.map(item => (
                            <Tab
                                key={item}
                                value={item}
                                label={t(`settings.${item}`)}
                            />
                        ))}
                    </Tabs>
                    {settingsPage === 'general' && (
                        <Stack spacing={2}>
                            <TextField
                                select
                                label={t('ui.default_language')}
                                value={defaultLanguage}
                                onChange={event => onDefaultLanguage(event.target.value)}
                                sx={{ maxWidth: 240 }}
                            >
                                {languageOptions.map(item => (
                                    <MenuItem
                                        key={item.code}
                                        value={item.code}
                                    >
                                        {item.name}
                                    </MenuItem>
                                ))}
                            </TextField>
                            <Typography variant="body2">
                                {t('ui.the_language_takes_effect_after_saving_adapter_configuration')}
                            </Typography>
                            <FormControlLabel
                                label={t('ui.record_external_history')}
                                control={
                                    <Switch
                                        checked={recordExternalHistory}
                                        onChange={event => onRecordExternalHistory(event.target.checked)}
                                    />
                                }
                            />
                            <Typography variant="body2">{t('ui.record_external_history_hint')}</Typography>
                        </Stack>
                    )}
                    {settingsPage === 'relative' && (
                        <ProfileEditor
                            language={defaultLanguage}
                            title={relativeWords(defaultLanguage).global}
                            profiles={relativeSettings.profiles}
                            onSave={profiles => mutateResult('updateRelativeSettings', { profiles })}
                        />
                    )}
                    {settingsPage === 'colors' && (
                        <CustomColorsEditor
                            language={defaultLanguage}
                            colors={relativeSettings.customColors}
                            onSave={customColors => mutateResult('updateRelativeSettings', { customColors })}
                        />
                    )}
                    {settingsPage === 'diagnostics' && (
                        <Stack spacing={2}>
                            <Typography variant="h6">{t('ui.diagnostics')}</Typography>
                            <Box
                                component="pre"
                                sx={{ p: 2, bgcolor: 'action.hover', overflowX: 'auto' }}
                            >
                                {JSON.stringify({ ...diagnostics, training }, null, 2)}
                            </Box>
                            <Button
                                sx={{ alignSelf: 'start' }}
                                onClick={() =>
                                    void refresh((devicePage - 1) * 50).catch(error => setError(displayError(error)))
                                }
                            >
                                {t('ui.refresh_diagnostics')}
                            </Button>
                        </Stack>
                    )}
                    {settingsPage === 'importExport' && (
                        <Stack spacing={2}>
                            <Typography variant="h6">{t('ui.export_import_custom_intents')}</Typography>
                            <Typography variant="body2">
                                {t('ui.device_approvals_are_not_imported_train_the_model_after_importin')}
                            </Typography>
                            <Stack
                                direction={{ xs: 'column', sm: 'row' }}
                                spacing={1}
                                sx={{ alignItems: { sm: 'center' } }}
                            >
                                <Button
                                    variant="outlined"
                                    disabled={!intents.some(intent => intent.source === 'user')}
                                    onClick={() => {
                                        setSelectedExportIds(
                                            intents.filter(intent => intent.source === 'user').map(intent => intent.id),
                                        );
                                        setExportDialogOpen(true);
                                    }}
                                >
                                    {t('ui.export')}
                                </Button>
                                <Button
                                    variant="outlined"
                                    component="label"
                                >
                                    {t('ui.choose_json_file')}
                                    <input
                                        hidden
                                        type="file"
                                        accept="application/json,.json"
                                        onChange={event => {
                                            void readImport(event.target.files?.[0]);
                                            event.target.value = '';
                                        }}
                                    />
                                </Button>
                            </Stack>
                        </Stack>
                    )}
                </Stack>
            )}
            <Dialog
                open={exportDialogOpen}
                onClose={() => setExportDialogOpen(false)}
                fullWidth
                maxWidth="sm"
            >
                <DialogTitle>{t('ui.select_intents_to_export')}</DialogTitle>
                <DialogContent dividers>
                    <Stack spacing={1}>
                        <Stack
                            direction="row"
                            spacing={1}
                        >
                            <Button
                                size="small"
                                onClick={() =>
                                    setSelectedExportIds(
                                        intents.filter(item => item.source === 'user').map(item => item.id),
                                    )
                                }
                            >
                                {t('ui.select_all')}
                            </Button>
                            <Button
                                size="small"
                                onClick={() => setSelectedExportIds([])}
                            >
                                {t('ui.select_none')}
                            </Button>
                        </Stack>
                        {intents
                            .filter(item => item.source === 'user')
                            .map(item => (
                                <FormControlLabel
                                    key={item.id}
                                    control={
                                        <Checkbox
                                            checked={selectedExportIds.includes(item.id)}
                                            onChange={event =>
                                                setSelectedExportIds(current =>
                                                    event.target.checked
                                                        ? [...current, item.id]
                                                        : current.filter(id => id !== item.id),
                                                )
                                            }
                                        />
                                    }
                                    label={item.id}
                                />
                            ))}
                    </Stack>
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setExportDialogOpen(false)}>{t('ui.cancel')}</Button>
                    <Button
                        disabled={!selectedExportIds.length}
                        onClick={() => void exportIntents()}
                    >
                        {t('ui.export_selected')}
                    </Button>
                </DialogActions>
            </Dialog>
            <Dialog
                open={!!importDraft}
                onClose={() => setImportDraft(undefined)}
                fullWidth
                maxWidth="sm"
            >
                <DialogTitle>{t('ui.select_intents_to_import')}</DialogTitle>
                <DialogContent dividers>
                    <Stack spacing={1}>
                        <Typography variant="body2">
                            {t('ui.custom_intents_in_file')}: {importDraft?.intents.length}.{' '}
                            {t('ui.the_active_model_stays_unchanged_until_training')}
                        </Typography>
                        <Button
                            size="small"
                            sx={{ alignSelf: 'start' }}
                            onClick={() =>
                                setSelectedImportIds(
                                    importDraft?.intents
                                        .filter(item => !intents.some(existing => existing.id === item.id))
                                        .map(item => item.id) ?? [],
                                )
                            }
                        >
                            {t('ui.select_all_available')}
                        </Button>
                        {importDraft?.intents.map(item => {
                            const exists = intents.some(existing => existing.id === item.id);
                            return (
                                <FormControlLabel
                                    key={item.id}
                                    control={
                                        <Checkbox
                                            checked={selectedImportIds.includes(item.id)}
                                            disabled={exists}
                                            onChange={event =>
                                                setSelectedImportIds(current =>
                                                    event.target.checked
                                                        ? [...current, item.id]
                                                        : current.filter(id => id !== item.id),
                                                )
                                            }
                                        />
                                    }
                                    label={`${item.id}${exists ? ` — ${t('ui.intent_id_already_exists')}` : ''}`}
                                />
                            );
                        })}
                    </Stack>
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setImportDraft(undefined)}>{t('ui.cancel')}</Button>
                    <Button
                        disabled={busy || !selectedImportIds.length}
                        onClick={() => void importSelected()}
                    >
                        {t('ui.import_selected')}
                    </Button>
                </DialogActions>
            </Dialog>
            <Snackbar
                open={!!error}
                autoHideDuration={8000}
                onClose={() => setError('')}
            >
                <Alert
                    severity="error"
                    onClose={() => setError('')}
                >
                    {error}
                </Alert>
            </Snackbar>
            <Snackbar
                open={!!notice}
                autoHideDuration={5000}
                onClose={() => setNotice('')}
            >
                <Alert
                    severity="success"
                    onClose={() => setNotice('')}
                >
                    {notice}
                </Alert>
            </Snackbar>
        </Box>
    );
}

const emptyIntent = (): IntentDefinition => ({
    id: '',
    source: 'user',
    enabled: true,
    utterances: {},
    action: { kind: 'capability', operation: 'turnOn' },
});

const emptySendToAction = (): SendToIntentAction => ({
    kind: 'sendTo',
    instance: '',
    command: '',
    payloadTemplate: {},
    parameters: [],
    extractionPatterns: {},
});

/** A built-in intent, to read only: its examples in every language, the language of the admin first. */
function SystemIntentView({ intent, language }: { intent: IntentDefinition; language: Language }): React.JSX.Element {
    const t = labels(language);
    const languages = [language, ...languageOptions.map(item => item.code).filter(code => code !== language)].filter(
        code => (intent.utterances[code] ?? []).length > 0,
    );
    return (
        <Card
            variant="outlined"
            sx={{ flex: 2 }}
        >
            <CardContent>
                <Stack spacing={2}>
                    <Typography variant="h6">
                        {t('ui.system_intent')}: {intent.id}
                    </Typography>
                    <Alert severity="info">{t('ui.system_intent_read_only')}</Alert>
                    {languages.map(code => (
                        <Box key={code}>
                            <Typography variant="subtitle1">
                                {languageName(code)} · {(intent.utterances[code] ?? []).length} {t('ui.examples')}
                            </Typography>
                            <Box
                                component="ul"
                                sx={{ my: 0.5, pl: 3 }}
                            >
                                {(intent.utterances[code] ?? []).map((example, index) => (
                                    <Typography
                                        key={index}
                                        component="li"
                                        variant="body2"
                                    >
                                        {example}
                                    </Typography>
                                ))}
                            </Box>
                        </Box>
                    ))}
                </Stack>
            </CardContent>
        </Card>
    );
}

function IntentEditor({
    intents,
    language,
    onSave,
    onDelete,
}: {
    intents: IntentDefinition[];
    language: Language;
    onSave: (intent: IntentDefinition) => Promise<void>;
    onDelete: (id: string) => Promise<void>;
}): React.JSX.Element {
    const t = labels(language);
    const [draft, setDraft] = useState<IntentDefinition>(emptyIntent);
    const [exampleRows, setExampleRows] = useState<LanguageRow[]>(() => rowsFromValues({}, language));
    const [responseRows, setResponseRows] = useState<LanguageRow[]>(() => rowsFromValues({}, language));
    const [payloadText, setPayloadText] = useState('{}');
    const [payloadError, setPayloadError] = useState('');
    const [editingId, setEditingId] = useState<string>();
    const [error, setError] = useState('');
    const [confirmDelete, setConfirmDelete] = useState(false);
    // a system intent shown instead of the editor
    const [viewing, setViewing] = useState<IntentDefinition>();
    const action = draft.action ?? { kind: 'capability' as const, operation: 'turnOn' as const };
    useEffect(() => {
        setExampleRows(
            rowsFromValues(
                Object.fromEntries(
                    languageOptions.map(item => [item.code, (draft.utterances[item.code] ?? []).join('\n')]),
                ),
                language,
            ),
        );
        setResponseRows(rowsFromValues(draft.action?.kind === 'response' ? draft.action.response : {}, language));
    }, [language]);
    const edit = (intent: IntentDefinition, existing = true): void => {
        setViewing(undefined);
        setDraft(structuredClone(intent));
        setExampleRows(
            rowsFromValues(
                Object.fromEntries(
                    languageOptions.map(item => [item.code, (intent.utterances[item.code] ?? []).join('\n')]),
                ),
                language,
            ),
        );
        setResponseRows(rowsFromValues(intent.action?.kind === 'response' ? intent.action.response : {}, language));
        setPayloadText(
            intent.action?.kind === 'sendTo' ? JSON.stringify(intent.action.payloadTemplate, null, 2) : '{}',
        );
        setPayloadError('');
        setEditingId(existing ? intent.id : undefined);
        setError('');
    };
    const duplicate = (intent: IntentDefinition): void => {
        const base = `${intent.id.slice(0, 90)}_copy`;
        let id = base;
        let number = 2;
        while (intents.some(item => item.id === id)) {
            id = `${base}${number++}`;
        }
        edit({ ...structuredClone(intent), id, source: 'user' }, false);
    };
    const changeResponseRows = (rows: LanguageRow[]): void => {
        setResponseRows(rows);
        setDraft(current => ({ ...current, action: { kind: 'response', response: valuesFromRows(rows) } }));
    };
    const changeExampleRows = (rows: LanguageRow[]): void => {
        setExampleRows(rows);
        const selected = new Set(rows.map(row => row.language));
        setDraft(current => ({
            ...current,
            utterances: Object.fromEntries(
                Object.entries(valuesFromRows(rows)).map(([code, value]) => [code, (value ?? '').split('\n')]),
            ),
            action:
                current.action?.kind === 'sendTo'
                    ? {
                          ...current.action,
                          parameters: current.action.parameters.map(parameter => ({
                              ...parameter,
                              prompt: Object.fromEntries(
                                  Object.entries(parameter.prompt).filter(([code]) => selected.has(code as Language)),
                              ),
                          })),
                          extractionPatterns: Object.fromEntries(
                              Object.entries(current.action.extractionPatterns ?? {}).filter(([code]) =>
                                  selected.has(code as Language),
                              ),
                          ),
                      }
                    : current.action,
        }));
    };
    const save = async (): Promise<void> => {
        try {
            if (payloadError) {
                throw new Error(payloadError);
            }
            const normalized = normalizeIntentDraft(draft);
            validateIntentDraft(normalized);
            if (!editingId && intents.some(item => item.id === normalized.id)) {
                throw new Error(t('error.intent_id_exists'));
            }
            await onSave(normalized);
            setDraft(normalized);
            setEditingId(normalized.id);
            setError('');
        } catch (error) {
            setError(displayError(error));
        }
    };
    return (
        <Stack
            direction={{ xs: 'column', md: 'row' }}
            spacing={2}
        >
            <Box sx={{ minWidth: { md: 250 }, flex: 1 }}>
                <Button
                    variant="outlined"
                    onClick={() => edit(emptyIntent(), false)}
                    sx={{ mb: 2 }}
                >
                    {t('ui.new_intent')}
                </Button>
                <Typography variant="subtitle1">{t('ui.system_intents')}</Typography>
                {intents
                    .filter(item => item.source === 'system')
                    .map(item => (
                        <Button
                            key={item.id}
                            color={viewing?.id === item.id ? 'primary' : 'inherit'}
                            onClick={() => setViewing(item)}
                            sx={{ display: 'flex', justifyContent: 'flex-start', textTransform: 'none' }}
                        >
                            {item.id} · {(item.utterances[language] ?? []).length} {t('ui.examples')}
                        </Button>
                    ))}
                <Divider sx={{ my: 2 }} />
                <Typography variant="subtitle1">{t('ui.custom_intents')}</Typography>
                {intents
                    .filter(item => item.source === 'user')
                    .map(item => (
                        <Stack
                            key={item.id}
                            direction="row"
                            sx={{ alignItems: 'center' }}
                        >
                            <Button onClick={() => edit(item)}>{item.id}</Button>
                            <Tooltip title={t('ui.duplicate_intent')}>
                                <IconButton
                                    size="small"
                                    aria-label={`${t('ui.duplicate_intent')}: ${item.id}`}
                                    onClick={() => duplicate(item)}
                                >
                                    <ContentCopyIcon fontSize="small" />
                                </IconButton>
                            </Tooltip>
                        </Stack>
                    ))}
            </Box>
            {viewing ? (
                <SystemIntentView
                    intent={viewing}
                    language={language}
                />
            ) : (
                <Card
                    variant="outlined"
                    sx={{ flex: 2 }}
                >
                    <CardContent>
                        <Stack spacing={2}>
                            <Typography variant="h6">{t('ui.edit_intent')}</Typography>
                            <ClearableTextField
                                label="ID"
                                clearLabel={t('ui.clear_field')}
                                value={draft.id}
                                disabled={intents.some(item => item.source === 'user' && item.id === draft.id)}
                                onChange={event => setDraft({ ...draft, id: event.target.value })}
                                helperText={t('ui.unique_id_e_g_mylight')}
                            />
                            <FormControlLabel
                                label={t('ui.enabled')}
                                control={
                                    <Switch
                                        checked={draft.enabled}
                                        onChange={event => setDraft({ ...draft, enabled: event.target.checked })}
                                    />
                                }
                            />
                            <LanguageValueTable
                                rows={exampleRows}
                                onChange={changeExampleRows}
                                languageHeader={t('ui.language')}
                                valueHeader={t('ui.training_examples_one_per_line')}
                                valueLabel={t('ui.training_examples_one_per_line')}
                                addLabel={t('ui.add_language')}
                                removeLabel={t('ui.remove_language')}
                                clearLabel={t('ui.clear_field')}
                                multiline
                                minRows={4}
                                fullWidth
                            />
                            <TextField
                                select
                                label={t('ui.action_type')}
                                value={action.kind}
                                onChange={event => {
                                    setPayloadError('');
                                    if (event.target.value === 'sendTo') {
                                        setPayloadText('{}');
                                    }
                                    setDraft({
                                        ...draft,
                                        action:
                                            event.target.value === 'response'
                                                ? { kind: 'response', response: valuesFromRows(responseRows) }
                                                : event.target.value === 'sendTo'
                                                  ? emptySendToAction()
                                                  : { kind: 'capability', operation: 'turnOn' },
                                    });
                                }}
                            >
                                <MenuItem value="capability">{t('ui.device_action')}</MenuItem>
                                <MenuItem value="response">{t('ui.response_template')}</MenuItem>
                                <MenuItem value="sendTo">{t('ui.sendto_action')}</MenuItem>
                            </TextField>
                            {action.kind === 'capability' ? (
                                <TextField
                                    select
                                    label={t('ui.operation')}
                                    value={action.operation}
                                    onChange={event =>
                                        setDraft({
                                            ...draft,
                                            action: { kind: 'capability', operation: event.target.value as ActionKind },
                                        })
                                    }
                                >
                                    {operationOptions.map(item => (
                                        <MenuItem
                                            value={item}
                                            key={item}
                                        >
                                            {actionName(item, language)}
                                        </MenuItem>
                                    ))}
                                </TextField>
                            ) : action.kind === 'response' ? (
                                <LanguageValueTable
                                    rows={responseRows}
                                    onChange={changeResponseRows}
                                    languageHeader={t('ui.language')}
                                    valueHeader={t('ui.response_template')}
                                    valueLabel={t('ui.response_text')}
                                    addLabel={t('ui.add_language')}
                                    removeLabel={t('ui.remove_language')}
                                    clearLabel={t('ui.clear_field')}
                                />
                            ) : (
                                <Stack spacing={2}>
                                    <ClearableTextField
                                        label={t('ui.sendto_instance')}
                                        clearLabel={t('ui.clear_field')}
                                        value={action.instance}
                                        onChange={event =>
                                            setDraft({ ...draft, action: { ...action, instance: event.target.value } })
                                        }
                                    />
                                    <ClearableTextField
                                        label={t('ui.sendto_command')}
                                        clearLabel={t('ui.clear_field')}
                                        value={action.command}
                                        helperText={t('ui.sendto_command_help')}
                                        onChange={event =>
                                            setDraft({ ...draft, action: { ...action, command: event.target.value } })
                                        }
                                    />
                                    {/^javascript\.\d+$/.test(action.instance) &&
                                        action.command &&
                                        action.command !== 'toScript' && (
                                            <Alert severity="warning">
                                                {t('ui.sendto_javascript_command_warning')}
                                            </Alert>
                                        )}
                                    <ClearableTextField
                                        label={t('ui.sendto_payload')}
                                        clearLabel={t('ui.clear_field')}
                                        multiline
                                        minRows={7}
                                        value={payloadText}
                                        error={!!payloadError}
                                        helperText={payloadError || t('ui.sendto_placeholder_help')}
                                        onChange={event => {
                                            const value = event.target.value;
                                            setPayloadText(value);
                                            try {
                                                const parsed: unknown = JSON.parse(value);
                                                setPayloadError('');
                                                setDraft(current => ({
                                                    ...current,
                                                    action: { ...action, payloadTemplate: parsed },
                                                }));
                                            } catch {
                                                setPayloadError(t('ui.sendto_invalid_json'));
                                            }
                                        }}
                                    />
                                    <Typography variant="subtitle2">{t('ui.sendto_parameters')}</Typography>
                                    {action.parameters.map((parameter, index) => (
                                        <Card
                                            key={index}
                                            variant="outlined"
                                        >
                                            <CardContent>
                                                <Stack spacing={1}>
                                                    <Stack
                                                        direction={{ xs: 'column', sm: 'row' }}
                                                        spacing={1}
                                                    >
                                                        <ClearableTextField
                                                            label={t('ui.sendto_parameter_name')}
                                                            clearLabel={t('ui.clear_field')}
                                                            value={parameter.name}
                                                            onChange={event =>
                                                                setDraft({
                                                                    ...draft,
                                                                    action: {
                                                                        ...action,
                                                                        parameters: action.parameters.map(
                                                                            (item, position) =>
                                                                                position === index
                                                                                    ? {
                                                                                          ...item,
                                                                                          name: event.target.value,
                                                                                      }
                                                                                    : item,
                                                                        ),
                                                                    },
                                                                })
                                                            }
                                                        />
                                                        <TextField
                                                            select
                                                            label={t('ui.sendto_parameter_type')}
                                                            value={parameter.type}
                                                            onChange={event =>
                                                                setDraft({
                                                                    ...draft,
                                                                    action: {
                                                                        ...action,
                                                                        parameters: action.parameters.map(
                                                                            (item, position) =>
                                                                                position === index
                                                                                    ? {
                                                                                          ...item,
                                                                                          type: event.target.value as
                                                                                              'string' | 'number',
                                                                                      }
                                                                                    : item,
                                                                        ),
                                                                    },
                                                                })
                                                            }
                                                        >
                                                            <MenuItem value="string">String</MenuItem>
                                                            <MenuItem value="number">Number</MenuItem>
                                                        </TextField>
                                                        <Button
                                                            onClick={() =>
                                                                setDraft({
                                                                    ...draft,
                                                                    action: {
                                                                        ...action,
                                                                        parameters: action.parameters.filter(
                                                                            (_, position) => position !== index,
                                                                        ),
                                                                    },
                                                                })
                                                            }
                                                        >
                                                            {t('ui.sendto_remove_parameter')}
                                                        </Button>
                                                    </Stack>
                                                    {exampleRows.map(row => (
                                                        <ClearableTextField
                                                            key={row.language}
                                                            label={`${t('ui.sendto_prompt')} (${languageName(row.language)})`}
                                                            clearLabel={t('ui.clear_field')}
                                                            value={parameter.prompt[row.language] ?? ''}
                                                            onChange={event =>
                                                                setDraft({
                                                                    ...draft,
                                                                    action: {
                                                                        ...action,
                                                                        parameters: action.parameters.map(
                                                                            (entry, position) =>
                                                                                position === index
                                                                                    ? {
                                                                                          ...entry,
                                                                                          prompt: {
                                                                                              ...entry.prompt,
                                                                                              [row.language]:
                                                                                                  event.target.value,
                                                                                          },
                                                                                      }
                                                                                    : entry,
                                                                        ),
                                                                    },
                                                                })
                                                            }
                                                        />
                                                    ))}
                                                </Stack>
                                            </CardContent>
                                        </Card>
                                    ))}
                                    <Button
                                        startIcon={<AddCircleOutlinedIcon />}
                                        onClick={() =>
                                            setDraft({
                                                ...draft,
                                                action: {
                                                    ...action,
                                                    parameters: [
                                                        ...action.parameters,
                                                        { name: '', type: 'string', prompt: {} },
                                                    ],
                                                },
                                            })
                                        }
                                    >
                                        {t('ui.sendto_add_parameter')}
                                    </Button>
                                    {action.parameters.length > 0 &&
                                        exampleRows.map(row => (
                                            <ClearableTextField
                                                key={row.language}
                                                multiline
                                                minRows={3}
                                                label={`${t('ui.sendto_patterns')} (${languageName(row.language)})`}
                                                clearLabel={t('ui.clear_field')}
                                                helperText={t('ui.sendto_patterns_help')}
                                                value={(action.extractionPatterns?.[row.language] ?? []).join('\n')}
                                                onChange={event =>
                                                    setDraft({
                                                        ...draft,
                                                        action: {
                                                            ...action,
                                                            extractionPatterns: {
                                                                ...action.extractionPatterns,
                                                                [row.language]: event.target.value
                                                                    .split('\n')
                                                                    .map(line => line.trim())
                                                                    .filter(Boolean),
                                                            },
                                                        },
                                                    })
                                                }
                                            />
                                        ))}
                                </Stack>
                            )}
                            {error && <Alert severity="error">{error}</Alert>}
                            <Alert severity="info">
                                {t('ui.saving_changes_training_data_the_active_model_stays_in_place_unt')}
                            </Alert>
                            <Stack
                                direction="row"
                                spacing={1}
                            >
                                <Button
                                    variant="contained"
                                    onClick={() => void save()}
                                >
                                    {t('ui.save')}
                                </Button>
                                {intents.some(item => item.source === 'user' && item.id === draft.id) && (
                                    <Button
                                        color="error"
                                        onClick={() => setConfirmDelete(true)}
                                    >
                                        {t('ui.delete')}
                                    </Button>
                                )}
                            </Stack>
                        </Stack>
                    </CardContent>
                </Card>
            )}
            <Dialog
                open={confirmDelete}
                onClose={() => setConfirmDelete(false)}
            >
                <DialogTitle>{t('ui.delete_intent')}</DialogTitle>
                <DialogContent>{draft.id}</DialogContent>
                <DialogActions>
                    <Button onClick={() => setConfirmDelete(false)}>{t('ui.cancel')}</Button>
                    <Button
                        color="error"
                        onClick={() => {
                            void onDelete(draft.id);
                            setConfirmDelete(false);
                            edit(emptyIntent(), false);
                        }}
                    >
                        {t('ui.delete')}
                    </Button>
                </DialogActions>
            </Dialog>
        </Stack>
    );
}

function TrainingPage({
    training,
    language,
    busy,
    onTrain,
    onRollback,
}: {
    training: Training;
    language: Language;
    busy: boolean;
    onTrain: () => Promise<void>;
    onRollback: () => Promise<void>;
}): React.JSX.Element {
    const t = labels(language);
    const [confirmRollback, setConfirmRollback] = useState(false);
    return (
        <Card variant="outlined">
            <CardContent>
                <Stack spacing={2}>
                    <Typography variant="h6">{t('ui.model_training')}</Typography>
                    <Typography>
                        {t('ui.status')}: {training.status}
                    </Typography>
                    <Typography>
                        {t('ui.model_version')}: {training.version ?? training.modelVersion ?? '—'}
                    </Typography>
                    <Typography>
                        {t('ui.regression')}: {training.regressionPassed ?? '—'} / {training.regressionTotal ?? '—'}
                    </Typography>
                    {training.error && <Alert severity="error">{training.error}</Alert>}
                    {training.status === 'running' && <LinearProgressFallback language={language} />}
                    <Stack
                        direction="row"
                        spacing={1}
                    >
                        <Button
                            variant="contained"
                            disabled={busy || training.status === 'running'}
                            onClick={() => void onTrain()}
                        >
                            {t('ui.start_training')}
                        </Button>
                        <Button
                            variant="outlined"
                            disabled={busy || training.status === 'running'}
                            onClick={() => setConfirmRollback(true)}
                        >
                            {t('ui.activate_previous_model')}
                        </Button>
                    </Stack>
                    <Alert severity="info">
                        {t('ui.training_runs_in_the_background_the_active_model_changes_only_af')}
                    </Alert>
                    <Dialog
                        open={confirmRollback}
                        onClose={() => setConfirmRollback(false)}
                    >
                        <DialogTitle>{t('ui.roll_back_model')}</DialogTitle>
                        <DialogActions>
                            <Button onClick={() => setConfirmRollback(false)}>{t('ui.cancel')}</Button>
                            <Button
                                onClick={() => {
                                    void onRollback();
                                    setConfirmRollback(false);
                                }}
                            >
                                {t('ui.roll_back')}
                            </Button>
                        </DialogActions>
                    </Dialog>
                </Stack>
            </CardContent>
        </Card>
    );
}

function LinearProgressFallback({ language }: { language: Language }): React.JSX.Element {
    return (
        <Stack
            direction="row"
            spacing={1}
            sx={{ alignItems: 'center' }}
        >
            <CircularProgress size={18} />
            <Typography variant="body2">{labels(language)('ui.training_in_progress')}</Typography>
        </Stack>
    );
}

function TestLab({ api, language }: { api: AdminApi; language: Language }): React.JSX.Element {
    const t = labels(language);
    const [text, setText] = useState('');
    const [selectedLanguage, setSelectedLanguage] = useStoredState<Language>(
        'testLabLanguage',
        language,
        (value): value is Language => languageOptions.some(item => item.code === value),
    );
    const [mode, setMode] = useState<'analyze' | 'execute'>('analyze');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<CommandResult>();
    const [messages, setMessages] = useState<Array<{ id: string; role: 'user' | 'system'; text: string }>>([]);
    const chatRef = useRef<HTMLDivElement>(null);
    const [sessionId, setSessionId] = useState(createBrowserId);
    const [sessions, setSessions] = useState<TestLabSessionSummary[]>([]);
    const [historySession, setHistorySession] = useState<TestLabSession>();
    const [historyIndex, setHistoryIndex] = useState(0);
    const visibleMessages = historySession
        ? historySession.exchanges.flatMap(exchange => [
              { id: `${exchange.result.requestId}-user`, role: 'user' as const, text: exchange.request.text },
              { id: `${exchange.result.requestId}-system`, role: 'system' as const, text: exchange.result.response },
          ])
        : messages;
    const visibleResult = historySession ? historySession.exchanges[historyIndex]?.result : result;

    useEffect(() => {
        void api
            .call<{ sessions: TestLabSessionSummary[] }>('listTestLabSessions')
            .then(data => setSessions(data.sessions))
            .catch(problem => setError(displayError(problem)));
    }, [api]);

    useEffect(() => {
        if (chatRef.current) {
            chatRef.current.scrollTop = chatRef.current.scrollHeight;
        }
    }, [visibleMessages.length, historySession]);

    async function openSession(id: string): Promise<void> {
        if (!id) {
            setHistorySession(undefined);
            return;
        }
        try {
            const data = await api.call<{ session?: TestLabSession }>('getTestLabSession', { sessionId: id });
            setHistorySession(data.session);
            setHistoryIndex(Math.max(0, (data.session?.exchanges.length ?? 1) - 1));
        } catch (problem) {
            setError(displayError(problem));
        }
    }

    function startSession(): void {
        setSessionId(createBrowserId());
        setHistorySession(undefined);
        setMessages([]);
        setResult(undefined);
        setText('');
    }

    async function submit(selection?: string): Promise<void> {
        setBusy(true);
        setError('');
        try {
            const answerText = selection
                ? (result?.clarification?.options?.find(item => item.id === selection)?.label ?? selection)
                : text.trim();
            if (!answerText || answerText.length > 1000) {
                throw new Error(t('error.text_length'));
            }
            setMessages(previous => [...previous, { id: createBrowserId(), role: 'user', text: answerText }]);
            const response = await api.call<CommandResult>('processTestLab', {
                requestId: createBrowserId(),
                sessionId,
                text: answerText,
                language: selectedLanguage,
                mode,
                ...(result?.clarification ? { clarificationId: result.clarification.id } : {}),
                ...(selection ? { selection } : {}),
            });
            setResult(response);
            setMessages(previous => [...previous, { id: createBrowserId(), role: 'system', text: response.response }]);
            setText('');
            if (response.historyError) {
                setError(t('ui.history_save_failed'));
            } else {
                void api
                    .call<{ sessions: TestLabSessionSummary[] }>('listTestLabSessions')
                    .then(saved => setSessions(saved.sessions))
                    .catch(problem => setError(displayError(problem)));
            }
        } catch (error) {
            setError(displayError(error));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card variant="outlined">
            <CardContent>
                <Stack spacing={2}>
                    <Typography variant="h6">{t('ui.test_lab')}</Typography>
                    <Stack
                        direction={{ xs: 'column', sm: 'row' }}
                        spacing={1}
                        sx={{ alignItems: { sm: 'center' } }}
                    >
                        <TextField
                            select
                            size="small"
                            label={t('ui.session_history')}
                            value={historySession?.id ?? ''}
                            onChange={event => void openSession(event.target.value)}
                            sx={{ minWidth: 300, maxWidth: 520 }}
                        >
                            <MenuItem value="">{t('ui.current_session')}</MenuItem>
                            {sessions.map(session => (
                                <MenuItem
                                    key={session.id}
                                    value={session.id}
                                >
                                    {session.source === 'sendTo'
                                        ? `${t('ui.history_source_sendto')}${session.caller ? ` (${session.caller})` : ''}`
                                        : t('ui.history_source_testlab')}{' '}
                                    · {new Date(session.startedAt).toLocaleString(selectedLanguage)} ·{' '}
                                    {session.firstText.slice(0, 60)}
                                </MenuItem>
                            ))}
                        </TextField>
                        <Button
                            onClick={startSession}
                            disabled={busy}
                        >
                            {t('ui.new_session')}
                        </Button>
                        {historySession && (
                            <Button
                                color="error"
                                onClick={() =>
                                    void api
                                        .call('deleteTestLabSession', { sessionId: historySession.id })
                                        .then(() => {
                                            setSessions(current =>
                                                current.filter(item => item.id !== historySession.id),
                                            );
                                            setHistorySession(undefined);
                                        })
                                        .catch(problem => setError(displayError(problem)))
                                }
                            >
                                {t('ui.delete_session')}
                            </Button>
                        )}
                    </Stack>
                    <Box
                        ref={chatRef}
                        role="log"
                        aria-live="polite"
                        aria-label={t('ui.conversation')}
                        sx={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 1.5,
                            minHeight: 220,
                            maxHeight: 420,
                            overflowY: 'auto',
                            p: 2,
                            border: '1px solid',
                            borderColor: 'divider',
                            borderRadius: 2,
                            bgcolor: 'background.default',
                        }}
                    >
                        {visibleMessages.length === 0 ? (
                            <Typography
                                variant="body2"
                                color="text.secondary"
                            >
                                {t('ui.no_messages_yet')}
                            </Typography>
                        ) : (
                            visibleMessages.map(message => (
                                <Box
                                    key={message.id}
                                    aria-label={`${message.role === 'user' ? t('ui.you') : t('ui.system')}: ${message.text}`}
                                    sx={{
                                        alignSelf: message.role === 'user' ? 'flex-end' : 'flex-start',
                                        maxWidth: 'min(82%, 640px)',
                                        px: 2,
                                        py: 1.25,
                                        borderRadius: 2,
                                        borderTopRightRadius: message.role === 'user' ? 0.5 : 2,
                                        borderTopLeftRadius: message.role === 'system' ? 0.5 : 2,
                                        bgcolor: message.role === 'user' ? 'primary.main' : 'action.hover',
                                        color: message.role === 'user' ? 'primary.contrastText' : 'text.primary',
                                    }}
                                >
                                    <Typography
                                        variant="body2"
                                        sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                                    >
                                        {message.text}
                                    </Typography>
                                </Box>
                            ))
                        )}
                    </Box>
                    {historySession && (
                        <Stack
                            direction="row"
                            spacing={1}
                            sx={{ flexWrap: 'wrap' }}
                        >
                            {historySession.exchanges.map((exchange, index) => (
                                <Button
                                    key={exchange.result.requestId}
                                    size="small"
                                    variant={index === historyIndex ? 'contained' : 'outlined'}
                                    onClick={() => setHistoryIndex(index)}
                                >
                                    {index + 1}. {exchange.request.text.slice(0, 40)}
                                </Button>
                            ))}
                        </Stack>
                    )}
                    {!historySession && (
                        <ClearableTextField
                            label={result?.clarification ? t('ui.answer') : t('ui.command')}
                            clearLabel={t('ui.clear_field')}
                            multiline
                            minRows={2}
                            disabled={busy}
                            value={text}
                            onChange={event => setText(event.target.value)}
                            onKeyDown={event => {
                                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                                    event.preventDefault();
                                    if (!busy && text.trim()) {
                                        void submit();
                                    }
                                }
                            }}
                            slotProps={{ htmlInput: { maxLength: 1000 } }}
                        />
                    )}
                    {!historySession && (
                        <Stack
                            direction={{ xs: 'column', sm: 'row' }}
                            spacing={2}
                            sx={{ alignItems: { sm: 'center' } }}
                        >
                            <TextField
                                select
                                size="small"
                                label={t('ui.language')}
                                disabled={busy}
                                value={selectedLanguage}
                                onChange={event => {
                                    setSelectedLanguage(event.target.value);
                                    setResult(undefined);
                                }}
                                sx={{ minWidth: 140 }}
                            >
                                {languageOptions.map(item => (
                                    <MenuItem
                                        key={item.code}
                                        value={item.code}
                                    >
                                        {item.name}
                                    </MenuItem>
                                ))}
                            </TextField>
                            <FormControlLabel
                                label={t('ui.execute')}
                                control={
                                    <Switch
                                        checked={mode === 'execute'}
                                        disabled={busy}
                                        onChange={event => {
                                            setMode(event.target.checked ? 'execute' : 'analyze');
                                            setResult(undefined);
                                        }}
                                    />
                                }
                            />
                            {result?.clarification && (
                                <Button
                                    variant="outlined"
                                    disabled={busy}
                                    onClick={() => {
                                        setResult(undefined);
                                        setText('');
                                    }}
                                >
                                    {t('ui.new_request')}
                                </Button>
                            )}
                        </Stack>
                    )}
                    {!historySession && mode === 'execute' && (
                        <Alert severity="warning">{t('ui.execution_uses_only_approved_actions')}</Alert>
                    )}
                    {busy && <CircularProgress size={24} />}
                    {error && <Alert severity="error">{error}</Alert>}
                    {visibleResult && (
                        <Box>
                            <Alert
                                severity={
                                    visibleResult.status === 'success'
                                        ? 'success'
                                        : visibleResult.status === 'clarification' ||
                                            visibleResult.status === 'cancelled'
                                          ? 'info'
                                          : 'warning'
                                }
                            >
                                {visibleResult.response} {visibleResult.errorCode ? `(${visibleResult.errorCode})` : ''}
                            </Alert>
                            <Stack
                                direction="row"
                                spacing={1}
                                sx={{ mt: 2, flexWrap: 'wrap' }}
                            >
                                <Chip label={`${t('ui.intent')}: ${visibleResult.intent ?? '—'}`} />
                                <Chip label={`${t('ui.confidence')}: ${visibleResult.confidence?.toFixed(3) ?? '—'}`} />
                                <Chip label={`${t('ui.model')}: ${visibleResult.modelVersion ?? '—'}`} />
                            </Stack>
                            {(visibleResult.analysis?.candidates ?? visibleResult.candidates)?.length ? (
                                <Typography sx={{ mt: 2 }}>
                                    {t('ui.device_candidates')}:{' '}
                                    {(visibleResult.analysis?.candidates ?? visibleResult.candidates ?? [])
                                        .map(
                                            item =>
                                                `${item.deviceId} (${item.score.toFixed(2)}: ${item.reasons.map(reason => candidateReason(reason, selectedLanguage)).join(', ')})`,
                                        )
                                        .join(', ')}
                                </Typography>
                            ) : null}
                            {visibleResult.analysis?.alternatives?.length ? (
                                <Typography sx={{ mt: 1 }}>
                                    {t('ui.intent_ranking')}:{' '}
                                    {visibleResult.analysis.alternatives
                                        .slice(0, 5)
                                        .map(item => `${item.intent} (${item.confidence.toFixed(2)})`)
                                        .join(', ')}
                                </Typography>
                            ) : null}
                            {visibleResult.analysis?.entities?.length ? (
                                <Typography sx={{ mt: 1 }}>
                                    {t('ui.entities')}:{' '}
                                    {visibleResult.analysis.entities
                                        .map(item => `${item.type}=${item.value}`)
                                        .join(', ')}
                                </Typography>
                            ) : null}
                            {visibleResult.analysis?.devices?.length ? (
                                <Box sx={{ mt: 2, overflowX: 'auto' }}>
                                    <Typography variant="subtitle2">{t('ui.recognized_devices')}</Typography>
                                    <Table size="small">
                                        <TableHead>
                                            <TableRow>
                                                <TableCell>{t('ui.device')}</TableCell>
                                                <TableCell>{t('ui.device_name_mentioned')}</TableCell>
                                                <TableCell>{t('ui.room_match')}</TableCell>
                                            </TableRow>
                                        </TableHead>
                                        <TableBody>
                                            {visibleResult.analysis.devices.map(item => (
                                                <TableRow key={item.deviceId}>
                                                    <TableCell>
                                                        {item.deviceName}
                                                        <Typography
                                                            variant="caption"
                                                            sx={{ display: 'block' }}
                                                            color="text.secondary"
                                                        >
                                                            {item.deviceId}
                                                        </Typography>
                                                    </TableCell>
                                                    <TableCell>
                                                        {item.nameMatched
                                                            ? t('ui.yes')
                                                            : item.fuzzyNameMatched
                                                              ? t('ui.similar')
                                                              : t('ui.no')}
                                                    </TableCell>
                                                    <TableCell>
                                                        {item.roomMatched === undefined
                                                            ? '—'
                                                            : item.roomMatched
                                                              ? t('ui.yes')
                                                              : t('ui.no')}
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </Box>
                            ) : null}
                            {visibleResult.analysis?.functions?.length ? (
                                <Box sx={{ mt: 2, overflowX: 'auto' }}>
                                    <Typography variant="subtitle2">{t('ui.recognized_functions')}</Typography>
                                    <Table size="small">
                                        <TableHead>
                                            <TableRow>
                                                <TableCell>{t('ui.device')}</TableCell>
                                                <TableCell>{t('ui.function')}</TableCell>
                                                <TableCell>{t('ui.mentioned')}</TableCell>
                                                <TableCell>{t('ui.room_match')}</TableCell>
                                            </TableRow>
                                        </TableHead>
                                        <TableBody>
                                            {visibleResult.analysis.functions.map(item => (
                                                <TableRow key={`${item.deviceId}:${item.functionId}`}>
                                                    <TableCell>
                                                        {item.deviceName}
                                                        <Typography
                                                            variant="caption"
                                                            sx={{ display: 'block' }}
                                                            color="text.secondary"
                                                        >
                                                            {item.deviceId}
                                                        </Typography>
                                                    </TableCell>
                                                    <TableCell>
                                                        {item.name}
                                                        <Typography
                                                            variant="caption"
                                                            sx={{ display: 'block' }}
                                                            color="text.secondary"
                                                        >
                                                            {item.functionId}
                                                        </Typography>
                                                    </TableCell>
                                                    <TableCell>{item.mentioned ? t('ui.yes') : t('ui.no')}</TableCell>
                                                    <TableCell>
                                                        {item.roomMatched === undefined
                                                            ? '—'
                                                            : item.roomMatched
                                                              ? t('ui.yes')
                                                              : t('ui.no')}
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </Box>
                            ) : null}
                            {visibleResult.analysis?.dataPoints?.length ? (
                                <Box sx={{ mt: 2, overflowX: 'auto' }}>
                                    <Typography variant="subtitle2">{t('ui.recognized_data_points')}</Typography>
                                    <Table size="small">
                                        <TableHead>
                                            <TableRow>
                                                <TableCell>{t('ui.device')}</TableCell>
                                                <TableCell>{t('ui.data_point')}</TableCell>
                                                <TableCell>{t('ui.role')}</TableCell>
                                                <TableCell>{t('ui.name_mentioned')}</TableCell>
                                                <TableCell>{t('ui.domain_match')}</TableCell>
                                                <TableCell>{t('ui.action_approved')}</TableCell>
                                                <TableCell>{t('ui.room_match')}</TableCell>
                                                <TableCell>{t('ui.selected')}</TableCell>
                                            </TableRow>
                                        </TableHead>
                                        <TableBody>
                                            {visibleResult.analysis.dataPoints.map(item => (
                                                <TableRow key={item.stateId}>
                                                    <TableCell>
                                                        {item.deviceName}
                                                        <Typography
                                                            variant="caption"
                                                            sx={{ display: 'block' }}
                                                            color="text.secondary"
                                                        >
                                                            {item.deviceId}
                                                        </Typography>
                                                    </TableCell>
                                                    <TableCell>
                                                        {item.name}
                                                        <Typography
                                                            variant="caption"
                                                            sx={{ display: 'block' }}
                                                            color="text.secondary"
                                                        >
                                                            {item.stateId}
                                                        </Typography>
                                                    </TableCell>
                                                    <TableCell>
                                                        {item.role ?? item.kind} · {item.readable ? 'R' : '–'}
                                                        {item.writable ? 'W' : '–'}
                                                    </TableCell>
                                                    <TableCell>{item.nameMatched ? t('ui.yes') : t('ui.no')}</TableCell>
                                                    <TableCell>
                                                        {item.domainMatched ? t('ui.yes') : t('ui.no')}
                                                    </TableCell>
                                                    <TableCell>
                                                        {item.actionAllowed ? t('ui.yes') : t('ui.no')}
                                                    </TableCell>
                                                    <TableCell>
                                                        {item.roomMatched === undefined
                                                            ? '—'
                                                            : item.roomMatched
                                                              ? t('ui.yes')
                                                              : t('ui.no')}
                                                    </TableCell>
                                                    <TableCell>
                                                        {visibleResult.analysis?.plan?.stateId === item.stateId
                                                            ? t('ui.yes')
                                                            : t('ui.no')}
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </Box>
                            ) : null}
                            {visibleResult.analysis?.plan && (
                                <Typography sx={{ mt: 1 }}>
                                    {t('ui.planned_access')}: {visibleResult.analysis.plan.operation}{' '}
                                    {visibleResult.analysis.plan.stateId}{' '}
                                    {visibleResult.analysis.plan.value !== undefined
                                        ? `= ${visibleResult.analysis.plan.value}`
                                        : ''}{' '}
                                    · {t('ui.policy')}: {visibleResult.analysis.policyDecision ?? '—'}
                                </Typography>
                            )}
                            {visibleResult.actions?.map(item => (
                                <Typography
                                    key={item.stateId}
                                    sx={{ mt: 1 }}
                                >
                                    {item.stateId}: {item.status}
                                    {item.value !== undefined ? ` = ${item.value}` : ''}
                                </Typography>
                            ))}
                            {!historySession && visibleResult.clarification && (
                                <Stack
                                    direction="row"
                                    spacing={1}
                                    sx={{ mt: 2 }}
                                >
                                    {visibleResult.clarification.options?.map(item => (
                                        <Button
                                            variant="outlined"
                                            key={item.id}
                                            disabled={busy}
                                            onClick={() => void submit(item.id)}
                                        >
                                            {item.label}
                                        </Button>
                                    ))}
                                    {visibleResult.clarification.key === 'value' && (
                                        <ValueAnswer
                                            disabled={busy}
                                            label={t('ui.value')}
                                            clearLabel={t('ui.clear_field')}
                                            onSubmit={value => void submit(value)}
                                        />
                                    )}
                                </Stack>
                            )}
                            <Box
                                component="pre"
                                sx={{ mt: 2, p: 2, bgcolor: 'action.hover', overflowX: 'auto' }}
                            >
                                {JSON.stringify(visibleResult, null, 2)}
                            </Box>
                        </Box>
                    )}
                </Stack>
            </CardContent>
        </Card>
    );
}

function ValueAnswer({
    onSubmit,
    disabled,
    label,
    clearLabel,
}: {
    onSubmit: (value: string) => void;
    disabled: boolean;
    label: string;
    clearLabel: string;
}): React.JSX.Element {
    const [value, setValue] = useState('');
    return (
        <Stack
            direction="row"
            spacing={1}
        >
            <ClearableTextField
                size="small"
                label={label}
                clearLabel={clearLabel}
                disabled={disabled}
                value={value}
                onChange={event => setValue(event.target.value)}
            />
            <Button
                disabled={disabled || !value.trim()}
                onClick={() => onSubmit(value.trim())}
            >
                OK
            </Button>
        </Stack>
    );
}
