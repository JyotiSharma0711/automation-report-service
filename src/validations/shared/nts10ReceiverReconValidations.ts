import { TestResult } from "../../types/payload";

/**
 * L2 (cross-call) checks for RSF 1.0 (ONDC:NTS10 1.0.0) `receiver_recon` / `on_receiver_recon`.
 *
 * Schema, enum and required-field checks are NOT repeated here: they run in the external
 * L0+L1 validation (config/validations in automation-specifications). These checks mirror the
 * `mock.validate` rules of the RSF flows (config/flows/RSF) that depend on the payload itself
 * or on an earlier call of the same transaction.
 *
 * Flows covered: Settlement_Paid_In_Full, Settlement_Payment_Not_Received,
 * Settlement_Underpaid_Or_Overpaid.
 */

const PAID_IN_FULL = "Settlement_Paid_In_Full";
const ORDER_KEYS = [
  "id", "invoice_no", "collector_app_id", "receiver_app_id", "order_recon_status", "transaction_id",
  "settlement_id", "settlement_reference_no", "counterparty_recon_status", "counterparty_diff_amount", "message",
];

const ordersOf = (message: any): any[] => (Array.isArray(message?.orderbook?.orders) ? message.orderbook.orders : []);
const savedOrders = (data: any): any[] => (Array.isArray(data?.orders) ? data.orders : []);
const details = (o: any): any[] => o?.payment?.["@ondc/org/settlement_details"] ?? [];
const sum = (list: any[]) => list.reduce((t, d) => t + Number(d?.settlement_amount ?? 0), 0);
const extraKeys = (obj: any, allowed: string[]) => Object.keys(obj ?? {}).filter((k) => !allowed.includes(k));

function ok(result: TestResult, cond: boolean, pass: string, fail: string) {
  (cond ? result.passed : result.failed).push(cond ? pass : fail);
}

/** collector_app_id is the BAP and receiver_app_id is the BPP of the transaction. */
function checkAppIds(ctx: any, orders: any[], result: TestResult) {
  for (const [i, o] of orders.entries()) {
    if (o?.collector_app_id !== undefined) {
      ok(result, o.collector_app_id === ctx?.bap_id, `orders[${i}].collector_app_id matches context.bap_id`, "collector_app_id must be the same as context.bap_id");
    }
    if (o?.receiver_app_id !== undefined) {
      ok(result, o.receiver_app_id === ctx?.bpp_id, `orders[${i}].receiver_app_id matches context.bpp_id`, "receiver_app_id must be the same as context.bpp_id");
    }
  }
}

function checkTimestampAfter(ctx: any, source: any, label: string, result: TestResult) {
  const current = Date.parse(ctx?.timestamp);
  const previous = Date.parse(source?.timestamp);
  if (Number.isNaN(current) || Number.isNaN(previous)) return;
  ok(result, current > previous, `context.timestamp is later than the ${label}`, `context.timestamp must be later than the ${label}`);
}

function checkCreatedBeforeUpdated(orders: any[], result: TestResult) {
  for (const [i, o] of orders.entries()) {
    const created = Date.parse(o?.created_at);
    const updated = Date.parse(o?.updated_at);
    if (Number.isNaN(created) || Number.isNaN(updated)) continue;
    ok(result, updated >= created, `orders[${i}].updated_at is not earlier than created_at`, "updated_at must not be earlier than created_at");
  }
}

