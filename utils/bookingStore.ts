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

/**
 * Saves bookings (booking info, PO items, download result) to the UIC backend through the
 * engine proxy. The server creates a booking that is not saved yet.
 *
 * Saving is best-effort: failures never stop the automation. The first failure shows one
 * warning in the message table; later failures are only logged.
 */
export class BookingStore {
    private warned = false;
    /** False once any save in this run failed. */
    allSaved = true;

    /**
     * @param app Running app.
     * @param enabled False to save nothing (e.g. test mode).
     */
    constructor(private readonly app: AppCreator, private readonly enabled: boolean = true) {}

    private async warnOnce(detail: string) {
        this.allSaved = false;
        console.warn(`[BookingStore] ${detail}`);
        if (this.warned) return;
        this.warned = true;
        try {
            await this.app.LocalCom.sendData(undefined, [{
                channel: this.app.LocalCom.progress.channel,
                type: 'w',
                title: 'Not Saved to Server',
                message: `Couldn't save booking data to the server, so it is visible in this session only. (${detail})`
            }]);
        } catch { /* engine unreachable */ }
    }

    /** Saves one booking. Never throws. Returns true when the server saved it. */
    async saveBooking(bookingKey: string, payload: SaveBookingPayload): Promise<boolean> {
        if (!this.enabled) return false;
        const key = String(bookingKey || '').trim().toUpperCase();
        if (!key) return false;
        const proxy = this.app.LocalCom?.Proxy;
        if (!proxy) return false;

        try {
            const resp = await proxy.patch(`${API_BASE}/${encodeURIComponent(key)}`, payload);
            const body = (resp?.data ?? {}) as ApiBody;
            if (resp?.status < 400 && body.success === true) {
                console.log(`[BookingStore] ${key}: ${body.message || 'saved'} (${payload.source}, ${body.itemCount ?? '-'} PO items)`);
                return true;
            }
            if (isMissingEndpoint(resp?.status, body)) {
                await this.warnOnce(`${key}: ${SERVER_NOT_UPDATED}`);
                return false;
            }
            if (resp?.status === 404 && payload.onlyIfExists) {
                return false; // not saved before and not confirmed by Century: nothing to update
            }
            await this.warnOnce(`${key}: ${body.message || (resp?.status ? `server returned ${resp.status}` : 'no response')}`);
        } catch (err) {
            await this.warnOnce(`${key}: ${err instanceof Error ? err.message : String(err)}`);
        }
        return false;
    }
}
