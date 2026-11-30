// Shared file: the same copy is in the Booking Download, Booking Submission (Booking Amazon)
// and Booking Correction modules. Keep the copies identical.
import { AppCreator } from "../utils/App";
import { CenturyAPIProvider } from "../utils/century.api.provider";
import { BookingStore, SaveBookingPayload } from "../utils/bookingStore";
import { fetchBookingHeaderViaApi, BookingHeaderResult } from "./bookingHeaderApi";
import { pickApiItemFields } from "./poItemsApi";

/**
 * A booking's data as read from Century VMS, ready to save to the UIC server.
 * A part that could not be read is left out and its reason added to `errors`.
 */
export type BookingDetails = {
    /** GetBookingHeader FormDataTable[0]. */
    header?: Record<string, unknown>;
    status?: string;
    created?: string;
    /** GetItemDetail rows with the saved fields only (see pickApiItemFields). */
    items?: Record<string, unknown>[];
    errors: string[];
};

/**
 * Reads a booking's header and PO items from Century VMS through its API (no page is
 * opened); both requests run at the same time. Never throws. A booking without PO items
 * gives `items: []`.
 */
export async function fetchBookingDetails(app: AppCreator, bookingKey: string, compCd: string): Promise<BookingDetails> {
    const details: BookingDetails = { errors: [] };
    const key = bookingKey.trim().toUpperCase();

    const readItems = async (): Promise<{ items?: Record<string, unknown>[]; error?: string }> => {
        try {
            if (!compCd) throw new Error('Company code is missing.');
            const api = new CenturyAPIProvider(await app.createSession());
            const res = await api.getItemDetail(key, compCd);
            if (!res.success || !Array.isArray(res.rows)) {
                return { error: `PO items API failed: ${res.message || 'no response'}` };
            }
            const other = res.rows
                .map(r => String(r?.booking_key ?? '').trim().toUpperCase())
                .find(k => k && k !== key);
            if (other) {
                return { error: `PO items API returned items of booking ${other}, not ${key}.` };
            }
            return { items: pickApiItemFields(res.rows) };
        } catch (err: any) {
            return { error: `PO items API failed: ${err?.message || err}` };
        }
    };

    const [headerRes, itemsRes]: [BookingHeaderResult, Awaited<ReturnType<typeof readItems>>] = await Promise.all([
        fetchBookingHeaderViaApi(app, key, compCd),
        readItems(),
    ]);
    if (headerRes.ok === true) {
        details.header = headerRes.header;
        details.status = headerRes.status;
        details.created = headerRes.created;
    } else {
        details.errors.push((headerRes as Extract<BookingHeaderResult, { ok: false }>).message);
    }
    if (itemsRes.error) details.errors.push(itemsRes.error);
    else details.items = itemsRes.items;
    return details;
}

/**
 * Reads a booking from Century VMS (header + PO items) and saves it to the UIC server.
 * Parts that could not be read are not sent, so the saved ones are kept; `fallback.status`
 * and `fallback.bookingCreated` are sent when the header could not be read.
 * Never throws. Returns whether it was saved and what was read.
 */
export async function saveBookingFromCentury(
    app: AppCreator,
    store: BookingStore,
    bookingKey: string,
    compCd: string,
    base: Omit<SaveBookingPayload, 'header' | 'items' | 'compCd'>
): Promise<{ saved: boolean; details: BookingDetails }> {
    const details = await fetchBookingDetails(app, bookingKey, compCd);
    if (details.errors.length > 0) {
        console.warn(`[saveBookingFromCentury] ${bookingKey}: ${details.errors.join(' | ')}`);
    }
    const payload: SaveBookingPayload = {
        ...base,
        compCd: compCd || undefined,
        header: details.header,
        items: details.items,
        status: details.header ? undefined : (base.status || details.status),
        bookingCreated: details.header ? undefined : (base.bookingCreated || details.created),
    };
    const saved = await store.saveBooking(bookingKey, payload);
    return { saved, details };
}
