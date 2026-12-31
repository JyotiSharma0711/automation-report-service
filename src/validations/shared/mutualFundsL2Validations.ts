import { TestResult } from "../../types/payload";

// extractBySpec (src/utils/extract.ts) returns [] rather than undefined when a jsonpath query
// finds nothing (e.g. context.bpp_id on a broadcast `search`, where the BPP is legitimately
// unknown yet). Treat that — and any other "nothing here" shape — as not present, so a
// genuinely-absent field doesn't get compared as if it were a real value.
function normalizeContextField(value: any): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (Array.isArray(value)) return value.length ? String(value[0]) : undefined;
    if (value === "") return undefined;
    return String(value);
}

export function validateMfContextConsistency(
    ctx: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData) return;

    // bpp_id is unknown at broadcast `search` time by design — the gateway fans the request out
    // before any BPP has responded — so it can never legitimately match on_search's bpp_id.
    // Skip that specific pair instead of comparing "intentionally absent" against "now known".
    const fields: string[] = priorAction === "search"
        ? ["bap_id", "domain", "version"]
        : ["bap_id", "bpp_id", "domain", "version"];
    for (const field of fields) {
        const current = normalizeContextField(ctx?.[field]);
        const prior = normalizeContextField(priorData?.[field]);
        if (current !== undefined && prior !== undefined && current !== prior) {
            result.failed.push(
                `[${flowId}] MF-CTX-001: ${field} mismatch between ${currentAction} (${current}) and ${priorAction} (${prior})`
            );
        } else if (current !== undefined && prior !== undefined) {
            result.passed.push(`[${flowId}] MF-CTX-001: ${field} consistent across ${priorAction} → ${currentAction}`);
        }
    }
}

export function validateMfMessageIdMatch(
    ctx: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData) return;

    const currentMsgId = ctx?.message_id;
    const priorMsgId = priorData?.message_id;

    if (currentMsgId && priorMsgId) {
        if (currentMsgId === priorMsgId) {
            result.passed.push(`[${flowId}] MF-CTX-002: message_id matches between ${priorAction} and ${currentAction}`);
        } else {
            result.failed.push(
                `[${flowId}] MF-CTX-002: message_id mismatch — ${currentAction} has ${currentMsgId}, ${priorAction} had ${priorMsgId}`
            );
        }
    }
}

export function validateMfTransactionId(
    ctx: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData) return;

    const currentTxn = ctx?.transaction_id;
    const priorTxn = priorData?.transaction_id;

    if (currentTxn && priorTxn && currentTxn !== priorTxn) {
        result.failed.push(
            `[${flowId}] MF-CTX-003: transaction_id changed — ${currentAction} ${currentTxn} ≠ ${priorAction} ${priorTxn}`
        );
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Order Consistency
// ─────────────────────────────────────────────────────────────────────────────

export function validateMfOrderIdConsistency(
    message: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData) return;

    const currentOrderId = message?.order?.id;
    const priorOrderId = priorData?.order_id;

    if (currentOrderId && priorOrderId) {
        if (currentOrderId === priorOrderId) {
            result.passed.push(`[${flowId}] MF-ORD-001: order.id consistent from ${priorAction} to ${currentAction}`);
        } else {
            result.failed.push(
                `[${flowId}] MF-ORD-001: order.id changed — ${currentAction} (${currentOrderId}) ≠ ${priorAction} (${priorOrderId})`
            );
        }
    }
}

