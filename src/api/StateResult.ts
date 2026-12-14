/** At most this many characters go into the state `output.result`. */
export const MAX_STATE_RESULT = 16_384;

/** Entries each list of an analysis keeps when the result is too large for the state. */
const KEPT_ENTRIES = 10;

/**
 * The result as JSON for the state `output.result`. The analysis of a large installation lists every device of a
 * room and does not fit: then each of its lists keeps its first entries and `omitted` says how many fell away.
 */
export function stateResult(result: unknown, limit = MAX_STATE_RESULT): string {
    const full = JSON.stringify(result);
    if (full.length <= limit || !result || typeof result !== 'object') {
        return full;
    }
    const record = result as Record<string, unknown>;
    const analysis = record.analysis;
    if (!analysis || typeof analysis !== 'object') {
        return full;
    }
    const omitted: Record<string, number> = {};
    const short = Object.fromEntries(
        Object.entries(analysis).map(([key, value]) => {
            if (Array.isArray(value) && value.length > KEPT_ENTRIES) {
                omitted[key] = value.length - KEPT_ENTRIES;
                return [key, value.slice(0, KEPT_ENTRIES)];
            }
            return [key, value];
        }),
    );
    return JSON.stringify({ ...record, analysis: { ...short, omitted } });
}