/** receiver_recon: updated_at >= created_at; app ids; plus the cross-call rules below. */
export function validateReceiverRecon(ctx: any, message: any, prevOnRecon: any, prevRecon: any, result: TestResult) {
  const orders = ordersOf(message);
  checkCreatedBeforeUpdated(orders, result);
  checkAppIds(ctx, orders, result);

  const reported = savedOrders(prevOnRecon)[0];
  const order = orders[0];
  if (!reported || !order) return;
  const status = reported?.counterparty_recon_status;

  // Payment_Not_Received: the receiver reported the order as not paid (04); the settlement must cover that amount
  if (status === "04") {
    ok(result, order?.id === reported?.id, "Order ID matches the order reported in on_receiver_recon", "Order ID does not match the order reported in on_receiver_recon");
    ok(result, order?.transaction_id === reported?.transaction_id, "Order transaction_id matches the order reported in on_receiver_recon", "Order transaction_id does not match the order reported in on_receiver_recon");
    const expected = Number(reported?.counterparty_diff_amount?.value);
    if (!Number.isNaN(expected)) {
      ok(result, sum(details(order)) === expected, "Settled amount matches counterparty_diff_amount reported in on_receiver_recon", "Settled amount does not match counterparty_diff_amount reported in on_receiver_recon");
    }
    return;
  }

  // Underpaid_Or_Overpaid: correction receiver_recon after a deviation (02 overpaid / 03 underpaid)
  const prev = savedOrders(prevRecon)[0];
  if (!["02", "03"].includes(status) || !prev) return;
  const diff = Number(reported?.counterparty_diff_amount?.value);
  const overpaid = status === "02";

  ok(result, order?.id === prev.id, "Order ID matches the first receiver_recon", "Order ID does not match the order sent in the first receiver_recon");
  ok(result, order?.settlement_id !== prev.settlement_id, "settlement_id differs from the first settlement", "settlement_id must differ from the first settlement");
  ok(result, order?.transaction_id === prev.transaction_id, "Order transaction_id matches the first receiver_recon", "Order transaction_id does not match the order sent in the first receiver_recon");
  ok(result, order?.collector_app_id === prev.collector_app_id, "collector_app_id matches the first receiver_recon", "collector_app_id does not match the order sent in the first receiver_recon");
  ok(result, order?.receiver_app_id === prev.receiver_app_id, "receiver_app_id matches the first receiver_recon", "receiver_app_id does not match the order sent in the first receiver_recon");
  ok(result, order?.settlement_reference_no !== prev.settlement_reference_no, "settlement_reference_no is replaced by the correction settlement reference", "settlement_reference_no must be replaced by the reference of the correction settlement");

  const prevUpdated = Date.parse(prev.updated_at);
  const newUpdated = Date.parse(order?.updated_at);
  if (!Number.isNaN(prevUpdated) && !Number.isNaN(newUpdated)) {
    ok(result, newUpdated > prevUpdated, "updated_at is later than in the first receiver_recon", "updated_at must be later than in the first receiver_recon");
  }

  // The original settlements are kept unchanged and in place; the correction is added after them
  const prevDetails = details(prev);
  const now = details(order);
  ok(result, now.length > prevDetails.length, "settlement_details keep the original settlement and add the correction", "settlement_details must keep the original settlement and add the correction settlement");
  for (let i = 0; i < prevDetails.length; i++) {
    const original = prevDetails[i];
    const ref = original?.settlement_reference;
    const sent = now.find((d: any) => d?.settlement_reference === ref);
    if (!sent) {
      result.failed.push(`The original settlement ${ref} from the first receiver_recon must be kept in settlement_details`);
      continue;
    }
    if (Number(sent.settlement_amount) !== Number(original.settlement_amount)) {
      result.failed.push(`You cannot change the settlement amount of the original settlement ${ref} (sent in the first receiver_recon as ${original.settlement_amount}, now ${sent.settlement_amount})`);
    }
    const changed = Object.keys(original).filter((k) => k !== "settlement_amount" && JSON.stringify(sent[k]) !== JSON.stringify(original[k]));
    if (changed.length) result.failed.push(`You cannot change ${changed.join(", ")} of the original settlement ${ref}`);
    if (now.indexOf(sent) !== i) result.failed.push(`The original settlement ${ref} must stay in position ${i + 1}; add the correction settlement after it`);
  }
  if (!Number.isNaN(diff)) {
    const expected = sum(prevDetails) + (overpaid ? -diff : diff);
    ok(result, sum(now) === expected, "Total of settlement_details equals the original settlement adjusted by the reported diff", "Total of settlement_details does not match the original settlement adjusted by the diff amount reported in on_receiver_recon");
  }
}

