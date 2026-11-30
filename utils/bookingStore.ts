// Shared file: the same copy is in the Booking Download, Booking Submission (Booking Amazon)
// and Booking Correction modules. Keep the copies identical.
import { AppCreator } from "./App";

/** UIC backend API that keeps one record per Century VMS booking (per company). */
const API_BASE = "/process/CenturyVmsStatus";

/** Which module saves the booking. */
export type BookingSource = "submission" | "correction" | "download" | "pull";

/** Body of PATCH /process/CenturyVmsStatus/:bookingKey. Parts left out stay as saved. */
export type SaveBookingPayload = {
    source: BookingSource;
    compCd?: string;
    /** Century VMS GetBookingHeader FormDataTable[0]. */
    header?: Record<string, unknown>;
    /** PO items with Century field names (pickApiItemFields); replaces all saved items. */
    items?: Record<string, unknown>[];
    /** Used when the header could not be read. */
    status?: string;
    bookingCreated?: string;
    /** Pull only: the status grid row's last_modified and status these details belong to. */
    gridLastModified?: string;
    gridStatus?: string;
    download?: {
        poItemFile?: string;
        pdfFile?: string;
        success?: boolean;
        message?: string;
    };
    /** Note for the booking's change history. */
    message?: string;
    /** Only update a booking that is already saved; never create one (server answers 404). */
    onlyIfExists?: boolean;
};

type ApiBody = { success?: boolean; message?: string; name?: string; created?: boolean; itemCount?: number | null };

/** Shown when the UIC server does not have the booking details API (older server version). */
export const SERVER_NOT_UPDATED = "The UIC server is running an older version without the booking details API; deploy the latest backend";

/** True when the server answered "no such endpoint" (its version has no such API yet). */
export function isMissingEndpoint(status: number | undefined, body: { name?: string; message?: string } | undefined): boolean {
    return status === 404 && (body?.name === "No Such endpoint" || /endpoint doesn'?t exist/i.test(body?.message || ""));
}

/** Pause before each new try of a request that timed out or failed on the server. */
const RETRY_DELAYS_MS = [2_000, 5_000];

/**
 * True for a failed proxy request worth trying again: a timeout (the engine proxy allows
 * 10 s), no answer, or a server error (5xx, which the proxy throws).
 */
export function isTransientError(err: unknown): boolean {
    const e = err as { isAxiosError?: boolean; response?: { status?: number } } | undefined;
    if (!e?.isAxiosError) return false;
    return !e.response || (e.response.status ?? 0) >= 500;
}

/**
 * Sends a request through the engine proxy and tries it again, up to twice (after 2 s and
 * 5 s), when it times out or the server fails (5xx). Any other answer is returned as it is.
 * Only for requests that may be sent twice: one that timed out may still have been saved.
 */
export async function sendWithRetry<T extends { status?: number }>(send: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        const last = attempt >= RETRY_DELAYS_MS.length;
        try {
            const resp = await send();
            if (last || !(Number(resp?.status) >= 500)) return resp;
        } catch (err) {
            if (last || !isTransientError(err)) throw err;
        }
        await new Promise(res => setTimeout(res, RETRY_DELAYS_MS[attempt]));
    }
}

/**
 * Saves bookings (booking info, PO items, download result) to the UIC backend through the
 * engine proxy. The server creates a booking that is not saved yet.
 *
 * Saving is best-effort: failures never stop the automation. A save that times out or meets
 * a server error is tried again (sendWithRetry); if the first try was saved after all, the
 * booking's change history shows the save twice. The first failure shows one warning in the
 * message table; later failures are only logged.
 */
export class BookingStore {
    private warned = false;
    /** False once any save in this run failed. */
    allSaved = true;
    /** Why the last save failed; empty after a save that worked. */
    lastError = '';

    /**
     * @param app Running app.
     * @param enabled False to save nothing (e.g. test mode).
     * @param failureMessage Warning shown on the first failed save (the reason is added).
     */
    constructor(
        private readonly app: AppCreator,
        private readonly enabled: boolean = true,
        private readonly failureMessage: string = "Couldn't save booking data to the server, so it is visible in this session only."
    ) {}

    private async fail(key: string, reason: string) {
        this.allSaved = false;
        this.lastError = reason;
        console.warn(`[BookingStore] ${key}: ${reason}`);
        if (this.warned) return;
        this.warned = true;
        try {
            await this.app.LocalCom.sendData(undefined, [{
                channel: this.app.LocalCom.progress.channel,
                type: 'w',
                title: 'Not Saved to Server',
                message: `${this.failureMessage} (${key}: ${reason})`
            }]);
        } catch { /* engine unreachable */ }
    }

    /** Saves one booking. Never throws. Returns true when the server saved it. */
    async saveBooking(bookingKey: string, payload: SaveBookingPayload): Promise<boolean> {
        this.lastError = '';
        if (!this.enabled) return false;
        const key = String(bookingKey || '').trim().toUpperCase();
        if (!key) return false;
        const proxy = this.app.LocalCom?.Proxy;
        if (!proxy) return false;

        try {
            const resp = await sendWithRetry(() => proxy.patch(`${API_BASE}/${encodeURIComponent(key)}`, payload));
            const body = (resp?.data ?? {}) as ApiBody;
            if (resp?.status < 400 && body.success === true) {
                console.log(`[BookingStore] ${key}: ${body.message || 'saved'} (${payload.source}, ${body.itemCount ?? '-'} PO items)`);
                return true;
            }
            if (isMissingEndpoint(resp?.status, body)) {
                await this.fail(key, SERVER_NOT_UPDATED);
                return false;
            }
            if (resp?.status === 404 && payload.onlyIfExists) {
                return false; // not saved before and not confirmed by Century: nothing to update
            }
            await this.fail(key, body.message || (resp?.status ? `server returned ${resp.status}` : 'no response'));
        } catch (err) {
            await this.fail(key, err instanceof Error ? err.message : String(err));
        }
        return false;
    }
}