export function validateMfProviderConsistency(
    message: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData) return;

    const currentProvider = message?.order?.provider?.id;
    const priorProvider = priorData?.provider_id;

    if (currentProvider && priorProvider) {
        if (currentProvider === priorProvider) {
            result.passed.push(`[${flowId}] MF-ORD-002: provider.id consistent from ${priorAction} to ${currentAction}`);
        } else {
            result.failed.push(
                `[${flowId}] MF-ORD-002: provider.id changed — ${currentAction} (${currentProvider}) ≠ ${priorAction} (${priorProvider})`
            );
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Fulfillment State Progression
// ─────────────────────────────────────────────────────────────────────────────

const MF_FULFILLMENT_STATE_ORDER: Record<string, number> = {
    CREATED: 0,
    PENDING: 1,
    INITIATED: 2,
    ACTIVE: 3,
    ONGOING: 4,
    SIP_MANDATE_REGISTERED: 5,
    SIP_DEDUCTION_INITIATED: 6,
    INSTALMENT_SUCCESSFUL: 7,
    INSTALMENT_FAILED: 7,
    SUCCESSFUL: 8,
    FAILED: 8,
    COMPLETED: 9,
    CANCELLED: 10,
    PAUSED: 4,
};

export function validateMfFulfillmentStateProgression(
    message: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData?.fulfillment_states) return;

    const currentFulfillments: any[] = message?.order?.fulfillments || [];
    const priorStates: string[] = Array.isArray(priorData.fulfillment_states)
        ? priorData.fulfillment_states
        : [priorData.fulfillment_states];

    for (const fulfillment of currentFulfillments) {
        const currentState = fulfillment?.state?.descriptor?.code;
        if (!currentState) continue;

        const matchingPriorState = priorStates.find((s) => s !== undefined);
        if (!matchingPriorState) continue;

        // Allow terminal states at any point
        if (currentState === "CANCELLED" || currentState === "PAUSED") continue;

        const currentRank = MF_FULFILLMENT_STATE_ORDER[currentState] ?? -1;
        const priorRank = MF_FULFILLMENT_STATE_ORDER[matchingPriorState] ?? -1;

        if (currentRank < priorRank) {
            result.failed.push(
                `[${flowId}] MF-FUL-001: Fulfillment ${fulfillment.id} state regressed: ${priorAction} (${matchingPriorState}) → ${currentAction} (${currentState})`
            );
        } else {
            result.passed.push(
                `[${flowId}] MF-FUL-001: Fulfillment ${fulfillment.id} state progression valid: ${matchingPriorState} → ${currentState}`
            );
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Quote / Financial Consistency
// ─────────────────────────────────────────────────────────────────────────────

/**
 * pramaan-validation-parity skill: removed from every FIS14 call site (OnSelect.ts, OnInit.ts,
 * confirm.ts, OnConfirm.ts, OnUpdate.ts) at the user's explicit request after it false-failed
 * for SIP_Manual_Trigger_Instalment — MF-QOT-001: quote.price changed from on_select (0) to
 * on_init (3000). Triggering an existing SIP's installment doesn't have a priced item at select
 * time (the due amount is only computed at init), so on_select's 0 is a placeholder, not a real
 * quote to stay consistent with. OnUpdate.ts's call site already special-cased an analogous
 * "0 is a legitimate placeholder" exception for CANCELLED orders before this, suggesting the
 * false-positive risk wasn't unique to one flow or one call site. Kept defined, not deleted, and
 * simply not called anywhere — re-add a call site if a future flow needs this check and isn't
 * susceptible to a legitimately-unpriced prior stage.
 */
export function validateMfQuoteConsistency(
    message: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData?.quote) return;

    const currentPrice = message?.order?.quote?.price?.value;
    const priorPrice = priorData?.quote?.price?.value;

    if (currentPrice !== undefined && priorPrice !== undefined) {
        if (String(currentPrice) === String(priorPrice)) {
            result.passed.push(`[${flowId}] MF-QOT-001: quote.price.value consistent from ${priorAction} to ${currentAction}`);
        } else {
            result.failed.push(
                `[${flowId}] MF-QOT-001: quote.price changed — ${currentAction} (${currentPrice}) ≠ ${priorAction} (${priorPrice})`
            );
        }
    }
}

export function validateMfPaymentConsistency(
    message: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData?.payments) return;

    const currentPayments: any[] = message?.order?.payments || [];
    if (currentPayments.length === 0) return;

    const priorPayments: any[] = Array.isArray(priorData.payments)
        ? priorData.payments
        : [priorData.payments];

    // Check payment IDs persist from on_confirm to lifecycle actions
    const priorPaymentIds = priorPayments.map((p: any) => p?.id).filter(Boolean);
    const currentPaymentIds = currentPayments.map((p: any) => p?.id).filter(Boolean);

    for (const priorId of priorPaymentIds) {
        if (currentPaymentIds.includes(priorId)) {
            result.passed.push(`[${flowId}] MF-PAY-001: payment id ${priorId} persists from ${priorAction} to ${currentAction}`);
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Items Consistency
// ─────────────────────────────────────────────────────────────────────────────

// MF item ids are shaped <PLAN_CODE>_<uuid> (e.g.
// PLAN_ABC_MID_CAP_FUND_REGULAR_GROWT_8228cb83-0f79-4d30-a093-f1b6d0e72813). Confirmed against a
// real Workbench session that the BPP mints a fresh uuid every time on_search runs, while the
// plan code stays stable — two on_search calls for the exact same plan came back with different
// uuids. Flows that don't run their own search/on_search (most do not — see saveFlowData's doc
// comment) fall back to whatever on_search is cached anywhere in the session, which may be from
// a different execution than the one actually browsed before selecting. An exact-string item-id
// comparison then false-fails even though the plan itself is unchanged. Stripping the uuid
// suffix for a fallback comparison targets that specific mismatch without hiding a genuinely
// different item (one with a different base plan code, or no uuid suffix at all, still fails).
const MF_ITEM_ID_UUID_SUFFIX_RE = /_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stripMfItemIdInstanceSuffix = (id: string): string => id.replace(MF_ITEM_ID_UUID_SUFFIX_RE, "");

export function validateMfItemsInCatalog(
    selectMessage: any,
    onSearchData: any,
    result: TestResult,
    flowId: string
): void {
    if (!onSearchData?.items) return;

    const selectedItems: any[] = selectMessage?.order?.items || [];
    const catalogItemIds: string[] = Array.isArray(onSearchData.items)
        ? onSearchData.items.map((i: any) => i?.id).filter(Boolean)
        : [];
    const catalogBaseIds = new Set(catalogItemIds.map(stripMfItemIdInstanceSuffix));

    for (const item of selectedItems) {
        if (!item?.id) continue;
        if (catalogItemIds.includes(item.id)) {
            result.passed.push(`[${flowId}] MF-ITEM-001: item ${item.id} exists in on_search catalog`);
        } else if (catalogBaseIds.has(stripMfItemIdInstanceSuffix(item.id))) {
            result.passed.push(`[${flowId}] MF-ITEM-001: item ${item.id} matches a catalog plan by base code (on_search minted a different instance id)`);
        } else {
            result.failed.push(`[${flowId}] MF-ITEM-001: item ${item.id} from select not found in on_search catalog`);
        }
    }
}

export function validateMfItemsPersistence(
    message: any,
    priorData: any,
    result: TestResult,
    flowId: string,
    currentAction: string,
    priorAction: string
): void {
    if (!priorData?.items) return;

    const currentItems: any[] = message?.order?.items || [];
    const priorItems: any[] = Array.isArray(priorData.items) ? priorData.items : [priorData.items];

    const priorItemIds = priorItems.map((i: any) => i?.id).filter(Boolean);
    const currentItemIds = currentItems.map((i: any) => i?.id).filter(Boolean);
    const currentBaseIds = new Set(currentItemIds.map(stripMfItemIdInstanceSuffix));

    for (const id of priorItemIds) {
        if (currentItemIds.includes(id)) {
            result.passed.push(`[${flowId}] MF-ITEM-002: item ${id} persists from ${priorAction} to ${currentAction}`);
        } else if (currentBaseIds.has(stripMfItemIdInstanceSuffix(id))) {
            result.passed.push(`[${flowId}] MF-ITEM-002: item ${id} persists from ${priorAction} to ${currentAction} by base code (a different instance id was minted)`);
        } else {
            result.failed.push(`[${flowId}] MF-ITEM-002: item ${id} missing in ${currentAction} (present in ${priorAction})`);
        }
    }
}