/** on_receiver_recon: unsolicited report (no receiver_recon yet), deviation report or Paid confirmation. */
export function validateOnReceiverRecon(
  ctx: any, message: any, flowId: string, reconData: any, prevOnRecon: any, result: TestResult
) {
  const orders = ordersOf(message);
  checkAppIds(ctx, orders, result);

  // Deviation details required per order
  for (const [i, o] of orders.entries()) {
    const status = o?.counterparty_recon_status;
    if (["02", "03"].includes(status)) {
      ok(result, o?.counterparty_diff_amount?.value !== undefined, `orders[${i}].counterparty_diff_amount.value is present`, `orders[${i}].counterparty_diff_amount.value is required for an overpaid (02) or underpaid (03) order`);
    }
    if (["02", "03", "04"].includes(status)) {
      ok(result, Boolean(o?.message?.code), `orders[${i}].message.code is present`, `orders[${i}].message.code is required for a deviated order (counterparty_recon_status 02, 03 or 04)`);
    }
  }

  // Unknown attributes (RSF 1.0 error 70014)
  const unknown = [
    ...extraKeys(message, ["orderbook"]).map((k) => `message.${k}`),
    ...extraKeys(message?.orderbook, ["orders"]).map((k) => `message.orderbook.${k}`),
  ];
  orders.forEach((o, i) => {
    unknown.push(...extraKeys(o, ORDER_KEYS).map((k) => `orders[${i}].${k}`));
    unknown.push(...extraKeys(o?.message, ["name", "code"]).map((k) => `orders[${i}].message.${k}`));
  });
  if (unknown.length) result.failed.push(`Unknown attributes in on_receiver_recon: ${unknown.join(", ")}`);

  const recon = savedOrders(reconData);

  // Unsolicited report: the receiver flags an order that was never paid
  if (!recon.length) {
    for (const [i, o] of orders.entries()) {
      ok(result, o?.counterparty_recon_status === "04", `orders[${i}].counterparty_recon_status is 04 (Not paid)`, "counterparty_recon_status must be 04 (Not paid) for an order reported as not settled");
      ok(result, o?.settlement_id === undefined && o?.settlement_reference_no === undefined, `orders[${i}] carries no settlement references`, "settlement_id and settlement_reference_no must not be sent for an order that was not settled");
    }
    return;
  }

  checkTimestampAfter(ctx, reconData, "receiver_recon it responds to", result);

  // A confirmation follows a reported deviation / missing order: previous on_receiver_recon exists
  const isFinalConfirmation = flowId === PAID_IN_FULL || Boolean(savedOrders(prevOnRecon).length);
  const reconFor = (o: any) =>
    o?.id !== undefined
      ? recon.find((r: any) => r.id === o.id)
      : recon.find((r: any) => r.settlement_id === o?.settlement_id && r.settlement_reference_no === o?.settlement_reference_no);

  for (const [i, o] of orders.entries()) {
    const src = reconFor(o);
    if (!src) {
      result.failed.push(o?.id !== undefined
        ? `orders[${i}].id ${o.id} was not sent in receiver_recon`
        : `orders[${i}] has no id and its settlement_id / settlement_reference_no do not match any order sent in receiver_recon`);
      continue;
    }
    ok(result, o?.transaction_id === src.transaction_id, `orders[${i}].transaction_id matches receiver_recon`, `orders[${i}].transaction_id does not match the order sent in receiver_recon`);
    ok(result, o?.settlement_id === src.settlement_id, `orders[${i}].settlement_id matches receiver_recon`, `orders[${i}].settlement_id does not match the settlement sent in receiver_recon`);
    if (o?.settlement_reference_no !== undefined && src.settlement_reference_no !== undefined) {
      ok(result, o.settlement_reference_no === src.settlement_reference_no, `orders[${i}].settlement_reference_no matches receiver_recon`, `orders[${i}].settlement_reference_no does not match the settlement reference sent in receiver_recon`);
    }
    ok(result, o?.collector_app_id === src.collector_app_id, `orders[${i}].collector_app_id matches receiver_recon`, `orders[${i}].collector_app_id does not match the order sent in receiver_recon`);
    ok(result, o?.receiver_app_id === src.receiver_app_id, `orders[${i}].receiver_app_id matches receiver_recon`, `orders[${i}].receiver_app_id does not match the order sent in receiver_recon`);

    if (i !== 0) continue;
    if (isFinalConfirmation) {
      // Confirmation (first order): Paid, no deviation
      ok(result, o?.counterparty_recon_status === "01", "counterparty_recon_status is 01 (Paid)", "counterparty_recon_status must be 01 (Paid) when confirming the settlement");
      ok(result, o?.counterparty_diff_amount === undefined, "counterparty_diff_amount is not sent on confirmation", "counterparty_diff_amount must not be sent when confirming the settlement");
    } else {
      // Deviation report: Overpaid (02) or Underpaid (03) with a positive diff
      ok(result, ["02", "03"].includes(o?.counterparty_recon_status), "counterparty_recon_status is 02/03 for a reported deviation", `orders[${i}].counterparty_recon_status must be 02 (Overpaid) or 03 (Underpaid) when reporting a deviation`);
      const diff = Number(o?.counterparty_diff_amount?.value);
      ok(result, !Number.isNaN(diff) && diff > 0, "counterparty_diff_amount.value is a positive amount", `orders[${i}].counterparty_diff_amount.value must be a positive amount when reporting a deviation`);
    }
  }
}
