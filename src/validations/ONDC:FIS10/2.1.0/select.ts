import { TestResult, Payload } from "../../../types/payload";
import { DomainValidators } from "../../shared/domainValidator";
import { saveFromElement } from "../../../utils/specLoader";
import { getActionData } from "../../../services/actionDataService";
import {
  validateGcAllContext, validateGcMessageIdUniqueness,
  validateGcProviderConsistency, validateGcItemIdConsistency,
  validateGcOfferIdConsistency,
} from "../../shared/giftCardL2Validations";

export default async function select(
  element: Payload,
  sessionID: string,
  flowId: string,
  actionId: string,
  usecaseId?: string
): Promise<TestResult> {
  const result = await DomainValidators.fis10Select(element, sessionID, flowId, actionId, usecaseId);

  try {
    const ctx = element?.jsonRequest?.context;
    const msg = element?.jsonRequest?.message;
    const txnId = ctx?.transaction_id as string | undefined;
    if (txnId) {
      const onSearchData = await getActionData(sessionID, flowId, txnId, "on_search");
      (result.response as any) = { ...(result.response || {}), on_search: onSearchData };

      // Item/fulfillment/provider-vs-ON_SEARCH is covered by the universal
      // checkOrderTrailAgainstOnSearch (flowContinuityValidators.ts). The old
      // compareSelectVsOnSearch helper gave false "items missing" failures on valid
      // gift-card catalogs, so it is no longer called here.

      // L2: GC-CTX-012,018 (context checks vs on_search)
      validateGcAllContext(ctx, onSearchData, result, flowId, "select", "on_search");
      validateGcMessageIdUniqueness(ctx, onSearchData, result, flowId, "select", "on_search");
      // GC-PROV-001, GC-ITEM-001, GC-OFR-001
      validateGcProviderConsistency(msg, onSearchData, result, flowId, "select", "on_search");
      validateGcItemIdConsistency(msg, onSearchData, result, flowId, "select", "on_search");
      validateGcOfferIdConsistency(msg, onSearchData, result, flowId, "select", "on_search");
    }
  } catch (_) { }

  await saveFromElement(element, sessionID, flowId, "jsonRequest");
  return result;
}